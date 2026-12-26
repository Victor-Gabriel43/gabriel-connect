//! Gabriel Connect backend.
//!
//! The remote-desktop engine is RustDesk (run as a separate process). This
//! backend does what RustDesk does not: it watches the private Tailscale
//! network, checks that the store PC is reachable, starts sessions, detects
//! when a session is open or closed, and keeps a local connection history.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_notification::NotificationExt;

/// Windows flag: run a child process without flashing a console window.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// RustDesk direct-IP access port (TCP).
const RUSTDESK_PORT: u16 = 21118;
const OWN_IP: &str = "Esse é o IP deste PC. Use o IP do computador que vai ser controlado.";
/// Most sessions kept in the local history file.
const HISTORY_LIMIT: usize = 500;

// ---------------------------------------------------------------- data types

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct Config {
    pub host_name: String,
    pub host_location: String,
    pub host_os: String,
    pub host_kind: String,
    /// Tailscale IPv4 of the store PC (100.x.y.z).
    pub host_ip: String,
    /// Optional explicit path to rustdesk.exe.
    pub rustdesk_path: String,
    pub notify_offline: bool,
    /// This PC shows its number and receives access requests.
    pub accept_requests: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            host_name: String::new(),
            host_location: String::new(),
            host_os: String::new(),
            host_kind: String::new(),
            host_ip: String::new(),
            rustdesk_path: String::new(),
            notify_offline: true,
            accept_requests: true,
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Session {
    /// Unix seconds.
    pub start: u64,
    pub end: Option<u64>,
    /// "Direta" or "Retransmitida" (Tailscale DERP relay).
    pub route: String,
    pub status: String,
}

#[derive(Serialize, Clone, Default)]
pub struct Status {
    pub tailscale_installed: bool,
    pub tailscale_ok: bool,
    /// This PC has internet (Tailscale reaches its control server).
    pub self_online: bool,
    pub self_ip: Option<String>,
    /// Number of this PC, typed on the other one (see `code_from_ip`).
    pub self_code: Option<String>,
    pub host_code: Option<String>,
    /// The engine is listening: requests can arrive.
    pub accepting: bool,
    /// The configured IP belongs to this very PC: it cannot control itself.
    pub host_is_self: bool,
    pub host_configured: bool,
    pub host_in_tailnet: bool,
    pub host_ip_is_tailnet: bool,
    pub host_online: bool,
    pub port_open: bool,
    pub latency_ms: Option<u64>,
    pub route: String,
    pub self_key_expiry_off: Option<bool>,
    pub host_key_expiry_off: Option<bool>,
    pub rustdesk_found: bool,
    pub session_active: bool,
    pub session_start: Option<u64>,
    pub checked_at: u64,
}

#[derive(Default)]
struct Inner {
    config: Config,
    history: Vec<Session>,
    live: Option<Session>,
    last: Status,
    was_online: Option<bool>,
    /// The person clicked Encerrar: the session did not drop.
    ended_here: bool,
    /// When the hidden engine was last started, to not retry in a loop.
    host_started: Option<Instant>,
    /// Probes in a row that disagree with `was_online`.
    changes: u8,
}

pub struct AppState(Mutex<Inner>);

// ------------------------------------------------------------------ helpers

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn data_dir(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    let _ = fs::create_dir_all(&dir);
    dir
}

fn load_json<T: for<'de> Deserialize<'de> + Default>(path: &Path) -> T {
    let Ok(text) = fs::read_to_string(path) else {
        return T::default();
    };
    serde_json::from_str(&text).unwrap_or_else(|_| {
        // Keep the unreadable file: the next save would overwrite it.
        let _ = fs::copy(path, path.with_extension("bad"));
        T::default()
    })
}

fn save_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    // Write to a temp file first so a crash never leaves a half-written file.
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Run a program without a console window and return its stdout.
fn run_hidden(exe: &Path, args: &[&str]) -> Option<String> {
    Command::new(exe)
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
}

fn tailscale_exe() -> PathBuf {
    let installed = PathBuf::from(r"C:\Program Files\Tailscale\tailscale.exe");
    if installed.exists() {
        installed
    } else {
        PathBuf::from("tailscale")
    }
}

fn find_rustdesk(cfg: &Config) -> Option<PathBuf> {
    // Explorer's "Copy as path" adds quotes.
    let custom = cfg.rustdesk_path.trim().trim_matches('"');
    if !custom.is_empty() {
        let p = PathBuf::from(custom);
        return p.is_file().then_some(p);
    }
    let mut candidates = Vec::new();
    // 1. Next to gabriel-connect.exe (bundled portable engine).
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("engine").join("rustdesk.exe"));
            candidates.push(dir.join("rustdesk.exe"));
        }
    }
    // 2. Per-user tools folder used by deploy/client/setup-client.ps1.
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local).join("GabrielConnect").join("engine").join("rustdesk.exe"));
    }
    // 3. A regular RustDesk install.
    if let Ok(pf) = std::env::var("ProgramFiles") {
        candidates.push(PathBuf::from(pf).join("RustDesk").join("rustdesk.exe"));
    }
    candidates.into_iter().find(|p| p.exists())
}

