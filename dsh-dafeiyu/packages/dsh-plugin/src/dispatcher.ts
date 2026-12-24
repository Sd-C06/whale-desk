import { newId, nowUtcIso, type Clock, type DispatchReport, type NotificationDispatcher, type OutboxService,
  type OwnerBinding, type PolicySchedulerService, type SqliteTx } from "@dafeiyu/contracts";
import { runRouteCall } from "./llm-bridge.js";
import { OwnerSessions, abortable } from "./session-bridge.js";
import { bindingInTx } from "./store.js";
import type { WindowsNotify } from "./windows-notify.js";
import { beijingMinute } from "./reminders.js";
import { isInQuietHours, type UrgentRuleSettings } from "./settings.js";

interface Notice { reason: string; event_id: string; version: number; urgency: string; fallback_body: string; expires_at: string }

export const SOUL_NOTICE_TONES = {
  urgent_direct: "刚收到一条要紧提醒，你先看下：",
  schedule_change: "我刚翻到一条改期或变动，别按原来的安排跑了：",
  todo_due: "有件本人待办快到点了，提醒你留心下：",
  conflict: "发现有一处台账冲突还没定下来，请你核对下：",
  gentle_warm: "顺手递你一条新记下来的提醒：",
} as const;

export type SoulNoticeToneKey = keyof typeof SOUL_NOTICE_TONES;

const TONE_KEYS = Object.keys(SOUL_NOTICE_TONES) as SoulNoticeToneKey[];
const BANNED_TONE_RE = /您好|很高兴为您服务|请问还有什么|作为人工智能|感谢您的/u;

/**
 * Restricts permissible tone keys strictly to what the event reason actually proves
 * so the model can never invent false claims (e.g. calling an @owner ping a "schedule change").
 */
export function allowedTonesForEvent(event: Pick<Notice, "reason" | "urgency">): readonly SoulNoticeToneKey[] {
  const reason = (event.reason || "").toLowerCase();
  if (reason === "todo_due") return ["todo_due", "urgent_direct"];
  if (reason.includes("conflict")) return ["conflict", "urgent_direct"];
  if (reason.includes("resched") || reason.includes("cancel") || reason === "schedule_change") {
    return ["schedule_change", "urgent_direct"];
  }
  if (reason === "urgent_change" || event.urgency === "urgent") return ["urgent_direct"];
  return ["gentle_warm", "urgent_direct"];
}

export function selectLocalToneKey(event: Pick<Notice, "reason" | "urgency">): SoulNoticeToneKey {
  return allowedTonesForEvent(event)[0];
}

export function parseModelToneKey(raw: string, event: Pick<Notice, "reason" | "urgency">): SoulNoticeToneKey | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 200 || BANNED_TONE_RE.test(trimmed)) return null;
  let candidate: string | null = null;
  const jsonMatch = /\{[\s\S]*\}/.exec(trimmed);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
      if (typeof parsed.tone === "string") candidate = parsed.tone.trim();
    } catch {
      return null;
    }
  } else if (/^[a-z_]+$/.test(trimmed)) {
    candidate = trimmed;
  }
  if (!candidate || !TONE_KEYS.includes(candidate as SoulNoticeToneKey)) return null;
  const key = candidate as SoulNoticeToneKey;
  if (!allowedTonesForEvent(event).includes(key)) return null;
  return key;
}

