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
    for (const { session_id } of known) {
      const sessionId = String(session_id);
      for (const item of await this.sessions.ctx.schedule.list({ sessionId })) {
        if (this.stopped) return;
        if (!item.prompt.startsWith(prefix)) continue;
        const marker = item.prompt.split("\n", 1)[0];
        if (sessionId === id && (wanted.delete(marker) || stillDue.has(marker))) continue;
        await this.sessions.ctx.schedule.delete({ sessionId, id: item.id });
      }
      if (sessionId !== id) db.runInTransaction(tx => tx.prepare("DELETE FROM plugin_reminder_sessions WHERE session_id=?").run(sessionId));
    }
    for (const [prompt, t] of wanted) {
      if (this.stopped) return;
      await this.sessions.ctx.schedule.create(id, { title: ("待办催办 · " + t.title).slice(0, 120),
        prompt: prompt + "\n大肥鱼正在复核待办并派发通知，无需再次发送或更改待办。",
        at: new Date(Date.parse(t.due_at!) - hour).toISOString() });
    }
  }
  async close() { this.stopped = true; await Promise.allSettled([this.active]); }
}
