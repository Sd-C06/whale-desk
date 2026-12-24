import {
  assertInteger, assertText, assertUtcIso, DafeiyuError, invalid, newId, TOKEN_RESERVATION_TTL_MS, toBeijingDate,
  type BudgetReservation, type BudgetSummary, type ReserveTokensRequest, type SqliteTx, type StateDb, type TokenUsage,
} from "@dafeiyu/contracts";
import { requirePolicy, resolve } from "./policies.js";

export interface ReceiptUsage extends TokenUsage {
  model_id?: string;
  cache_hit_tokens?: number | null; cache_miss_tokens?: number | null;
  prompt_cache_hit_tokens?: number; prompt_cache_miss_tokens?: number;
}
export interface CacheSummary {
  prompt_tokens: number | null; completion_tokens: number | null;
  cache_hit_tokens: number | null; cache_miss_tokens: number | null;
  cache_hit_rate: number | null; coverage_rate: number | null;
  covered_hit_tokens: number | null; covered_prompt_tokens: number | null;
  receipt_count: number; covered_count: number; flash_offpeak_cny: number | null;
}

function cacheCounts(actual?: ReceiptUsage) {
  const valid = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
  return [valid(actual?.cache_hit_tokens ?? actual?.prompt_cache_hit_tokens),
    valid(actual?.cache_miss_tokens ?? actual?.prompt_cache_miss_tokens)] as const;
}

function used(tx: SqliteTx, day: string, scope: string, soul: boolean): number {
  const where = soul ? "slot_role='soul_wakeup'" : "scope_key=? AND slot_role IN ('group_notes','coordination')";
  const row = tx.prepare(`SELECT COALESCE(SUM(COALESCE(total_tokens, estimated_tokens)), 0) AS used
    FROM sched_token_ledger WHERE biz_date_bj=? AND status<>'expired_release' AND ${where}`)
    .get(day, ...(soul ? [] : [scope]));
  return Number(row!.used);
}

// A rejected model call can need more than one remaining token. Preserve that threshold until release,
// a budget edit, or the next Beijing day. Duration of a continuous pause survives midnight for alerts.
export function refreshBudget(tx: SqliteTx, scope: string, now: string): void {
  const p = tx.prepare(`SELECT daily_token_limit, budget_paused_since, resume_tokens, allow_extract, tier, backlog_count
    FROM sched_conversation_policies WHERE scope_key=? AND alias_of_scope_key IS NULL`).get(scope);
  if (!p || !p.allow_extract || p.tier === "archive_only") return;
  const day = toBeijingDate(now);
  const since = p.budget_paused_since as string | null;
  const needed = since && toBeijingDate(since) === day ? Number(p.resume_tokens) : 1;
  const charged = used(tx, day, scope, false);
  if (p.daily_token_limit !== null && (p.backlog_count || charged || since) && charged + needed > Number(p.daily_token_limit)) {
    tx.prepare(`UPDATE sched_conversation_policies SET status='budget_paused', budget_paused_since=COALESCE(budget_paused_since, ?),
      resume_tokens=?, updated_at=? WHERE scope_key=?`).run(now, needed, now, scope);
  } else if (since) {
    tx.prepare(`UPDATE sched_conversation_policies SET budget_paused_since=NULL, resume_tokens=1, updated_at=?,
      status=CASE WHEN claim_through_seq IS NOT NULL THEN 'processing'
                  WHEN scheduled_fire_at IS NULL THEN 'idle' ELSE 'scheduled' END WHERE scope_key=?`).run(now, scope);
  }
}

export function reclaim(tx: SqliteTx, now: string): number {
  assertUtcIso(now);
  const expired = tx.prepare(`UPDATE sched_token_ledger SET status='expired_release'
    WHERE status='reserved' AND expires_at<=? RETURNING scope_key, slot_role`).all(now);
  const scopes = new Set(expired.filter(e => e.slot_role !== "soul_wakeup").map(e => String(e.scope_key)));
  for (const key of scopes) refreshBudget(tx, key, now);
  return expired.length;
}

