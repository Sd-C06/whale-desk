import {
  assertInteger, assertUtcIso, invalid, type ArchiveChangeItem, type DueConversationPlan,
  type SqliteTx, type WatermarkSyncResult,
} from "@dafeiyu/contracts";
import { reclaim, refreshBudget } from "./budget.js";
import { deadline, enabled, ensurePolicy, findGroup, requirePolicy, resolve } from "./policies.js";

export function archiveCursor(tx: SqliteTx): number {
  return Number(tx.prepare("SELECT value FROM sched_consumer_state WHERE key='archive_cursor_seq'").get()?.value ?? 0);
}

export function syncWatermarks(tx: SqliteTx, changes: ArchiveChangeItem[], now: string, normalLimit: number): WatermarkSyncResult {
  const previous = archiveCursor(tx);
  let cursor = previous;
  const sources = new Map<string, { key: string; historicalThrough: number; blockedAlias: boolean; archiveOnly: boolean }>();
  const touched = new Map<string, { count: number; latest: ArchiveChangeItem }>();
  const rename = tx.prepare(`UPDATE sched_conversation_policies SET display_name=? WHERE scope_key=?
    AND display_name_custom=0 AND (trim(display_name)='' OR display_name=conversation_id)`);
  const lookup = tx.prepare(`SELECT alias_of_scope_key,historical_through_seq,allow_extract,tier,trashed
    FROM sched_conversation_policies WHERE scope_key=?`);
  const skip = tx.prepare(`UPDATE sched_conversation_policies SET last_received_seq=max(last_received_seq,?),
    last_processed_seq=max(last_processed_seq,?) WHERE scope_key=?`);
  const pending = tx.prepare("INSERT INTO sched_pending_changes (seq, scope_key, received_at) VALUES (?, ?, ?)");
  for (const change of [...changes].sort((a, b) => a.seq - b.seq)) {
    assertInteger(change.seq, "archive change sequence", 1);
    if (change.seq <= cursor) continue;
    cursor = change.seq;
    if (change.op === "deleted" || change.op === "purged") continue;
    if (change.op !== "created" && change.op !== "revised") invalid("Unknown archive change operation");
    assertUtcIso(change.archived_at);
    let source = sources.get(change.scope_key);
    if (!source) {
      const stored = lookup.get(change.scope_key);
      const row = stored ?? ensurePolicy(tx, change.scope_key, normalLimit, now);
      const key = row.alias_of_scope_key as string | null ?? change.scope_key;
      const target = row.alias_of_scope_key ? requirePolicy(tx, key) : row;
      source = {
        key, historicalThrough: Number(stored?.historical_through_seq ?? 0),
        blockedAlias: !!row.alias_of_scope_key && (!row.allow_extract || row.tier === "archive_only"),
        archiveOnly: target.tier === "archive_only" && !target.trashed,
      };
      sources.set(change.scope_key, source);
    }
    const key = source.key;
    if (change.display_name?.trim()) rename.run(change.display_name.trim(), change.scope_key);
    if (source.blockedAlias || change.seq <= source.historicalThrough) {
      skip.run(change.seq, change.seq, change.scope_key);
      continue;
    }
    // Trash keeps its existing backlog semantics. Ordinary archive-only arrivals never enter the queue.
    if (!source.archiveOnly) pending.run(change.seq, key, now);
    touched.set(key, { count: (touched.get(key)?.count ?? 0) + Number(!source.archiveOnly), latest: change });
  }
  for (const [key, { count, latest }] of touched) {
    const p = requirePolicy(tx, key);
    if (!count) {
      // Skip archived history on enable, without advancing past an older pending batch.
      tx.prepare(`UPDATE sched_conversation_policies SET last_received_seq=?, last_received_at=?,
        last_processed_seq=CASE WHEN backlog_count=0 THEN ? ELSE last_processed_seq END, updated_at=? WHERE scope_key=?`)
        .run(latest.seq, latest.archived_at, latest.seq, now, key);
      continue;
    }
    const first = enabled(p) ? p.first_unprocessed_at ?? now : null;
    const fire = first ? p.scheduled_fire_at ?? deadline(p, first) : null;
    tx.prepare(`UPDATE sched_conversation_policies SET last_received_seq=?, last_received_at=?, backlog_count=backlog_count+?,
      first_unprocessed_at=?, scheduled_fire_at=?, status=CASE WHEN status='idle' AND ? IS NOT NULL THEN 'scheduled' ELSE status END,
      updated_at=? WHERE scope_key=?`).run(latest.seq, latest.archived_at, count, first, fire, fire, now, key);
  }
  if (cursor !== previous) tx.prepare(`INSERT INTO sched_consumer_state (key, value, updated_at)
    VALUES ('archive_cursor_seq', ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`)
    .run(String(cursor), now);
  return { archive_cursor_seq: cursor, updated_scope_keys: [...touched.keys()] };
}

