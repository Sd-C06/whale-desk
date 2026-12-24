import {
  assertId, assertPolicy, assertText, DafeiyuError, assertConversationMetadata, encodeScopeKey, decodeScopeKey, invalid, toBeijingDate,
  type ConversationMetadata, type ConversationPolicy, type PolicyInput, type SqliteStatement, type SqliteTx,
  type WorkspaceGroup, type WorkspaceGroupInput,
} from "@dafeiyu/contracts";

type Row = ReturnType<SqliteStatement["all"]>[number];

export function groupFromRow(row: Row): WorkspaceGroup {
  return { ...row, board_enabled: !!row.board_enabled } as unknown as WorkspaceGroup;
}

export function findGroup(tx: SqliteTx, id: string): WorkspaceGroup | null {
  const row = tx.prepare("SELECT * FROM sched_workspace_groups WHERE group_id = ?").get(id);
  return row ? groupFromRow(row) : null;
}

export function upsertGroup(tx: SqliteTx, group: WorkspaceGroupInput, now: string): WorkspaceGroup {
  assertId("group", group.group_id);
  assertText(group.name, "name");
  assertText(group.topic_kind, "topic_kind");
  if (typeof group.board_enabled !== "boolean") invalid("Invalid board_enabled");
  const row = tx.prepare(`INSERT INTO sched_workspace_groups
    (group_id, name, topic_kind, board_enabled, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(group_id) DO UPDATE SET name=excluded.name, topic_kind=excluded.topic_kind,
      board_enabled=excluded.board_enabled, description=excluded.description, updated_at=excluded.updated_at
    RETURNING *`).get(group.group_id, group.name, group.topic_kind, Number(group.board_enabled), group.description, now, now);
  return groupFromRow(row!);
}

const selectPolicies = `SELECT p.*, (SELECT json_group_array(group_id ORDER BY ord, group_id)
  FROM sched_policy_group_hints h WHERE h.scope_key=p.scope_key) AS hints_json FROM sched_conversation_policies p`;

function policyFromRow(row: Row): ConversationPolicy {
  const { claim_through_seq, resume_tokens, historical_through_seq, hints_json, ...fields } = row;
  const group_ids: string[] = JSON.parse(String(hints_json));
  return { ...fields, trashed: !!row.trashed, group_ids, group_id: group_ids[0] ?? null, allow_extract: !!row.allow_extract, allow_urgent_check: !!row.allow_urgent_check,
    allow_memory_write: !!row.allow_memory_write } as unknown as ConversationPolicy;
}

export function findPolicy(tx: SqliteTx, key: string): ConversationPolicy | null {
  const row = tx.prepare(selectPolicies + " WHERE p.scope_key=?").get(key);
  return row ? policyFromRow(row) : null;
}

export function listPolicies(tx: SqliteTx) {
  return tx.prepare(selectPolicies + " ORDER BY p.scope_key").all().map(policyFromRow);
}

export function requirePolicy(tx: SqliteTx, key: string): ConversationPolicy {
  return findPolicy(tx, key) ?? invalid("Unknown conversation policy");
}

// All stored aliases point directly to the current canonical row.
export function resolve(tx: SqliteTx, key: string): string {
  const row = tx.prepare("SELECT alias_of_scope_key FROM sched_conversation_policies WHERE scope_key = ?").get(key);
  return row?.alias_of_scope_key as string | null ?? key;
}

export function deadline(policy: PolicyInput, start: string): string {
  const time = Date.parse(start);
  if (policy.tier === "daily" && policy.daily_run_hhmm) {
    const daily = Date.parse(toBeijingDate(start) + "T" + policy.daily_run_hhmm + ":00+08:00");
    return new Date(daily < time ? daily + 86_400_000 : daily).toISOString();
  }
  const fire = new Date(time + policy.delay_s * 1000);
  if (!Number.isFinite(fire.getTime())) invalid("Delay outside supported date range");
  return fire.toISOString();
}

export function enabled(policy: PolicyInput): boolean {
  return !policy.trashed && policy.allow_extract && policy.tier !== "archive_only" && !policy.alias_of_scope_key;
}

function writeHints(tx: SqliteTx, key: string, hints: string[]) {
  tx.prepare("DELETE FROM sched_policy_group_hints WHERE scope_key=?").run(key);
  const insert = tx.prepare("INSERT INTO sched_policy_group_hints(scope_key,group_id,ord) VALUES (?,?,?)");
  hints.forEach((id, ord) => insert.run(key, id, ord));
}

