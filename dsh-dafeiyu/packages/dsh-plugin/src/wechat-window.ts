import type { ScanDiagnostics } from "./panel-diagnostics.js";
import { randomUUID } from "node:crypto";
import { readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { encodeScopeKey, invalid } from "@dafeiyu/contracts";

export class WindowControlUnavailable extends Error {}

export interface WechatWindowState {
  available: boolean;
  mode: "primary" | "offscreen" | "minimized" | "missing" | "unknown";
  collector_status: string | null;
  pending_count: number | null;
  pending_unverified_count: number | null;
  taskbar_toggle_enabled: boolean;
  last_command_id: string | null;
  last_result: string | null;
  updated_at: string | null;
}

const missing: WechatWindowState = { available: false, mode: "unknown", collector_status: null,
  pending_count: null, pending_unverified_count: null, taskbar_toggle_enabled: true, last_command_id: null, last_result: null, updated_at: null };
const stringOrNull = (value: unknown) => typeof value === "string" ? value : null;
const stripBom = (raw: string) => raw.replace(/^\uFEFF/, "");

export interface BlacklistPolicyLike {
  platform: string;
  account_id: string;
  conversation_id: string;
  display_name: string;
  trashed?: boolean;
}

export function wechatWindowControl(directory?: string) {
  let pending = false;
  let blacklistQueue = Promise.resolve();
  const unknown = { state: missing, account: null, diagnostics: null, heartbeat_at: null, review_count: null, review_scopes: [] as string[] };
  async function overview() {
    if (!directory) return unknown;
    try {
      const status = JSON.parse(await readFile(join(directory, "config.status.json"), "utf8"));
      const w = status.window_control;
      const collector_status = stringOrNull(status.status);
      if (!w || !["primary", "offscreen", "minimized", "missing"].includes(w.mode))
        return { ...unknown, state: { ...missing, collector_status } };
      const updated_at = stringOrNull(w.updated_at);
      // The collector refreshes its status at least every 15 seconds.
      const available = !!updated_at && Date.now() - Date.parse(updated_at) < 45000;
      const count = (n: unknown) => available && typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
      const sessions: { unconfirmed_count?: number; account_id?: string; conversation_id?: string;
        conversation_type?: "private" | "group" }[] = Array.isArray(status.sessions) ? status.sessions : [];
      const heartbeat_at = stringOrNull(status.at);
      const fresh = heartbeat_at && Date.now() - Date.parse(heartbeat_at) < 45000;
      const counts = sessions.map(row => count(row.unconfirmed_count));
      const review_count = fresh && sessions.length && counts.every(n => n != null)
        ? counts.reduce((sum, n) => sum + n, 0) : null;
      const review_scopes = review_count ? sessions.flatMap(row => {
        const { account_id, conversation_id, conversation_type } = row;
        return row.unconfirmed_count && account_id && conversation_id && (conversation_type === "private" || conversation_type === "group")
          ? [encodeScopeKey({ platform: "wechat", account_id, conversation_id, conversation_type })] : [];
      }) : [];
      const state: WechatWindowState = { available, pending_count: count(status.pending_count), pending_unverified_count: count(status.pending_unverified_count),
        mode: available ? w.mode : "unknown", collector_status,
        taskbar_toggle_enabled: w.taskbar_toggle_enabled !== false, last_command_id: stringOrNull(w.last_command_id),
        last_result: stringOrNull(w.last_result), updated_at };
      const engine = status.ocr_engine, recovery = status.recovery;
      const diagnostics: ScanDiagnostics | null = fresh && available ? {
        scan_at: heartbeat_at,
        engine: ["wxocr", "rapidocr"].includes(engine?.active) ? String(engine.active) : null,
        fallbacks: count(engine?.fallback_count),
        pinned_checked_at: stringOrNull(status.pinned_checked_at),
        pinned_state: stringOrNull(status.pinned_state),
        scans: count(status.scan_metrics?.scans), skipped: count(status.scan_metrics?.skipped),
        scroll_pending: typeof status.scroll_pending === "boolean" ? status.scroll_pending : null,
        attempts: count(recovery?.attempts), successes: count(recovery?.successes),
        last_reason: stringOrNull(recovery?.last_reason), last_pages: count(recovery?.last_pages),
        last_elapsed_ms: count(recovery?.last_elapsed_ms), last_started_at: stringOrNull(recovery?.last_started_at),
        takeovers: count(recovery?.aborts?.user_takeover ?? (recovery?.aborts ? 0 : null)),
      } : null;
      return { state, account: stringOrNull(status.account_id), heartbeat_at, review_count, review_scopes, diagnostics };
    } catch { return unknown; }
  }

  async function read() {
    const { state, diagnostics } = await overview();
    return diagnostics ? { ...state, diagnostics } : state;
  }

  async function command(input: Record<string, unknown>) {
    const { action, enabled } = input;
    if (!["to_primary", "to_offscreen", "toggle", "set_taskbar_toggle"].includes(String(action)) ||
        (action === "set_taskbar_toggle" ? typeof enabled !== "boolean" : enabled !== undefined))
      invalid("无效的微信窗口指令");
    if (!directory || !(await stat(directory).catch(() => null))?.isDirectory())
      throw new WindowControlUnavailable("微信采集目录不可用");
    if (!(await read()).available) throw new WindowControlUnavailable("请先启动支持窗口控制的微信采集器");
    if (pending) throw new WindowControlUnavailable("上一条窗口指令正在执行");
    pending = true;
    const id = randomUUID();
    const path = join(directory, "window-control.json");
    const temporary = path + "." + id + ".tmp";
    try {
      try {
        await writeFile(temporary, JSON.stringify({ id, action, enabled }), "utf8");
        await rename(temporary, path);
      } catch { throw new WindowControlUnavailable("无法写入微信窗口指令"); }
      const deadline = performance.now() + 1500;
      while (true) {
        const state = await read();
        if (state.last_command_id === id) return state;
        const remaining = deadline - performance.now();
        if (remaining <= 0) throw new WindowControlUnavailable("采集器尚未确认指令，请核对窗口状态");
        await delay(Math.min(75, remaining));
      }
    } finally {
      pending = false;
      await unlink(temporary).catch(() => {});
    }
  }

  async function replaceFile(temporary: string, target: string) {
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporary, target);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if ((code !== "EPERM" && code !== "EBUSY") || attempt >= 5) throw error;
        await delay(25 * (attempt + 1));
      }
    }
  }

  async function syncBlacklist(policies: readonly BlacklistPolicyLike[]) {
    if (!directory) return { synced: false, count: 0, account_id: null as string | null };
    const run = async () => {
      let main: Record<string, unknown>;
      try {
        main = JSON.parse(stripBom(await readFile(join(directory, "config.json"), "utf8")));
      } catch {
        return { synced: false, count: 0, account_id: null as string | null };
      }
      const accountId = stringOrNull(main?.account_id)?.trim() ?? null;
      if (!accountId) return { synced: false, count: 0, account_id: null as string | null };
      const mainConversationId = stringOrNull(main.conversation_id);
      const mainTitle = stringOrNull(main.title)?.trim() || null;
      const titles = new Set<string>();
      for (const policy of policies) {
        if (policy.platform !== "wechat" || !policy.trashed || policy.account_id !== accountId) continue;
        let resolved: string | null = null;
        if (policy.conversation_id && !/[\\/]|\.\./.test(policy.conversation_id)) {
          try {
            const saved = JSON.parse(stripBom(await readFile(join(directory, "sessions", policy.conversation_id, "config.json"), "utf8")));
            if (saved?.account_id === accountId && typeof saved.title === "string" && saved.title.trim()) {
              resolved = saved.title.trim();
            }
          } catch {}
        }
        if (!resolved && mainConversationId === policy.conversation_id && mainTitle) resolved = mainTitle;
        if (!resolved && typeof policy.display_name === "string") {
          const fallback = policy.display_name.trim();
          if (fallback && fallback !== policy.conversation_id) resolved = fallback;
        }
        if (resolved) titles.add(resolved);
      }
      const sorted = [...titles].sort((a, b) => a.localeCompare(b));
      const target = join(directory, "panel-blacklist.json");
      const temporary = target + "." + randomUUID() + ".tmp";
      try {
        await writeFile(temporary, JSON.stringify({
          account_id: accountId,
          titles: sorted,
          updated_at: new Date().toISOString(),
        }), "utf8");
        await replaceFile(temporary, target);
        return { synced: true, count: sorted.length, account_id: accountId };
      } catch {
        return { synced: false, count: sorted.length, account_id: accountId };
      } finally {
        await unlink(temporary).catch(() => {});
      }
    };
    const next = blacklistQueue.then(run, run);
    blacklistQueue = next.then(() => {}, () => {});
    return next;
  }

  return { read, overview, command, syncBlacklist };
}