/// True for Tailscale's address range 100.64.0.0/10.
fn is_tailnet_ip(ip: &str) -> bool {
    match ip.trim().parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => {
            let o = v4.octets();
            o[0] == 100 && (64..=127).contains(&o[1])
        }
        _ => false,
    }
}

/// Each PC has a 9-digit number, like AnyDesk. It is the Tailscale address in
/// another form: the 22 free bits of 100.64.0.0/10, then two check digits
/// (ISO 7064 MOD 97-10), so a typo is refused instead of calling another PC.
fn code_from_ip(ip: &str) -> Option<String> {
    let ip = ip.trim();
    if !is_tailnet_ip(ip) {
        return None;
    }
    let bits = u32::from(ip.parse::<std::net::Ipv4Addr>().ok()?) & 0x3F_FFFF;
    let code = bits * 100 + (98 - bits * 100 % 97);
    let d = format!("{code:09}");
    Some(format!("{} {} {}", &d[..3], &d[3..6], &d[6..]))
}

/// Accepts the number (with or without spaces) or the Tailscale address itself.
fn ip_from_code(text: &str) -> Option<String> {
    if is_tailnet_ip(text) {
        return Some(text.trim().to_string());
    }
    let digits: String = text.chars().filter(|c| !c.is_whitespace() && !matches!(c, '.' | '-')).collect();
    if digits.len() != 9 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let code: u32 = digits.parse().ok()?;
    let bits = code / 100;
    if code % 97 != 1 || bits > 0x3F_FFFF {
        return None;
    }
    Some(std::net::Ipv4Addr::from(u32::from(std::net::Ipv4Addr::new(100, 64, 0, 0)) | bits).to_string())
}

fn netstat() -> String {
    let exe = PathBuf::from(r"C:\Windows\System32\netstat.exe");
    run_hidden(&exe, &["-a", "-n", "-o", "-p", "TCP"]).unwrap_or_default()
}

/// Is there an established TCP connection from this PC to host:21118?
/// That is exactly what an open RustDesk direct-IP session looks like.
fn session_established(host_ip: &str) -> bool {
    netstat_has_session(&netstat(), &format!("{}:{}", host_ip.trim(), RUSTDESK_PORT))
}

/// Process listening on the RustDesk port of this PC: the hidden engine.
fn listener_pid(netstat_out: &str) -> Option<u32> {
    let port = format!(":{RUSTDESK_PORT}");
    netstat_out.lines().find_map(|line| {
        let cols: Vec<&str> = line.split_whitespace().collect();
        // A listener has no remote side; the word LISTENING is translated.
        (cols.len() >= 5 && cols[1].ends_with(&port) && cols[2] == "0.0.0.0:0").then(|| cols[4].parse().ok())?
    })
}

/// Engine settings: no public server, direct access inside the tailnet only, and
/// every request needs a click on this PC. Written while no engine is running.
fn write_engine_config(accept: bool) -> std::io::Result<()> {
    let Some(appdata) = std::env::var_os("APPDATA") else {
        return Ok(());
    };
    let dir = PathBuf::from(appdata).join(r"RustDesk\config");
    fs::create_dir_all(&dir)?;
    let path = dir.join("RustDesk2.toml");
    let backup = dir.join("RustDesk2.toml.bak");
    if path.exists() && !backup.exists() {
        fs::copy(&path, backup)?;
    }
    let access = if accept {
        "direct-server = 'Y'\ndirect-access-port = '21118'\nwhitelist = '100.64.0.0/10'\napprove-mode = 'click'\n"
    } else {
        "stop-service = 'Y'\n"
    };
    fs::write(
        path,
        format!(
            "rendezvous_server = ''\nnat_type = 0\nserial = 0\n\n[options]\n\
             custom-rendezvous-server = '127.0.0.1'\nrelay-server = '127.0.0.1'\n\
             enable-lan-discovery = 'N'\nallow-remote-config-modification = 'N'\n{access}"
        ),
    )
}