export function writeSettings(tx: SqliteTx, p: PolicyInput, now: string): void {
  tx.prepare(`INSERT INTO sched_conversation_policies
    (scope_key, platform, account_id, conversation_type, conversation_id, group_id, alias_of_scope_key, display_name,
     tier, delay_s, daily_run_hhmm, allow_extract, allow_urgent_check, allow_memory_write, daily_token_limit, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(scope_key) DO UPDATE SET group_id=excluded.group_id, alias_of_scope_key=excluded.alias_of_scope_key,
      display_name=excluded.display_name, tier=excluded.tier, delay_s=excluded.delay_s, daily_run_hhmm=excluded.daily_run_hhmm,
      allow_extract=excluded.allow_extract, allow_urgent_check=excluded.allow_urgent_check,
      allow_memory_write=excluded.allow_memory_write, daily_token_limit=excluded.daily_token_limit,
      policy_version=policy_version+1, updated_at=excluded.updated_at`)
    .run(p.scope_key, p.platform, p.account_id, p.conversation_type, p.conversation_id, p.group_id, p.alias_of_scope_key,
      p.display_name, p.tier, p.delay_s, p.daily_run_hhmm ?? null, +p.allow_extract, +p.allow_urgent_check,
      +p.allow_memory_write, p.daily_token_limit, now);
  writeHints(tx, p.scope_key, [...new Set(p.group_ids ?? (p.group_id ? [p.group_id] : []))]);
}

function defaultPolicy(key: string, normalLimit: number): PolicyInput {
  const id = decodeScopeKey(key);
  return { ...id, scope_key: key, display_name: id.conversation_id, group_id: null, alias_of_scope_key: null,
    tier: "archive_only", daily_run_hhmm: null, delay_s: 0, allow_extract: false, allow_urgent_check: true,
    allow_memory_write: true, daily_token_limit: normalLimit };
}

export function ensurePolicy(tx: SqliteTx, key: string, normalLimit: number, now: string): ConversationPolicy {
  const existing = findPolicy(tx, key);
  if (existing) return existing;
  const policy = defaultPolicy(key, normalLimit);
  assertPolicy(policy);
  writeSettings(tx, policy, now);
  tx.prepare("UPDATE sched_conversation_policies SET discovered_at=?,discovery_acknowledged=0 WHERE scope_key=?").run(now, key);
  return requirePolicy(tx, key);
}

export function syncMetadata(tx: SqliteTx, items: ConversationMetadata[], now: string, normalLimit: number, unnamedOnly: boolean) {
  const rename = tx.prepare(`UPDATE sched_conversation_policies SET display_name=?,updated_at=? WHERE scope_key=?
    AND display_name_custom=0 AND display_name<>? AND (?=0 OR trim(display_name)='' OR display_name=conversation_id)`);
  for (const item of items) {
    assertConversationMetadata(item);
    const name = item.display_name.trim(), key = encodeScopeKey(item);
    if (!findPolicy(tx, key)) {
      if (!unnamedOnly) writeSettings(tx, { ...defaultPolicy(key, normalLimit), display_name: name }, now);
    } else {
      rename.run(name, now, key, name, Number(unnamedOnly || name === item.conversation_id));
    }
  }
}

// Policy edits recalculate from the existing window anchor. Re-enabling a dormant group starts a new window.
export function reschedule(tx: SqliteTx, p: ConversationPolicy, now: string): void {
  const start = enabled(p) && p.backlog_count ? p.first_unprocessed_at ?? now : null;
  tx.prepare(`UPDATE sched_conversation_policies SET first_unprocessed_at=?, scheduled_fire_at=?,
    status=CASE WHEN ?=0 THEN 'idle' WHEN budget_paused_since IS NOT NULL THEN 'budget_paused'
                WHEN claim_through_seq IS NOT NULL THEN 'processing' WHEN ? IS NULL THEN 'idle' ELSE 'scheduled' END,
    budget_paused_since=CASE WHEN ?=1 THEN budget_paused_since END, updated_at=? WHERE scope_key=?`)
    .run(start, start ? deadline(p, start) : null, +enabled(p), start, +enabled(p), now, p.scope_key);
}

