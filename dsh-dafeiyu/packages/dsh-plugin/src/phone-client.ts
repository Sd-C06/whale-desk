import type { NotificationMonitor } from "./panel-diagnostics.js";

export class PhoneAdapterUnavailable extends Error {
  readonly code: string;
  constructor(message: string, code = "PHONE_ADAPTER_UNAVAILABLE") {
    super(message);
    this.code = code;
  }
}

export interface PhoneHealth {
  ok: boolean;
  service: string;
  online: boolean;
  serial?: string;
  screen_size?: [number, number];
  last_action_at?: string | null;
  error?: string;
}

export interface PhoneDeviceInfo {
  serial: string;
  online: boolean;
  model: string;
  android_version: string;
  harmony_version: string | null;
  screen_size: [number, number];
  density: number | null;
  screen_on: boolean;
  battery_level: number | null;
  battery_temp_c: number | null;
  foreground_package: string | null;
  foreground_activity: string | null;
  last_action_at: string | null;
  has_adb_keyboard: boolean;
}

export interface PhoneElement {
  id: number;
  label: string;
  class: string;
  package: string;
  bounds: [number, number, number, number];
  center: [number, number];
  norm_center: [number, number];
  clickable: boolean;
  editable: boolean;
  scrollable: boolean;
  selected: boolean;
  checked: boolean;
}

export interface PhoneObservation {
  observation_id: string;
  captured_at: string;
  elapsed_ms: number;
  foreground_package: string | null;
  foreground_activity: string | null;
  screen_size: [number, number];
  image_size: [number, number];
  ui_tree_ok: boolean;
  element_count: number;
  elements: PhoneElement[];
  image_media_type: string;
  image_bytes: number;
  image_base64: string;
}

export interface PhoneActionResult {
  ok: boolean;
  at: string;
  task_id?: string | null;
  action: string;
  resolved: Record<string, unknown>;
  foreground_package: string | null;
  foreground_activity: string | null;
  elapsed_ms: number;
}

export interface PhoneAppEntry {
  package: string;
  aliases: string[];
}

export interface PhoneClient {
  readonly baseUrl: string;
  health(): Promise<PhoneHealth>;
  notificationStatus?(): Promise<NotificationMonitor | null>;
  device(): Promise<PhoneDeviceInfo>;
  wake(opts?: { stay_on_usb?: boolean; dismiss_keyguard?: boolean }): Promise<Record<string, unknown>>;
  observe(opts?: { include_ui_tree?: boolean; draw_som?: boolean; draw_grid?: boolean; max_width?: number; quality?: number; ensure_awake?: boolean }): Promise<PhoneObservation>;
  act(payload: Record<string, unknown>): Promise<PhoneActionResult>;
  apps(): Promise<{ apps: PhoneAppEntry[] }>;
  audit(limit?: number): Promise<{ entries: Record<string, unknown>[] }>;
  previewJpeg(fresh?: boolean): Promise<{ jpg: Uint8Array; captured_at: string | null }>;
}

export function createPhoneClient(options: { baseUrl?: string; token?: string; fetchImpl?: typeof fetch } = {}): PhoneClient {
  const baseUrl = (options.baseUrl ?? "http://127.0.0.1:47325").replace(/\/+$/, "");
  const token = options.token ?? "";
  const fetchFn = options.fetchImpl ?? fetch;

  function headers(json = false): Record<string, string> {
    const out: Record<string, string> = {};
    if (token) out["Authorization"] = "Bearer " + token;
    if (json) out["Content-Type"] = "application/json";
    return out;
  }

  async function requestJson<T>(path: string, init?: { method?: string; body?: unknown; timeoutMs?: number }): Promise<T> {
    let response: Response;
    try {
      response = await fetchFn(baseUrl + path, {
        method: init?.method ?? "GET",
        headers: headers(init?.body !== undefined),
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(init?.timeoutMs ?? 20_000),
      });
    } catch (error) {
      throw new PhoneAdapterUnavailable("手机控制服务未启动或无法连接 (" + baseUrl + ")：" + String(error));
    }
    const payload = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
    if (!response.ok) {
      throw new PhoneAdapterUnavailable(
        payload?.error?.message ?? ("phone-adapter HTTP " + response.status),
        payload?.error?.code ?? "PHONE_ADAPTER_ERROR",
      );
    }
    return payload as T;
  }

  return {
    baseUrl,
    async notificationStatus() {
      try {
        const url = new URL(baseUrl);
        if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") return null;
        const response = await fetchFn(baseUrl + "/notifications/status", {
          headers: headers(), redirect: "error", signal: AbortSignal.timeout(2500),
        });
        if (!response.ok) return null;
        const row = await response.json() as Record<string, unknown>;
        if (typeof row.enabled !== "boolean" || typeof row.running !== "boolean") return null;
        const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
        const time = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
        return {
          enabled: row.enabled, running: row.running, configuration_error: row.configuration_error === true,
          persistent_shell: typeof row.persistent_shell === "boolean" ? row.persistent_shell : null,
          poll_mode: row.poll_mode === "idle" || row.poll_mode === "burst" || row.poll_mode === "backoff" ? row.poll_mode : null,
          shell_starts: count(row.shell_starts), consecutive_adb_errors: count(row.consecutive_adb_errors),
          adb_errors: count(row.adb_errors), delivery_errors: count(row.delivery_errors), dropped: count(row.dropped),
          possible_overwrites: count(row.possible_overwrites), unparsed_active: count(row.unparsed_active),
          pending: count(row.pending), last_period_ms: count(row.last_period_ms), next_interval_ms: count(row.next_interval_ms),
          last_success_at: time(row.last_success_at), last_delivery_at: time(row.last_delivery_at),
        };
      } catch { return null; }
    },
    async health() {
      try {
        return await requestJson<PhoneHealth>("/health", { timeoutMs: 4000 });
      } catch (error) {
        return {
          ok: false,
          service: "dafeiyu-phone-adapter",
          online: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
    device: () => requestJson<PhoneDeviceInfo>("/device", { timeoutMs: 8000 }),
    wake: opts => requestJson<Record<string, unknown>>("/wake", { method: "POST", body: opts ?? {}, timeoutMs: 10_000 }),
    observe: opts => requestJson<PhoneObservation>("/observe", { method: "POST", body: opts ?? {}, timeoutMs: 25_000 }),
    act: payload => requestJson<PhoneActionResult>("/act", { method: "POST", body: payload, timeoutMs: 20_000 }),
    apps: () => requestJson<{ apps: PhoneAppEntry[] }>("/apps", { timeoutMs: 10_000 }),
    audit: (limit = 30) => requestJson<{ entries: Record<string, unknown>[] }>("/audit?limit=" + Math.max(1, Math.min(200, Math.floor(limit))), { timeoutMs: 6000 }),
    async previewJpeg(fresh = false) {
      let response: Response;
      try {
        response = await fetchFn(baseUrl + "/preview.jpg" + (fresh ? "?fresh=1" : ""), {
          method: "GET",
          headers: headers(false),
          signal: AbortSignal.timeout(15_000),
        });
      } catch (error) {
        throw new PhoneAdapterUnavailable("无法获取手机实时画面：" + String(error));
      }
      if (!response.ok) {
        throw new PhoneAdapterUnavailable("phone-adapter preview HTTP " + response.status);
      }
      return { jpg: new Uint8Array(await response.arrayBuffer()), captured_at: response.headers.get("X-Captured-At") };
    },
  };
}