export function reserve(db: StateDb, req: ReserveTokensRequest, now: string, soulLimit: number): BudgetReservation {
  assertInteger(req.estimated_tokens, "estimated_tokens", 1);
  assertText(req.model_id, "model_id");
  assertText(req.scope_key, "scope_key");
  if (!["group_notes", "coordination", "soul_wakeup"].includes(req.slot_role)) invalid("Invalid slot_role");
  const day = toBeijingDate(now);
  const result = db.runInTransaction(tx => {
    reclaim(tx, now);
    const scope = resolve(tx, req.scope_key);
    const soul = req.slot_role === "soul_wakeup";
    const policy = soul ? null : requirePolicy(tx, scope);
    if (policy?.budget_paused_since && toBeijingDate(policy.budget_paused_since) !== day)
      refreshBudget(tx, scope, now);
    const limit = policy ? policy.daily_token_limit : soulLimit;
    if (limit !== null && used(tx, day, scope, soul) + req.estimated_tokens > limit) {
      if (!soul) {
        tx.prepare(`UPDATE sched_conversation_policies SET status='budget_paused', claim_through_seq=NULL,
          budget_paused_since=COALESCE(budget_paused_since, ?), resume_tokens=?, updated_at=?
          WHERE scope_key=? AND allow_extract=1 AND tier<>'archive_only'`)
          .run(now, req.estimated_tokens, now, scope);
      }
      return null; // Commit the pause before notifying the runner.
    }
    const reservation = { ...req, scope_key: scope, usage_id: newId("usage"), biz_date_bj: day, created_at: now,
      expires_at: new Date(Date.parse(now) + TOKEN_RESERVATION_TTL_MS).toISOString() };
    tx.prepare(`INSERT INTO sched_token_ledger (usage_id, biz_date_bj, scope_key, slot_role, model_id, estimated_tokens,
      status, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 'reserved', ?, ?)`).run(reservation.usage_id, day,
      scope, req.slot_role, req.model_id, req.estimated_tokens, reservation.expires_at, now);
    return reservation;
  });
  if (!result) throw new DafeiyuError("BUDGET_EXCEEDED", "Daily token budget exceeded", true, { scope_key: req.scope_key });
  return result;
}

export function settle(tx: SqliteTx, id: string, actual: ReceiptUsage | undefined, now: string): void {
  const entry = tx.prepare("SELECT * FROM sched_token_ledger WHERE usage_id=?").get(id);
  if (!entry) invalid("Unknown usage_id");
  if (entry.status === "settled") {
    // A replay with the same totals may fill the missing cache breakdown of a known charge.
    if (actual && actual.prompt_tokens === entry.prompt_tokens && actual.completion_tokens === entry.completion_tokens &&
        actual.total_tokens === entry.total_tokens && (entry.cache_hit_tokens === null || entry.cache_miss_tokens === null)) {
      const [hit, miss] = cacheCounts(actual);
      if (hit !== null && entry.cache_hit_tokens !== null && entry.cache_hit_tokens !== hit) return;
      if (miss !== null && entry.cache_miss_tokens !== null && entry.cache_miss_tokens !== miss) return;
      tx.prepare(`UPDATE sched_token_ledger SET cache_hit_tokens=COALESCE(cache_hit_tokens,?),
        cache_miss_tokens=COALESCE(cache_miss_tokens,?) WHERE usage_id=?`).run(hit, miss, id);
    }
    return;
  }
  if (entry.status === "unknown_usage" && !actual) return;
  if (actual) {
    for (const value of [actual.prompt_tokens, actual.completion_tokens, actual.total_tokens]) assertInteger(value, "token usage");
  }
  // A late provider receipt can correct an estimate, including one already released after a crash.
  tx.prepare(`UPDATE sched_token_ledger SET status=?, prompt_tokens=?, completion_tokens=?, total_tokens=?,
    cache_hit_tokens=?, cache_miss_tokens=?, model_id=COALESCE(?, model_id), settled_at=? WHERE usage_id=?`).run(actual ? "settled" : "unknown_usage",
      actual?.prompt_tokens ?? null, actual?.completion_tokens ?? null, actual?.total_tokens ?? null, ...cacheCounts(actual), actual?.model_id ?? null, now, id);
  if (entry.slot_role !== "soul_wakeup" && entry.biz_date_bj === toBeijingDate(now))
    refreshBudget(tx, String(entry.scope_key), now);
}

export function recordSoulChat(tx: SqliteTx, session: string, seq: number, at: string, model: string | null, actual?: ReceiptUsage) {
  tx.prepare(`INSERT INTO sched_soul_chat_usage
    (session_id,event_seq,biz_date_bj,model_id,prompt_tokens,completion_tokens,total_tokens,cache_hit_tokens,cache_miss_tokens)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(session_id,event_seq) DO NOTHING`)
    .run(session, seq, toBeijingDate(at), model, actual?.prompt_tokens ?? null, actual?.completion_tokens ?? null,
      actual?.total_tokens ?? null, ...cacheCounts(actual));
}