/// Close the engine processes on this desktop, except `keep`. A RustDesk service
/// (if any) lives in session 0, so the filter leaves it alone. Do not filter by
/// USERNAME: Windows took 47 s to resolve it, against 0.2 s for SESSION.
fn kill_engine(keep: Option<u32>) {
    let mut args: Vec<String> = ["/F", "/IM", "rustdesk.exe", "/FI", "SESSION ge 1"].map(String::from).into();
    if let Some(pid) = keep {
        args.extend(["/FI".into(), format!("PID ne {pid}")]);
    }
    let _ = Command::new(r"C:\Windows\System32\taskkill.exe")
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .output();
}

/// Keep the hidden engine running while this PC accepts requests.
fn ensure_host(app: &AppHandle, cfg: &Config, st: &Status) {
    // A full RustDesk service has its own settings and password: not ours to touch.
    let service = Path::new(r"C:\Program Files\RustDesk\rustdesk.exe").exists();
    if !cfg.accept_requests || st.accepting || st.session_active || service {
        return;
    }
    let Some(exe) = find_rustdesk(cfg) else { return };
    let state = app.state::<AppState>();
    {
        let mut inner = state.0.lock().unwrap();
        if inner.host_started.is_some_and(|t| t.elapsed() < Duration::from_secs(25)) {
            return;
        }
        inner.host_started = Some(Instant::now());
    }
    if write_engine_config(true).is_ok() {
        let _ = Command::new(exe).arg("--server").creation_flags(CREATE_NO_WINDOW).spawn();
    }
}

fn netstat_has_session(out: &str, target: &str) -> bool {
    out.lines().any(|line| {
        let cols: Vec<&str> = line.split_whitespace().collect();
        // Proto  Local  Foreign  State. State text is English on most
        // Windows builds; accept the Portuguese spelling too.
        cols.len() >= 4
            && cols[2] == target
            && (cols[3].eq_ignore_ascii_case("ESTABLISHED") || cols[3].to_uppercase().starts_with("ESTABELECID"))
    })
}

// The TCP connection opens before the password is accepted, so it does not prove
// a session by itself. RustDesk fills `platform` in the [info] section of its peer
// file only after a successful login: `connect` empties it and the monitor waits.

fn peer_file(host_ip: &str) -> Option<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("APPDATA")?);
    Some(dir.join(r"RustDesk\config\peers").join(format!("{}.toml", host_ip.trim())))
}

/// Index of the `platform = ...` line inside [info].
fn platform_line(lines: &[&str]) -> Option<usize> {
    let info = lines.iter().position(|l| l.trim() == "[info]")?;
    let end = lines[info + 1..]
        .iter()
        .position(|l| l.trim_start().starts_with('['))
        .map_or(lines.len(), |i| info + 1 + i);
    (info + 1..end).find(|&i| lines[i].split('=').next().is_some_and(|k| k.trim() == "platform"))
}

/// False only when the peer file says no login was accepted since `connect`.
fn login_accepted(peer_toml: &str) -> bool {
    let lines: Vec<&str> = peer_toml.lines().collect();
    match platform_line(&lines) {
        Some(i) => {
            let value = lines[i].split_once('=').map_or("", |(_, v)| v.trim());
            !value.trim_matches(['\'', '"']).is_empty()
        }
        None => true,
    }
}

fn without_login(peer_toml: &str) -> Option<String> {
    let mut lines: Vec<&str> = peer_toml.lines().collect();
    let i = platform_line(&lines)?;
    lines[i] = "platform = ''";
    Some(lines.join("\n") + "\n")
}

