import "./styles.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { enable as autostartOn, disable as autostartOff, isEnabled as autostartIsOn } from "@tauri-apps/plugin-autostart";
import { isPermissionGranted, requestPermission } from "@tauri-apps/plugin-notification";
import { call, onStatus, inTauri, type Config, type Session, type Status } from "./api";
import { icon, windowsLogo, monitorArt, wallpaper } from "./icons";

type Route = "principal" | "historico" | "seguranca" | "ajustes";
type HistFilter = "all" | "week" | "month";
type SettingsTab = "geral" | "conexao" | "sobre";
type Connecting = { step: 0 | 1 | 2; error?: string; startedAt: number };

const ui = {
  route: "principal" as Route,
  config: null as Config | null,
  status: null as Status | null,
  history: [] as Session[],
  connecting: null as Connecting | null,
  histFilter: "all" as HistFilter,
  histQuery: "",
  settingsTab: "geral" as SettingsTab,
  autostart: false,
  checking: false,
  ending: false,
  target: "", // number being typed
  targetError: "",
};

declare const __APP_VERSION__: string; // package.json, filled in by vite.config.ts
const CONNECT_TIMEOUT_MS = 120_000;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ------------------------------------------------------------------ helpers

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (sec: number) => { const d = new Date(sec * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const MONTHS_LONG = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

function dayLabel(sec: number, long = false): string {
  const d = new Date(sec * 1000);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const that = new Date(d); that.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - that.getTime()) / 86_400_000);
  if (diff === 0) return "Hoje";
  if (diff === 1) return "Ontem";
  return long ? `${d.getDate()} de ${MONTHS_LONG[d.getMonth()]}` : `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

function duration(sec: number, short = false): string {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (short && !h) return m === 0 ? "menos de 1 minuto" : m === 1 ? "1 minuto" : `${m} minutos`;
  if (h) return `${h} h ${pad(m)} min`;
  return `${m} min ${pad(s)} s`;
}

const clock = (sec: number) => {
  sec = Math.max(0, sec);
  return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor((sec % 3600) / 60))}:${pad(sec % 60)}`;
};

/** "MERCADO — BANANEIRAS" → two lines with the dash dimmed, as in the design. */
function deviceTitle(name: string): string {
  if (!name) return "Outro computador";
  const parts = name.split(/\s+[—-]\s+/);
  if (parts.length === 2) return `${esc(parts[0])} <span class="dash">—</span><br>${esc(parts[1])}`;
  return esc(name);
}

