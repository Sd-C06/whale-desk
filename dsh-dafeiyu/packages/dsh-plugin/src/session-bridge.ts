import { buildBoundedLedgerJson, type LivingSoul } from "./living-soul.js";
import { randomUUID } from "node:crypto";
import { assertText, DafeiyuError, invalid, nowUtcIso, toBeijingDate, type ArchiveService, type Clock, type LedgerQueryService,
  type OutboxService, type OwnerBinding, type OwnerChannel, type OwnerChatBridge, type OwnerInboundRequest,
  type OwnerInboundResult, type PolicySchedulerService, type SharedTodo, type SqliteTx, type StateDb, type TokenUsage } from "@dafeiyu/contracts";
import { formatTurnUsageKey } from "@dafeiyu/memory";
import type { MeteredScheduler } from "@dafeiyu/scheduler";
import { message, plainText, type Agent, type Block, type Host, type HostApi, type SessionEvent, type Source } from "./host.js";
import { tokenUsage, type MeteredUsage } from "./llm-bridge.js";
import { bindingInTx, lastOwnerActivityInTx, recordOwnerActivityInTx, storedChatMessages } from "./store.js";
import { evidenceRule, loadPersona, toolGuidance } from "./persona.js";
import { beijingMinute } from "./reminders.js";
import { INTERNAL_USER_KINDS, soulTimelineDetails } from "./soul-timeline.js";
import type { ServicesSnapshot } from "./service-supervisor.js";
import type { SoulRuntimeSettings } from "./settings.js";
import { gapReview, monitored, usageToday, type SoulScheduler } from "./soul-data.js";
import type { SoulChatAttachmentInput, SoulChatAttachmentSummary, SoulChatSnapshot, SoulQueuedItem } from "./soul-chat-types.js";
import { DEFAULT_SOUL_PRESET_ID } from "./soul-native-bridge.js";

export const queuedReply = "正在处理你桌面的问题，稍后回复你";
export interface RoomActivityDetail {
  busy: boolean;
  tool: string | null;
  pose?: "study" | "phone" | "work";
  foreground: boolean;
  channel: "panel" | "room" | "user-rpc" | "clawbot" | "internal" | "unknown" | null;
  unavailable?: boolean;
}
const STUDY_MEMORY_ACTIONS = new Set(["upsert", "remember", "diary", "confirm"]);
class TurnEndedWithoutReply extends Error {}