// Weight the rate and the Flash cost illustration over the same complete receipts.
// Estimates charge the budget but have no measured inputs, outputs or CNY value.
const cacheColumns = `SUM(prompt_tokens) AS prompt_tokens, SUM(completion_tokens) AS completion_tokens,
  SUM(cache_hit_tokens) AS cache_hit_tokens, SUM(cache_miss_tokens) AS cache_miss_tokens,
  SUM(cache_hit_tokens) FILTER (WHERE coverage_rate=1) AS covered_hit_tokens,
  SUM(prompt_tokens) FILTER (WHERE coverage_rate=1) AS covered_prompt_tokens,
  COUNT(coverage_rate) AS receipt_count, COUNT(*) FILTER (WHERE coverage_rate=1) AS covered_count, AVG(coverage_rate) AS coverage_rate,
  1.0 * SUM(cache_hit_tokens) FILTER (WHERE coverage_rate=1) / SUM(prompt_tokens) FILTER (WHERE coverage_rate=1) AS cache_hit_rate,
  SUM(cache_hit_tokens * 0.02 + cache_miss_tokens + completion_tokens * 4.0) FILTER (WHERE coverage_rate=1) / 1000000 AS flash_offpeak_cny`;

export function budgetSummary(tx: SqliteTx, day: string): (BudgetSummary & CacheSummary)[] {
  const rows = tx.prepare(`SELECT biz_date_bj, scope_key, slot_role,
    SUM(CASE WHEN status='reserved' THEN estimated_tokens ELSE 0 END) AS reserved_tokens,
    SUM(CASE WHEN status IN ('settled','unknown_usage') THEN COALESCE(total_tokens, estimated_tokens) ELSE 0 END) AS settled_tokens,
    ${cacheColumns}
    FROM sched_token_ledger WHERE biz_date_bj=? AND status<>'expired_release'
    GROUP BY biz_date_bj, scope_key, slot_role ORDER BY scope_key, slot_role`).all(day);
  return rows.map(row => ({ ...row }) as unknown as BudgetSummary & CacheSummary);
}

export function soulChatSummary(tx: SqliteTx, day: string) {
  return tx.prepare(`SELECT biz_date_bj, session_id AS scope_key, 'soul_chat' AS slot_role,
    0 AS reserved_tokens, COALESCE(SUM(total_tokens),0) AS settled_tokens, ${cacheColumns}
    FROM sched_soul_chat_usage WHERE biz_date_bj=? GROUP BY biz_date_bj,session_id ORDER BY session_id`).all(day);
}

export interface DailyUsageWarning {
  biz_date_bj: string;
  slot_role: string;
  low_hit_rate: number | null;
  daily_flash_offpeak_cny: number | null;
}

export function usageWarnings(tx: SqliteTx): DailyUsageWarning[] {
  return tx.prepare(`WITH receipts AS (
    SELECT biz_date_bj,slot_role,prompt_tokens,completion_tokens,cache_hit_tokens,cache_miss_tokens
      FROM sched_token_ledger WHERE coverage_rate=1
    UNION ALL
    SELECT biz_date_bj,'soul_chat',prompt_tokens,completion_tokens,cache_hit_tokens,cache_miss_tokens
      FROM sched_soul_chat_usage WHERE coverage_rate=1
  ), slots AS (
    SELECT biz_date_bj,slot_role,count(*) AS covered,
      1.0*sum(cache_hit_tokens)/nullif(sum(prompt_tokens),0) AS hit_rate,
      sum(cache_hit_tokens*0.02+cache_miss_tokens+completion_tokens*4.0)/1000000 AS cost
      FROM receipts GROUP BY biz_date_bj,slot_role
  ), days AS (
    SELECT *,sum(cost) OVER (PARTITION BY biz_date_bj) AS daily_cost FROM slots
  )
  SELECT biz_date_bj,slot_role,CASE WHEN covered>=3 AND hit_rate<0.40 THEN hit_rate END AS low_hit_rate,
    CASE WHEN daily_cost>=0.50 THEN daily_cost END AS daily_flash_offpeak_cny
    FROM days WHERE (covered>=3 AND hit_rate<0.40) OR daily_cost>=0.50 ORDER BY biz_date_bj DESC,slot_role`)
    .all() as unknown as DailyUsageWarning[];
}
