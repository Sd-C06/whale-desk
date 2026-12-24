import { assertInteger, invalid, type BacklogAction, type BacklogAlert, type SqliteTx } from "@dafeiyu/contracts";
import { refreshBudget } from "./budget.js";
import { requirePolicy, resolve, upsertPolicy } from "./policies.js";

export function alerts(tx: SqliteTx, now: string): BacklogAlert[] {
  const cutoff = new Date(Date.parse(now) - 48 * 3_600_000).toISOString();
  return tx.prepare(`SELECT scope_key, backlog_count,
    CASE WHEN backlog_count>2000 THEN 'high_backlog' ELSE 'budget_paused' END AS reason
    FROM sched_conversation_policies WHERE trashed=0 AND alias_of_scope_key IS NULL AND (backlog_count>2000 OR budget_paused_since<=?)
    ORDER BY scope_key`).all(cutoff).map(row => ({ ...row }) as unknown as BacklogAlert);
}

export function applyAction(tx: SqliteTx, scope: string, action: BacklogAction, extra: number | undefined, now: string) {
  const key = resolve(tx, scope);
  const p = requirePolicy(tx, key);
  switch (action) {
    case "boost_budget": {
      assertInteger(extra, "extra_tokens", 1);
      upsertPolicy(tx, { ...p, daily_token_limit: p.daily_token_limit === null ? null : p.daily_token_limit + extra }, now);
      refreshBudget(tx, key, now);
      break;
    }
    case "fast_forward":
      tx.prepare("DELETE FROM sched_pending_changes WHERE scope_key=?").run(key);
      tx.prepare(`UPDATE sched_conversation_policies SET last_processed_seq=last_received_seq, last_processed_at=?,
        backlog_count=0, first_unprocessed_at=NULL, scheduled_fire_at=NULL, claim_through_seq=NULL, status='idle',
        budget_paused_since=NULL, resume_tokens=1, updated_at=? WHERE scope_key=?`).run(now, now, key);
      break;
    case "archive_only":
      upsertPolicy(tx, { ...p, tier: "archive_only" }, now);
      break;
    default:
      invalid("Unknown backlog action");
  }
  return requirePolicy(tx, key);
}