export function claimDue(tx: SqliteTx, now: string, max: number): DueConversationPlan[] {
  assertUtcIso(now);
  assertInteger(max, "max_items");
  reclaim(tx, now);
  const paused = tx.prepare("SELECT scope_key FROM sched_conversation_policies WHERE status='budget_paused'").all();
  for (const p of paused) refreshBudget(tx, String(p.scope_key), now);
  const due = tx.prepare(`SELECT scope_key FROM sched_conversation_policies WHERE scheduled_fire_at<=?
    AND claim_through_seq IS NULL AND status='scheduled' AND backlog_count>0 AND allow_extract=1
    AND trashed=0 AND tier<>'archive_only' AND alias_of_scope_key IS NULL ORDER BY scheduled_fire_at, scope_key`).all(now);
  const plans: DueConversationPlan[] = [];
  for (const row of due) {
    if (plans.length === max) break;
    const key = String(row.scope_key);
    refreshBudget(tx, key, now);
    const claim = tx.prepare(`UPDATE sched_conversation_policies SET status='processing', claim_through_seq=last_received_seq,
      updated_at=? WHERE scope_key=? AND status='scheduled'`).run(now, key);
    if (!claim.changes) continue;
    const policy = requirePolicy(tx, key);
    const workspace_groups = policy.group_ids.map(id => findGroup(tx, id)!);
    plans.push({ scope_key: key, group_ids: policy.group_ids, workspace_groups,
      group_id: policy.group_id, workspace_group: workspace_groups[0] ?? null,
      after_seq: policy.last_processed_seq, through_seq: policy.last_received_seq, policy });
  }
  return plans;
}

export function commitProcessed(tx: SqliteTx, scope: string, seq: number, at: string, remaining: number): void {
  assertUtcIso(at);
  assertInteger(seq, "processed_seq");
  assertInteger(remaining, "remaining_backlog");
  const key = resolve(tx, scope);
  const p = requirePolicy(tx, key);
  const claim = tx.prepare("SELECT claim_through_seq FROM sched_conversation_policies WHERE scope_key=?").get(key)!.claim_through_seq;
  if (seq < p.last_processed_seq || seq > p.last_received_seq || (claim !== null && seq > Number(claim)))
    invalid("Invalid processed watermark");
  // A runner may report the remainder of its claimed snapshot. Retain every later arrival as well.
  const tail = tx.prepare(`SELECT COUNT(*) AS live_count, COUNT(CASE WHEN seq<=? THEN 1 END) AS claimed_count
    FROM sched_pending_changes WHERE scope_key=? AND seq>?`).get(claim, key, seq)!;
  const live = Number(tail.live_count);
  if (remaining !== live && !(claim !== null && remaining === Number(tail.claimed_count)))
    invalid("Remaining backlog does not match the watermark");
  if (seq === p.last_processed_seq && claim === null) return;
  tx.prepare("DELETE FROM sched_pending_changes WHERE scope_key=? AND seq<=?").run(key, seq);
  const first = live && enabled(p) ? at : null;
  let fire = first ? deadline(p, first) : null;
  if (fire === at && p.tier === "daily" && p.daily_run_hhmm) fire = new Date(Date.parse(at) + 86_400_000).toISOString();
  const paused = first ? p.budget_paused_since : null;
  tx.prepare(`UPDATE sched_conversation_policies SET last_processed_seq=?, last_processed_at=?, backlog_count=?,
    claim_through_seq=NULL, first_unprocessed_at=?, scheduled_fire_at=?, budget_paused_since=?,
    status=?, updated_at=? WHERE scope_key=?`).run(seq, at, live, first, fire, paused,
      paused ? "budget_paused" : first ? "scheduled" : "idle", at, key);
}
