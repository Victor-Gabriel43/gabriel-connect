// Bridge to the Rust backend. Outside Tauri (plain `npm run dev` in a
// browser) it falls back to demo data, so the UI can be previewed alone.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type Config = {
  host_name: string;
  host_location: string;
  host_os: string;
  host_kind: string;
  host_ip: string;
  rustdesk_path: string;
  notify_offline: boolean;
  accept_requests: boolean;
};

export type Session = { start: number; end: number | null; route: string; status: string };

export type Status = {
  tailscale_installed: boolean;
  tailscale_ok: boolean;
  self_online: boolean;
  host_is_self: boolean;
  self_ip: string | null;
  self_code: string | null;
  host_code: string | null;
  accepting: boolean;
  host_configured: boolean;
  host_in_tailnet: boolean;
  host_ip_is_tailnet: boolean;
  host_online: boolean;
  port_open: boolean;
  latency_ms: number | null;
  route: string;
  self_key_expiry_off: boolean | null;
  host_key_expiry_off: boolean | null;
  rustdesk_found: boolean;
  session_active: boolean;
  session_start: number | null;
  checked_at: number;
};

export const inTauri = "__TAURI_INTERNALS__" in window;

// ------------------------------------------------------------- demo backend
const now = () => Math.floor(Date.now() / 1000);
const demo = {
  config: {
    host_name: "MERCADO — BANANEIRAS",
    host_location: "Bananeiras, Paraíba",
    host_os: "Windows 11 Pro",
    host_kind: "Computador de mesa",
    host_ip: "100.101.102.103",
    rustdesk_path: "",
    notify_offline: true,
    accept_requests: true,
  } as Config,
  history: [
    { start: now() - 3600, end: now() - 3600 + 1458, route: "Direta", status: "Concluída" },
    { start: now() - 86400 - 7200, end: now() - 86400 - 7200 + 2526, route: "Direta", status: "Concluída" },
    { start: now() - 3 * 86400, end: now() - 3 * 86400 + 754, route: "Retransmitida", status: "Concluída" },
  ] as Session[],
  status: {
    tailscale_installed: true, tailscale_ok: true, self_online: true, host_is_self: false, self_ip: "100.64.0.7", self_code: "000 000 777", host_code: "242 498 317", accepting: true,
    host_configured: true, host_in_tailnet: true, host_ip_is_tailnet: true,
    host_online: true, port_open: true, latency_ms: 24, route: "Direta",
    self_key_expiry_off: true, host_key_expiry_off: true, rustdesk_found: true,
    session_active: false, session_start: null, checked_at: now(),
  } as Status,
};
let demoListener: ((s: Status) => void) | null = null;
const demoEmit = () => demoListener?.({ ...demo.status, checked_at: now() });

async function demoInvoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  switch (cmd) {
    case "get_config": return { ...demo.config };
    case "save_config": demo.config = { ...(args!.config as Config) }; return null;
    case "get_status":
    case "refresh_status": return { ...demo.status, checked_at: now() };
    case "get_history": return [...demo.history];
    case "set_target":
      if (String(args!.code).replace(/\D/g, "").length !== 9) throw "Número incorreto. Confira os 9 números na tela do outro computador.";
      return { ...demo.config };
    case "set_accepting":
      demo.config.accept_requests = demo.status.accepting = args!.on as boolean; demoEmit(); return null;
    case "clear_history": demo.history = []; return null;
    case "connect":
      setTimeout(() => { demo.status.session_active = true; demo.status.session_start = now(); demoEmit(); }, 2500);
      return null;
    case "end_session":
      if (demo.status.session_start) { // the real app writes this in Rust
        demo.history.unshift({ start: demo.status.session_start, end: now(), route: "Direta", status: "Concluída" });
      }
      demo.status.session_active = false; demo.status.session_start = null; demoEmit();
      return null;
  }
  throw new Error(`demo: unknown command ${cmd}`);
}

// ------------------------------------------------------------------- public
export function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return (inTauri ? invoke<T>(cmd, args) : demoInvoke(cmd, args)) as Promise<T>;
}

export async function onStatus(fn: (s: Status) => void) {
  if (inTauri) {
    await listen<Status>("status", (e) => fn(e.payload));
  } else {
    demoListener = fn;
    setInterval(demoEmit, 4000);
  }
}