let toastTimer = 0;
function toast(msg: string, error = false) {
  const t = $("toast");
  t.textContent = msg;
  t.className = `toast show${error ? " err" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.className = "toast"), 4200);
}

/** Tailscale range 100.64.0.0/10 — same rule as the Rust backend. */
function isTailnetIp(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!m || m.slice(1).some((o) => +o > 255)) return false;
  return +m[1] === 100 && +m[2] >= 64 && +m[2] <= 127;
}

const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------- derived status

type Health = { level: "ok" | "warn" | "bad" | "setup"; text: string };

function health(s: Status | null): Health {
  if (!s) return { level: "warn", text: "Verificando…" };
  if (!s.tailscale_installed) return { level: "bad", text: "Tailscale não instalado" };
  if (!s.tailscale_ok) return { level: "bad", text: "Tailscale desligado neste PC" };
  if (!s.host_configured) return { level: "setup", text: "Pronto para usar" };
  if (s.host_is_self) return { level: "setup", text: "O IP salvo é o deste PC" };
  if (!s.self_online && !s.host_online) return { level: "bad", text: "Este PC está sem internet" };
  if (!s.host_online) return { level: "bad", text: "Outro computador offline" };
  if (!s.port_open) return { level: "warn", text: "Outro computador ligado, mas sem receber pedidos" };
  if (!s.rustdesk_found) return { level: "warn", text: "Motor RustDesk não encontrado neste PC" };
  return { level: "ok", text: "Tudo funcionando" };
}

const dotClass = (l: Health["level"]) => (l === "ok" ? "dot" : l === "bad" ? "dot bad" : l === "setup" ? "dot off" : "dot warn");
const canConnect = (s: Status | null) => !!s && s.host_configured && !s.host_is_self && s.host_online && s.port_open && s.rustdesk_found;

// ------------------------------------------------------------------ chrome

function renderChrome() {
  const h = health(ui.status);
  $("tb-icon").innerHTML = icon("logo", 16, "#c7cad1", 1.7);
  $("lock-icon").innerHTML = icon("lock", 13, "#8a8c91", 2);
  $("footer-status").innerHTML = `<span class="${dotClass(h.level)} sm"></span>${esc(h.text)}`;
  const s = ui.status;
  $("tb-subtitle").textContent = s?.session_active
    ? `Em sessão com ${ui.config?.host_name || "o outro computador"}`
    : "Sua conexão, mais perto.";

  const crumbs: Record<Route, string> = {
    principal: "Visão geral", historico: "Histórico de conexões", seguranca: "Segurança", ajustes: "Ajustes",
  };
  $("crumb").textContent = crumbs[ui.route];

  const item = (r: Route, ic: Parameters<typeof icon>[0], label: string, extra = "") =>
    `<a class="nav-item${ui.route === r ? " active" : ""}" data-route="${r}" ${ui.route === r ? 'aria-current="page"' : ""}>
       ${icon(ic, 17)}<span class="grow">${label}</span>${extra}</a>`;

  setHtml($("sidebar"), `
    <div class="brand">
      <span class="brand-mark">${icon("logo", 20, "#e9ebef", 1.7)}</span>
      <span class="brand-name"><b>Gabriel</b><span>Connect</span></span>
    </div>
    <p class="side-label">ESPAÇO PESSOAL</p>
    ${item("principal", "grid", "Visão geral", '<span class="badge">1</span>')}
    ${item("historico", "history", "Histórico de conexões")}
    ${item("seguranca", "shield", "Segurança")}
    ${item("ajustes", "sliders", "Ajustes")}
    <div class="spacer"></div>
    <div class="promo">
      <span class="promo-icon">${icon("lock", 15, "#c7cad1", 1.8)}</span>
      <b>Privado por natureza</b>
      <span>Só você e os seus dispositivos. Uma conexão em que dá para confiar.</span>
      <a data-route="seguranca">Sua segurança ↗</a>
    </div>
    <a class="help" data-route="ajustes" data-tab="sobre">${icon("help", 16, "#8a8c91")}Ajuda e sobre</a>
    <div class="account">
      <span class="avatar">VG</span>
      <span class="account-name"><b>Victor Gabriel</b><span>Conta pessoal</span></span>
    </div>`);
}

const statusCell = (r: Session) =>
  r.status === "Concluída" ? `<td class="ok">✓ ${esc(r.status)}</td>` : `<td class="bad">${esc(r.status)}</td>`;

// --------------------------------------------------------------- overview

function renderPrincipal(): string {
  const c = ui.config!, s = ui.status, h = health(s);
  const last = ui.history[0];
  const online = !!s?.host_online && !s.host_is_self;
  const stateChip = !s
    ? `<span class="state unk"><span class="dot sm off"></span>Verificando…</span>`
    : !s.host_configured || s.host_is_self
    ? `<span class="state unk"><span class="dot sm off"></span>Não configurado</span>`
    : online
      ? `<span class="state on"><span class="dot sm"></span>Online</span>`
      : `<span class="state off"><span class="dot sm bad"></span>Offline</span>`;

  const setupHint = s?.host_is_self
    ? `<div class="setup-hint">O endereço salvo é o <b>deste</b> computador. Digite acima o número do outro.</div>`
    : s?.host_configured && s.host_online && !s.port_open
      ? `<div class="setup-hint">Ele está ligado, mas não recebe pedidos. Abra o Gabriel Connect nesse computador.</div>` : "";

  const latency = online ? s?.latency_ms ?? null : null;
  const bars = latency == null ? 0 : latency < 40 ? 5 : latency < 80 ? 4 : latency < 150 ? 3 : latency < 300 ? 2 : 1;
  const route = s?.route || (online ? "direta" : "—");

  const sec = securityState();
  const accept = !c.accept_requests ? '<span class="dot sm off"></span>Desligado: ninguém pode pedir acesso'
    : !s ? '<span class="dot sm off"></span>Verificando…'
    : !s.tailscale_ok ? '<span class="dot sm bad"></span>Ligue o Tailscale para receber pedidos'
    : s.accepting ? '<span class="dot sm"></span>Pronto. Você decide quem entra: cada pedido aparece aqui'
    : '<span class="dot sm warn"></span>Preparando…';
  const recent = ui.history.slice(0, 3).map((r) => `
    <tr><td>${dayLabel(r.start)}, ${hhmm(r.start)}</td>
        <td>${r.end ? duration(r.end - r.start) : "—"}</td>
        ${statusCell(r)}</tr>`).join("");

  return `
    <div class="page-head">
      <div><h1>Um pouco mais perto de casa.</h1>
        <p>Seus dispositivos, conectados com segurança. De onde você estiver.</p></div>
      <span class="pill"><span class="${dotClass(h.level)}"></span>${h.level === "ok" ? "Tudo pronto" : esc(h.text)}</span>
    </div>

    <div class="numbers">
      <section class="num-card">
        <div class="num-head"><h3>Este computador</h3>
          <button type="button" role="switch" class="switch" id="sw-accept" aria-checked="${c.accept_requests}" aria-label="Receber pedidos de acesso"></button></div>
        <div class="num-row"><span class="num" id="self-code">${esc(s?.self_code ?? "— — —")}</span>
          <button type="button" class="btn" id="btn-copy" ${s?.self_code ? "" : "disabled"}>Copiar</button></div>
        <span class="num-note">${accept}</span>
      </section>
      <form class="num-card" id="num-form">
        <div class="num-head"><h3>Acessar outro computador</h3></div>
        <div class="num-row"><input id="num-input" class="num" inputmode="numeric" autocomplete="off" spellcheck="false" maxlength="15"
            placeholder="000 000 000" aria-label="Número do outro computador" value="${esc(ui.target)}">
          <button type="submit" class="btn-primary">Conectar</button></div>
        <span class="num-note${ui.targetError ? " err" : ""}" id="num-error" role="alert">${esc(ui.targetError || "Digite o número que aparece na tela dele. A pessoa de lá precisa aceitar.")}</span>
      </form>
    </div>

    ${c.host_ip ? `<section class="device">
      <div class="device-glow" aria-hidden="true"></div>
      <div class="device-body">
        <div class="device-info">
          <div class="state-row">${stateChip}<span class="where">${esc(c.host_location)}</span></div>
          <h2 class="device-name">${deviceTitle(c.host_name)}</h2>
          <p class="device-tag">O último computador que você acessou. A uma conexão de distância.</p>
          <div class="device-meta">
            ${c.host_os ? `<span>${windowsLogo}${esc(c.host_os)}</span>` : ""}${c.host_os && c.host_kind ? '<span class="meta-sep"></span>' : ""}${c.host_kind ? `<span>${esc(c.host_kind)}</span>` : ""}
          </div>
          ${setupHint}
          <div class="device-actions">
            <button type="button" class="btn-primary" id="btn-connect" ${canConnect(s) ? "" : "disabled"}>
              ${icon("bolt", 17, "#0b1530", 2)}Conectar<span class="arrow">${icon("arrow", 14, "#0b1530", 2.2)}</span>
            </button>
            <button type="button" class="btn btn-lg" id="btn-refresh" ${ui.checking ? "disabled" : ""}>${icon("refresh", 15, "#c7cad1", 1.8)}${ui.checking ? "Verificando…" : "Verificar"}</button>
            <span class="e2e">${icon("lock", 12, "#8a8c91", 2)}Criptografado de ponta a ponta</span>
          </div>
        </div>
        ${monitorArt}
      </div>
      <div class="device-foot">
        <span><span class="label-caps">NÚMERO</span><span class="mono">${esc(s?.host_code ?? c.host_ip)}</span></span>
        <span><span class="label-caps">ÚLTIMA CONEXÃO</span><span class="val">${last ? `${dayLabel(last.start)} às ${hhmm(last.start)}${last.end ? ` · ${duration(last.end - last.start, true)}` : ""}` : "Nenhuma ainda"}</span></span>
        <span>${icon("shield", 13, "#8a8c91", 2)}${s?.host_in_tailnet ? "Dispositivo confiável" : "Fora da rede privada"}</span>
      </div>
    </section>` : ""}

    <div class="bottom-row">
      <section class="card">
        <div class="card-head"><h3>Conexões recentes</h3><a data-route="historico">Ver histórico ›</a></div>
        ${recent
          ? `<table class="t"><thead><tr><th style="width:40%">QUANDO</th><th style="width:30%">DURAÇÃO</th><th style="width:30%">SITUAÇÃO</th></tr></thead><tbody>${recent}</tbody></table>`
          : `<div class="empty">Nenhuma conexão ainda. A primeira aparece aqui assim que você conectar.</div>`}
      </section>
      <div class="stack">
        <section class="mini">
          <div class="mini-top">
            <span class="mini-title"><b>Rede</b>
              <span><span class="${online ? "dot sm" : s?.host_configured ? "dot sm bad" : "dot sm off"}"></span>${online ? `Na rede · ${esc(route.toLowerCase())}` : s?.host_configured ? "Sem resposta" : "Sem dados ainda"}</span></span>
            <span class="big-num"><b>${latency ?? "—"}</b><span>ms</span></span>
          </div>
          <div class="bars" aria-hidden="true">${[6, 9, 12, 15, 18].map((hgt, i) => `<span class="${i < bars ? "on" : ""}" style="height:${hgt}px"></span>`).join("")}</div>
        </section>
        <section class="mini">
          <div class="mini-top">
            <span class="mini-title"><b>Segurança</b>
              <span><span class="${sec === "ok" ? "dot sm" : sec === "bad" ? "dot sm warn" : "dot sm off"}"></span>${sec === "ok" ? "Tudo certo neste PC" : sec === "bad" ? "Precisa de atenção" : "Sem dados ainda"}</span></span>
            <a data-route="seguranca" aria-label="Abrir segurança">↗</a>
          </div>
          <span class="mini-note">Túnel WireGuard · criptografado</span>
        </section>
      </div>
    </div>`;
}

// ---------------------------------------------------------------- history

function filteredHistory(): Session[] {
  const t = Date.now() / 1000;
  const limit = ui.histFilter === "week" ? 7 * 86400 : ui.histFilter === "month" ? 30 * 86400 : Infinity;
  const q = ui.histQuery.trim().toLowerCase();
  return ui.history.filter((r) => {
    if (t - r.start > limit) return false;
    if (!q) return true;
    const text = `${dayLabel(r.start, true)} ${hhmm(r.start)} ${r.route} ${r.status}`.toLowerCase();
    return text.includes(q);
  });
}

function renderHistorico(): string {
  const rows = filteredHistory();
  const total = rows.reduce((a, r) => a + (r.end ? r.end - r.start : 0), 0);
  const done = rows.filter((r) => r.status === "Concluída").length;
  const direct = rows.filter((r) => r.route === "Direta").length;
  const mostRoute = rows.length === 0 ? "—" : direct >= rows.length - direct ? "Direta" : "Retransmitida";
  const period = ui.histFilter === "week" ? "nos últimos 7 dias" : ui.histFilter === "month" ? "nos últimos 30 dias" : "no total";
  const last = ui.history[0];
  const seg = (f: HistFilter, label: string) =>
    `<button type="button" data-filter="${f}" aria-pressed="${ui.histFilter === f}">${label}</button>`;

  const body = rows.map((r) => `
    <tr>
      <td><span class="when"><span class="when-icon">${icon("monitor", 16, "#c7cad1")}</span>
        <span class="when-text"><b>${dayLabel(r.start, true)}</b><span>${hhmm(r.start)} até ${r.end ? hhmm(r.end) : "agora"}</span></span></span></td>
      <td>${r.end ? duration(r.end - r.start) : "—"}</td>
      <td>Este PC — João Pessoa</td>
      <td>${esc(r.route)}</td>
      ${statusCell(r)}
    </tr>`).join("");

  return `
    <div class="page-head">
      <div><h1>Histórico de conexões</h1><p>Cada vez que você acessou outro computador.</p></div>
      <div style="display:flex;gap:10px;align-items:center">
        <div class="seg">${seg("all", "Tudo")}${seg("week", "7 dias")}${seg("month", "30 dias")}</div>
        <label class="search">${icon("search", 14, "#8a8c91")}<input id="hist-q" type="search" placeholder="Buscar no histórico" value="${esc(ui.histQuery)}" aria-label="Buscar no histórico"></label>
      </div>
    </div>
    <div class="stats">
      <div class="stat"><span>Conexões</span><b>${rows.length}</b><span>${period}</span></div>
      <div class="stat"><span>Tempo conectado</span><b>${duration(total, true)}</b><span>somando todas as sessões</span></div>
      <div class="stat"><span>Concluídas</span><b>${rows.length ? `${Math.round((done / rows.length) * 100)}%` : "—"}</b><span>${!rows.length ? "sem sessões ainda" : done === rows.length ? "nenhuma caiu no meio" : `${rows.length - done} ${rows.length - done === 1 ? "caiu" : "caíram"} no meio`}</span></div>
      <div class="stat"><span>Rota mais usada</span><b>${mostRoute}</b><span>${!rows.length ? "sem sessões ainda" : mostRoute === "Direta" ? "sem passar por servidor" : "pelo relay do Tailscale"}</span></div>
    </div>
    <section class="card">
      ${body
        ? `<table class="t"><thead><tr><th style="width:28%">QUANDO</th><th style="width:16%">DURAÇÃO</th><th style="width:24%">DE ONDE</th><th style="width:14%">ROTA</th><th style="width:18%">SITUAÇÃO</th></tr></thead><tbody>${body}</tbody></table>`
        : `<div class="empty">${ui.history.length ? "Nada encontrado com esse filtro." : "Nenhuma conexão registrada ainda."}</div>`}
    </section>
    ${last ? `
    <section class="detail">
      <b>Última sessão</b>
      <div class="kv"><span>INÍCIO</span><b>${dayLabel(last.start)} ${hhmm(last.start)}</b></div>
      <div class="kv"><span>FIM</span><b>${last.end ? hhmm(last.end) : "—"}</b></div>
      <div class="kv"><span>TÚNEL</span><b>WireGuard</b></div>
      <div class="kv"><span>ROTA</span><b>${esc(last.route)}</b></div>
      <div class="kv"><span>SITUAÇÃO</span><b>${esc(last.status)}</b></div>
      <span class="note">O histórico fica só neste PC.</span>
    </section>` : ""}`;
}

// --------------------------------------------------------------- security

type Check = { icon: Parameters<typeof icon>[0]; title: string; desc: string; state: "ok" | "bad" | "info"; label: string };

function securityChecks(): { host: Check[]; local: Check[] } {
  const s = ui.status;
  const v = (ok: boolean | null | undefined): Pick<Check, "state" | "label"> =>
    ok == null ? { state: "info", label: "Sem dados" } : ok ? { state: "ok", label: "Ativo" } : { state: "bad", label: "Falhou" };
  const keyOk = s?.self_key_expiry_off == null ? null : s.self_key_expiry_off && s.host_key_expiry_off !== false;
  const keyExpiry: Pick<Check, "state" | "label"> = keyOk === false ? { state: "bad", label: "Vai vencer" } : v(keyOk);
  const setup: Pick<Check, "state" | "label"> = { state: "info", label: "No outro computador" };
  const manual: Pick<Check, "state" | "label"> = { state: "info", label: "Conferir no painel" };
  return {
    host: [
      { icon: "eye", title: "Invisível na internet", desc: "Sem servidor público de ID: ninguém de fora acha seus computadores", ...setup },
      { icon: "lock", title: "Só a sua rede privada", desc: "Quem não está na sua conta do Tailscale nem consegue pedir", ...setup },
      { icon: "key", title: "Só entra se a pessoa aceitar", desc: "Cada acesso aparece na tela e espera o clique", ...setup },
      { icon: "user", title: "Aviso de sessão visível", desc: "Quem está lá vê a sessão e pode encerrar", ...setup },
    ],
    local: [
      { icon: "mesh", title: "Túnel WireGuard", desc: "Conexão criptografada pela rede privada", ...v(s?.host_configured ? s.tailscale_ok && s.host_in_tailnet : null) },
      { icon: "shield", title: "Só pelo IP do túnel", desc: "O app recusa conectar fora de 100.64.0.0/10", ...v(s?.host_configured ? s.host_ip_is_tailnet : null) },
      { icon: "key", title: "Chave sem validade", desc: "Em login.tailscale.com › Machines, “Disable key expiry” nos dois PCs. Senão o acesso para em 180 dias", ...keyExpiry },
      { icon: "plus", title: "Aprovação de aparelhos e 2FA da conta", desc: "Ative no painel do Tailscale (login.tailscale.com)", ...manual },
    ],
  };
}

function securityState(): "ok" | "bad" | "unknown" {
  const { local } = securityChecks();
  if (local.some((c) => c.state === "bad")) return "bad";
  return local.some((c) => c.state === "ok") ? "ok" : "unknown";
}

function renderSeguranca(): string {
  const { host, local } = securityChecks();
  const verified = local.filter((c) => c.state === "ok").length;
  const verifiable = local.filter((c) => c.state !== "info").length;
  const state = securityState(), ok = state === "ok";
  const row = (c: Check) => `
    <div class="row">
      <span class="row-icon">${icon(c.icon, 16, "#c7cad1")}</span>
      <span class="row-text"><b>${c.title}</b><span>${c.desc}</span></span>
      <span class="check ${c.state}">${c.state === "ok" ? icon("check", 15, "#5aca94", 2.4) : c.state === "bad" ? icon("x", 15, "#f07a6e", 2.4) : ""}${c.label}</span>
    </div>`;
  return `
    <div class="page-head">
      <div><h1>Segurança</h1><p>Tudo o que protege a conexão entre os computadores.</p></div>
      <button type="button" class="btn" id="btn-check" ${ui.checking ? "disabled" : ""}>${icon("refresh", 15, "#c7cad1", 1.8)}${ui.checking ? "Verificando…" : "Verificar agora"}</button>
    </div>
    <section class="hero${ok ? "" : " warn"}">
      <div class="hero-glow" aria-hidden="true"></div>
      <span class="hero-badge">${ok ? icon("shield", 38, "#5aca94", 1.5) : icon("warn", 38, "#e8b65a", 1.5)}</span>
      <div class="hero-text">
        <b>${ok ? "Tudo certo neste PC" : state === "bad" ? "Precisa de atenção" : "Ainda sem dados"}</b>
        <span>${ok ? "Tudo o que dá para verificar daqui está ativo. O outro computador só abre se a pessoa de lá aceitar." : state === "bad" ? "Um ou mais itens verificados aqui precisam de ajuste. Veja abaixo." : "Conecte a outro computador pela primeira vez e verifique de novo."}</span>
      </div>
      <div class="hero-score"><b>${verified}<small> de ${verifiable || local.length}</small></b><span>verificadas agora neste PC</span></div>
    </section>
    <div class="grid-2">
      <section class="card"><div class="card-head"><h3>No computador acessado</h3></div>${host.map(row).join("")}</section>
      <section class="card"><div class="card-head"><h3>Na sua rede e neste PC</h3></div>${local.map(row).join("")}</section>
    </div>`;
}

// --------------------------------------------------------------- settings

function engineCheck(): string {
  const found = ui.status?.rustdesk_found;
  const [cls, label] = found == null ? ["info", "Verificando…"] : found ? ["ok", "Encontrado"] : ["bad", "Não encontrado"];
  return `<span class="check ${cls}" id="live-engine">${label}</span>`;
}

function renderAjustes(): string {
  const c = ui.config!;
  const tab = (t: SettingsTab, label: string) =>
    `<a data-tab="${t}" class="${ui.settingsTab === t ? "active" : ""}">${label}</a>`;
  const sw = (id: string, on: boolean, label: string) =>
    `<button type="button" role="switch" class="switch" id="${id}" aria-checked="${on}" aria-label="${label}"></button>`;
  const row = (title: string, desc: string, control: string) =>
    `<div class="row"><span class="row-text"><b>${title}</b><span>${desc}</span></span>${control}</div>`;

  let body = "";
  if (ui.settingsTab === "geral") {
    body = `
      <section class="card"><div class="card-head"><h3>Neste PC</h3></div>
        ${row("Iniciar com o Windows", "Fica pronto na bandeja do sistema", sw("sw-autostart", ui.autostart, "Iniciar com o Windows"))}
        ${row("Avisar quando o outro computador ficar offline", "Uma notificação discreta do Windows", sw("sw-notify", c.notify_offline, "Avisar quando o outro computador ficar offline"))}
      </section>
      <section class="card"><div class="card-head"><h3>Ao conectar</h3></div>
        ${row("Aviso de sessão", "Quem está lá sempre sabe quando você entra", `<span class="check info">${icon("lock", 13, "#8a8c91", 2)}Sempre ativo</span>`)}
        ${row("Tela cheia, qualidade e Ctrl+Alt+Del", "Ficam na barra da janela da sessão, no topo da tela", `<span class="check info">Na sessão</span>`)}
      </section>`;
  } else if (ui.settingsTab === "conexao") {
    const f = (id: keyof Config, label: string, hint: string, mono = false, ph = "") =>
      `<div class="field"><label for="f-${id}">${label}</label>
        <input id="f-${id}" class="${mono ? "mono" : ""}" value="${esc(String(c[id] ?? ""))}" placeholder="${esc(ph)}" spellcheck="false" autocomplete="off">
        <small>${hint}</small></div>`;
    body = `
      <form id="conn-form" class="card"><div class="card-head"><h3>Outro computador</h3></div>
        ${f("host_ip", "IP no Tailscale", "Veja em login.tailscale.com › Machines. Começa com 100.", true, "100.x.y.z")}
        ${f("host_name", "Nome", "Como aparece na tela inicial. Use “—” para quebrar em duas linhas.")}
        ${f("host_location", "Local", "Cidade e estado (opcional).")}
        ${f("host_os", "Sistema", "Ex.: Windows 11 Pro.")}
        ${f("host_kind", "Tipo", "Ex.: Computador de mesa.")}
        ${f("rustdesk_path", "Caminho do motor RustDesk (opcional)", "Deixe vazio para procurar sozinho.", true, "C:\\...\\rustdesk.exe")}
        <div class="field"><div class="form-actions">
          <button type="submit" class="btn">Salvar</button><span id="form-error" class="form-error"></span>
        </div></div>
      </form>
      <section class="card"><div class="card-head"><h3>Este PC</h3></div>
        ${row("IP deste PC no Tailscale", "É o endereço por trás do número deste computador", `<span class="mono" id="live-self-ip">${esc(ui.status?.self_ip ?? "—")}</span>`)}
        ${row("Motor RustDesk", "Abre a janela da sessão remota", engineCheck())}
      </section>`;
  } else {
    body = `
      <section class="card"><div class="card-head"><h3>Sobre o Gabriel Connect</h3></div>
        <div class="about">
          <b>Gabriel Connect v${__APP_VERSION__}</b> — acesso privado entre os seus computadores.<br>
          Rede: túnel WireGuard via <b>Tailscale</b>, só entre os dois computadores.<br>
          Motor de tela remota: <b>RustDesk</b> (AGPL-3.0), por IP direto no túnel.<br>
          O histórico e os ajustes ficam só neste PC.<br><br>
          <b>Se não conectar:</b> veja se o Tailscale está ligado nos dois PCs, se o Gabriel Connect está aberto no outro,
          e use “Verificar agora” em Segurança.
        </div>
      </section>
      <section class="card"><div class="card-head"><h3>Dados</h3></div>
        ${row("Apagar histórico", "Remove o registro de conexões deste PC", `<button type="button" class="btn" id="btn-clear">Apagar</button>`)}
      </section>`;
  }
  return `
    <div class="page-head"><div><h1>Ajustes</h1><p>Como o Gabriel Connect se conecta e te avisa.</p></div></div>
    <div class="settings">
      <nav class="subnav" aria-label="Seções">${tab("geral", "Geral")}${tab("conexao", "Conexão")}${tab("sobre", "Sobre")}</nav>
      <div class="settings-body">${body}</div>
    </div>`;
}

// ---------------------------------------------------------------- render

const shown = new WeakMap<HTMLElement, string>();
/** Replace the HTML only when it changed, and keep keyboard focus where it was. */
function setHtml(el: HTMLElement, html: string) {
  if (shown.get(el) === html) return;
  shown.set(el, html);
  const all = () => [...el.querySelectorAll<HTMLElement>("a, button, input")];
  const at = all().indexOf(document.activeElement as HTMLElement);
  el.innerHTML = html;
  el.querySelectorAll<HTMLElement>("a[data-route], a[data-tab]").forEach((a) => { a.tabIndex = 0; a.setAttribute("role", "link"); });
  if (at >= 0) all()[at]?.focus({ preventScroll: true });
}

function render() {
  if (!ui.config) return;
  renderChrome();
  const views: Record<Route, () => string> = {
    principal: renderPrincipal, historico: renderHistorico, seguranca: renderSeguranca, ajustes: renderAjustes,
  };
  setHtml($("content"), views[ui.route]());
  renderSession();
  renderOverlay();
}

let pointerDown = false, renderPending = false;

/** Refresh after a status tick without wiping half-typed form fields. */
function renderLive() {
  // Swapping the button between press and release would lose the click.
  if (pointerDown) { renderPending = true; return; }
  if (ui.route === "ajustes" && ui.settingsTab === "conexao") {
    const ip = document.getElementById("live-self-ip"), engine = document.getElementById("live-engine");
    if (ip) ip.textContent = ui.status?.self_ip ?? "—";
    if (engine) engine.outerHTML = engineCheck();
    renderChrome();
    renderSession();
    renderOverlay();
  } else if (["hist-q", "num-input"].includes(document.activeElement?.id ?? "")) {
    renderChrome();
    renderSession();
    renderOverlay();
  } else {
    render();
  }
}

function go(route: Route, tab?: SettingsTab) {
  if (route !== ui.route || (tab && tab !== ui.settingsTab)) shown.delete($("content")); // drop half-typed fields
  ui.route = route;
  if (tab) ui.settingsTab = tab;
  render();
  $("content").scrollTop = 0;
}

// ------------------------------------------------------- connect + session

function renderOverlay() {
  const c = ui.connecting, host = $("overlay");
  if (!c) { setHtml(host, ""); return; }
  const name = ui.config!.host_name;
  const mark = (i: number) =>
    c.error && i === c.step ? `<span class="step-mark fail">${icon("x", 14, "#f07a6e", 2.6)}</span>`
    : i < c.step ? `<span class="step-mark done">${icon("check", 14, "#5aca94", 2.6)}</span>`
    : i === c.step ? `<span class="step-mark run"></span>`
    : `<span class="step-mark"></span>`;
  const steps = [
    ["Túnel seguro aberto", "Conexão criptografada com o outro computador"],
    ["Esperando a pessoa aceitar", "O pedido apareceu na tela do outro computador"],
    ["Abrindo a tela", "Mouse e teclado liberados"],
  ];
  const pct = c.error ? 100 : [22, 62, 90][c.step];
  setHtml(host, `
    <div class="overlay">
      <div class="dialog" role="dialog" aria-modal="true" aria-label="Conectando">
        <div class="dialog-head">
          <span class="dialog-icon${c.error ? " err" : ""}">${c.error ? icon("warn", 24, "#f07a6e", 1.8) : icon("bolt", 24, "#8fb1f8", 1.8)}</span>
          <div class="dialog-title"><b>${c.error ? "Não deu para conectar" : "Pedindo acesso"}</b>
            <span>${esc(name)} · ${c.error ? "veja o motivo abaixo" : "aguardando a resposta"}</span></div>
        </div>
        <div class="progress${c.error ? " err" : ""}"><div style="width:${pct}%"></div></div>
        <div class="steps">${steps.map(([t, d], i) => `
          <div class="step">${mark(i)}<span class="step-text"><b>${t}</b><span>${d}</span></span></div>`).join("")}</div>
        ${c.error ? `<div class="dialog-error">${esc(c.error)}</div>` : ""}
        <div class="dialog-foot">
          <button type="button" class="btn" id="btn-cancel">${c.error ? "Fechar" : "Cancelar"}</button>
          ${c.error ? `<button type="button" class="btn" id="btn-retry">Tentar de novo</button>` : ""}
        </div>
      </div>
    </div>`);
}

async function connectToNumber() {
  const input = $("num-input") as HTMLInputElement;
  ui.target = input.value.trim();
  try {
    ui.config = await call<Config>("set_target", { code: ui.target });
    ui.target = ui.targetError = "";
    render();
    startConnect();
  } catch (e) {
    ui.targetError = errText(e);
    render();
    $("num-input").focus();
  }
}

async function startConnect() {
  if (ui.connecting && !ui.connecting.error) return;
  const mine: Connecting = { step: 0, startedAt: Date.now() };
  ui.connecting = mine;
  renderOverlay();
  try {
    const st = await call<Status>("refresh_status");
    ui.status = st;
    if (ui.connecting !== mine) return; // cancelled meanwhile
    if (!st.tailscale_ok) throw "O Tailscale está desligado neste PC. Abra o Tailscale e entre na sua conta.";
    if (!st.host_online) throw "O outro computador não respondeu. Ele pode estar desligado ou sem internet.";
    if (!st.port_open) throw "O outro computador está ligado, mas não recebe pedidos. Abra o Gabriel Connect nele.";
    mine.step = 1;
    renderOverlay();
    await call("connect");
  } catch (e) {
    if (ui.connecting === mine) { mine.error = errText(e); renderOverlay(); }
  }
}

/** Called on every status tick while the dialog is open. */
function advanceConnect(s: Status) {
  const c = ui.connecting;
  if (!c || c.error) return;
  if (s.session_active) {
    if (c.step === 2) return;
    c.step = 2;
    renderOverlay();
    setTimeout(() => { if (ui.connecting === c) { ui.connecting = null; render(); } }, 600);
  } else if (c.step === 1 && Date.now() - c.startedAt > CONNECT_TIMEOUT_MS) {
    c.error = "Ninguém aceitou em 2 minutos. Peça para a pessoa clicar em Aceitar e tente de novo.";
    renderOverlay();
  }
}

let sessionTimer = 0, sessionStart = 0;
function renderSession() {
  const host = $("session"), s = ui.status;
  $("body").inert = !!s?.session_active || !!ui.connecting; // the covered screen takes no Tab or Enter
  if (!s?.session_active || ui.connecting) {
    setHtml(host, "");
    clearInterval(sessionTimer); sessionTimer = 0;
    return;
  }
  sessionStart = s.session_start ?? Math.floor(Date.now() / 1000);
  const elapsed = () => Math.floor(Date.now() / 1000) - sessionStart;
  setHtml(host, `
    <div class="session">
      ${wallpaper}
      <div class="session-bar" role="toolbar" aria-label="Controles da sessão">
        <span class="dot" style="width:8px;height:8px;flex-basis:8px"></span>
        <span class="name">${esc(ui.config!.host_name)}</span>
        <span class="info"><span class="mono" id="session-clock"></span>·<span>${s.latency_ms ?? "—"} ms</span>·<span>${esc((s.route || "direta").toLowerCase())}</span></span>
        <span class="vsep"></span>
        <button type="button" class="btn btn-danger" id="btn-end" ${ui.ending ? "disabled" : ""}>${icon("power", 15, "#f07a6e", 2)}${ui.ending ? "Encerrando…" : "Encerrar"}</button>
      </div>
      <div class="session-card">
        <b>Sessão aberta</b>
        <p>A tela do outro computador está na janela que abriu. Use-a como se estivesse lá: mouse, teclado e tudo mais.</p>
        <div class="tips">
          <span>• Ctrl+Alt+Del, tela cheia, arquivos e troca de monitor ficam na barra do topo daquela janela.</span>
          <span>• Para sair, feche aquela janela ou clique em “Encerrar” aqui.</span>
        </div>
      </div>
      <div class="session-note">${icon("eye", 15, "#c7cad1")}A pessoa do outro lado vê que há uma sessão</div>
    </div>`);
  $("session-clock").textContent = clock(elapsed());
  if (!sessionTimer) {
    sessionTimer = window.setInterval(() => {
      const el = document.getElementById("session-clock");
      if (el) el.textContent = clock(elapsed());
    }, 1000);
  }
}

// ----------------------------------------------------------------- events

async function onClick(e: MouseEvent) {
  const target = e.target as HTMLElement;
  const link = target.closest<HTMLElement>("[data-route]");
  if (link) { e.preventDefault(); go(link.dataset.route as Route, link.dataset.tab as SettingsTab | undefined); return; }
  const tab = target.closest<HTMLElement>("[data-tab]");
  if (tab) { e.preventDefault(); ui.settingsTab = tab.dataset.tab as SettingsTab; render(); return; }
  const filter = target.closest<HTMLElement>("[data-filter]");
  if (filter) { ui.histFilter = filter.dataset.filter as HistFilter; render(); return; }

  const btn = target.closest<HTMLElement>("button");
  switch (btn?.id) {
    case "btn-connect": return startConnect();
    case "btn-retry": ui.connecting = null; return startConnect();
    case "btn-cancel":
      if (ui.connecting) {
        const step = ui.connecting.step;
        ui.connecting = null; render();
        // Also after a timeout: the RustDesk window may still be waiting for the password.
        if (step > 0) await call("end_session").catch((err) => toast(errText(err), true));
      }
      return;
    case "btn-end":
      ui.ending = true; renderSession();
      try { await call("end_session"); ui.status = await call<Status>("refresh_status"); }
      catch (err) { toast(errText(err), true); }
      ui.ending = false; renderLive();
      return;
    case "btn-refresh":
    case "btn-check":
      if (ui.checking) return;
      ui.checking = true; render();
      try { ui.status = await call<Status>("refresh_status"); toast("Verificação concluída."); }
      catch (err) { toast(errText(err), true); }
      ui.checking = false; renderLive();
      return;
    case "btn-clear":
      if (!confirm("Apagar todo o histórico de conexões deste PC? Não dá para desfazer.")) return;
      try { await call("clear_history"); ui.history = []; toast("Histórico apagado."); }
      catch (err) { toast(errText(err), true); }
      render();
      return;
    case "btn-copy":
      try { await navigator.clipboard.writeText(ui.status?.self_code ?? ""); toast("Número copiado."); }
      catch { toast("Não consegui copiar. Anote o número da tela.", true); }
      return;
    case "sw-accept": {
      const on = !ui.config!.accept_requests;
      try { await call("set_accepting", { on }); ui.config = { ...ui.config!, accept_requests: on }; }
      catch (err) { toast(errText(err), true); }
      return render();
    }
    case "sw-autostart":
      try {
        if (ui.autostart) await autostartOff(); else await autostartOn();
        ui.autostart = await autostartIsOn();
      } catch (err) { toast(errText(err), true); }
      return render();
    case "sw-notify": {
      const next = !ui.config!.notify_offline;
      if (next && inTauri && !(await isPermissionGranted())) await requestPermission();
      const config = { ...ui.config!, notify_offline: next };
      try { await call("save_config", { config }); ui.config = config; } catch (err) { toast(errText(err), true); }
      return render();
    }
  }
}

async function onSubmit(e: SubmitEvent) {
  if ((e.target as HTMLElement).id === "num-form") { e.preventDefault(); return connectToNumber(); }
  if ((e.target as HTMLElement).id !== "conn-form") return;
  e.preventDefault();
  const val = (k: keyof Config) => ($(`f-${k}`) as HTMLInputElement).value.trim();
  const config: Config = {
    ...ui.config!,
    host_ip: val("host_ip"), host_name: val("host_name"),
    host_location: val("host_location"), host_os: val("host_os"), host_kind: val("host_kind"),
    rustdesk_path: val("rustdesk_path").replace(/^"+|"+$/g, ""),
  };
  if (config.host_ip && !isTailnetIp(config.host_ip)) {
    $("form-error").textContent = "Use o IP do Tailscale do outro computador (100.64.x.x a 100.127.x.x).";
    return;
  }
  try {
    await call("save_config", { config });
    ui.config = config;
    $("form-error").textContent = "";
    toast("Ajustes salvos. Verificando…");
    ui.status = await call<Status>("refresh_status");
    renderLive();
  } catch (err) {
    const out = document.getElementById("form-error");
    if (out) out.textContent = errText(err); else toast(errText(err), true);
  }
}

function onInput(e: Event) {
  const t = e.target as HTMLInputElement;
  if (t.id === "num-input") {
    // 123456789 → 123 456 789; an address with dots stays as typed.
    if (/^[\d ]*$/.test(t.value) && t.selectionStart === t.value.length) {
      t.value = t.value.replace(/\D/g, "").slice(0, 9).replace(/(\d{3})(?=\d)/g, "$1 ");
    }
    ui.target = t.value;
    return;
  }
  if (t.id !== "hist-q") return;
  ui.histQuery = t.value;
  const pos = t.selectionStart;
  render();
  const again = $("hist-q") as HTMLInputElement;
  again.focus();
  again.setSelectionRange(pos, pos);
}

function wireWindowButtons() {
  if (!inTauri) return;
  const w = getCurrentWindow();
  $("win-min").onclick = () => w.minimize();
  $("win-max").onclick = () => w.toggleMaximize();
  // Closing hides to the tray, so offline alerts keep working.
  $("win-close").onclick = () => w.hide();
}

// ------------------------------------------------------------------- boot

async function boot() {
  wireWindowButtons();
  document.addEventListener("click", onClick);
  document.addEventListener("submit", onSubmit);
  document.addEventListener("keydown", (e) => {
    const el = e.target as HTMLElement;
    if (e.key === "Enter" && el.matches("a[data-route], a[data-tab]")) el.click();
  });
  document.addEventListener("pointerdown", (e) => {
    // Windows takes over a title bar drag and its pointerup never arrives.
    pointerDown = !(e.target as HTMLElement).closest(".titlebar");
  }, true);
  for (const end of ["pointerup", "pointercancel", "blur"]) {
    window.addEventListener(end, (e) => {
      if (end === "blur" && e.target !== window) return; // only the window losing focus
      pointerDown = false;
      // After the click event, which comes right behind pointerup.
      if (renderPending) setTimeout(() => { renderPending = false; renderLive(); });
    }, true);
  }
  document.addEventListener("input", onInput);
  document.addEventListener("contextmenu", (e) => { if (!(e.target as HTMLElement).closest("input")) e.preventDefault(); });

  ui.config = await call<Config>("get_config");
  ui.history = await call<Session[]>("get_history");
  ui.status = await call<Status>("get_status");
  if (!ui.status.checked_at) ui.status = null;
  if (inTauri) {
    // Like AnyDesk installed: on by default, so this PC can be reached after a restart. Only once; the switch rules after that.
    if (!localStorage.getItem("autostart-set")) {
      await autostartOn().then(() => localStorage.setItem("autostart-set", "1")).catch(() => {});
    }
    ui.autostart = await autostartIsOn().catch(() => false);
  }
  $("app-version").textContent = `Gabriel Connect v${__APP_VERSION__}`;
  render();

  let wasActive = !!ui.status?.session_active;
  await onStatus(async (s) => {
    ui.status = s;
    if (wasActive && !s.session_active) ui.history = await call<Session[]>("get_history");
    wasActive = s.session_active;
    advanceConnect(s);
    renderLive();
  });
  call<Status>("refresh_status").then((s) => { ui.status = s; renderLive(); }).catch(() => {});
}

boot().catch((e) => toast(errText(e), true));
