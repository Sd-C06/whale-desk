import { randomUUID } from "node:crypto";
import {
  assertInteger,
  invalid,
  toBeijingDate,
  type Clock,
  type LedgerQueryService,
  type OutboxService,
  type PolicySchedulerService,
  type SharedTodo,
  type StateDb,
} from "@dafeiyu/contracts";
type ConflictItem = ReturnType<LedgerQueryService["listConflicts"]>[number];
import { beijingMinute } from "./reminders.js";
import { isInQuietHours, type ProactiveSettings, type UrgentRuleSettings } from "./settings.js";
import { monitored } from "./soul-data.js";
import { bindingInTx } from "./store.js";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const MISSED_WINDOW_MINUTES = 60;
const FOLLOWUP_COOLDOWN_MS = 120 * 60_000;
const BRIEF_MERGE_MINUTES = 60;
const EVAL_INTERVAL_MS = 60_000;
const MAX_FOLLOWUP_ITEMS = 4;

export type ProactiveCardKind = "morning" | "evening" | "followup";
export type ProactiveCardStatus = "active" | "snoozed" | "dismissed" | "expired" | "resolved";

export interface ProactiveTodoRef {
  todo_id: string;
  due_at: string;
  stage: "pre4h" | "overdue2h";
}

export interface ProactiveCardMeta {
  todo_refs?: ProactiveTodoRef[];
  todo_count?: number;
  conflict_count?: number;
  backlog_total?: number;
  backlog_scopes?: number;
  done_today?: number;
  has_todos?: boolean;
  has_conflicts?: boolean;
  preview_at_bj?: string;
  polished?: boolean;
  clawbot_enqueued?: boolean;
}