export function composeFixedFactNotification(factBody: string, toneKey: SoulNoticeToneKey): string {
  const lead = SOUL_NOTICE_TONES[toneKey];
  return lead + "\n" + factBody;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatTodoFactBody(event: Notice): { factBody: string; deadline?: string } {
  if (event.reason !== "todo_due") return { factBody: event.fallback_body };
  const deadline = beijingMinute(event.expires_at);
  // Real Reminders already formats the trailing deadline in Beijing time; never touch ISO strings inside titles.
  if (event.fallback_body.includes("北京时间 " + deadline)) return { factBody: event.fallback_body, deadline };
  const trailingDeadlineRe = new RegExp(`(将在\\s*)${escapeRegExp(event.expires_at)}(\\s*截止)`);
  if (!trailingDeadlineRe.test(event.fallback_body)) return { factBody: event.fallback_body, deadline };
  const factBody = event.fallback_body.replace(trailingDeadlineRe, `$1北京时间 ${deadline}$2`);
  return { factBody, deadline };
}

function enqueue(tx: SqliteTx, outbox: OutboxService, event: Notice, b: OwnerBinding, body: string, date: string) {
  outbox.enqueueInTx(tx, { event_id: event.event_id, version: event.version, binding_version: b.binding_version,
    account_id: b.account_id, owner_id: b.owner_id, route: "clawbot", body, available_at: date, expires_at: event.expires_at });
}
const urgentSource = (e: Notice) => ({ kind: "dafeiyu-urgent", eventId: e.event_id, version: e.version });

interface RenderResult {
  body: string;
  usedFallback: boolean;
}

interface ChannelPolicy {
  allowDesktopToast: boolean;
  desktopEnabled: boolean;
  inQuiet: boolean;
  allowSoul: boolean;
  allowClawbot: boolean;
}

export class Dispatcher implements NotificationDispatcher {
  private active?: Promise<DispatchReport>;
  private readonly stop = new AbortController();
  constructor(
    readonly sessions: OwnerSessions,
    readonly scheduler: PolicySchedulerService,
    readonly outbox: OutboxService,
    readonly notify: WindowsNotify,
    readonly clock: Clock,
    readonly deadlineMs = 15000,
    readonly getUrgentRules?: () => UrgentRuleSettings,
    readonly dataRoot?: string,
  ) {}
  drainPendingNotifications(now: string) {
    return this.active ??= this.drain(now).finally(() => { this.active = undefined; });
  }

  private channelPolicy(atIso: string): ChannelPolicy {
    const rules = this.getUrgentRules?.();
    if (!rules) {
      return { allowDesktopToast: true, desktopEnabled: true, inQuiet: false, allowSoul: true, allowClawbot: true };
    }
    const master = rules.enabled !== false;
    const inQuiet = isInQuietHours(rules, atIso);
    const desktopEnabled = master && rules.channels.desktop;
    return {
      allowDesktopToast: desktopEnabled && !inQuiet,
      desktopEnabled,
      inQuiet,
      allowSoul: master && rules.channels.soul,
      allowClawbot: master && rules.channels.clawbot,
    };
  }

  private wakeupColumns(): { hasRenderedBody: boolean; hasRenderMode: boolean } {
    return this.sessions.db.runInTransaction(tx => {
      const cols = new Set(tx.prepare("PRAGMA table_info(plugin_wakeup_usage)").all().map(c => String(c.name)));
      return { hasRenderedBody: cols.has("rendered_body"), hasRenderMode: cols.has("render_mode") };
    });
  }

  private persistRenderedBody(event: Notice, body: string, mode: "model" | "fallback", cols: { hasRenderedBody: boolean; hasRenderMode: boolean }) {
    if (!cols.hasRenderedBody) return;
    this.sessions.db.runInTransaction(tx => {
      if (cols.hasRenderMode) {
        tx.prepare("UPDATE plugin_wakeup_usage SET rendered_body=?, render_mode=? WHERE event_id=? AND version=?")
          .run(body, mode, event.event_id, event.version);
      } else {
        tx.prepare("UPDATE plugin_wakeup_usage SET rendered_body=? WHERE event_id=? AND version=?")
          .run(body, event.event_id, event.version);
      }
    });
  }

  private async renderToollessTone(event: Notice, factBody: string, signal: AbortSignal): Promise<RenderResult> {
    const db = this.sessions.db;
    const cols = this.wakeupColumns();
    const localBody = composeFixedFactNotification(factBody, selectLocalToneKey(event));
    const existing = db.runInTransaction(tx => tx.prepare(
      cols.hasRenderedBody && cols.hasRenderMode
        ? "SELECT usage_id, rendered_body, render_mode FROM plugin_wakeup_usage WHERE event_id=? AND version=?"
        : cols.hasRenderedBody
          ? "SELECT usage_id, rendered_body FROM plugin_wakeup_usage WHERE event_id=? AND version=?"
          : "SELECT usage_id FROM plugin_wakeup_usage WHERE event_id=? AND version=?"
    ).get(event.event_id, event.version));

    // Strict replay idempotency: never re-invoke the model or overwrite an existing reservation.
    if (existing) {
      if (existing.rendered_body) {
        return {
          body: String(existing.rendered_body),
          usedFallback: existing.render_mode === "fallback",
        };
      }
      // Prior attempt crashed or upgraded from v6 before writing rendered_body: deterministically recover without re-calling LLM.
      this.persistRenderedBody(event, localBody, "fallback", cols);
      return { body: localBody, usedFallback: true };
    }

    const canCallHost = typeof this.sessions.ctx.llm?.prepareCall === "function" && typeof this.sessions.api?.BlockAssembler === "function";
    const route = canCallHost ? this.sessions.ctx.agentDefaultModel?.currentSelection?.() : undefined;
    if (!canCallHost || !route?.provider || !route.model) {
      return { body: localBody, usedFallback: true };
    }

    let usageId: string | undefined;
    try {
      usageId = this.scheduler.reserveTokens({
        scope_key: "owner-main",
        model_id: route.provider + "/" + route.model,
        slot_role: "soul_wakeup",
        estimated_tokens: 128,
      }).usage_id;
      db.runInTransaction(tx => {
        if (cols.hasRenderedBody && cols.hasRenderMode) {
          tx.prepare("INSERT OR IGNORE INTO plugin_wakeup_usage(event_id,version,usage_id,rendered_body,render_mode) VALUES(?,?,?,NULL,NULL)")
            .run(event.event_id, event.version, usageId!);
        } else if (cols.hasRenderedBody) {
          tx.prepare("INSERT OR IGNORE INTO plugin_wakeup_usage(event_id,version,usage_id,rendered_body) VALUES(?,?,?,NULL)")
            .run(event.event_id, event.version, usageId!);
        } else {
          tx.prepare("INSERT OR IGNORE INTO plugin_wakeup_usage(event_id,version,usage_id) VALUES(?,?,?)")
            .run(event.event_id, event.version, usageId!);
        }
      });

      const allowed = allowedTonesForEvent(event);
      const mood = this.sessions.living?.life.mood_label ?? "心里暖暖的";
      const payload = JSON.stringify({
        reason: event.reason,
        urgency: event.urgency,
        allowed_tones: allowed,
        mood_label: event.urgency === "urgent" ? "直说要紧事" : mood,
      });
      const answer = await runRouteCall(this.sessions.ctx, this.sessions.api, route, "soul_wakeup", [{
        role: "user",
        content: `请只根据通知元数据从允许列表 [${allowed.join(", ")}] 中选择一个口吻编号，不要改写任何事实。\n元数据：${payload}`,
      }], {
        system: "你是大肥鱼的通知口吻选择器。只输出合法 JSON：{\"tone\":\"<编号>\"}。严禁输出其他说明，严禁改写事实，严禁选择允许列表之外的口吻。",
        params: { max_tokens: 256, temperature: 0.2 },
        dataRoot: this.dataRoot,
        hostOnly: true,
        signal,
      });
      if (usageId) {
        this.scheduler.settleTokens(usageId, answer.usage ?? undefined);
        usageId = undefined;
      }
      const tone = parseModelToneKey(answer.text, event);
      if (!tone) {
        this.persistRenderedBody(event, localBody, "fallback", cols);
        return { body: localBody, usedFallback: true };
      }
      const composed = composeFixedFactNotification(factBody, tone);
      this.persistRenderedBody(event, composed, "model", cols);
      return { body: composed, usedFallback: false };
    } catch (error) {
      this.stop.signal.throwIfAborted();
      this.sessions.ctx.logger.warn("通知使用本地口吻模板：" + String(error));
      this.persistRenderedBody(event, localBody, "fallback", cols);
      return { body: localBody, usedFallback: true };
    } finally {
      if (usageId) this.scheduler.settleTokens(usageId);
    }
  }

  private async render(event: Notice, factBody: string): Promise<RenderResult> {
    // Leave time within the delivery deadline for SQLite commit and callback handoff.
    const modelMs = Math.max(1, Math.floor(this.deadlineMs - Math.min(100, this.deadlineMs / 50)));
    const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(modelMs)]);
    return this.renderToollessTone(event, factBody, signal);
  }

  private async drain(now: string) {
    const db = this.sessions.db;
    await this.deliverReceipts();
    // Capture the pending batch and owner binding version atomically together so a rebind during
    // notification #1's async render also isolates notifications #2..N of the same batch (P0).
    const { rows, batchBindingVersion } = db.runInTransaction(tx => {
      tx.prepare("UPDATE notify_owner_notifications SET dispatch_status='expired' WHERE dispatch_status='pending' AND expires_at<=?").run(now);
      return {
        rows: tx.prepare(`SELECT event_id,version,urgency,fallback_body,expires_at,reason
          FROM notify_owner_notifications WHERE dispatch_status='pending' ORDER BY created_at,rowid`).all() as unknown as Notice[],
        batchBindingVersion: bindingInTx(tx)?.binding_version ?? null,
      };
    });
    let dispatched = 0, fallback = 0;
    for (const e of rows) {
      this.stop.signal.throwIfAborted();
      const { factBody, deadline } = formatTodoFactBody(e);
      e.fallback_body = factBody;
      const prePolicy = this.channelPolicy(nowUtcIso(this.clock));
      const rendered: RenderResult | null = prePolicy.allowSoul ? await this.render(e, factBody) : null;
      const bodyCandidate = rendered?.body ?? factBody;
      const body = deadline && !bodyCandidate.includes(deadline)
        ? composeFixedFactNotification(factBody, selectLocalToneKey(e))
        : bodyCandidate;
      const usedFallback = rendered ? (rendered.usedFallback || (Boolean(deadline) && !bodyCandidate.includes(deadline!))) : false;

      // Re-evaluate live channel switches, quiet hours, binding version and main session right at commit time.
      const date = nowUtcIso(this.clock);
      const livePolicy = this.channelPolicy(date);
      const session = this.sessions.id() ?? "";
      const committed = db.runInTransaction(tx => {
        const updated = tx.prepare(`UPDATE notify_owner_notifications SET rendered_body=?,dispatch_status='dispatched',dispatched_at=?
          WHERE event_id=? AND version=? AND dispatch_status='pending'`).run(body, date, e.event_id, e.version);
        if (!updated.changes) return false;
        tx.prepare(`INSERT INTO notify_desktop_items(item_id,event_id,version,title,body,urgency,created_at)
          VALUES(?,?,?,'大肥鱼提醒',?,?,?)`).run(newId("notification"), e.event_id, e.version, body, e.urgency, date);
        const curBinding = bindingInTx(tx);
        const ownerReboundDuringBatch = batchBindingVersion !== null && (!curBinding || curBinding.binding_version !== batchBindingVersion);
        const binding = !ownerReboundDuringBatch && livePolicy.allowClawbot ? curBinding : null;
        if (binding) enqueue(tx, this.outbox, e, binding, body, date);
        const needsContext = !ownerReboundDuringBatch && livePolicy.allowSoul ? 1 : 0;
        const needsBinding = !ownerReboundDuringBatch && livePolicy.allowClawbot && !binding ? 1 : 0;
        tx.prepare("INSERT INTO plugin_notice_delivery VALUES(?,?,?,?,?,?)")
          .run(e.event_id, e.version, session, needsContext, livePolicy.allowDesktopToast ? 1 : 0, needsBinding);
        return true;
      });
      if (committed) { dispatched++; if (usedFallback) fallback++; }
      await this.deliverReceipts(e.event_id, e.version);
    }
    const pending = db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM notify_owner_notifications WHERE dispatch_status='pending' AND expires_at>?").get(now));
    return { dispatched_count: dispatched, fallback_count: fallback, pending_count: Number(pending?.n) };
  }

  private isRetiredOwnerBindingSession(sessionId: string): boolean {
    if (!sessionId) return false;
    return this.sessions.db.runInTransaction(tx => {
      const current = bindingInTx(tx);
      if (!current) return false;
      if (current.session_id === sessionId) return false;
      // An ordinary renew records the previous session under the SAME active binding_version.
      const prevSameBinding = tx.prepare("SELECT 1 FROM plugin_previous_main WHERE session_id=? AND binding_version=?")
        .get(sessionId, current.binding_version);
      if (prevSameBinding) return false;
      // If sessionId belonged to an older inactive binding (different owner / binding_version), isolate it.
      const oldBinding = tx.prepare("SELECT 1 FROM notify_clawbot_bindings WHERE session_id=? AND active=0 LIMIT 1").get(sessionId);
      const prevOtherBinding = tx.prepare("SELECT 1 FROM plugin_previous_main WHERE session_id=? AND binding_version<>? LIMIT 1")
        .get(sessionId, current.binding_version);
      return Boolean(oldBinding || prevOtherBinding);
    });
  }

  private async deliverReceipts(eventId?: string, version?: number) {
    const db = this.sessions.db;
    const date = nowUtcIso(this.clock);
    const rows = db.runInTransaction(tx => tx.prepare(`SELECT n.*, d.needs_context,d.windows_pending,d.needs_binding,d.session_id
      FROM plugin_notice_delivery d JOIN notify_owner_notifications n USING(event_id,version)
      WHERE (d.needs_context OR d.windows_pending OR d.needs_binding) AND n.expires_at>?
      ` + (eventId ? "AND n.event_id=? AND n.version=?" : "")).all(date, ...(eventId ? [eventId, version!] : [])));
    for (const row of rows) {
      this.stop.signal.throwIfAborted();
      const event = row as unknown as Notice;
      const args = [event.event_id, event.version] as const;
      const body = String(row.rendered_body);

      if (row.needs_binding) {
        const nowIso = nowUtcIso(this.clock);
        const policy = this.channelPolicy(nowIso);
        db.runInTransaction(tx => {
          // Re-verify live DB flag inside tx so a notice already cancelled during an earlier async step cannot resurrect (P1).
          const live = tx.prepare("SELECT needs_binding FROM plugin_notice_delivery WHERE event_id=? AND version=?").get(...args);
          if (!live?.needs_binding) return;
          if (!policy.allowClawbot) {
            tx.prepare("UPDATE plugin_notice_delivery SET needs_binding=0 WHERE event_id=? AND version=?").run(...args);
            return;
          }
          const b = bindingInTx(tx);
          if (!b) return;
          enqueue(tx, this.outbox, event, b, body, nowIso);
          tx.prepare("UPDATE plugin_notice_delivery SET needs_binding=0 WHERE event_id=? AND version=?").run(...args);
        });
      }

      if (row.windows_pending) {
        const stillPending = db.runInTransaction(tx =>
          Boolean(tx.prepare("SELECT windows_pending FROM plugin_notice_delivery WHERE event_id=? AND version=?").get(...args)?.windows_pending));
        if (stillPending) {
          const policy = this.channelPolicy(nowUtcIso(this.clock));
          if (!policy.allowDesktopToast) {
            db.runInTransaction(tx => tx.prepare("UPDATE plugin_notice_delivery SET windows_pending=0 WHERE event_id=? AND version=?").run(...args));
          } else {
            try {
              await this.notify({ event_id: event.event_id, version: event.version, title: "大肥鱼提醒", body });
              db.runInTransaction(tx => tx.prepare("UPDATE plugin_notice_delivery SET windows_pending=0 WHERE event_id=? AND version=?").run(...args));
            } catch (error) { this.sessions.ctx.logger.warn("Windows 通知等待重试：" + String(error)); }
          }
        }
      }

      if (row.needs_context) {
        const rowSessionId = String(row.session_id ?? "");
        const isContextStillNeeded = () => db.runInTransaction(tx =>
          Boolean(tx.prepare("SELECT needs_context FROM plugin_notice_delivery WHERE event_id=? AND version=?").get(...args)?.needs_context));
        const shouldCancel = () => !isContextStillNeeded()
          || !this.channelPolicy(nowUtcIso(this.clock)).allowSoul
          || this.isRetiredOwnerBindingSession(rowSessionId);
        if (shouldCancel()) {
          db.runInTransaction(tx => tx.prepare("UPDATE plugin_notice_delivery SET needs_context=0 WHERE event_id=? AND version=?").run(...args));
        } else {
          try {
            const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(this.deadlineMs)]);
            for (let attempt = 0; attempt < 2; attempt++) {
              if (shouldCancel()) {
                db.runInTransaction(tx => tx.prepare("UPDATE plugin_notice_delivery SET needs_context=0 WHERE event_id=? AND version=?").run(...args));
                break;
              }
              const expectedBinding = db.runInTransaction(tx => bindingInTx(tx)?.binding_version ?? null);
              const liveSession = this.sessions.id() || await abortable(this.sessions.ensure(), signal);
              let cancelledDuringResolve = false;
              let sessionRotatedDuringResolve = false;
              const ok = await this.sessions.injectWhenIdle(liveSession, body, urgentSource(event), signal, () => {
                // Re-check live DB needs_context, channel policy, binding version and active session right before agent.inject() (P1).
                const curBinding = db.runInTransaction(tx => bindingInTx(tx)?.binding_version ?? null);
                if (shouldCancel() || (expectedBinding !== null && curBinding !== expectedBinding)) {
                  cancelledDuringResolve = true;
                  return false;
                }
                if (this.sessions.id() !== liveSession) {
                  sessionRotatedDuringResolve = true;
                  return false;
                }
                return true;
              });
              if (ok) {
                db.runInTransaction(tx => tx.prepare("UPDATE plugin_notice_delivery SET needs_context=0, session_id=? WHERE event_id=? AND version=?")
                  .run(liveSession, ...args));
                break;
              }
              if (cancelledDuringResolve || shouldCancel()) {
                db.runInTransaction(tx => tx.prepare("UPDATE plugin_notice_delivery SET needs_context=0 WHERE event_id=? AND version=?").run(...args));
                break;
              }
              if (!sessionRotatedDuringResolve) break;
            }
          } catch (error) { this.sessions.ctx.logger.warn("主会话等待补记：" + String(error)); }
        }
      }
    }
  }
  async close() { this.stop.abort(); await Promise.allSettled([this.active]); }
}
