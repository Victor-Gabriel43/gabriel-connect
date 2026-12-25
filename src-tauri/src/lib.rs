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
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

/// Windows flag: run a child process without flashing a console window.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// RustDesk direct-IP access port (TCP).
const RUSTDESK_PORT: u16 = 21118;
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
}

impl Default for Config {
    fn default() -> Self {
        Self {
            host_name: "MERCADO — BANANEIRAS".into(),
            host_location: "Bananeiras, Paraíba".into(),
            host_os: "Windows 11".into(),
            host_kind: "Computador de mesa".into(),
            host_ip: String::new(),
            rustdesk_path: String::new(),
            notify_offline: true,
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
    pub self_ip: Option<String>,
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
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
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
    let custom = cfg.rustdesk_path.trim();
    if !custom.is_empty() {
        let p = PathBuf::from(custom);
        return p.exists().then_some(p);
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

/// Is there an established TCP connection from this PC to host:21118?
/// That is exactly what an open RustDesk direct-IP session looks like.
fn session_established(host_ip: &str) -> bool {
    let target = format!("{}:{}", host_ip.trim(), RUSTDESK_PORT);
    let netstat = PathBuf::from(r"C:\Windows\System32\netstat.exe");
    let Some(out) = run_hidden(&netstat, &["-n", "-p", "TCP"]) else {
        return false;
    };
    out.lines().any(|line| {
        let cols: Vec<&str> = line.split_whitespace().collect();
        // Proto  Local  Foreign  State. State text is English on most
        // Windows builds; accept the Portuguese spelling too.
        cols.len() >= 4
            && cols[2] == target
            && (cols[3].eq_ignore_ascii_case("ESTABLISHED") || cols[3].to_uppercase().starts_with("ESTABELECID"))
    })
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
            s.self_ip = v["Self"]["TailscaleIPs"]
                .as_array()
                .and_then(|a| a.iter().filter_map(|x| x.as_str()).find(|x| x.contains('.')))
                .map(String::from);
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
                    let direct = p["CurAddr"].as_str().map_or(false, |a| !a.is_empty());
                    let relay = p["Relay"].as_str().map_or(false, |r| !r.is_empty());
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
    if s.host_configured {
        s.session_active = session_established(&host_ip);
    }
    s
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

/// Fold a fresh probe into the shared state: open/close sessions, save the
/// history and send the offline notice. Returns the status to publish.
fn apply_status(app: &AppHandle, mut st: Status) -> Status {
    let state = app.state::<AppState>();
    let mut inner = state.0.lock().unwrap();
    let t = now();

    if st.session_active && inner.live.is_none() {
        inner.live = Some(Session {
            start: t,
            end: None,
            route: if st.route.is_empty() { "Direta".into() } else { st.route.clone() },
            status: "Em andamento".into(),
        });
    } else if !st.session_active {
        if let Some(mut s) = inner.live.take() {
            s.end = Some(t);
            s.status = "Concluída".into();
            inner.history.insert(0, s);
            inner.history.truncate(HISTORY_LIMIT);
            let path = data_dir(app).join("history.json");
            let _ = save_json(&path, &inner.history);
        }
    }
    st.session_start = inner.live.as_ref().map(|s| s.start);

    if inner.config.notify_offline && st.host_configured {
        if inner.was_online == Some(true) && !st.host_online {
            notify(app, "Mercado offline", &format!("{} parou de responder.", inner.config.host_name));
        } else if inner.was_online == Some(false) && st.host_online {
            notify(app, "Mercado online", &format!("{} voltou a responder.", inner.config.host_name));
        }
    }
    if st.host_configured {
        inner.was_online = Some(st.host_online);
    }
    inner.last = st.clone();
    st
}

fn spawn_monitor(app: AppHandle) {
    std::thread::spawn(move || loop {
        let cfg = app.state::<AppState>().0.lock().unwrap().config.clone();
        let st = apply_status(&app, probe_status(&cfg));
        let active = st.session_active;
        let _ = app.emit("status", &st);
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
        return Err("Use o IP do Tailscale do mercado (começa com 100.).".into());
    }
    let mut inner = state.0.lock().unwrap();
    inner.config = Config { host_ip: ip.to_string(), ..config };
    inner.was_online = None;
    save_json(&data_dir(&app).join("config.json"), &inner.config)
}

#[tauri::command]
fn get_status(state: State<AppState>) -> Status {
    state.0.lock().unwrap().last.clone()
}

#[tauri::command]
async fn refresh_status(app: AppHandle) -> Result<Status, String> {
    let cfg = app.state::<AppState>().0.lock().unwrap().config.clone();
    let st = tauri::async_runtime::spawn_blocking(move || probe_status(&cfg))
        .await
        .map_err(|e| e.to_string())?;
    let st = apply_status(&app, st);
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

#[tauri::command]
fn connect(state: State<AppState>) -> Result<(), String> {
    let cfg = state.0.lock().unwrap().config.clone();
    let ip = cfg.host_ip.trim();
    if ip.is_empty() {
        return Err("Configure o IP do mercado em Ajustes › Conexão.".into());
    }
    if !is_tailnet_ip(ip) {
        return Err("Por segurança, só conectamos pelo IP do Tailscale (100.x.y.z).".into());
    }
    let exe = find_rustdesk(&cfg)
        .ok_or("Motor RustDesk não encontrado. Rode deploy/client/setup-client.ps1 ou indique o caminho em Ajustes.")?;
    Command::new(exe)
        .args(["--connect", ip])
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Não foi possível abrir a sessão: {e}"))
}

/// Close every RustDesk window that belongs to this user. The RustDesk
/// service (if any) runs as SYSTEM, so the filter leaves it alone.
#[tauri::command]
fn end_session() -> Result<(), String> {
    let user = std::env::var("USERNAME").map_err(|e| e.to_string())?;
    let filter = format!("USERNAME eq {user}");
    Command::new(r"C:\Windows\System32\taskkill.exe")
        .args(["/F", "/T", "/IM", "rustdesk.exe", "/FI", &filter])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|_| ())
        .map_err(|e| e.to_string())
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

            // Started by Windows at login: stay in the tray.
            if std::env::args().any(|a| a == "--minimized") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }

            spawn_monitor(handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            get_status,
            refresh_status,
            get_history,
            clear_history,
            connect,
            end_session
        ])
        .run(tauri::generate_context!())
        .expect("error while running Gabriel Connect");
}
