import { createHash } from "node:crypto";
import { newId, nowUtcIso, type Clock, type LedgerQueryService, type SharedTodo } from "@dafeiyu/contracts";
import { plainText } from "./host.js";
import type { OwnerSessions } from "./session-bridge.js";

const hour = 3600000;
export function beijingMinute(iso: string) {
  return new Date(Date.parse(iso) + 8 * hour).toISOString().slice(0, 16).replace("T", " ");
}
const prefix = "dafeiyu:todo:";
function key(todo: SharedTodo) {
  return prefix + createHash("sha256").update(JSON.stringify([todo.todo_id, todo.due_at])).digest("hex");
}
export class Reminders {
  private active?: Promise<void>;
  private stopped = false;
  constructor(readonly sessions: OwnerSessions, readonly ledger: LedgerQueryService, readonly clock: Clock) {}
  listen(wake: () => void) {
    return this.sessions.ctx.on("session/event", (session, event) => {
      if (!this.stopped && event.type === "user/message" && event.data.source?.kind === "schedule" &&
          plainText(event.data.content).includes(prefix) && session.id === this.sessions.id()) {
        this.recordDue();
        wake();
      }
    }, { global: true });
  }
  // DSH schedules deliver user/message events, not callbacks. Reconcile the ledger on recovery
  // as well: a schedule can fire while the plugin is being hot-reloaded.
  recordDue() {
    const now = nowUtcIso(this.clock);
    const todos = this.ledger.listTodos({ ownership: "mine", status: "open" });
    for (const t of todos) {
      if (!t.due_at || t.ownership !== "mine" || t.status !== "open" ||
          Date.parse(t.due_at) - hour > Date.parse(now) || t.due_at <= now) continue;
      const body = "本人待办「" + t.title + "」将在北京时间 " + beijingMinute(t.due_at) + " 截止。";
      this.sessions.db.runInTransaction(tx => tx.prepare(`INSERT INTO notify_owner_notifications
        (notification_id,event_id,version,urgency,matter_id,reason,summary_json,fallback_body,dispatch_status,expires_at,created_at)
        VALUES(?,?,1,'urgent',?,'todo_due',?,?,'pending',?,?) ON CONFLICT(event_id,version) DO NOTHING`)
        .run(newId("notification"), key(t), t.matter_id, JSON.stringify({ summary: t.title, source_refs: [t.source_ref] }), body, t.due_at, now));
    }
  }
  private resync = false;
  sync() {
    if (this.active) { this.resync = true; return this.active; }
    this.active = (async () => {
      do {
        this.resync = false;
        await this.reconcile();
      } while (this.resync && !this.stopped);
    })().finally(() => { this.active = undefined; });
    return this.active;
  }
  private async reconcile() {
    this.recordDue();
    const now = this.clock.now().getTime();
    const open = this.ledger.listTodos({ ownership: "mine", status: "open" }).filter(t =>
      t.status === "open" && t.ownership === "mine" && t.due_at && Date.parse(t.due_at) > now);
    const upcoming = open.filter(t => Date.parse(t.due_at!) - hour > now);
    const stillDue = new Set(open.filter(t => Date.parse(t.due_at!) - hour <= now).map(key));
    if (!upcoming.length && !this.sessions.id()) return;
    const id = await this.sessions.ensure();
    const db = this.sessions.db;
    db.runInTransaction(tx => tx.prepare("INSERT OR IGNORE INTO plugin_reminder_sessions VALUES(?)").run(id));
    const known = db.runInTransaction(tx => tx.prepare("SELECT session_id FROM plugin_reminder_sessions").all());
    const wanted = new Map(upcoming.map(t => [key(t), t]));
    const schedule = this.sessions.ctx.schedule;
    const isV3 = typeof schedule.edit === "function" || typeof schedule.catalog === "function";
    const listForSession = async (sessionId: string) => {
      if (isV3) {
        const raw = typeof schedule.catalog === "function"
          ? await schedule.catalog()
          : await schedule.list({ active: true, limit: 1000 });
        const items = Array.isArray(raw) ? raw : (raw?.items ?? []);
        return items.filter(item =>
          item.target?.sessionId === sessionId || (!item.target && item.involvedSessionIds?.includes(sessionId)),
        );
      }
      const raw = await schedule.list({ sessionId });
      return Array.isArray(raw) ? raw : (raw?.items ?? []);
    };
    const removeSchedule = async (sessionId: string, itemId: string) => {
      if (isV3 && typeof schedule.edit === "function") {
        await schedule.edit({ id: itemId, action: "delete" }, sessionId);
      } else if (typeof schedule.delete === "function") {
        await schedule.delete({ sessionId, id: itemId });
      }
    };
    for (const { session_id } of known) {
      const sessionId = String(session_id);
      for (const item of await listForSession(sessionId)) {
        if (this.stopped) return;
        if (!item.prompt.startsWith(prefix)) continue;
        const active = item.status === undefined || item.status === "active";
        const marker = item.prompt.split("\n", 1)[0];
        if (active && sessionId === id && (wanted.delete(marker) || stillDue.has(marker))) continue;
        await removeSchedule(sessionId, item.id);
      }
      if (sessionId !== id) db.runInTransaction(tx => tx.prepare("DELETE FROM plugin_reminder_sessions WHERE session_id=?").run(sessionId));
    }
    for (const [prompt, t] of wanted) {
      if (this.stopped) return;
      const title = ("待办催办 · " + t.title).slice(0, 120);
      const body = prompt + "\n大肥鱼正在复核待办并派发通知，无需再次发送或更改待办。";
      const at = new Date(Date.parse(t.due_at!) - hour).toISOString();
      if (isV3) {
        await schedule.create({ title, prompt: body, timing: { kind: "at", at }, target: { kind: "session", sessionId: id } }, id);
      } else {
        await schedule.create(id, { title, prompt: body, at });
      }
    }
  }
  async close() { this.stopped = true; await Promise.allSettled([this.active]); }
}