export interface ProactiveCard {
  card_id: string;
  dedup_key: string;
  kind: ProactiveCardKind;
  biz_date_bj: string;
  title: string;
  body: string;
  meta: ProactiveCardMeta;
  status: ProactiveCardStatus;
  snooze_until: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProactivePreview {
  preview: true;
  kind: "morning" | "evening";
  biz_date_bj: string;
  generated_at: string;
  generated_at_bj: string;
  title: string;
  body: string;
  has_content: boolean;
  meta: ProactiveCardMeta;
}

export interface ProactiveSnapshot {
  now_ms: number;
  now_iso: string;
  today_bj: string;
  tomorrow_bj: string;
  due_today: SharedTodo[];
  due_tomorrow: SharedTodo[];
  overdue: SharedTodo[];
  high_soon: SharedTodo[];
  overdue_followup: SharedTodo[];
  high_open: SharedTodo[];
  undated_open: SharedTodo[];
  all_mine_open: SharedTodo[];
  done_today: number;
  conflicts: ConflictItem[];
  backlog_total: number;
  backlog_scopes: { name: string; count: number }[];
}

export interface ComposedCard {
  kind: ProactiveCardKind;
  title: string;
  body: string;
  hasContent: boolean;
  meta: ProactiveCardMeta;
  coveredTodoIds: string[];
}

export function canonicalDueIso(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function beijingWallToMs(dayBj: string, hhmm: string): number {
  return Date.parse(`${dayBj}T${hhmm}:00+08:00`);
}

function resolveBriefWindow(nowMs: number, hhmm: string): { bizDateBj: string; targetMs: number; elapsedMs: number } {
  const todayBj = toBeijingDate(new Date(nowMs).toISOString());
  const todayTargetMs = beijingWallToMs(todayBj, hhmm);
  if (nowMs >= todayTargetMs) {
    return { bizDateBj: todayBj, targetMs: todayTargetMs, elapsedMs: nowMs - todayTargetMs };
  }
  const prevTargetMs = todayTargetMs - DAY;
  const prevBj = toBeijingDate(new Date(prevTargetMs).toISOString());
  return { bizDateBj: prevBj, targetMs: prevTargetMs, elapsedMs: nowMs - prevTargetMs };
}

function isWithinBriefMergeWindow(nowMs: number, hhmm: string): boolean {
  const todayBj = toBeijingDate(new Date(nowMs).toISOString());
  const center = beijingWallToMs(todayBj, hhmm);
  const windowMs = BRIEF_MERGE_MINUTES * 60_000;
  return Math.abs(nowMs - center) <= windowMs
    || Math.abs(nowMs - (center - DAY)) <= windowMs
    || Math.abs(nowMs - (center + DAY)) <= windowMs;
}

function clip(text: string, max: number): string {
  const chars = [...text.trim()];
  return chars.length <= max ? chars.join("") : chars.slice(0, Math.max(0, max - 1)).join("") + "…";
}

function formatDueCompact(dueIso: string | null | undefined, todayBj: string, tomorrowBj: string): string {
  const canonical = canonicalDueIso(dueIso);
  if (!canonical) return "未定时间";
  const bj = beijingMinute(canonical);
  const day = bj.slice(0, 10);
  const hm = bj.slice(11, 16);
  if (day === todayBj) return "今天 " + hm;
  if (day === tomorrowBj) return "明天 " + hm;
  return Number(day.slice(5, 7)) + "月" + Number(day.slice(8, 10)) + "日 " + hm;
}

function sortByDueAsc(items: SharedTodo[]): SharedTodo[] {
  return [...items].sort((a, b) => {
    const ca = canonicalDueIso(a.due_at);
    const cb = canonicalDueIso(b.due_at);
    const da = ca ? Date.parse(ca) : Infinity;
    const db = cb ? Date.parse(cb) : Infinity;
    if (da !== db) return da - db;
    const pa = a.priority === "high" ? 0 : 1;
    const pb = b.priority === "high" ? 0 : 1;
    return pa - pb || a.todo_id.localeCompare(b.todo_id);
  });
}

function safeParseMeta(raw: unknown): ProactiveCardMeta {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as ProactiveCardMeta : {};
  } catch {
    return {};
  }
}

function rowToCard(row: Record<string, unknown>): ProactiveCard {
  return {
    card_id: String(row.card_id),
    dedup_key: String(row.dedup_key),
    kind: String(row.kind) as ProactiveCardKind,
    biz_date_bj: String(row.biz_date_bj),
    title: String(row.title),
    body: String(row.body),
    meta: safeParseMeta(row.meta_json),
    status: String(row.status) as ProactiveCardStatus,
    snooze_until: row.snooze_until ? String(row.snooze_until) : null,
    expires_at: row.expires_at ? String(row.expires_at) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function followupTodoKey(ref: ProactiveTodoRef): string {
  return `followup:${ref.todo_id}:${ref.due_at}:${ref.stage}`;
}

/**
 * Pure deterministic composer shared by live proactive cards and zero-side-effect previews.
 * Uses actual validated todo due_at timestamps (never matter updated_at). Never invokes LLM or external channels.
 */
export function composeProactiveCard(
  kind: ProactiveCardKind,
  snap: ProactiveSnapshot,
  opts: {
    backlogEnabled?: boolean;
    followupRefs?: ProactiveTodoRef[];
    extraFollowupCount?: number;
    personaName?: string;
    preview?: boolean;
    bizDateBj?: string;
    doneCountOverride?: number;
  } = {},
): ComposedCard {
  const backlogEnabled = opts.backlogEnabled !== false;
  const backlogTotal = backlogEnabled ? snap.backlog_total : 0;
  const backlogScopes = backlogEnabled ? snap.backlog_scopes : [];
  const conflictCount = snap.conflicts.length;
  const displayDay = opts.bizDateBj ?? snap.today_bj;
  const doneCount = opts.doneCountOverride ?? snap.done_today;

  if (kind === "morning") {
    const title = `晨间小报 · ${Number(displayDay.slice(5, 7))}月${Number(displayDay.slice(8, 10))}日`;
    const highlights: string[] = [];
    const seenTodos = new Set<string>();
    const pushTodo = (t: SharedTodo, tag: string) => {
      if (highlights.length >= 3 || seenTodos.has(t.todo_id)) return;
      seenTodos.add(t.todo_id);
      const due = formatDueCompact(t.due_at, snap.today_bj, snap.tomorrow_bj);
      highlights.push(`· [${tag}] ${clip(t.title, 34)}（${due}）`);
    };
    for (const t of snap.overdue) pushTodo(t, "已逾期");
    for (const t of snap.due_today.filter(t => t.priority === "high")) pushTodo(t, "今日高优");
    for (const t of snap.due_today) pushTodo(t, "今日截止");
    for (const t of snap.high_open) pushTodo(t, "高优待办");

    const lines: string[] = [];
    const summaryBits: string[] = [];
    if (snap.overdue.length) summaryBits.push(`逾期 ${snap.overdue.length} 件`);
    if (snap.due_today.length) summaryBits.push(`今日截止 ${snap.due_today.length} 件`);
    if (snap.high_open.length) summaryBits.push(`高优开放 ${snap.high_open.length} 件`);
    if (conflictCount) summaryBits.push(`未决冲突 ${conflictCount} 条`);
    if (backlogTotal > 0) summaryBits.push(`待整理消息 ${backlogTotal} 条`);

    const hasContent = summaryBits.length > 0;
    if (!hasContent) {
      return {
        kind,
        title,
        body: "早安，我翻了一圈台账：今天没有到期的本人待办，也没有未决冲突或积压，安心按自己的节奏来就好。",
        hasContent: false,
        coveredTodoIds: [],
        meta: {
          todo_count: 0,
          conflict_count: 0,
          backlog_total: 0,
          backlog_scopes: 0,
          has_todos: false,
          has_conflicts: false,
          ...(opts.preview ? { preview_at_bj: beijingMinute(snap.now_iso) } : {}),
        },
      };
    }

    lines.push(`早安，我先帮你理好了今早要留心的事：${summaryBits.join("，")}。`);
    if (highlights.length) lines.push(...highlights);
    if (conflictCount) {
      const first = snap.conflicts[0];
      lines.push(`· [待确认冲突] ${clip(first.description || first.field_name, 40)}${conflictCount > 1 ? ` 等 ${conflictCount} 条` : ""}`);
    }
    if (backlogTotal > 0 && backlogScopes.length) {
      const top = backlogScopes.slice(0, 2).map(s => `${clip(s.name, 14)}(${s.count})`).join("、");
      lines.push(`· [群聊积压] ${top}${backlogScopes.length > 2 ? ` 等 ${backlogScopes.length} 个会话` : ""}`);
    }
    return {
      kind,
      title,
      body: lines.join("\n"),
      hasContent: true,
      coveredTodoIds: [...seenTodos],
      meta: {
        todo_count: snap.overdue.length + snap.due_today.length + snap.high_open.filter(t => !snap.overdue.includes(t) && !snap.due_today.includes(t)).length,
        conflict_count: conflictCount,
        backlog_total: backlogTotal,
        backlog_scopes: backlogScopes.length,
        has_todos: snap.all_mine_open.length > 0,
        has_conflicts: conflictCount > 0,
        ...(opts.preview ? { preview_at_bj: beijingMinute(snap.now_iso) } : {}),
      },
    };
  }

  if (kind === "evening") {
    const title = `晚间复盘 · ${Number(displayDay.slice(5, 7))}月${Number(displayDay.slice(8, 10))}日`;
    const remainingToday = [...snap.overdue, ...snap.due_today];
    const hasContent = doneCount > 0 || remainingToday.length > 0 || snap.due_tomorrow.length > 0 || conflictCount > 0 || backlogTotal > 0;
    if (!hasContent) {
      return {
        kind,
        title,
        body: "晚上好，今天没有遗留的到期事项，明天也暂未排入临期待办，可以早点歇着啦。",
        hasContent: false,
        coveredTodoIds: [],
        meta: {
          done_today: 0,
          todo_count: 0,
          conflict_count: 0,
          backlog_total: 0,
          backlog_scopes: 0,
          has_todos: false,
          has_conflicts: false,
          ...(opts.preview ? { preview_at_bj: beijingMinute(snap.now_iso) } : {}),
        },
      };
    }

    const bits: string[] = [];
    if (doneCount > 0) bits.push(`今日划掉 ${doneCount} 项待办`);
    if (remainingToday.length) bits.push(`遗留/逾期 ${remainingToday.length} 项`);
    if (snap.due_tomorrow.length) bits.push(`明日到期 ${snap.due_tomorrow.length} 项`);
    if (conflictCount) bits.push(`未决冲突 ${conflictCount} 条`);
    if (backlogTotal > 0) bits.push(`待整理消息 ${backlogTotal} 条`);
    const lines = [`晚上好，今晚台账盘点：${bits.join("，")}。`];
    const covered = new Set<string>();
    for (const t of remainingToday.slice(0, 2)) {
      covered.add(t.todo_id);
      const due = formatDueCompact(t.due_at, snap.today_bj, snap.tomorrow_bj);
      lines.push(`· [未清] ${clip(t.title, 34)}（${due}）`);
    }
    for (const t of snap.due_tomorrow.slice(0, 2)) {
      covered.add(t.todo_id);
      const due = formatDueCompact(t.due_at, snap.today_bj, snap.tomorrow_bj);
      lines.push(`· [明日] ${clip(t.title, 34)}（${due}）`);
    }
    if (conflictCount) {
      lines.push(`· [待确认冲突] ${clip(snap.conflicts[0].description || snap.conflicts[0].field_name, 40)}${conflictCount > 1 ? ` 等 ${conflictCount} 条` : ""}`);
    }
    if (backlogTotal > 0 && backlogScopes.length) {
      const top = backlogScopes.slice(0, 2).map(s => `${clip(s.name, 14)}(${s.count})`).join("、");
      lines.push(`· [群聊积压] ${top}`);
    }
    return {
      kind,
      title,
      body: lines.join("\n"),
      hasContent: true,
      coveredTodoIds: [...covered],
      meta: {
        done_today: doneCount,
        todo_count: remainingToday.length + snap.due_tomorrow.length,
        conflict_count: conflictCount,
        backlog_total: backlogTotal,
        backlog_scopes: backlogScopes.length,
        has_todos: snap.all_mine_open.length > 0,
        has_conflicts: conflictCount > 0,
        ...(opts.preview ? { preview_at_bj: beijingMinute(snap.now_iso) } : {}),
      },
    };
  }

  // Followup card merging up to MAX_FOLLOWUP_ITEMS eligible highSoon (4h pre-due) and overdueFollowup (2h overdue) todos.
  const refs = (opts.followupRefs ?? []).slice(0, MAX_FOLLOWUP_ITEMS);
  const byId = new Map(snap.all_mine_open.map(t => [t.todo_id, t]));
  const lines: string[] = [];
  const validRefs: ProactiveTodoRef[] = [];
  for (const ref of refs) {
    const t = byId.get(ref.todo_id);
    if (!t || canonicalDueIso(t.due_at) !== ref.due_at) continue;
    validRefs.push(ref);
    const label = ref.stage === "pre4h" ? "临近高优" : "已逾期超过 2 小时";
    lines.push(`· [${label}] ${clip(t.title, 36)}（截止 ${formatDueCompact(ref.due_at, snap.today_bj, snap.tomorrow_bj)}）`);
  }
  const extra = Math.max(0, opts.extraFollowupCount ?? 0);
  if (extra > 0) lines.push(`· 另有 ${extra} 项待办未展开，可点「查看待办」查看全部`);
  const hasContent = validRefs.length > 0;
  return {
    kind: "followup",
    title: validRefs.length > 1 ? `待办轻轻提醒（${validRefs.length} 项）` : "待办轻轻提醒",
    body: hasContent
      ? `我盯着台账看了一眼，有 ${validRefs.length} 件本人待办想提前/顺手提醒你：\n${lines.join("\n")}`
      : "",
    hasContent,
    coveredTodoIds: validRefs.map(r => r.todo_id),
    meta: {
      todo_refs: validRefs,
      todo_count: validRefs.length + extra,
      conflict_count: 0,
      backlog_total: 0,
      has_todos: hasContent,
      has_conflicts: false,
    },
  };
}

export type ProactivePolisher = (input: {
  kind: ProactiveCardKind;
  biz_date_bj: string;
  title: string;
  facts_summary: string;
  mood_label?: string;
}) => Promise<{ text: string; usage?: { total_tokens: number } | null } | null>;

const POLISH_RESERVE_TOKENS = 256;
const POLISH_FORBIDDEN_RE = /[\r\n\0@「“"『]|原话|聊天记录|客服|人工智能|作为\s*AI/iu;

export function sanitizePolishedOpener(raw: string, avoidWords: readonly string[] = []): string | null {
  const firstLine = raw.trim().replace(/^```[\s\S]*?\n|```$/g, "").split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine) return null;
  if (POLISH_FORBIDDEN_RE.test(firstLine)) return null;
  // Reject any digits so the LLM opener can NEVER hallucinate or contradict counts, dates, or deadlines.
  if (/[0-9０-９]/u.test(firstLine)) return null;
  let cleaned = firstLine;
  for (const w of avoidWords) {
    if (w && cleaned.includes(w)) return null;
  }
  cleaned = cleaned.replace(/^[·\-*•\s]+/u, "").trim();
  const len = [...cleaned].length;
  if (len < 6 || len > 48) return null;
  if (!/[\u4e00-\u9fff]/u.test(cleaned)) return null;
  return cleaned;
}

export interface ProactiveEngineOptions {
  db: StateDb;
  ledger: LedgerQueryService;
  scheduler?: PolicySchedulerService;
  clock: Clock;
  getProactiveSettings: () => ProactiveSettings;
  getUrgentRules: () => UrgentRuleSettings;
  personaName?: () => string;
  outbox?: OutboxService;
  polisher?: ProactivePolisher;
  getBudgetLimit?: () => number;
  getAvoidWords?: () => readonly string[];
  getMoodLabel?: () => string;
}

export class ProactiveEngine {
  private lastEvalMs = -Infinity;
  private activeTick?: Promise<ProactiveCard[]>;

  constructor(private readonly opts: ProactiveEngineOptions) {}

  private countMineDoneOnDay(dayBj: string, allTodos?: SharedTodo[]): number {
    try {
      const nonMineIds = new Set((allTodos ?? []).filter(t => t.ownership !== "mine").map(t => t.todo_id));
      return this.opts.db.runInTransaction(tx => {
        const hasLife = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='life_completed'").get();
        if (!hasLife) return 0;
        const hasTodos = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='brain_shared_todos'").get();
        const rows = hasTodos
          ? tx.prepare(`SELECT l.todo_id FROM life_completed l
              LEFT JOIN brain_shared_todos t ON t.todo_id = l.todo_id
              WHERE l.day=? AND (t.todo_id IS NULL OR t.ownership='mine')`).all(dayBj)
          : tx.prepare("SELECT todo_id FROM life_completed WHERE day=?").all(dayBj);
        return rows.filter(r => !nonMineIds.has(String(r.todo_id))).length;
      });
    } catch {
      return 0;
    }
  }

  /**
   * 100% read-only local data collector. NEVER writes to SQLite, NEVER calls diary(), aggregate(), recall(), LLM, schedule, toast or Outbox.
   * When anchorDayBj is provided (e.g. a cross-midnight catch-up evening brief), today/tomorrow classification and done_today
   * are anchored consistently to that business date while overdue/stage checks still use exact nowMs.
   */
  collect(nowMs = this.opts.clock.now().getTime(), anchorDayBj?: string): ProactiveSnapshot {
    const nowIso = new Date(nowMs).toISOString();
    const todayBj = anchorDayBj ?? toBeijingDate(nowIso);
    const tomorrowBj = anchorDayBj
      ? toBeijingDate(new Date(beijingWallToMs(anchorDayBj, "12:00") + DAY).toISOString())
      : toBeijingDate(new Date(nowMs + DAY).toISOString());
    const allTodos = this.opts.ledger.listTodos({});
    const mineOpenRaw = allTodos.filter(t => t.status === "open" && t.ownership === "mine");
    const open = sortByDueAsc(mineOpenRaw);

    const due_today: SharedTodo[] = [];
    const due_tomorrow: SharedTodo[] = [];
    const overdue: SharedTodo[] = [];
    const high_soon: SharedTodo[] = [];
    const overdue_followup: SharedTodo[] = [];
    const high_open: SharedTodo[] = [];
    const undated_open: SharedTodo[] = [];

    for (const t of open) {
      const canonicalDue = canonicalDueIso(t.due_at);
      const normalizedTodo = canonicalDue === t.due_at ? t : { ...t, due_at: canonicalDue };
      if (normalizedTodo.priority === "high") high_open.push(normalizedTodo);
      if (!canonicalDue) {
        undated_open.push(normalizedTodo);
        continue;
      }
      const dueMs = Date.parse(canonicalDue);
      const dueDay = toBeijingDate(canonicalDue);
      if (dueMs <= nowMs) {
        overdue.push(normalizedTodo);
        if (nowMs - dueMs >= 2 * HOUR) overdue_followup.push(normalizedTodo);
      } else {
        if (dueDay === todayBj) due_today.push(normalizedTodo);
        else if (dueDay === tomorrowBj) due_tomorrow.push(normalizedTodo);
        const remaining = dueMs - nowMs;
        // High-priority 4h pre-followup strictly avoids reminders.ts's <=1h urgent window.
        if (normalizedTodo.priority === "high" && remaining > HOUR && remaining <= 4 * HOUR) {
          high_soon.push(normalizedTodo);
        }
      }
    }

    const doneToday = this.countMineDoneOnDay(todayBj, allTodos);
    const conflicts = this.opts.ledger.listConflicts("open");
    const policies = this.opts.scheduler?.listPolicies().filter(monitored) ?? [];
    const backlogScopes = policies
      .filter(p => p.backlog_count > 0)
      .sort((a, b) => b.backlog_count - a.backlog_count)
      .map(p => ({ name: p.display_name || p.conversation_id, count: p.backlog_count }));
    const backlogTotal = backlogScopes.reduce((sum, item) => sum + item.count, 0);

    return {
      now_ms: nowMs,
      now_iso: nowIso,
      today_bj: todayBj,
      tomorrow_bj: tomorrowBj,
      due_today,
      due_tomorrow,
      overdue,
      high_soon,
      overdue_followup,
      high_open,
      undated_open,
      all_mine_open: open.map(t => {
        const c = canonicalDueIso(t.due_at);
        return c === t.due_at ? t : { ...t, due_at: c };
      }),
      done_today: doneToday,
      conflicts,
      backlog_total: backlogTotal,
      backlog_scopes: backlogScopes,
    };
  }

  /**
   * Pure read-only preview. Allowed even when proactive.enabled === false.
   * Zero writes across all SQLite tables, zero LLM/schedule/Windows/Outbox/session side effects.
   */
  preview(
    kind: "morning" | "evening",
    nowMs = this.opts.clock.now().getTime(),
    opts: { backlogEnabled?: boolean } = {},
  ): ProactivePreview {
    if (kind !== "morning" && kind !== "evening") invalid("预览类型仅支持 morning 或 evening");
    const snap = this.collect(nowMs);
    const settings = this.opts.getProactiveSettings();
    const composed = composeProactiveCard(kind, snap, {
      backlogEnabled: opts.backlogEnabled ?? settings.backlog_enabled,
      preview: true,
    });
    return {
      preview: true,
      kind,
      biz_date_bj: snap.today_bj,
      generated_at: snap.now_iso,
      generated_at_bj: beijingMinute(snap.now_iso),
      title: composed.title,
      body: composed.body,
      has_content: composed.hasContent,
      meta: composed.meta,
    };
  }

  private hasTables(): boolean {
    return this.opts.db.runInTransaction(tx =>
      Boolean(tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_proactive_cards'").get()),
    );
  }

  private hasLiveCards(): boolean {
    return this.opts.db.runInTransaction(tx =>
      Boolean(tx.prepare("SELECT 1 FROM plugin_proactive_cards WHERE status IN ('active','snoozed') LIMIT 1").get()),
    );
  }

  private isFollowupRefStillValid(ref: ProactiveTodoRef, live: SharedTodo | undefined, nowMs: number): boolean {
    if (!live || live.status !== "open" || live.ownership !== "mine") return false;
    const dueIso = canonicalDueIso(live.due_at);
    if (!dueIso || dueIso !== ref.due_at) return false;
    const dueMs = Date.parse(dueIso);
    if (ref.stage === "pre4h") {
      const rem = dueMs - nowMs;
      return live.priority === "high" && rem > HOUR && rem <= 4 * HOUR;
    }
    return nowMs - dueMs >= 2 * HOUR;
  }

  /**
   * Reconciles expired cards, conditionally wakes snoozed cards (ONLY when enabled & outside quiet hours),
   * and partially or fully reconciles followup cards when todos are completed, dismissed, deprioritized,
   * enter the <=1h reminder window, or are rescheduled.
   */
  reconcileCards(
    nowMs = this.opts.clock.now().getTime(),
    snap?: ProactiveSnapshot,
    opts: { allowWake?: boolean } = {},
  ) {
    if (!this.hasTables() || !this.hasLiveCards()) return;
    const nowIso = new Date(nowMs).toISOString();
    const settings = this.opts.getProactiveSettings();
    const allowWake = opts.allowWake ?? (settings.enabled && !isInQuietHours(this.opts.getUrgentRules(), nowIso));

    const followups = this.opts.db.runInTransaction(tx => {
      tx.prepare(`UPDATE plugin_proactive_cards SET status='expired', updated_at=?
        WHERE status IN ('active','snoozed') AND expires_at IS NOT NULL AND expires_at<=?`).run(nowIso, nowIso);
      if (allowWake) {
        tx.prepare(`UPDATE plugin_proactive_cards SET status='active', snooze_until=NULL, updated_at=?
          WHERE status='snoozed' AND snooze_until IS NOT NULL AND snooze_until<=?`).run(nowIso, nowIso);
      }
      return tx.prepare(`SELECT card_id, meta_json FROM plugin_proactive_cards
        WHERE kind='followup' AND status IN ('active','snoozed')`).all();
    });

    if (!followups.length) return;
    const currentSnap = snap ?? this.collect(nowMs);
    const openById = new Map(currentSnap.all_mine_open.map(t => [t.todo_id, t]));
    this.opts.db.runInTransaction(tx => {
      for (const row of followups) {
        const meta = safeParseMeta(row.meta_json);
        const refs = Array.isArray(meta.todo_refs) ? meta.todo_refs : [];
        if (!refs.length) continue;
        const validRefs = refs.filter(ref => this.isFollowupRefStillValid(ref, openById.get(ref.todo_id), nowMs));
        if (!validRefs.length) {
          tx.prepare("UPDATE plugin_proactive_cards SET status='resolved', snooze_until=NULL, updated_at=? WHERE card_id=?")
            .run(nowIso, String(row.card_id));
        } else if (validRefs.length < refs.length) {
          // Pure composition only — NEVER invoke personaName() inside db.runInTransaction (avoids nested SQLite transactions).
          const recomposed = composeProactiveCard("followup", currentSnap, {
            followupRefs: validRefs,
          });
          tx.prepare("UPDATE plugin_proactive_cards SET title=?, body=?, meta_json=?, updated_at=? WHERE card_id=?")
            .run(recomposed.title, recomposed.body, JSON.stringify(recomposed.meta), nowIso, String(row.card_id));
        }
      }
    });
  }

  listCards(nowMs = this.opts.clock.now().getTime()): { active: ProactiveCard[]; snoozed_count: number; enabled: boolean } {
    const enabled = this.opts.getProactiveSettings().enabled;
    if (!this.hasTables()) return { active: [], snoozed_count: 0, enabled };
    if (!enabled) {
      // Fast zero-overhead exit when disabled (P1-6 / P2-6): never wake or surface proactive cards while off.
      if (this.hasLiveCards()) this.reconcileCards(nowMs, undefined, { allowWake: false });
      return { active: [], snoozed_count: 0, enabled: false };
    }
    const nowIso = new Date(nowMs).toISOString();
    const allowWake = !isInQuietHours(this.opts.getUrgentRules(), nowIso);
    this.reconcileCards(nowMs, undefined, { allowWake });
    return this.opts.db.runInTransaction(tx => {
      const activeRows = tx.prepare(`SELECT * FROM plugin_proactive_cards
        WHERE status='active' ORDER BY created_at DESC, rowid DESC LIMIT 12`).all();
      const snoozedCount = Number(tx.prepare("SELECT count(*) AS n FROM plugin_proactive_cards WHERE status='snoozed'").get()?.n ?? 0);
      return {
        active: activeRows.map(r => rowToCard(r as Record<string, unknown>)),
        snoozed_count: snoozedCount,
        enabled: true,
      };
    });
  }

  act(cardId: string, action: "dismiss" | "snooze" | "reopen", opts: { snooze_minutes?: number; nowMs?: number } = {}): ProactiveCard {
    if (!cardId || typeof cardId !== "string" || !cardId.trim() || cardId.trim().length > 128) invalid("请指定有效卡片编号");
    if (!["dismiss", "snooze", "reopen"].includes(action)) invalid("仅支持 dismiss、snooze 或 reopen");
    if (action !== "snooze" && opts.snooze_minutes !== undefined) invalid("仅稍后再看操作支持 snooze_minutes 参数");
    const snoozeMinutes = opts.snooze_minutes ?? 60;
    if (action === "snooze") {
      assertInteger(snoozeMinutes, "snooze_minutes", 15);
      if (snoozeMinutes > 720) invalid("稍后再看时长须在 15 到 720 分钟之间");
    }
    const nowMs = opts.nowMs ?? this.opts.clock.now().getTime();
    const nowIso = new Date(nowMs).toISOString();
    const id = cardId.trim();
    this.reconcileCards(nowMs, undefined, { allowWake: false });
    return this.opts.db.runInTransaction(tx => {
      const existing = tx.prepare("SELECT * FROM plugin_proactive_cards WHERE card_id=?").get(id);
      if (!existing) invalid("找不到对应的主动卡片");
      const status = String(existing.status) as ProactiveCardStatus;
      const expiresMs = existing.expires_at ? Date.parse(String(existing.expires_at)) : Infinity;
      if (status === "expired" || status === "resolved" || (Number.isFinite(expiresMs) && expiresMs <= nowMs)) {
        invalid("该主动卡片已过期或已自动完结，无法再操作");
      }
      if (action === "dismiss") {
        if (status !== "active" && status !== "snoozed") invalid("当前状态不支持收起");
        tx.prepare("UPDATE plugin_proactive_cards SET status='dismissed', snooze_until=NULL, updated_at=? WHERE card_id=?")
          .run(nowIso, id);
        if (tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='notify_clawbot_outbox'").get()) {
          tx.prepare(`UPDATE notify_clawbot_outbox SET status='expired', lease_token=NULL, lease_until=NULL, updated_at=?
            WHERE event_id=? AND status IN ('pending','waiting_context')`)
            .run(nowIso, "proactive:" + String(existing.dedup_key));
        }
      } else if (action === "snooze") {
        if (status !== "active" && status !== "snoozed") invalid("当前状态不支持稍后再看");
        const untilMs = nowMs + snoozeMinutes * 60_000;
        if (Number.isFinite(expiresMs) && untilMs >= expiresMs) {
          invalid("该卡片临近过期，剩余有效期不足推迟时长，可直接收起");
        }
        tx.prepare("UPDATE plugin_proactive_cards SET status='snoozed', snooze_until=?, updated_at=? WHERE card_id=?")
          .run(new Date(untilMs).toISOString(), nowIso, id);
      } else {
        if (status !== "dismissed" && status !== "snoozed") invalid("当前状态无需重新打开");
        tx.prepare("UPDATE plugin_proactive_cards SET status='active', snooze_until=NULL, updated_at=? WHERE card_id=?")
          .run(nowIso, id);
      }
      return rowToCard(tx.prepare("SELECT * FROM plugin_proactive_cards WHERE card_id=?").get(id) as Record<string, unknown>);
    });
  }

  /**
   * Runs one disciplined proactive pulse. Throttled internally to at most once per minute
   * unless force=true. Clock rollback re-anchors cleanly without freezing cooldown or replaying sent cards.
   */
  tick(nowMs = this.opts.clock.now().getTime(), opts: { force?: boolean } = {}): Promise<ProactiveCard[]> {
    if (this.activeTick) return this.activeTick;
    this.activeTick = Promise.resolve().then(() => this.evaluate(nowMs, opts)).finally(() => {
      this.activeTick = undefined;
    });
    return this.activeTick;
  }

  private canInsertCard(kind: ProactiveCardKind, bizDateBj: string, requiredFreshKeys: string[], maxOfKindPerDay: number): boolean {
    return this.opts.db.runInTransaction(tx => {
      const sameDayCount = Number(tx.prepare(
        "SELECT count(*) AS n FROM plugin_proactive_cards WHERE kind=? AND biz_date_bj=?"
      ).get(kind, bizDateBj)?.n ?? 0);
      if (sameDayCount >= maxOfKindPerDay) return false;
      const checkSent = tx.prepare("SELECT 1 FROM plugin_proactive_sent_keys WHERE dedup_key=?");
      for (const k of requiredFreshKeys) {
        if (checkSent.get(k)) return false;
      }
      return true;
    });
  }

  private async polishComposedCard(
    composed: ComposedCard,
    bizDateBj: string,
    nowMs: number,
  ): Promise<ComposedCard> {
    const settings = this.opts.getProactiveSettings();
    if (!settings.polish_enabled || !this.opts.polisher) return composed;
    const budget = this.opts.getBudgetLimit ? this.opts.getBudgetLimit() : 6000;
    if (budget < POLISH_RESERVE_TOKENS) return composed;
    const day = toBeijingDate(new Date(nowMs).toISOString());
    const hasBudgetTable = this.opts.db.runInTransaction(tx =>
      Boolean(tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='life_budget'").get()));
    if (hasBudgetTable) {
      const reserved = this.opts.db.runInTransaction(tx => {
        tx.prepare("INSERT OR IGNORE INTO life_budget(day) VALUES(?)").run(day);
        return tx.prepare("UPDATE life_budget SET tokens=tokens+? WHERE day=? AND tokens+?<=?")
          .run(POLISH_RESERVE_TOKENS, day, POLISH_RESERVE_TOKENS, budget).changes > 0;
      });
      if (!reserved) return composed;
    }
    let cost = POLISH_RESERVE_TOKENS;
    let opener: string | null = null;
    try {
      const res = await this.opts.polisher({
        kind: composed.kind,
        biz_date_bj: bizDateBj,
        title: composed.title,
        facts_summary: composed.body.split("\n")[0] ?? composed.title,
        mood_label: this.opts.getMoodLabel?.(),
      });
      cost = res ? (res.usage?.total_tokens ?? POLISH_RESERVE_TOKENS) : 0;
      if (res?.text) opener = sanitizePolishedOpener(res.text, this.opts.getAvoidWords?.() ?? []);
    } catch {
      // Keep reservation when usage unknown; gracefully retain exact template body.
    }
    if (hasBudgetTable) {
      this.opts.db.runInTransaction(tx =>
        tx.prepare("UPDATE life_budget SET tokens=MAX(0,tokens+?) WHERE day=?").run(cost - POLISH_RESERVE_TOKENS, day));
    }
    if (!opener) return composed;
    // Prepend warm opener while preserving 100% of deterministic facts verbatim below.
    return {
      ...composed,
      body: `${opener}\n${composed.body}`,
      meta: { ...composed.meta, polished: true },
    };
  }

  private async evaluate(nowMs: number, opts: { force?: boolean }): Promise<ProactiveCard[]> {
    if (!this.hasTables()) return [];
    const settings = this.opts.getProactiveSettings();
    // Fast exit when disabled & no live cards to reconcile (P2-6).
    if (!settings.enabled) {
      if (this.hasLiveCards()) this.reconcileCards(nowMs, undefined, { allowWake: false });
      return [];
    }
    // Clock rollback re-anchor: never freeze future evaluation and never replay historical windows.
    if (nowMs < this.lastEvalMs) {
      this.lastEvalMs = nowMs;
      this.reconcileCards(nowMs, undefined, { allowWake: false });
      return [];
    }
    if (!opts.force && nowMs - this.lastEvalMs < EVAL_INTERVAL_MS) return [];
    this.lastEvalMs = nowMs;

    const nowIso = new Date(nowMs).toISOString();
    const inQuiet = isInQuietHours(this.opts.getUrgentRules(), nowIso);
    const snap = this.collect(nowMs);
    this.reconcileCards(nowMs, snap, { allowWake: !inQuiet });
    if (inQuiet) return [];

    const created: ProactiveCard[] = [];

    const tryBrief = async (kind: "morning" | "evening", enabled: boolean, hhmm: string) => {
      if (!enabled) return;
      const win = resolveBriefWindow(nowMs, hhmm);
      // Full 60-minute missed-window cap including across Beijing midnight (e.g. 23:30 -> 00:10).
      if (win.elapsedMs < 0 || win.elapsedMs >= MISSED_WINDOW_MINUTES * 60_000) return;
      const dedupKey = `${kind}:${win.bizDateBj}`;
      if (!this.canInsertCard(kind, win.bizDateBj, [dedupKey], 1)) return;
      // Anchor todo date classification, relative labels and done_today consistently to win.bizDateBj on cross-midnight catch-up (P1-3).
      const briefSnap = win.bizDateBj === snap.today_bj ? snap : this.collect(nowMs, win.bizDateBj);
      const baseComposed = composeProactiveCard(kind, briefSnap, {
        backlogEnabled: settings.backlog_enabled,
        bizDateBj: win.bizDateBj,
      });
      if (!baseComposed.hasContent) return;
      const composed = await this.polishComposedCard(baseComposed, win.bizDateBj, nowMs);

      // Consume followup dedup keys for any high_soon / overdue_followup todo explicitly surfaced in this brief (P1-7).
      const coveredSet = new Set(composed.coveredTodoIds);
      const absorbedKeys: string[] = [];
      for (const t of briefSnap.high_soon) {
        if (coveredSet.has(t.todo_id) && t.due_at) {
          absorbedKeys.push(followupTodoKey({ todo_id: t.todo_id, due_at: t.due_at, stage: "pre4h" }));
        }
      }
      for (const t of briefSnap.overdue_followup) {
        if (coveredSet.has(t.todo_id) && t.due_at) {
          absorbedKeys.push(followupTodoKey({ todo_id: t.todo_id, due_at: t.due_at, stage: "overdue2h" }));
        }
      }

      const expiresAt = new Date(nowMs + (kind === "morning" ? 12 * HOUR : 10 * HOUR)).toISOString();
      const inserted = this.insertCardAtomic({
        dedupKey,
        requiredFreshKeys: [dedupKey],
        recordSentKeys: [dedupKey, ...absorbedKeys],
        kind,
        bizDateBj: win.bizDateBj,
        composed,
        expiresAt,
        nowIso: snap.now_iso,
        maxOfKindPerDay: 1,
      });
      if (inserted) created.push(inserted);
    };

    await tryBrief("morning", settings.morning_enabled, settings.morning_time);
    await tryBrief("evening", settings.evening_enabled, settings.evening_time);

    if (settings.followup_enabled) {
      const nearMorning = settings.morning_enabled && isWithinBriefMergeWindow(nowMs, settings.morning_time);
      const nearEvening = settings.evening_enabled && isWithinBriefMergeWindow(nowMs, settings.evening_time);
      if (!nearMorning && !nearEvening) {
        const candidates: ProactiveTodoRef[] = [];
        for (const t of snap.overdue_followup) {
          if (t.due_at) candidates.push({ todo_id: t.todo_id, due_at: t.due_at, stage: "overdue2h" });
        }
        for (const t of snap.high_soon) {
          if (t.due_at) candidates.push({ todo_id: t.todo_id, due_at: t.due_at, stage: "pre4h" });
        }
        if (candidates.length) {
          const freshRefs = this.opts.db.runInTransaction(tx => {
            // Daily cap: at most 1 extra followup card per Beijing date.
            const todayFollowups = Number(tx.prepare(
              "SELECT count(*) AS n FROM plugin_proactive_cards WHERE kind='followup' AND biz_date_bj=?"
            ).get(snap.today_bj)?.n ?? 0);
            if (todayFollowups >= 1) return [];
            // Cooldown: at least 120 minutes since previous non-future followup card (prevents rollback freeze P1-8).
            const last = tx.prepare(
              "SELECT created_at FROM plugin_proactive_cards WHERE kind='followup' AND created_at<=? ORDER BY created_at DESC LIMIT 1"
            ).get(snap.now_iso);
            if (last?.created_at && nowMs - Date.parse(String(last.created_at)) < FOLLOWUP_COOLDOWN_MS) return [];
            const stmt = tx.prepare("SELECT 1 FROM plugin_proactive_sent_keys WHERE dedup_key=?");
            return candidates.filter(ref => !stmt.get(followupTodoKey(ref)));
          });
          if (freshRefs.length) {
            const shownRefs = freshRefs.slice(0, MAX_FOLLOWUP_ITEMS);
            const extraFollowupCount = Math.max(0, freshRefs.length - MAX_FOLLOWUP_ITEMS);
            const baseComposed = composeProactiveCard("followup", snap, {
              followupRefs: shownRefs,
              extraFollowupCount,
            });
            if (baseComposed.hasContent) {
              const keys = shownRefs.map(followupTodoKey);
              const cardDedupKey = `followup:${snap.today_bj}:${keys.join("|")}`;
              if (this.canInsertCard("followup", snap.today_bj, keys, 1)) {
                const composed = await this.polishComposedCard(baseComposed, snap.today_bj, nowMs);
                const expiresAt = new Date(nowMs + 12 * HOUR).toISOString();
                const inserted = this.insertCardAtomic({
                  dedupKey: cardDedupKey,
                  requiredFreshKeys: keys,
                  recordSentKeys: keys,
                  kind: "followup",
                  bizDateBj: snap.today_bj,
                  composed,
                  expiresAt,
                  nowIso: snap.now_iso,
                  maxOfKindPerDay: 1,
                });
                if (inserted) created.push(inserted);
              }
            }
          }
        }
      }
    }

    return created;
  }

  private insertCardAtomic(params: {
    dedupKey: string;
    requiredFreshKeys: string[];
    recordSentKeys: string[];
    kind: ProactiveCardKind;
    bizDateBj: string;
    composed: ComposedCard;
    expiresAt: string;
    nowIso: string;
    maxOfKindPerDay: number;
  }): ProactiveCard | null {
    const liveSettings = this.opts.getProactiveSettings();
    const liveRules = this.opts.getUrgentRules();
    if (!liveSettings.enabled || isInQuietHours(liveRules, params.nowIso)) return null;
    return this.opts.db.runInTransaction(tx => {
      const sameDayCount = Number(tx.prepare(
        "SELECT count(*) AS n FROM plugin_proactive_cards WHERE kind=? AND biz_date_bj=?"
      ).get(params.kind, params.bizDateBj)?.n ?? 0);
      if (sameDayCount >= params.maxOfKindPerDay) return null;
      const checkSent = tx.prepare("SELECT 1 FROM plugin_proactive_sent_keys WHERE dedup_key=?");
      for (const k of params.requiredFreshKeys) {
        if (checkSent.get(k)) return null;
      }
      const cardId = "pc_" + randomUUID();
      const meta: ProactiveCardMeta = { ...params.composed.meta };
      const allowClawbot = Boolean(
        this.opts.outbox
        && liveSettings.clawbot_enabled
        && liveRules.enabled !== false
        && liveRules.channels.clawbot,
      );
      if (allowClawbot) {
        const hasBindings = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='notify_clawbot_bindings'").get();
        const binding = hasBindings ? bindingInTx(tx) : null;
        if (binding) {
          this.opts.outbox!.enqueueInTx(tx, {
            event_id: `proactive:${params.dedupKey}`,
            version: 1,
            route: "clawbot",
            binding_version: binding.binding_version,
            account_id: binding.account_id,
            owner_id: binding.owner_id,
            body: `${params.composed.title}\n${params.composed.body}`,
            available_at: params.nowIso,
            expires_at: params.expiresAt,
          });
          meta.clawbot_enqueued = true;
        }
      }
      const res = tx.prepare(`INSERT OR IGNORE INTO plugin_proactive_cards
        (card_id,dedup_key,kind,biz_date_bj,title,body,meta_json,status,snooze_until,expires_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,'active',NULL,?,?,?)`)
        .run(
          cardId,
          params.dedupKey,
          params.kind,
          params.bizDateBj,
          params.composed.title,
          params.composed.body,
          JSON.stringify(meta),
          params.expiresAt,
          params.nowIso,
          params.nowIso,
        );
      if (!res.changes) return null;
      const insertKey = tx.prepare("INSERT OR IGNORE INTO plugin_proactive_sent_keys(dedup_key,card_id,created_at) VALUES(?,?,?)");
      for (const k of params.recordSentKeys) insertKey.run(k, cardId, params.nowIso);
      return rowToCard(tx.prepare("SELECT * FROM plugin_proactive_cards WHERE card_id=?").get(cardId) as Record<string, unknown>);
    });
  }
}