function mergeHistory(tx: SqliteTx, old: ConversationPolicy, target: ConversationPolicy, now: string): void {
  const claimed = tx.prepare(`SELECT 1 FROM sched_conversation_policies
    WHERE scope_key IN (?, ?) AND claim_through_seq IS NOT NULL`).get(old.scope_key, target.scope_key);
  if (claimed) throw new DafeiyuError("SESSION_BUSY", "Finish the active batch before merging conversation history", true);
  tx.prepare("UPDATE sched_pending_changes SET scope_key=? WHERE scope_key=?").run(target.scope_key, old.scope_key);
  tx.prepare("UPDATE sched_token_ledger SET scope_key=? WHERE scope_key=?").run(target.scope_key, old.scope_key);
  const pending = tx.prepare("SELECT COUNT(*) AS n, MIN(seq) AS first_seq, MIN(received_at) AS first_at FROM sched_pending_changes WHERE scope_key=?").get(target.scope_key)!;
  const latest = old.last_received_seq > target.last_received_seq ? old : target;
  const processed = old.last_processed_seq > target.last_processed_seq ? old : target;
  // A previously independent cursor may already be beyond the other name's oldest unprocessed change.
  const through = Math.min(processed.last_processed_seq, pending.first_seq === null ? Infinity : Number(pending.first_seq) - 1);
  tx.prepare(`UPDATE sched_conversation_policies SET last_received_seq=?, last_received_at=?, last_processed_seq=?,
    last_processed_at=?, backlog_count=?, first_unprocessed_at=?, updated_at=? WHERE scope_key=?`)
    .run(latest.last_received_seq, latest.last_received_at, through, processed.last_processed_at, pending.n,
      pending.first_at, now, target.scope_key);
  tx.prepare(`UPDATE sched_conversation_policies SET last_received_seq=0, last_processed_seq=0, last_received_at=NULL,
    last_processed_at=NULL, backlog_count=0, first_unprocessed_at=NULL, scheduled_fire_at=NULL,
    status='idle', budget_paused_since=NULL, resume_tokens=1 WHERE scope_key=?`).run(old.scope_key);
  const hints = [...new Set([...target.group_ids, ...old.group_ids])];
  if (hints.length !== target.group_ids.length) {
    tx.prepare("UPDATE sched_conversation_policies SET group_id=?,policy_version=policy_version+1 WHERE scope_key=?")
      .run(hints[0] ?? null, target.scope_key);
    writeHints(tx, target.scope_key, hints);
  }
  reschedule(tx, requirePolicy(tx, target.scope_key), now);
}

// Trash is a monitoring decision. Keep archive cursors, pending sequences and topic hints intact.
export function setPolicyTrashed(tx: SqliteTx, key: string, trashed: boolean, now: string, versionIncrement = 1): void {
  tx.prepare(`UPDATE sched_conversation_policies SET trashed=?,
    trashed_at=CASE WHEN ? THEN COALESCE(trashed_at, ?) END, tier='archive_only', delay_s=0,
    daily_run_hhmm=NULL, allow_extract=0, allow_urgent_check=0, allow_memory_write=0,
    discovery_acknowledged=1, scheduled_fire_at=NULL, first_unprocessed_at=NULL, status='idle',
    claim_through_seq=NULL, budget_paused_since=NULL, resume_tokens=1, policy_version=policy_version+?, updated_at=?
    WHERE scope_key=? AND (trashed=1 OR ?=1)`).run(+trashed, +trashed, now, versionIncrement, now, key, +trashed);
}

export function upsertPolicy(tx: SqliteTx, input: PolicyInput, now: string): ConversationPolicy {
  if (input.group_ids !== undefined && !Array.isArray(input.group_ids)) invalid("Expected group_ids array");
  const hints = [...new Set(input.group_ids ?? (input.group_id === null ? [] : [input.group_id]))];
  input = { ...input, group_ids: hints, group_id: hints[0] ?? null };
  assertPolicy(input);
  if (hints.some(id => !findGroup(tx, id))) invalid("Unknown workspace group");
  const old = findPolicy(tx, input.scope_key);
  let p = input;
  if (p.alias_of_scope_key !== null) {
    const key = resolve(tx, p.alias_of_scope_key);
    if (key === p.scope_key) invalid("Cyclic conversation alias");
    const id = decodeScopeKey(key);
    if (id.platform !== p.platform || id.account_id !== p.account_id || id.conversation_type !== p.conversation_type)
      invalid("An alias must belong to the same platform, account and conversation type");
    let target = findPolicy(tx, key);
    if (!target) {
      const initial = { ...p, ...id, scope_key: key, alias_of_scope_key: null, display_name: id.conversation_id };
      assertPolicy(initial);
      writeSettings(tx, initial, now);
      target = requirePolicy(tx, key);
    }
    if (old && !old.alias_of_scope_key) {
      mergeHistory(tx, old, target, now);
      target = requirePolicy(tx, key);
    }
    p = { ...p, alias_of_scope_key: key, group_id: target.group_id, group_ids: target.group_ids };
  }
  writeSettings(tx, p, now);
  const canonical = p.alias_of_scope_key ?? p.scope_key;
  const canonicalHints = p.group_ids ?? [];
  for (const row of tx.prepare(selectPolicies + " WHERE p.alias_of_scope_key IN (?,?)").all(canonical, p.scope_key)) {
    const alias = policyFromRow(row);
    if (alias.alias_of_scope_key === canonical && JSON.stringify(alias.group_ids) === JSON.stringify(canonicalHints)) continue;
    writeSettings(tx, { ...alias, alias_of_scope_key: canonical, group_id: p.group_id, group_ids: canonicalHints }, now);
  }
  if (old?.trashed || input.trashed) setPolicyTrashed(tx, p.scope_key, input.trashed ?? true, now, 0);
  else reschedule(tx, requirePolicy(tx, p.scope_key), now);
  return requirePolicy(tx, p.scope_key);
}