/// Collect everything the UI shows. Runs blocking I/O: never call it while
/// holding the state lock.
fn probe_status(cfg: &Config) -> Status {
    let host_ip = cfg.host_ip.trim().to_string();
    let mut s = Status {
        checked_at: now(),
        host_configured: !host_ip.is_empty(),
        host_ip_is_tailnet: is_tailnet_ip(&host_ip),
        rustdesk_found: find_rustdesk(cfg).is_some(),
        ..Default::default()
    };

    // Probe the RustDesk port first: the traffic also wakes the Tailscale
    // path, so the route reported below is the current one.
    if let Ok(ip) = host_ip.parse::<IpAddr>() {
        let addr = SocketAddr::new(ip, RUSTDESK_PORT);
        let t = Instant::now();
        if let Ok(conn) = TcpStream::connect_timeout(&addr, Duration::from_millis(2500)) {
            s.port_open = true;
            s.latency_ms = Some(t.elapsed().as_millis() as u64);
            drop(conn);
        }
    }

    let ts = tailscale_exe();
    if let Some(out) = run_hidden(&ts, &["status", "--json"]) {
        s.tailscale_installed = true;
        if let Ok(v) = serde_json::from_str::<Value>(&out) {
            s.tailscale_ok = v["BackendState"] == "Running";
            s.self_online = v["Self"]["Online"].as_bool().unwrap_or(false);
            s.self_ip = v["Self"]["TailscaleIPs"]
                .as_array()
                .and_then(|a| a.iter().filter_map(|x| x.as_str()).find(|x| x.contains('.')))
                .map(String::from);
            s.self_code = s.self_ip.as_deref().and_then(code_from_ip);
            s.host_is_self = s.host_configured && s.self_ip.as_deref() == Some(host_ip.as_str());
            // Tailscale omits KeyExpiry when key expiry is disabled.
            s.self_key_expiry_off = Some(v["Self"].get("KeyExpiry").is_none());
            if let Some(peers) = v["Peer"].as_object() {
                for p in peers.values() {
                    let has_ip = p["TailscaleIPs"]
                        .as_array()
                        .map(|a| a.iter().any(|x| x.as_str() == Some(host_ip.as_str())))
                        .unwrap_or(false);
                    if !has_ip || host_ip.is_empty() {
                        continue;
                    }
                    s.host_in_tailnet = true;
                    s.host_online = p["Online"].as_bool().unwrap_or(false);
                    s.host_key_expiry_off = Some(p.get("KeyExpiry").is_none());
                    let direct = p["CurAddr"].as_str().is_some_and(|a| !a.is_empty());
                    let relay = p["Relay"].as_str().is_some_and(|r| !r.is_empty());
                    s.route = if direct {
                        "Direta".into()
                    } else if relay {
                        "Retransmitida".into()
                    } else {
                        String::new()
                    };
                }
            }
        }
    }

    // A reachable RustDesk port is the strongest proof the host is online.
    if s.port_open {
        s.host_online = true;
    }
    let connections = netstat();
    s.accepting = listener_pid(&connections).is_some();
    s.host_code = code_from_ip(&host_ip);
    if s.host_configured && !s.host_is_self {
        s.session_active = netstat_has_session(&connections, &format!("{host_ip}:{RUSTDESK_PORT}"))
            && peer_file(&host_ip)
                .and_then(|p| fs::read_to_string(p).ok())
                .is_none_or(|t| login_accepted(&t));
    }
    s
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

/// Move the open session to the history file.
fn close_session(app: &AppHandle, inner: &mut Inner, status: &str) {
    if let Some(mut s) = inner.live.take() {
        s.end = Some(now());
        s.status = status.into();
        inner.history.insert(0, s);
        inner.history.truncate(HISTORY_LIMIT);
        let _ = save_json(&data_dir(app).join("history.json"), &inner.history);
    }
}

/// Decide whether to announce that the host went offline (Some(false)) or came
/// back (Some(true)). Two probes in a row must agree, so one lost packet is silent.
fn online_change(was: &mut Option<bool>, changes: &mut u8, online: bool) -> Option<bool> {
    match *was {
        None => *was = Some(online),
        Some(w) if w == online => *changes = 0,
        Some(_) => {
            *changes += 1;
            if *changes >= 2 {
                *changes = 0;
                *was = Some(online);
                return Some(online);
            }
        }
    }
    None
}

/// Fold a fresh probe into the shared state: open/close sessions, save the
/// history and send the offline notice. Returns the status to publish.
fn apply_status(app: &AppHandle, probed_ip: &str, mut st: Status) -> Status {
    let state = app.state::<AppState>();
    let mut inner = state.0.lock().unwrap();
    // The IP was changed while this probe ran: its answer is about another PC.
    if inner.config.host_ip != probed_ip {
        return inner.last.clone();
    }

    if st.session_active && inner.live.is_none() {
        inner.live = Some(Session {
            start: now(),
            end: None,
            route: if st.route.is_empty() { "Direta".into() } else { st.route.clone() },
            status: "Em andamento".into(),
        });
    } else if !st.session_active {
        // Closed here, or the host still answers: a normal end. Otherwise the link dropped.
        let ended_here = std::mem::take(&mut inner.ended_here);
        let status = if ended_here || st.port_open { "Concluída" } else { "Interrompida" };
        close_session(app, &mut inner, status);
    }
    st.session_start = inner.live.as_ref().map(|s| s.start);

    // With no internet on this PC, nothing can be said about the host.
    if st.host_configured && !st.host_is_self && st.tailscale_ok && st.self_online {
        let Inner { was_online, changes, .. } = &mut *inner;
        let change = online_change(was_online, changes, st.host_online);
        if inner.config.notify_offline {
            match change {
                Some(false) => notify(app, "Computador offline", &format!("{} parou de responder.", inner.config.host_name)),
                Some(true) => notify(app, "Computador online", &format!("{} voltou a responder.", inner.config.host_name)),
                None => {}
            }
        }
    }
    inner.last = st.clone();
    st
}

fn spawn_monitor(app: AppHandle) {
    std::thread::spawn(move || loop {
        let cfg = app.state::<AppState>().0.lock().unwrap().config.clone();
        let st = apply_status(&app, &cfg.host_ip, probe_status(&cfg));
        let active = st.session_active;
        let _ = app.emit("status", &st);
        ensure_host(&app, &cfg, &st);
        std::thread::sleep(Duration::from_secs(if active { 2 } else { 4 }));
    });
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

// ----------------------------------------------------------------- commands

#[tauri::command]
fn get_config(state: State<AppState>) -> Config {
    state.0.lock().unwrap().config.clone()
}

#[tauri::command]
fn save_config(app: AppHandle, state: State<AppState>, config: Config) -> Result<(), String> {
    let ip = config.host_ip.trim();
    if !ip.is_empty() && !is_tailnet_ip(ip) {
        return Err("Use o IP do Tailscale do outro computador (começa com 100.).".into());
    }
    let mut inner = state.0.lock().unwrap();
    if !ip.is_empty() && ip != inner.config.host_ip && inner.last.self_ip.as_deref() == Some(ip) {
        return Err(OWN_IP.into());
    }
    let ip = ip.to_string();
    let config = Config { host_ip: ip.clone(), ..config };
    // Save first: a failed write must not leave the app using unsaved settings.
    save_json(&data_dir(&app).join("config.json"), &config)?;
    if inner.config.host_ip != ip {
        // What is known is about the other PC.
        close_session(&app, &mut inner, "Concluída");
        inner.was_online = None;
        inner.changes = 0;
        inner.last = Status { self_ip: inner.last.self_ip.clone(), ..Default::default() };
    }
    inner.config = config;
    Ok(())
}

#[tauri::command]
fn get_status(state: State<AppState>) -> Status {
    state.0.lock().unwrap().last.clone()
}

#[tauri::command]
async fn refresh_status(app: AppHandle) -> Result<Status, String> {
    let cfg = app.state::<AppState>().0.lock().unwrap().config.clone();
    let ip = cfg.host_ip.clone();
    let st = tauri::async_runtime::spawn_blocking(move || probe_status(&cfg))
        .await
        .map_err(|e| e.to_string())?;
    let st = apply_status(&app, &ip, st);
    let _ = app.emit("status", &st);
    Ok(st)
}

#[tauri::command]
fn get_history(state: State<AppState>) -> Vec<Session> {
    state.0.lock().unwrap().history.clone()
}

#[tauri::command]
fn clear_history(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    let mut inner = state.0.lock().unwrap();
    inner.history.clear();
    save_json(&data_dir(&app).join("history.json"), &inner.history)
}

/// Point the app at the PC with this number.
#[tauri::command(async)]
fn set_target(app: AppHandle, state: State<AppState>, code: String) -> Result<Config, String> {
    let ip = ip_from_code(&code).ok_or("Número incorreto. Confira os 9 números na tela do outro computador.")?;
    let out = run_hidden(&tailscale_exe(), &["status", "--json"]).unwrap_or_default();
    let v: Value = serde_json::from_str(&out).unwrap_or_default();
    if v["BackendState"] != "Running" {
        return Err("O Tailscale está desligado neste PC. Abra o Tailscale e entre na sua conta.".into());
    }
    let has_ip = |p: &Value| p["TailscaleIPs"].as_array().is_some_and(|a| a.iter().any(|x| x.as_str() == Some(ip.as_str())));
    if has_ip(&v["Self"]) {
        return Err("Esse é o número deste computador. Digite o número do outro.".into());
    }
    let peer = v["Peer"].as_object().and_then(|m| m.values().find(|p| has_ip(p)));
    let Some(peer) = peer else {
        return Err("Esse computador não está na sua rede. Entre com a mesma conta do Tailscale nos dois.".into());
    };
    let mut config = state.0.lock().unwrap().config.clone();
    if config.host_ip != ip {
        config.host_name = peer["HostName"].as_str().unwrap_or("Outro computador").to_uppercase();
        config.host_os = match peer["OS"].as_str() {
            Some("windows") => "Windows".into(),
            other => other.unwrap_or_default().to_string(),
        };
        config.host_location = String::new();
        config.host_kind = String::new();
        config.host_ip = ip;
        save_config(app, state, config.clone())?;
    }
    Ok(config)
}

#[tauri::command(async)]
fn set_accepting(app: AppHandle, state: State<AppState>, on: bool) -> Result<(), String> {
    let config = Config { accept_requests: on, ..state.0.lock().unwrap().config.clone() };
    save_config(app, state.clone(), config)?;
    state.0.lock().unwrap().host_started = None;
    if !on {
        kill_engine(None);
        write_engine_config(false).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn connect(state: State<AppState>) -> Result<(), String> {
    let (cfg, self_ip, active) = {
        let inner = state.0.lock().unwrap();
        (inner.config.clone(), inner.last.self_ip.clone(), inner.live.is_some())
    };
    let ip = cfg.host_ip.trim();
    if ip.is_empty() {
        return Err("Digite o número do outro computador.".into());
    }
    if !is_tailnet_ip(ip) {
        return Err("Por segurança, só conectamos pelo IP do Tailscale (100.x.y.z).".into());
    }
    if self_ip.as_deref() == Some(ip) {
        return Err(OWN_IP.into());
    }
    let exe = find_rustdesk(&cfg)
        .ok_or("Motor RustDesk não encontrado. Abra de novo o instalador do Gabriel Connect ou indique o caminho em Ajustes.")?;
    if !active {
        if let Some(path) = peer_file(ip) {
            if let Some(text) = fs::read_to_string(&path).ok().and_then(|t| without_login(&t)) {
                let _ = fs::write(&path, text);
            }
        }
    }
    Command::new(exe)
        // No password: the person on the other PC gets a request and clicks Accept.
        .args(["--connect", ip, "--request-approval"])
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Não foi possível abrir a sessão: {e}"))
}

/// Close the remote window. The hidden engine stays, so this PC keeps receiving requests.
#[tauri::command(async)]
fn end_session(state: State<AppState>) -> Result<(), String> {
    kill_engine(listener_pid(&netstat()));
    // The connection says whether the session closed.
    let ip = {
        let mut inner = state.0.lock().unwrap();
        inner.ended_here = inner.live.is_some();
        inner.config.host_ip.clone()
    };
    for _ in 0..10 {
        if !session_established(&ip) {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Err("Não consegui fechar o RustDesk. Feche a janela dele à mão.".into())
}

// --------------------------------------------------------------------- app

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .setup(|app| {
            let handle = app.handle().clone();
            let dir = data_dir(&handle);
            let config: Config = load_json(&dir.join("config.json"));
            let history: Vec<Session> = load_json(&dir.join("history.json"));
            app.manage(AppState(Mutex::new(Inner { config, history, ..Default::default() })));

            // Tray icon: the app keeps watching the store PC while hidden.
            let open = MenuItem::with_id(app, "open", "Abrir Gabriel Connect", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Sair", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().expect("app icon"))
                .tooltip("Gabriel Connect")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            // The window starts hidden. Started by Windows at login: stay in the tray.
            if !std::env::args().any(|a| a == "--minimized") {
                show_main(&handle);
            }

            spawn_monitor(handle);
            Ok(())
        })
        // Alt+F4 and the taskbar close hide to the tray, like the X button.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            get_status,
            refresh_status,
            get_history,
            clear_history,
            connect,
            set_target,
            set_accepting,
            end_session
        ])
        .build(tauri::generate_context!())
        .expect("error while running Gabriel Connect")
        .run(|app, event| {
            // Quitting mid-session still records it.
            if let RunEvent::Exit = event {
                close_session(app, &mut app.state::<AppState>().0.lock().unwrap(), "Concluída");
                // "Sair" in the tray also stops receiving requests.
                kill_engine(None);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    const PEER: &str = "view_style = 'original'\n\n[options]\nplatform = 'x'\n\n[info]\nusername = 'ana'\nplatform = 'Windows'\n\n[transfer]\n";

    #[test]
    fn tailnet_range() {
        for ip in ["100.64.0.1", "100.127.255.254", " 100.90.20.30 "] {
            assert!(is_tailnet_ip(ip), "{ip}");
        }
        for ip in ["", "100.63.0.1", "100.128.0.1", "192.168.0.34", "8.8.8.8", "fd7a::1", "100.86.218"] {
            assert!(!is_tailnet_ip(ip), "{ip}");
        }
    }

    #[test]
    fn number_round_trip_and_typos() {
        for ip in ["100.64.0.0", "100.80.10.20", "100.90.20.30", "100.127.255.255"] {
            let code = code_from_ip(ip).unwrap();
            assert_eq!(code.len(), 11, "{code}");
            assert_eq!(ip_from_code(&code).as_deref(), Some(ip));
            assert_eq!(ip_from_code(&code.replace(' ', "")).as_deref(), Some(ip));
            // Every single wrong digit and every swap of neighbours is refused.
            let d: Vec<u8> = code.replace(' ', "").into_bytes();
            for i in 0..9 {
                for n in b'0'..=b'9' {
                    let mut t = d.clone();
                    t[i] = n;
                    assert_eq!(ip_from_code(std::str::from_utf8(&t).unwrap()).is_some(), n == d[i]);
                }
                if i < 8 && d[i] != d[i + 1] {
                    let mut t = d.clone();
                    t.swap(i, i + 1);
                    assert!(ip_from_code(std::str::from_utf8(&t).unwrap()).is_none());
                }
            }
        }
        assert!(code_from_ip("192.168.0.34").is_none());
        for bad in ["", "123", "abc def ghi", "999 999 999", "192.168.0.34", "8.8.8.8"] {
            assert!(ip_from_code(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn finds_the_listening_engine() {
        let out = "  TCP    100.80.10.20:55190    100.90.20.30:21118   ESTABLISHED     111\n  TCP    0.0.0.0:21118          0.0.0.0:0              LISTENING       78508\n";
        assert_eq!(listener_pid(out), Some(78508));
        assert_eq!(listener_pid(&out[..out.find('\n').unwrap()]), None);
    }

    #[test]
    fn netstat_needs_established_to_the_exact_target() {
        let t = "100.90.20.30:21118";
        assert!(netstat_has_session("  TCP    100.80.10.20:55190    100.90.20.30:21118   ESTABLISHED", t));
        assert!(!netstat_has_session("  TCP    100.80.10.20:55190    100.90.20.30:21118   SYN_SENT", t));
        assert!(!netstat_has_session("  TCP    100.80.10.20:55190    100.90.20.3:21118   ESTABLISHED", t));
        assert!(!netstat_has_session("  TCP    100.90.20.30:21118    100.80.10.20:55190   ESTABLISHED", t));
    }

    #[test]
    fn login_flag_is_cleared_and_detected() {
        assert!(login_accepted(PEER));
        let cleared = without_login(PEER).unwrap();
        assert!(!login_accepted(&cleared));
        // Only [info] changes.
        assert!(cleared.contains("[options]\nplatform = 'x'") && cleared.contains("username = 'ana'"));
        // Unknown file layout: fall back to the TCP connection alone.
        assert!(login_accepted("a = 1\n") && without_login("a = 1\n").is_none());
    }

    #[test]
    fn one_lost_probe_is_silent() {
        let (mut was, mut n) = (None, 0);
        assert_eq!(online_change(&mut was, &mut n, true), None);
        assert_eq!(online_change(&mut was, &mut n, false), None);
        assert_eq!(online_change(&mut was, &mut n, true), None);
        assert_eq!(online_change(&mut was, &mut n, false), None);
        assert_eq!(online_change(&mut was, &mut n, false), Some(false));
        assert_eq!(online_change(&mut was, &mut n, false), None);
    }
}