const CANONICAL_MEM_REF = /记忆#((?:lm_[A-Za-z0-9_-]+|diary_\d{4}-\d{2}-\d{2}))/g;
const INJECTED_LINE_HEADER = /^\[记忆#((?:lm_[A-Za-z0-9_-]+|diary_\d{4}-\d{2}-\d{2}))\|/gm;
export function extractCanonicalMemoryRefs(text: string): string[] {
  // Match frontend AssistantText line-based ``` fence rules + inline code stripping so code examples never trigger reinforcement.
  const proseLines: string[] = [];
  let inFence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (!inFence) proseLines.push(line);
  }
  const prose = proseLines.join("\n").replace(/`[^`\n]+`/g, " ");
  const found = new Set<string>();
  for (const m of prose.matchAll(CANONICAL_MEM_REF)) if (m[1]) found.add(m[1]);
  return [...found];
}

function injectedMemoryIdsForTurn(agent: Agent, requestId: string | undefined, channel: string): string[] {
  if (!requestId) return [];
  const ids = new Set<string>();
  const scanHeaders = (text: string) => {
    for (const m of text.matchAll(INJECTED_LINE_HEADER)) if (m[1]) ids.add(m[1]);
  };
  // For legacy entries written before `channel` existed on dafeiyu-living-memory, only match if this requestId maps unambiguously to a single channel.
  const ownerChannelsForReq = new Set<string>();
  for (const e of agent.session.log) {
    if (e.type === "user/message" && e.data.source?.requestId === requestId &&
        (e.data.source.kind === "dafeiyu-panel" || e.data.source.kind === "dafeiyu-owner")) {
      ownerChannelsForReq.add(e.data.source.kind);
    }
  }
  const legacyAllowed = ownerChannelsForReq.size === 1 && ownerChannelsForReq.has(channel);
  const matchesTurn = (s: Source | undefined) =>
    s?.kind === "dafeiyu-living-memory" && s.requestId === requestId && (s.channel ? s.channel === channel : legacyAllowed);
  for (const e of agent.session.log) {
    if (e.type === "agent/inbox/spliced") {
      for (const m of e.data.inserted ?? []) {
        if (matchesTurn(m.source)) scanHeaders(plainText(m.content));
      }
    } else if (e.type === "user/message" && matchesTurn(e.data.source)) {
      scanHeaders(plainText(e.data.content));
    }
  }
  return [...ids];
}

function sameSource(a: Source | undefined, b: Source) {
  return a?.kind === b.kind && a.requestId === b.requestId && a.eventId === b.eventId && a.version === b.version;
}

// Tool continuations inherit the initiating turn's origin. Silent seeds may be consumed in the same turn.
export function recordOwnerStep(scheduler: PolicySchedulerService & Partial<Pick<MeteredScheduler, "recordSoulChat">>,
  session: Agent["session"], event: SessionEvent) {
  if (!scheduler.recordSoulChat || event.type !== "assistant/message" || event.data.interrupted ||
      event.seq === undefined || event.time === undefined) return;
  let owner = false;
  for (let i = event.seq - 1; i >= 0; i--) {
    const previous = session.log[i];
    if (!previous || previous.type === "turn/start") break;
    if (previous.type !== "user/message") continue;
    const kind = previous.data.source?.kind;
    if (kind && (INTERNAL_USER_KINDS.has(kind) || kind === "dafeiyu-ledger" || kind === "dafeiyu-activity-report")) continue;
    owner = kind === "dafeiyu-panel" || kind === "dafeiyu-owner" || kind === "user-rpc" || kind === "user";
    break;
  }
  if (!owner) return;
  const route = event.data.message?.source;
  scheduler.recordSoulChat(session.id, event.seq, new Date(event.time).toISOString(),
    route && "provider" in route ? route.provider + "/" + route.model : null, tokenUsage(event.data.usage) ?? undefined);
}

// Read only the turn that actually accepted this source. Another desktop turn can finish first.
function turnResult(agent: Agent, source: Source) {
  let seen = false, turn: number | undefined, text = "", lastNonEmpty = "", usage: MeteredUsage | null = null, missingUsage = false;
  for (const { type, data } of agent.session.log) {
    if (type === "turn/start") { turn = data.turn; seen = false; text = ""; lastNonEmpty = ""; usage = null; missingUsage = false; }
    if (type === "user/message" && sameSource(data.source, source)) seen = true;
    if (seen && type === "assistant/message" && data.turn === turn) {
      const interrupted = Boolean(data.interrupted || (data.message as { interrupted?: boolean } | undefined)?.interrupted);
      if (!interrupted) {
        const stepText = plainText(data.message?.content);
        text = stepText;
        if (stepText) lastNonEmpty = stepText;
      }
      const step = tokenUsage(data.usage);
      if (!step) missingUsage = true;
      else if (!usage) usage = step;
      else usage = { prompt_tokens: usage.prompt_tokens + step.prompt_tokens,
        completion_tokens: usage.completion_tokens + step.completion_tokens, total_tokens: usage.total_tokens + step.total_tokens,
        cache_hit_tokens: usage.cache_hit_tokens === null || step.cache_hit_tokens === null ? null : usage.cache_hit_tokens + step.cache_hit_tokens,
        cache_miss_tokens: usage.cache_miss_tokens === null || step.cache_miss_tokens === null ? null : usage.cache_miss_tokens + step.cache_miss_tokens };
    }
    if (seen && type === "turn/end" && data.turn === turn) {
      if (data.reason?.kind === "cancelled" || data.reason?.kind === "aborted")
        return { text: text || lastNonEmpty || "已停止本次生成。", usage, completed: false };
      if (data.reason?.kind !== "completed" || !text) throw new TurnEndedWithoutReply("DSH turn ended without a reply");
      return { text, usage: missingUsage ? null : usage, completed: true };
    }
  }
  return null;
}
export interface TurnAnswer { text: string; usage: TokenUsage | null; completed?: boolean }
export interface TurnContextHints {
  lastOwnerAt?: number | null;
  openMineTodos?: number;
  unreadUrgent?: number;
  origin?: "panel" | "room" | "clawbot";
  blocks?: Block[];
}
export class OwnerSessions {
  private creating?: Promise<string>;
  private locked = new Set<string>();
  get persona() { return this.living?.persona() ?? loadPersona(this.config.soul_persona_file); }
  constructor(readonly ctx: Host, readonly api: HostApi, readonly db: StateDb, readonly cwd: string,
    private readonly config: { soul_preset?: string; soul_persona_file?: string } = {}, readonly living?: LivingSoul) {}
  id() { return this.db.runInTransaction(tx => bindingInTx(tx)?.session_id ??
    (tx.prepare("SELECT session_id FROM plugin_session WHERE id=1").get()?.session_id as string | undefined)); }
  async ensure(): Promise<string> {
    const id = this.id();
    if (id) return id;
    return this.creating ??= this.create().finally(() => { this.creating = undefined; });
  }
  lockSession(id: string) { this.locked.add(id); }
  unlockSession(id: string) { this.locked.delete(id); }
  async prepareSession() {
    const hasPresets = Boolean(this.ctx.get?.("agentPresets"));
    const create = async (preset?: string) => this.ctx.sessionController.create(
      preset
        ? (hasPresets ? { cwd: this.cwd, agentPreset: preset } : { cwd: this.cwd, preset })
        : { cwd: this.cwd },
    );
    const desiredPreset = this.config.soul_preset ?? (hasPresets ? DEFAULT_SOUL_PRESET_ID : undefined);
    const { sessionId } = desiredPreset
      ? await create(desiredPreset).catch(() => create())
      : await create();
    const agent = await this.agent(sessionId);
    agent.inject(message(this.api, this.persona.prompt, { kind: "dafeiyu-soul-persona" }));
    return agent;
  }
  async create() {
    const agent = await this.prepareSession();
    const sessionId = agent.session.id;
    await this.flush(agent.session);
    this.db.runInTransaction(tx => tx.prepare("INSERT OR REPLACE INTO plugin_session VALUES(1,?)").run(sessionId));
    return sessionId;
  }
  async flush(session: Agent["session"]) {
    if (await this.ctx.sessions.flush(session) === false) throw new Error("DSH session was not persisted");
  }
  busy(agent: Agent) { return agent.status !== "idle" || this.locked.has(agent.session.id); }
  async agent(id: string) {
    const resolved = await this.ctx.sessionController.resolveAgent(id);
    if ("error" in resolved) throw resolved.error;
    return resolved.agent;
  }
  private settleMemoryUsage(id: string, agent: Agent, source: Source, result: TurnAnswer | null, injectedIds?: string[], userBody?: string, signal?: AbortSignal) {
    if (!result?.completed || !this.living) return;
    if (source.kind !== "dafeiyu-panel" && source.kind !== "dafeiyu-owner") return;
    const turnKey = {
      session_id: id,
      channel: source.kind,
      request_id: source.requestId ?? id + ":" + agent.session.log.length,
    };
    let allowedIds: string[];
    if (injectedIds !== undefined) {
      allowedIds = injectedIds;
    } else {
      const fromDb = source.requestId ? this.living.memory.injectedIdsForTurn(turnKey) : [];
      allowedIds = fromDb.length ? fromDb : injectedMemoryIdsForTurn(agent, source.requestId, source.kind);
    }
    if (allowedIds.length) {
      const allowed = new Set(allowedIds);
      const cited = extractCanonicalMemoryRefs(result.text).filter(key => allowed.has(key));
      if (cited.length) this.living.memory.markUsed(cited, this.living.now(), turnKey);
    }
    if (userBody && !signal?.aborted) {
      void this.living.harvestTurn({
        sessionId: id,
        channel: source.kind,
        requestId: source.requestId,
        userText: userBody,
        assistantText: result.text,
        signal,
      }).catch(() => {});
    }
  }
  settleNativeTurn(id: string, session: Agent["session"], requestId: string, replyText: string, injectedIds: string[], userBody: string) {
    if (!this.living) return;
    const turnKey = {
      session_id: id,
      channel: "user-rpc",
      request_id: requestId || id + ":" + session.log.length,
    };
    const allowedIds = injectedIds.length ? injectedIds : this.living.memory.injectedIdsForTurn(turnKey);
    if (allowedIds.length) {
      const allowed = new Set(allowedIds);
      const cited = extractCanonicalMemoryRefs(replyText).filter(key => allowed.has(key));
      if (cited.length) this.living.memory.markUsed(cited, this.living.now(), turnKey);
    }
    if (userBody) {
      void this.living.harvestTurn({
        sessionId: id,
        channel: "user-rpc",
        requestId,
        userText: userBody,
        assistantText: replyText,
      }).catch(() => {});
    }
  }
  async tryTurn(id: string, body: string, source: Source, admitted: (replayed: boolean) => void | boolean, signal: AbortSignal,
    hints?: TurnContextHints): Promise<TurnAnswer | null> {
    const agent = await abortable(this.agent(id), signal);
    signal.throwIfAborted();
    const cached = turnResult(agent, source);
    if (cached) {
      if (admitted(true) === false) return null;
      await this.flush(agent.session);
      this.settleMemoryUsage(id, agent, source, cached, undefined, body, signal);
      return cached;
    }
    if (this.busy(agent)) return null;
    this.locked.add(id);
    try {
      const alreadyQueued = agent.session.log.some(e => e.type === "agent/inbox/spliced" &&
        e.data.inserted?.some(m => sameSource(m.source, source)));
      if (admitted(alreadyQueued) === false) return null;
      const missing = [evidenceRule, toolGuidance].filter(rule => !agent.session.log.some(e =>
        e.data.inserted?.some(m => m.source?.kind === "dafeiyu-soul-persona" && plainText(m.content).includes(rule)) ||
        (e.type === "user/message" && e.data.source?.kind === "dafeiyu-soul-persona" && plainText(e.data.content).includes(rule))));
      let ids: string[] | undefined = alreadyQueued ? undefined : [];
      if (!alreadyQueued && this.living && (source.kind === "dafeiyu-panel" || source.kind === "dafeiyu-owner")) {
        const prompt = this.persona.prompt;
        const last = agent.session.log.findLast(e => e.data.inserted?.some(m => m.source?.kind === "dafeiyu-soul-persona") ||
          (e.type === "user/message" && e.data.source?.kind === "dafeiyu-soul-persona"));
        const prior = last?.data.inserted?.findLast(m => m.source?.kind === "dafeiyu-soul-persona")?.content ?? last?.data.content;
        if (plainText(prior) !== prompt) agent.inject(message(this.api, prompt, { kind: "dafeiyu-soul-persona" }));
        const presence = this.living.presence(hints);
        if (presence.line) agent.inject(message(this.api, presence.line, { kind: "dafeiyu-presence", requestId: source.requestId, channel: source.kind }));
        const turnKeyStr = source.requestId ? formatTurnUsageKey({ session_id: id, channel: source.kind, request_id: source.requestId }) : undefined;
        const context = this.living.context(body, this.living.now(), turnKeyStr);
        ids = context.ids;
        if (context.text) agent.inject(message(this.api, context.text, { kind: "dafeiyu-living-memory", requestId: source.requestId, channel: source.kind }));
      } else if (missing.length) agent.inject(message(this.api, missing.join("\n"), { kind: "dafeiyu-soul-persona" }));
      if (!alreadyQueued) {
        const blocks = hints?.blocks?.length ? hints.blocks : [{ type: "text", text: body }];
        agent.followup(this.api.createUserMessage({ content: blocks, source }));
      }
      await abortable(agent.whenIdle(), signal);
      await this.flush(agent.session);
      const result = turnResult(agent, source);
      this.settleMemoryUsage(id, agent, source, result, ids, body, signal);
      return result ?? Promise.reject(new Error("Missing owner session reply"));
    } finally { this.locked.delete(id); }
  }
  async injectWhenIdle(id: string, body: string, source: Source, signal: AbortSignal, beforeInject?: () => boolean) {
    const agent = await abortable(this.agent(id), signal);
    signal.throwIfAborted();
    if (beforeInject && !beforeInject()) return false;
    if (this.busy(agent)) return false;
    if (!agent.session.log.some(e => e.type === "agent/inbox/spliced" &&
      e.data.inserted?.some(m => sameSource(m.source, source) && plainText(m.content) === body))) {
      agent.inject(message(this.api, body, source));
    }
    await this.flush(agent.session);
    return true;
  }
}
export function abortable<T>(task: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    if (signal.aborted) aborted();
    else signal.addEventListener("abort", aborted, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}

interface BridgeOptions {
  getSoulSettings?: () => SoulRuntimeSettings;
  scheduler?: SoulScheduler;
  archive?: ArchiveService;
  getServiceSnapshot?: () => ServicesSnapshot | undefined;
}
const circled = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩"];
function itemNum(index: number) { return circled[index] ?? String(index + 1) + "."; }

function formatDueBeijing(dueIso: string | null, nowIso: string, todayBj: string, isOpen = true): string {
  if (!dueIso) return "还没定时间";
  const parsed = Date.parse(dueIso);
  if (!Number.isFinite(parsed)) return "时间待核对";
  const bjMin = beijingMinute(dueIso);
  const dueDay = bjMin.slice(0, 10);
  const hhmm = bjMin.slice(11, 16);
  const overdue = isOpen && parsed < Date.parse(nowIso);
  const tomorrowBj = toBeijingDate(new Date(Date.parse(nowIso) + 86_400_000).toISOString());
  const dateLabel = dueDay === todayBj ? "今天 " + hhmm
    : dueDay === tomorrowBj ? "明天 " + hhmm
    : "北京时间 " + bjMin;
  return overdue ? "已逾期 · " + dateLabel : dateLabel;
}

function sortTodosForReply(todos: SharedTodo[]): SharedTodo[] {
  return [...todos].sort((a, b) => {
    const ta = a.due_at ? Date.parse(a.due_at) : Infinity;
    const tb = b.due_at ? Date.parse(b.due_at) : Infinity;
    if (ta !== tb) return ta - tb;
    if (a.priority !== b.priority) return a.priority === "high" ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
}

function fastReply(text: string, ledger: LedgerQueryService, day: string, nowIso: string, health: () => string) {
  const q = text.trim().replace(/[？?。！!]+$/u, "");
  if (/^(?:今天的?|我的?|本人)?待办(?:有哪些|是什么|有什么)?$/u.test(q)) {
    const todos = sortTodosForReply(ledger.listTodos({ ownership: "mine", status: "open" }));
    if (!todos.length) return "待办栏空啦，我先趴一会儿。";
    const timedCount = todos.filter(t => t.due_at).length;
    const lead = "我翻了下台账，还有 " + todos.length + " 件本人待办" +
      (timedCount ? "，最赶的排在前面：" : "，都还没定具体截止时间：");
    const lines = todos.map((t, i) => itemNum(i) + " " + t.title +
      (t.priority === "high" ? "（高优）" : "") + " · " + formatDueBeijing(t.due_at, nowIso, day, true));
    return [lead, ...lines].join("\n");
  }
  if (/^(?:今天的?|今日|台账)?(?:有什么)?(?:概览|活动|安排)(?:有哪些|是什么)?$/u.test(q)) {
    const overview = ledger.getDailyOverview(day);
    if (!overview.matters.length && !overview.todos.length && !overview.conflicts.length)
      return "今天台账里还没有活动、待办或冲突，先歇一会儿吧。";
    const lines: string[] = [];
    if (overview.matters.length) {
      lines.push("今天台账记着 " + overview.matters.length + " 项事项：");
      overview.matters.forEach((m, i) => {
        const tag = m.status === "cancelled" ? "【已取消】" : m.status === "completed" ? "【已完成】"
          : m.schedule_status === "rescheduled" ? "【已改期】" : "";
        lines.push(itemNum(i) + " " + tag + m.title + (m.summary ? " · " + m.summary : ""));
      });
    }
    if (overview.todos.length) {
      const sorted = sortTodosForReply(overview.todos);
      lines.push("相关待办 " + sorted.length + " 件：");
      sorted.forEach((t, i) => {
        const statusTag = t.status === "done" ? "【已完成】" : t.status === "dismissed" ? "【已忽略】" : "";
        lines.push(itemNum(i) + " " + statusTag + t.title + " · " + formatDueBeijing(t.due_at, nowIso, day, t.status === "open"));
      });
    }
    if (overview.conflicts.length) {
      lines.push("未决冲突 " + overview.conflicts.length + " 条：");
      overview.conflicts.forEach((c, i) => lines.push(itemNum(i) + " " + c.description));
    }
    return lines.join("\n");
  }
  if (/^(?:有哪些)?未决冲突$/u.test(q)) {
    const conflicts = ledger.listConflicts("open");
    if (!conflicts.length) return "现在没有未决冲突，台账都对得上。";
    return ["翻到 " + conflicts.length + " 条还没拍板的冲突：", ...conflicts.map((c, i) => itemNum(i) + " " + c.description)].join("\n");
  }
  if (/^(?:系统(?:健康)?体检|收件与服务状态|后台服务状态)$/u.test(q)) return health();
  return null;
}
interface QueueResult { reply: string; queued?: true }
type QueueSource = "clawbot" | "panel";
interface Waiter { admitted: boolean; resolve(result: QueueResult): void; reject(err: unknown): void }
export class SessionBridge implements OwnerChatBridge {
  private bindingWork: Promise<unknown> = Promise.resolve();
  private active?: Promise<void>;
  private readonly waiting = new Map<string, Waiter>();
  private readonly inflight = new Map<string, Promise<QueueResult>>();
  private running?: { session: string; key: string; source: QueueSource; origin: "panel" | "room" | "clawbot" };
  private readonly abort = new AbortController();
  constructor(readonly sessions: OwnerSessions, readonly ledger: LedgerQueryService, readonly outbox: OutboxService,
    readonly clock: Clock, private readonly busyOverride?: number, private readonly opts: BridgeOptions = {}) {}
  get busyMs() { return this.busyOverride ?? (this.opts.getSoulSettings?.().busy_ack_seconds ?? 5) * 1000; }
  private quickReply(text: string, day: string, nowIso: string, force = false) {
    if (!force && this.opts.getSoulSettings?.().fast_reply_enabled === false) return null;
    return fastReply(text, this.ledger, day, nowIso, () => {
      const { scheduler, archive } = this.opts;
      const policies = scheduler?.listPolicies().filter(monitored) ?? [];
      const unread = archive?.listCaptureGaps ? gapReview({ archive, db: this.db, clock: this.clock }).gaps().length : "未知";
      const issues = this.outbox.listOutboxStatus({}).filter(i => ["failed", "expired", "unknown", "waiting_context"].includes(i.status));
      const snapshot = this.opts.getServiceSnapshot?.();
      const unavailable = snapshot?.services.filter(item => !item.running).map(item => item.name) ?? [];
      const checkedAt = snapshot?.checked_at ? (Number.isFinite(Date.parse(snapshot.checked_at)) ? "北京时间 " + beijingMinute(snapshot.checked_at) : snapshot.checked_at) : "";
      const services = snapshot ? "上次检查（" + checkedAt + "）后台服务运行 " + snapshot.running_count + "/" +
        snapshot.total_count + (unavailable.length ? "，未就绪：" + unavailable.join("、") : "") + "。"
        : "后台服务暂无检查记录，可打开「后台服务」查看实时状态。";
      return ["系统健康体检（本地记录）", services, "未读断档 " + unread + "，异常投递 " + issues.length + "。",
        "已监控 " + policies.length + " 个会话，待整理 " + policies.reduce((n, p) => n + p.backlog_count, 0)
          + " 条，预算暂停 " + policies.filter(p => p.status === "budget_paused").length + " 个。",
        "今日用量 " + usageToday(scheduler, day).total_tokens + " Token。"].join("\n");
    });
  }
  quickReplyText(text: string): string {
    const now = nowUtcIso(this.clock);
    return this.quickReply(text, toBeijingDate(now), now, true) ?? "暂未查到对应台账内容。";
  }
  private get db() { return this.sessions.db; }
  getBinding() { return this.db.runInTransaction(bindingInTx); }
  private currentPresence(lastOwnerOverride?: number | null) {
    if (!this.sessions.living) return undefined;
    const bindingVersion = this.getBinding()?.binding_version ?? 0;
    const { lastOwnerAt, unreadUrgent } = this.db.runInTransaction(tx => {
      const last = lastOwnerOverride !== undefined ? lastOwnerOverride : (lastOwnerActivityInTx(tx, bindingVersion)?.last_owner_at ?? null);
      const hasDesktop = Boolean(tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='notify_desktop_items'").get());
      const unread = hasDesktop ? Number(tx.prepare("SELECT count(*) AS n FROM notify_desktop_items WHERE urgency='urgent' AND read_at IS NULL").get()?.n ?? 0) : 0;
      return { lastOwnerAt: last, unreadUrgent: unread };
    });
    const openMineTodos = this.ledger.listTodos({ ownership: "mine", status: "open" }).length;
    return this.sessions.living.presence({ lastOwnerAt, openMineTodos, unreadUrgent, now: this.clock.now().getTime() });
  }
  private withBinding<T>(fn: () => Promise<T>) {
    const work = this.bindingWork.then(() => { this.abort.signal.throwIfAborted(); return fn(); });
    this.bindingWork = work.catch(() => {});
    return work;
  }
  async openMainSession(renew: boolean) {
    if (!renew) return this.withBinding(async () => ({ session_id: await this.sessions.ensure() }));
    const rotate = async () => {
      if (this.db.runInTransaction(tx => tx.prepare("SELECT 1 FROM plugin_owner_queue LIMIT 1").get()))
        throw new DafeiyuError("SESSION_BUSY", "请等待已排队的主人请求完成", true);
      const old = this.sessions.id();
      const previous = old ? await this.sessions.agent(old) : undefined;
      if (previous && this.sessions.busy(previous))
        throw new DafeiyuError("SESSION_BUSY", "主会话正在处理请求", true);
      const agent = await this.sessions.prepareSession();
      const sessionId = agent.session.id;
      const day = toBeijingDate(nowUtcIso(this.clock));
      const includeLedger = this.opts.getSoulSettings?.().auto_inject_ledger_on_renew !== false;
      let partial_continuity = false;
      try {
        if (this.sessions.living) {
          const capsule = this.sessions.living.buildContinuityCapsule(this.ledger, { day, includeLedger, now: this.clock.now().getTime() });
          if (includeLedger && capsule.ledgerSummaryJson)
            agent.inject(message(this.sessions.api, capsule.ledgerSummaryJson, { kind: "dafeiyu-ledger" }));
          if (capsule.continuityText)
            agent.inject(message(this.sessions.api, capsule.continuityText, { kind: "dafeiyu-continuity" }));
        } else if (includeLedger) {
          agent.inject(message(this.sessions.api, buildBoundedLedgerJson(this.ledger, day), { kind: "dafeiyu-ledger" }));
        }
      } catch {
        partial_continuity = true;
      }
      await this.sessions.flush(agent.session);
      if (this.sessions.id() !== old || (previous && this.sessions.busy(previous)))
        throw new DafeiyuError("SESSION_BUSY", "主会话已切换或正在处理请求", true);
      this.db.runInTransaction(tx => {
        if (tx.prepare("SELECT 1 FROM plugin_owner_queue LIMIT 1").get())
          throw new DafeiyuError("SESSION_BUSY", "请等待已排队的主人请求完成", true);
        tx.prepare("INSERT OR REPLACE INTO plugin_session VALUES(1,?)").run(sessionId);
        tx.prepare("UPDATE notify_clawbot_bindings SET session_id=? WHERE active=1").run(sessionId);
        const binding = bindingInTx(tx);
        if (old && binding) tx.prepare("INSERT OR REPLACE INTO plugin_previous_main VALUES(?,?)").run(old, binding.binding_version);
      });
      this.sessions.living?.senses.endSession();
      return partial_continuity ? { session_id: sessionId, partial_continuity: true } : { session_id: sessionId };
    };
    return this.withBinding(rotate);
  }
  bindOwnerChannel(channel: OwnerChannel) {
    const bind = async () => {
      assertText(channel.account_id, "account_id"); assertText(channel.owner_id, "owner_id");
      const old = this.getBinding();
      if (old?.account_id === channel.account_id && old.owner_id === channel.owner_id)
        return { ok: true as const, session_id: old.session_id, binding_version: old.binding_version };
      if (old && this.db.runInTransaction(tx => tx.prepare("SELECT 1 FROM plugin_owner_queue WHERE source='panel' LIMIT 1").get()))
        throw new DafeiyuError("SESSION_BUSY", "请等待桌面对话完成", true);
      const id = old ? await this.sessions.create() : await this.sessions.ensure();
      const version = (old?.binding_version ?? 0) + 1;
      this.db.runInTransaction(tx => {
        tx.prepare("UPDATE notify_clawbot_bindings SET active=0 WHERE active=1").run();
        tx.prepare("INSERT INTO notify_clawbot_bindings(account_id,owner_id,session_id,binding_version,active,created_at) VALUES(?,?,?,?,1,?)")
          .run(channel.account_id, channel.owner_id, id, version, nowUtcIso(this.clock));
        tx.prepare("DELETE FROM plugin_owner_queue WHERE source='clawbot' AND binding_version<>?").run(version);
        // Rebind to a different owner (v1 -> v2) isolates prior owner's pending context & binding notifications.
        if (old) {
          tx.prepare("UPDATE plugin_notice_delivery SET needs_context=0, needs_binding=0 WHERE needs_context=1 OR needs_binding=1").run();
        }
        // First bind (v0 -> v1) shares the same desktop session and inherits prior desktop activity; rebind (v1 -> v2) isolates strictly.
        if (!old) {
          const prev0 = lastOwnerActivityInTx(tx, 0);
          if (prev0) recordOwnerActivityInTx(tx, version, prev0.last_owner_at, prev0.last_source, prev0.last_request_id);
        }
      });
      return { ok: true as const, session_id: id, binding_version: version };
    };
    return this.withBinding(bind);
  }
  private cache(tx: SqliteTx, b: OwnerBinding, request: string, reply: string, fastText?: string) {
    tx.prepare(`INSERT OR REPLACE INTO notify_clawbot_inbound_cache(request_id,account_id,sender_id,session_id,reply_text,created_at,fast_user_text)
      VALUES(?,?,?,?,?,?,?)`).run(request, b.account_id, b.owner_id, b.session_id, reply, nowUtcIso(this.clock), fastText ?? null);
  }
  private queue(tx: SqliteTx, session: string): SoulQueuedItem[] {
    return tx.prepare("SELECT request_id,source,body FROM plugin_owner_queue WHERE session_id=? ORDER BY rowid").all(session)
      .filter(r => this.running?.key !== JSON.stringify([session, r.source, r.request_id]))
      .map(r => ({ request_id: String(r.request_id), source: r.source as QueueSource, text: String(r.body) }));
  }
  async cancelChat(opts: { request_id?: string; clear_queue?: boolean } = {}) {
    if (opts.request_id !== undefined) assertText(opts.request_id, "request_id");
    const session = this.sessions.id();
    if (!session) return { ok: true, cancelled: false, cleared_count: 0 };
    const agent = await this.sessions.agent(session);
    if (session !== this.sessions.id()) throw new DafeiyuError("SESSION_BUSY", "主会话已切换", true);
    const stop = opts.request_id === undefined && agent.status !== "idle";
    if (stop && !agent.cancel) throw new DafeiyuError("UPSTREAM_UNAVAILABLE", "当前宿主不支持停止生成", false);
    const reply = "已撤回排队消息。";
    const removed = this.db.runInTransaction(tx => {
      const items = this.queue(tx, session).filter(item => opts.request_id !== undefined
        ? item.request_id === opts.request_id : opts.clear_queue === true);
      if (opts.request_id && items.length > 1)
        throw new DafeiyuError("AMBIGUOUS_TARGET", "桌面和微信有同号排队消息，无法单独撤回", false);
      const b = bindingInTx(tx);
      for (const item of items) {
        tx.prepare("DELETE FROM plugin_owner_queue WHERE session_id=? AND source=? AND request_id=?")
          .run(session, item.source, item.request_id);
        if (item.source === "panel") {
          tx.prepare("UPDATE plugin_panel_messages SET reply_text=?, replied_at=? WHERE session_id=? AND request_id=?")
            .run(reply, nowUtcIso(this.clock), session, item.request_id);
        } else if (b?.session_id === session) this.cache(tx, b, item.request_id, reply);
      }
      return items;
    });
    for (const item of removed)
      this.waiting.get(JSON.stringify([session, item.source, item.request_id]))?.resolve({ reply });
    if (stop) await agent.cancel!({ kind: "user" });
    return { ok: true, cancelled: stop || removed.length > 0, cleared_count: removed.length };
  }
  async compactMainSession() {
    return this.withBinding(async () => {
      const id = this.sessions.id();
      if (!id) throw new DafeiyuError("INVALID_ARGUMENT", "请先打开大肥鱼主会话", false);
      const agent = await this.sessions.agent(id);
      if (this.sessions.busy(agent) || this.db.runInTransaction(tx => tx.prepare("SELECT 1 FROM plugin_owner_queue LIMIT 1").get()))
        throw new DafeiyuError("SESSION_BUSY", "请等待主会话和排队消息处理完成后再压缩", true);
      const service = this.sessions.ctx.get?.("compaction");
      if (!service?.compactNow) throw new DafeiyuError("UPSTREAM_UNAVAILABLE", "当前 DSH 宿主不支持手动压缩上下文", false);
      // Hold session lock across compaction AND continuity injection so queued messages wait until capsule lands.
      this.sessions.lockSession(id);
      let shouldPump = false;
      try {
        const result = await service.compactNow(agent, this.abort.signal);
        let partial_continuity = false;
        if (result !== null) {
          const canInject = this.sessions.id() === id && agent.status === "idle";
          if (!canInject) {
            partial_continuity = true;
          } else if (this.sessions.living) {
            try {
              const day = toBeijingDate(nowUtcIso(this.clock));
              const includeLedger = this.opts.getSoulSettings?.().auto_inject_ledger_on_renew !== false;
              const capsule = this.sessions.living.buildContinuityCapsule(this.ledger, { day, includeLedger, now: this.clock.now().getTime() });
              if (capsule.continuityText) agent.inject(message(this.sessions.api, capsule.continuityText, { kind: "dafeiyu-continuity" }));
            } catch {
              partial_continuity = true;
            }
          }
        }
        await this.sessions.flush(agent.session);
        shouldPump = Boolean(this.db.runInTransaction(tx => tx.prepare("SELECT 1 FROM plugin_owner_queue LIMIT 1").get()));
        return {
          ok: true,
          compacted: result !== null,
          compacted_count: result?.shadowedSeqs?.length ?? 0,
          compacted_tokens: result?.shadowedTokenCount ?? null,
          ...(partial_continuity && { partial_continuity: true }),
        };
      } finally {
        this.sessions.unlockSession(id);
        if (shouldPump && !this.abort.signal.aborted) void this.pump().catch(() => {});
      }
    });
  }
  async roomActivityDetail(): Promise<RoomActivityDetail> {
    const id = this.sessions.id();
    if (!id) return { busy: false, tool: null, foreground: false, channel: null };
    const agent = await this.sessions.agent(id);
    const busy = this.sessions.busy(agent);
    if (!busy) return { busy: false, tool: null, foreground: false, channel: null };
    const log = agent.session.log;
    const start = log.findLastIndex(e => e.type === "turn/start" || e.type === "turn/end");
    const turn = log.slice(Math.max(0, start));
    const { active_tools } = soulTimelineDetails({ ...agent.session, log: turn }, []);
    const active = active_tools.at(-1);
    const tool = this.opts.getSoulSettings?.().show_tool_traces === false ? null : active?.label ?? null;

    let channel: RoomActivityDetail["channel"] = null;
    let foreground = false;
    if (this.running?.session === id) {
      if (this.running.source === "panel") {
        channel = this.running.origin === "room" ? "room" : "panel";
        foreground = true;
      } else {
        channel = "clawbot";
        foreground = false;
      }
    } else {
      let sawInternal = false;
      for (let i = turn.length - 1; i >= 0; i--) {
        const e = turn[i];
        if (e.type !== "user/message") continue;
        const src = e.data.source;
        const kind = src?.kind;
        if (kind && (INTERNAL_USER_KINDS.has(kind) || kind === "dafeiyu-ledger" || kind === "dafeiyu-activity-report")) {
          sawInternal = true;
          continue;
        }
        if (kind === "dafeiyu-panel") {
          channel = (src as { origin?: string } | undefined)?.origin === "room" ? "room" : "panel";
          foreground = true;
        } else if (kind === "user-rpc" || kind === "user") {
          channel = "user-rpc";
          foreground = true;
        } else if (kind === "dafeiyu-owner") {
          channel = "clawbot";
          foreground = false;
        } else {
          channel = "unknown";
          foreground = false;
        }
        break;
      }
      if (channel === null) channel = sawInternal ? "internal" : "unknown";
    }

    let activeAction: string | undefined;
    if (active) {
      for (let i = turn.length - 1; i >= 0 && activeAction === undefined; i--) {
        const e = turn[i];
        if (e.type !== "assistant/message") continue;
        const blocks = Array.isArray(e.data.message?.content) ? e.data.message.content : (Array.isArray(e.data.content) ? e.data.content : []);
        for (let j = blocks.length - 1; j >= 0; j--) {
          const b = blocks[j] as { type?: string; id?: string; toolCallId?: string; name?: string; toolName?: string; arguments?: unknown; input?: unknown; args?: unknown };
          if (b?.type !== "tool-call" && b?.type !== "tool_use") continue;
          const bId = b.id ?? b.toolCallId;
          const bName = b.name ?? b.toolName ?? "";
          if ((bId && bId === active.id) || (!bId && bName === active.name)) {
            let rawArgs = b.arguments ?? b.input ?? b.args;
            if (typeof rawArgs === "string") {
              try { rawArgs = JSON.parse(rawArgs); } catch { rawArgs = null; }
            }
            if (rawArgs && typeof rawArgs === "object" && "action" in rawArgs && typeof (rawArgs as { action?: unknown }).action === "string") {
              activeAction = (rawArgs as { action: string }).action;
            }
            break;
          }
        }
      }
    }

    let pose: RoomActivityDetail["pose"];
    if (active) {
      if (active.name === "dafeiyu_memory" || /(?:^|_)memory$/i.test(active.name)) {
        if (activeAction && STUDY_MEMORY_ACTIONS.has(activeAction)) pose = "study";
      } else if (active.name !== "dafeiyu_activity_diary" && /(?:write|save|record)[_-]?diary|写日记|写手账|记手账/i.test(active.name)) {
        pose = "study";
      } else if (/send_message|reply|回消息|回复消息/i.test(active.name)) {
        pose = "phone";
      }
    }
    if (!pose && channel === "clawbot") pose = "phone";
    return { busy, tool, ...(pose ? { pose } : {}), foreground, channel };
  }
  async roomActivity() {
    const detail = await this.roomActivityDetail();
    return detail.pose ? { busy: detail.busy, tool: detail.tool, pose: detail.pose } : { busy: detail.busy, tool: detail.tool };
  }
  // A targeted lookup also finds fast replies and turns outside the native history window.
  getPanelReceipt(request_id: string) {
    const session_id = this.sessions.id() ?? null;
    const row = session_id && this.db.runInTransaction(tx => tx.prepare(
      "SELECT reply_text,fast_path FROM plugin_panel_messages WHERE session_id=? AND request_id=?"
    ).get(session_id, request_id));
    return { session_id, request_id, found: !!row, queued: !!row && row.reply_text === null,
      reply: row ? row.reply_text : null, fast_path: !!row && !!row.fast_path };
  }

  async getSoulChatSnapshot(): Promise<SoulChatSnapshot> {
    const session_id = this.sessions.id() ?? null;
    const persona_name = this.sessions.persona.name;
    const presence = this.currentPresence();
    if (!session_id) return { session_id, persona_name, busy: false, queued_count: 0, messages: [], ...(presence && { presence }) };
    const agent = await this.sessions.agent(session_id);
    const { queued_items, stored } = this.db.runInTransaction(tx =>
      ({ queued_items: this.queue(tx, session_id), stored: storedChatMessages(tx, session_id) }));
    const { messages, active_tools, trigger_origins } = soulTimelineDetails(agent.session, stored);
    const traces = this.opts.getSoulSettings?.().show_tool_traces !== false;
    if (!traces) for (const m of messages) delete m.tools;
    const busy = this.sessions.busy(agent);
    const ctx = this.sessions.ctx;
    const route = ctx.agentDefaultModel?.currentSelection?.();
    return { session_id, persona_name, busy, queued_count: queued_items.length, queued_items, messages, trigger_origins,
      active_tools: traces ? active_tools : [], current_model: route ? { provider: route.provider, model: route.model } : null,
      can_cancel: busy && !!agent.cancel, can_compact: !busy && !queued_items.length && !!ctx.get?.("compaction")?.compactNow,
      today_tokens: usageToday(this.opts.scheduler, toBeijingDate(nowUtcIso(this.clock))).soul_chat_tokens,
      ...(presence && { presence }) };
  }
  async sendPanelMessage(
    input: { text?: string; request_id?: string; attachments?: SoulChatAttachmentInput[] },
    sendOpts?: { origin?: "panel" | "room"; expected_session_id?: string },
  ) {
    const rawText = typeof input.text === "string" ? input.text.trim() : "";
    const rawAtts = input.attachments === undefined ? [] : input.attachments;
    if (!Array.isArray(rawAtts)) invalid("attachments 必须是数组");
    if (!rawText && !rawAtts.length) invalid("请输入消息内容或至少附带一个图片/文本附件");
    if (rawAtts.length > 6) invalid("单次最多附带 6 个附件（最多 4 张图片、2 个文本文件）");
    const request_id = input.request_id ?? "panel-" + randomUUID();
    assertText(request_id, "request_id");

    // Pre-validate attachments strictly before touching DB or attachment storage
    const ALLOWED_IMG = new Set(["image/png", "image/jpeg", "image/webp"]);
    const MAX_IMG_BYTES = 6 * 1024 * 1024;
    const MAX_TXT_BYTES = 32 * 1024;
    let imgCount = 0;
    let txtCount = 0;
    const parsedImages: { name: string; mediaType: string; data: Uint8Array }[] = [];
    const parsedTexts: { name: string; content: string; bytes: number }[] = [];
    for (const att of rawAtts) {
      if (!att || typeof att !== "object" || Array.isArray(att)) invalid("附件项格式无效");
      const rawName = typeof att.name === "string" ? att.name.trim().replace(/[\\/:*?"<>|\r\n\0]+/g, "_") : "";
      const cleanName = rawName.slice(0, 120) || (att.kind === "image" ? "image.png" : "note.txt");
      if (att.kind === "image") {
        if (++imgCount > 4) invalid("单次最多发送 4 张图片");
        const mt = typeof att.media_type === "string" ? att.media_type.trim().toLowerCase() : "";
        if (!ALLOWED_IMG.has(mt)) invalid("图片仅支持 PNG、JPEG 或 WebP 格式");
        if (typeof att.data_base64 !== "string" || !att.data_base64.trim()) invalid("图片内容不能为空");
        const stripped = att.data_base64.trim().replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
        if (!/^[A-Za-z0-9+/=\s]+$/.test(stripped)) invalid("图片 Base64 编码格式无效");
        const buf = Buffer.from(stripped, "base64");
        if (!buf.byteLength) invalid("图片内容为空");
        if (buf.byteLength > MAX_IMG_BYTES) invalid("单张图片不能超过 6 MB");
        parsedImages.push({ name: cleanName, mediaType: mt, data: new Uint8Array(buf) });
      } else if (att.kind === "text") {
        if (++txtCount > 2) invalid("单次最多附带 2 个文本文件");
        if (typeof att.content !== "string") invalid("文本附件内容必须是字符串");
        const bytes = Buffer.byteLength(att.content, "utf8");
        if (bytes === 0) invalid("文本附件内容不能为空");
        if (bytes > MAX_TXT_BYTES) invalid("单个文本附件不能超过 32 KB");
        parsedTexts.push({ name: cleanName, content: att.content, bytes });
      } else {
        invalid("附件类型仅支持 image 或 text");
      }
    }

    const displayText = rawText || `（已附 ${rawAtts.length} 个附件）`;
    const deadline = performance.now() + this.busyMs;
    const origin = sendOpts?.origin === "room" ? "room" : "panel";
    const { session_id, response, fast_path } = await this.withBinding(async () => {
      const session_id = await this.sessions.ensure();
      this.abort.signal.throwIfAborted();
      if (sendOpts?.expected_session_id && sendOpts.expected_session_id !== session_id) {
        throw new DafeiyuError("CONFLICT", "主会话已切换，请重新核对后再发送", false);
      }
      const now = nowUtcIso(this.clock);
      const nowMs = Date.parse(now);
      const previous = this.db.runInTransaction(tx => tx.prepare(
        "SELECT * FROM plugin_panel_messages WHERE session_id=? AND request_id=?").get(session_id, request_id));
      if (previous && previous.user_text !== displayText)
        throw new DafeiyuError("INVALID_ARGUMENT", "同一请求编号对应不同的消息", false);

      let reply: string | null = previous ? previous.reply_text as string | null : null;
      if (!previous) {
        let summaries: SoulChatAttachmentSummary[] | undefined;
        let payloadJson: string | null = null;
        if (parsedImages.length || parsedTexts.length) {
          const blocks: Block[] = [];
          const summaryList: SoulChatAttachmentSummary[] = [];
          const textParts = [rawText || "请结合附带的图片或文本内容回答我。"];
          for (const t of parsedTexts) {
            textParts.push(`[附件文本：${t.name}]\n${t.content}\n[/附件文本]`);
            summaryList.push({ kind: "text", name: t.name, media_type: "text/plain", bytes: t.bytes });
          }
          blocks.push({ type: "text", text: textParts.join("\n\n") });
          if (parsedImages.length) {
            const attSvc = this.sessions.ctx.get?.("attachments");
            if (!attSvc?.saveImage) {
              throw new DafeiyuError("UPSTREAM_UNAVAILABLE", "当前 DSH 宿主未启用图片附件服务，暂时无法发送图片", false);
            }
            for (const img of parsedImages) {
              const savedRef = await attSvc.saveImage({ data: img.data, mediaType: img.mediaType, name: img.name });
              blocks.push({ type: "image", attachment: savedRef });
              summaryList.push({
                kind: "image",
                name: savedRef.name || img.name,
                media_type: savedRef.mediaType,
                bytes: savedRef.bytes,
                width: savedRef.width,
                height: savedRef.height,
                attachment_id: savedRef.attachmentId,
              });
            }
          }
          summaries = summaryList;
          payloadJson = JSON.stringify({ blocks });
        } else {
          reply = this.quickReply(displayText, toBeijingDate(now), now);
        }
        const attJson = summaries?.length ? JSON.stringify(summaries) : null;
        this.db.runInTransaction(tx => {
          const bVer = bindingInTx(tx)?.binding_version ?? 0;
          const prevAt = lastOwnerActivityInTx(tx, bVer)?.last_owner_at ?? null;
          recordOwnerActivityInTx(tx, bVer, nowMs, origin, request_id);
          const hasAttCol = Boolean(tx.prepare("SELECT 1 FROM pragma_table_info('plugin_panel_messages') WHERE name='attachments_json'").get());
          if (hasAttCol) {
            tx.prepare("INSERT INTO plugin_panel_messages(session_id,request_id,user_text,reply_text,fast_path,created_at,replied_at,attachments_json) VALUES(?,?,?,?,?,?,?,?)")
              .run(session_id, request_id, displayText, reply, Number(reply !== null), now, reply === null ? null : now, attJson);
          } else {
            tx.prepare("INSERT INTO plugin_panel_messages(session_id,request_id,user_text,reply_text,fast_path,created_at,replied_at) VALUES(?,?,?,?,?,?,?)")
              .run(session_id, request_id, displayText, reply, Number(reply !== null), now, reply === null ? null : now);
          }
          if (reply === null) this.enqueue(tx, session_id, "panel", request_id, displayText, undefined, prevAt, origin, payloadJson);
        });
      }
      const response: Promise<QueueResult> = reply !== null ? Promise.resolve({ reply }) :
        this.awaitTurn(session_id, "panel", request_id, deadline);
      return { session_id, response, fast_path: previous ? !!previous.fast_path : reply !== null };
    });
    return { ok: true as const, session_id, request_id, fast_path, ...await response };
  }
  async sendOwnerMessage(req: OwnerInboundRequest): Promise<OwnerInboundResult> {
    this.abort.signal.throwIfAborted();
    const deadline = performance.now() + this.busyMs;
    const b = this.getBinding();
    if (!b || req.account_id !== b.account_id || req.sender_id !== b.owner_id)
      throw new DafeiyuError("FORBIDDEN_BINDING", "Sender does not match owner binding", false);
    for (const field of ["request_id", "message_id", "text"] as const) assertText(req[field], field);
    const result = (reply: string) => ({ ok: true as const, session_id: b.session_id, request_id: req.request_id, reply });
    const old = this.db.runInTransaction(tx => tx.prepare(`SELECT reply_text,session_id FROM notify_clawbot_inbound_cache
      WHERE (session_id=? OR session_id IN (SELECT session_id FROM plugin_previous_main WHERE binding_version=?))
      AND request_id=? AND account_id=? AND sender_id=?`).get(b.session_id, b.binding_version, req.request_id, req.account_id, req.sender_id));
    if (old) return { ...result(String(old.reply_text)), session_id: String(old.session_id) };
    const work = this.inflight.get(JSON.stringify([b.session_id, "clawbot", req.request_id]));
    if (work) return result((await work).reply);
    const now = nowUtcIso(this.clock);
    const nowMs = Date.parse(now);
    const quick = this.quickReply(req.text, toBeijingDate(now), now);
    if (quick) {
      this.db.runInTransaction(tx => {
        recordOwnerActivityInTx(tx, b.binding_version, nowMs, "clawbot", req.request_id);
        this.cache(tx, b, req.request_id, quick, req.text);
      });
      return result(quick);
    }
    this.db.runInTransaction(tx => {
      const prevAt = lastOwnerActivityInTx(tx, b.binding_version)?.last_owner_at ?? null;
      recordOwnerActivityInTx(tx, b.binding_version, nowMs, "clawbot", req.request_id);
      this.enqueue(tx, b.session_id, "clawbot", req.request_id, req.text, b.binding_version, prevAt, "clawbot");
    });
    return result((await this.awaitTurn(b.session_id, "clawbot", req.request_id, deadline, b)).reply);
  }
  private enqueue(tx: SqliteTx, session: string, source: QueueSource, request: string, body: string, version?: number,
    priorOwnerAt: number | null = null, origin: "panel" | "room" | "clawbot" = source, payloadJson: string | null = null) {
    const hasPayload = Boolean(tx.prepare("SELECT 1 FROM pragma_table_info('plugin_owner_queue') WHERE name='payload_json'").get());
    if (hasPayload) {
      tx.prepare(`INSERT OR IGNORE INTO plugin_owner_queue(session_id,source,request_id,body,binding_version,prior_owner_at,origin,payload_json)
        VALUES(?,?,?,?,?,?,?,?)`).run(session, source, request, body, version ?? null, priorOwnerAt, origin, payloadJson);
    } else {
      tx.prepare(`INSERT OR IGNORE INTO plugin_owner_queue(session_id,source,request_id,body,binding_version,prior_owner_at,origin)
        VALUES(?,?,?,?,?,?,?)`).run(session, source, request, body, version ?? null, priorOwnerAt, origin);
    }
  }
  private awaitTurn(session: string, source: QueueSource, request: string, deadline: number, binding?: OwnerBinding) {
    const key = JSON.stringify([session, source, request]);
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const answer = Promise.withResolvers<QueueResult>();
    const waiter = { admitted: this.running?.key === key, resolve: answer.resolve, reject: answer.reject };
    this.waiting.set(key, waiter);
    const timer = setTimeout(() => {
      if (waiter.admitted) return;
      try {
        this.db.runInTransaction(tx => {
          const row = tx.prepare("UPDATE plugin_owner_queue SET acknowledged=1 WHERE session_id=? AND source=? AND request_id=?").run(session, source, request);
          if (!row.changes) throw new DafeiyuError("SESSION_BUSY", "会话绑定已切换", true);
          if (binding) this.cache(tx, binding, request, queuedReply);
        });
        answer.resolve({ reply: queuedReply, queued: true });
      } catch (error) { answer.reject(error); }
    }, Math.max(0, deadline - performance.now() - Math.min(75, this.busyMs / 50)));
    const response = answer.promise.finally(() => { clearTimeout(timer); this.waiting.delete(key); this.inflight.delete(key); });
    this.inflight.set(key, response);
    void this.pump().catch(answer.reject);
    return response;
  }
  private pumpAgain = false;
  pump() {
    if (this.active) {
      this.pumpAgain = true;
      return this.active;
    }
    this.active = (async () => {
      try {
        do {
          this.pumpAgain = false;
          await this.processQueue();
        } while (this.pumpAgain && !this.abort.signal.aborted);
      } finally {
        this.active = undefined;
      }
    })();
    return this.active;
  }
  private async processQueue() {
    while (!this.abort.signal.aborted) {
      const b = this.getBinding();
      const session = this.sessions.id();
      if (!session) return;
      const row = this.db.runInTransaction(tx => tx.prepare(`SELECT * FROM plugin_owner_queue WHERE session_id=?
        AND (source='panel' OR binding_version=?) ORDER BY rowid LIMIT 1`).get(session, b?.binding_version ?? null));
      if (!row) return;
      const request = String(row.request_id);
      const source = row.source as QueueSource;
      const key = JSON.stringify([session, source, request]);
      let withdrawn = false;
      const origin = row.origin === "room" || row.origin === "clawbot" ? row.origin : "panel";
      let queuedBlocks: Block[] | undefined;
      if (typeof row.payload_json === "string" && row.payload_json) {
        try {
          const parsed = JSON.parse(row.payload_json) as { blocks?: Block[] };
          if (Array.isArray(parsed.blocks) && parsed.blocks.length) queuedBlocks = parsed.blocks;
        } catch { /* ignore malformed payload */ }
      }
      const baseHints: TurnContextHints | undefined = this.sessions.living ? (() => {
        const lastOwnerAt = row.prior_owner_at === null || row.prior_owner_at === undefined ? null : Number(row.prior_owner_at);
        const unreadUrgent = this.db.runInTransaction(tx => {
          const hasDesktop = Boolean(tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='notify_desktop_items'").get());
          return hasDesktop ? Number(tx.prepare("SELECT count(*) AS n FROM notify_desktop_items WHERE urgency='urgent' AND read_at IS NULL").get()?.n ?? 0) : 0;
        });
        const openMineTodos = this.ledger.listTodos({ ownership: "mine", status: "open" }).length;
        return { lastOwnerAt, openMineTodos, unreadUrgent, origin, ...(queuedBlocks ? { blocks: queuedBlocks } : {}) };
      })() : (queuedBlocks ? { blocks: queuedBlocks } : undefined);
      const hints = baseHints;
      const answer = await this.sessions.tryTurn(session, String(row.body),
        { kind: source === "panel" ? "dafeiyu-panel" : "dafeiyu-owner", requestId: request, ...(origin === "room" ? { origin: "room" } : {}) },
        () => {
          if (!this.db.runInTransaction(tx => tx.prepare(
            "SELECT 1 FROM plugin_owner_queue WHERE session_id=? AND source=? AND request_id=?").get(session, source, request))) {
            withdrawn = true;
            return false;
          }
          this.running = { session, key, source, origin };
          const waiter = this.waiting.get(key);
          if (waiter) waiter.admitted = true;
        }, this.abort.signal, hints).catch(error => {
          if (error instanceof TurnEndedWithoutReply) return { text: "桌面主会话已结束本次处理，未生成答复。请查看会话记录。", usage: null };
          this.waiting.get(key)?.reject(error); throw error;
        }).finally(() => { this.running = undefined; });
      if (withdrawn) continue;
      if (!answer) return;
      this.db.runInTransaction(tx => {
        const key = [session, source, request];
        const queued = tx.prepare("SELECT acknowledged FROM plugin_owner_queue WHERE session_id=? AND source=? AND request_id=?").get(...key);
        if (!queued) return;
        if (source === "panel") {
          tx.prepare("UPDATE plugin_panel_messages SET reply_text=?,replied_at=? WHERE session_id=? AND request_id=?")
            .run(answer.text, nowUtcIso(this.clock), session, request);
        } else if (!b || bindingInTx(tx)?.binding_version !== b.binding_version) return;
        else if (queued.acknowledged) {
          this.outbox.enqueueInTx(tx, { event_id: "owner-reply:" + request, version: 1, route: "clawbot", ...b,
            body: answer.text, available_at: nowUtcIso(this.clock), expires_at: new Date(this.clock.now().getTime() + 86400000).toISOString() });
        } else this.cache(tx, b, request, answer.text);
        tx.prepare("DELETE FROM plugin_owner_queue WHERE session_id=? AND source=? AND request_id=?").run(...key);
      });
      this.waiting.get(key)?.resolve({ reply: answer.text });
    }
  }
  async close() {
    this.abort.abort(new Error("DSH plugin unloaded"));
    for (const waiter of this.waiting.values()) waiter.reject(this.abort.signal.reason);
    await Promise.allSettled([this.active, this.bindingWork, ...this.inflight.values()]);
  }
}
