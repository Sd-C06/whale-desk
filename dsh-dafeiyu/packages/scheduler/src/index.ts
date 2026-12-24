import {
  assertInteger, assertUtcIso, nowUtcIso, systemClock,
  type SqliteTx, type PolicyInput, type PolicySchedulerService, type SchedulerServiceOptions, type StateDb,
} from "@dafeiyu/contracts";
import { alerts, applyAction } from "./backlog.js";
export { findPolicy as getPolicyInTx } from "./policies.js";
export { patchPoliciesInTx, resolveHintPatch, type BatchPolicyPatch } from "./batch-policies.js";
import { budgetSummary, reclaim, recordSoulChat, refreshBudget, reserve, settle, soulChatSummary, usageWarnings, type ReceiptUsage } from "./budget.js";
export type { CacheSummary, DailyUsageWarning, ReceiptUsage } from "./budget.js";
import { migrations } from "./migrations.js";
import { findPolicy, groupFromRow, listPolicies, requirePolicy, resolve, syncMetadata, upsertGroup, upsertPolicy } from "./policies.js";
import { archiveCursor, claimDue, commitProcessed, syncWatermarks } from "./watermarks.js";

export function savePolicyInTx(tx: SqliteTx, p: PolicyInput, at: string,
  edit?: { manual_name?: boolean; acknowledge?: boolean }) {
  const saved = upsertPolicy(tx, p, at);
  if (edit?.manual_name || edit?.acknowledge) tx.prepare(`UPDATE sched_conversation_policies SET
    display_name_custom=max(display_name_custom,?), discovery_acknowledged=max(discovery_acknowledged,?) WHERE scope_key=?`)
    .run(Number(!!edit.manual_name), Number(!!edit.acknowledge), p.scope_key);
  refreshBudget(tx, saved.alias_of_scope_key ?? saved.scope_key, at);
  return requirePolicy(tx, p.scope_key);
}

const initialized = new WeakSet<StateDb>();
export const DEFAULT_TOKEN_LIMITS = Object.freeze({
  important: 30_000,
  normal: 15_000,
  soul_wakeup: 30_000,
});

export interface MeteredScheduler extends PolicySchedulerService {
  settleTokens(id: string, actual?: ReceiptUsage): void;
  listUsageWarnings(): ReturnType<typeof usageWarnings>;
  listBudgetSummary(day: string): ReturnType<typeof budgetSummary>;
  listSoulChatSummary(day: string): ReturnType<typeof soulChatSummary>;
  recordSoulChat(session: string, seq: number, at: string, model: string | null, actual?: ReceiptUsage): void;
}
export function createSchedulerService(opts: SchedulerServiceOptions): MeteredScheduler {
  const db = opts.state_db;
  const now = () => nowUtcIso(opts.clock ?? systemClock);
  const normalLimit = opts.default_token_limits?.normal ?? DEFAULT_TOKEN_LIMITS.normal;
  const soulLimit = opts.default_token_limits?.soul_wakeup ?? DEFAULT_TOKEN_LIMITS.soul_wakeup;
  if (opts.default_token_limits)
    for (const limit of Object.values(opts.default_token_limits)) assertInteger(limit, "default_token_limit");

  db.applyModuleMigrations("scheduler", migrations);
  // The host shares one StateDb with one processing runner. Only its first attachment recovers uncommitted claims.
  if (!initialized.has(db)) {
    db.runInTransaction(tx => tx.prepare(`UPDATE sched_conversation_policies SET claim_through_seq=NULL, updated_at=?,
      status=CASE WHEN budget_paused_since IS NOT NULL THEN 'budget_paused'
                  WHEN scheduled_fire_at IS NULL THEN 'idle' ELSE 'scheduled' END WHERE claim_through_seq IS NOT NULL`).run(now()));
    initialized.add(db);
  }
  return {
    upsertGroup: g => db.runInTransaction(tx => upsertGroup(tx, g, now())),
    listGroups: () => db.runInTransaction(tx => tx.prepare("SELECT * FROM sched_workspace_groups ORDER BY group_id").all().map(groupFromRow)),
    syncConversationMetadata: (items, at = now(), unnamedOnly = false) => db.runInTransaction(tx => {
      assertUtcIso(at);
      syncMetadata(tx, items, at, normalLimit, unnamedOnly);
    }),
    acknowledgeConversation: key => db.runInTransaction(tx => {
      tx.prepare("UPDATE sched_conversation_policies SET discovery_acknowledged=1 WHERE scope_key=?").run(key);
      return requirePolicy(tx, key);
    }),
    upsertPolicy: (p, edit) => db.runInTransaction(tx => {
      const at = now();
      return savePolicyInTx(tx, p, at, edit);
    }),
    getPolicy: key => db.runInTransaction(tx => findPolicy(tx, key)),
    listPolicies: () => db.runInTransaction(listPolicies),
    resolveCanonicalScopeKey: key => db.runInTransaction(tx => resolve(tx, key)),
    getArchiveCursorSeq: () => db.runInTransaction(archiveCursor),
    syncWatermarksInTx: (tx, changes) => syncWatermarks(tx, changes, now(), normalLimit),
    listPendingSequences: (key, after, through) => db.runInTransaction(tx => tx.prepare(
      "SELECT seq FROM sched_pending_changes WHERE scope_key=? AND seq>? AND seq<=? ORDER BY seq"
    ).all(key, after, through).map(row => Number(row.seq))),
    claimDueConversations: (at, max) => db.runInTransaction(tx => claimDue(tx, at, max)),
    reserveTokens: req => reserve(db, req, now(), soulLimit),
    settleTokens: (id, actual) => db.runInTransaction(tx => settle(tx, id, actual, now())),
    reclaimExpiredReservations: at => db.runInTransaction(tx => reclaim(tx, at)),
    commitProcessedSeqInTx: commitProcessed,
    listUsageWarnings: () => db.runInTransaction(usageWarnings),
    listBudgetSummary: day => db.runInTransaction(tx => budgetSummary(tx, day)),
    listSoulChatSummary: day => db.runInTransaction(tx => soulChatSummary(tx, day)),
    recordSoulChat: (session, seq, at, model, actual) => db.runInTransaction(tx => recordSoulChat(tx, session, seq, at, model, actual)),
    listBacklogAlerts: () => db.runInTransaction(tx => alerts(tx, now())),
    applyBacklogAction: (key, action, extra) => db.runInTransaction(tx => applyAction(tx, key, action, extra, now())),
  };
}
