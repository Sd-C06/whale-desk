import type { ModuleMigration } from "@dafeiyu/contracts";

const completeReceipt = "COALESCE(cache_hit_tokens + cache_miss_tokens = prompt_tokens AND prompt_tokens + completion_tokens = total_tokens, 0)";
const receiptHitRate = "REAL GENERATED ALWAYS AS (CASE WHEN coverage_rate=1 THEN 1.0 * cache_hit_tokens / NULLIF(prompt_tokens, 0) END) VIRTUAL";

export const migrations: ModuleMigration[] = [{
  version: 1,
  sql: `
    CREATE TABLE sched_workspace_groups (
      group_id TEXT PRIMARY KEY, name TEXT NOT NULL, topic_kind TEXT NOT NULL DEFAULT 'general',
      board_enabled INTEGER NOT NULL DEFAULT 1, description TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE sched_conversation_policies (
      scope_key TEXT PRIMARY KEY, platform TEXT NOT NULL, account_id TEXT NOT NULL,
      conversation_type TEXT NOT NULL, conversation_id TEXT NOT NULL,
      group_id TEXT REFERENCES sched_workspace_groups,
      alias_of_scope_key TEXT REFERENCES sched_conversation_policies,
      display_name TEXT NOT NULL, tier TEXT NOT NULL DEFAULT 'daily', delay_s INTEGER NOT NULL DEFAULT 86400,
      daily_run_hhmm TEXT, allow_extract INTEGER NOT NULL DEFAULT 1, allow_urgent_check INTEGER NOT NULL DEFAULT 1,
      allow_memory_write INTEGER NOT NULL DEFAULT 1, daily_token_limit INTEGER NOT NULL,
      policy_version INTEGER NOT NULL DEFAULT 1, last_received_seq INTEGER NOT NULL DEFAULT 0,
      last_processed_seq INTEGER NOT NULL DEFAULT 0, last_received_at TEXT, last_processed_at TEXT,
      first_unprocessed_at TEXT, scheduled_fire_at TEXT, backlog_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'idle' CHECK(status IN ('idle','scheduled','processing','budget_paused')),
      budget_paused_since TEXT, resume_tokens INTEGER NOT NULL DEFAULT 1, claim_through_seq INTEGER, updated_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX sched_due ON sched_conversation_policies(scheduled_fire_at, scope_key)
      WHERE scheduled_fire_at IS NOT NULL AND claim_through_seq IS NULL;
    CREATE INDEX sched_aliases ON sched_conversation_policies(alias_of_scope_key);
    -- Sparse, interleaved archive sequences need exact membership for partial commits and renames.
    CREATE TABLE sched_pending_changes (
      seq INTEGER PRIMARY KEY, scope_key TEXT NOT NULL REFERENCES sched_conversation_policies, received_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX sched_pending_scope ON sched_pending_changes(scope_key, seq);
    CREATE TABLE sched_token_ledger (
      usage_id TEXT PRIMARY KEY, biz_date_bj TEXT NOT NULL, scope_key TEXT NOT NULL,
      slot_role TEXT NOT NULL CHECK(slot_role IN ('group_notes','coordination','soul_wakeup')),
      model_id TEXT NOT NULL, estimated_tokens INTEGER NOT NULL, prompt_tokens INTEGER, completion_tokens INTEGER,
      total_tokens INTEGER, status TEXT NOT NULL CHECK(status IN ('reserved','settled','unknown_usage','expired_release')),
      expires_at TEXT NOT NULL, created_at TEXT NOT NULL, settled_at TEXT
    ) STRICT;
    CREATE INDEX sched_token_day ON sched_token_ledger(biz_date_bj, scope_key, slot_role);
    CREATE INDEX sched_token_expiry ON sched_token_ledger(expires_at) WHERE status = 'reserved';
    CREATE TABLE sched_consumer_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
  `
}, {
  version: 2,
  sql: `
    ALTER TABLE sched_token_ledger ADD COLUMN cache_hit_tokens INTEGER CHECK(cache_hit_tokens >= 0);
    ALTER TABLE sched_token_ledger ADD COLUMN cache_miss_tokens INTEGER CHECK(cache_miss_tokens >= 0);
    ALTER TABLE sched_token_ledger ADD COLUMN coverage_rate REAL GENERATED ALWAYS AS
      (CASE WHEN status IN ('settled','unknown_usage') THEN ${completeReceipt} END) VIRTUAL;
    ALTER TABLE sched_token_ledger ADD COLUMN cache_hit_rate ${receiptHitRate};
    CREATE TABLE sched_soul_chat_usage (
      session_id TEXT NOT NULL, event_seq INTEGER NOT NULL, biz_date_bj TEXT NOT NULL, model_id TEXT,
      prompt_tokens INTEGER, completion_tokens INTEGER, total_tokens INTEGER,
      cache_hit_tokens INTEGER, cache_miss_tokens INTEGER,
      coverage_rate REAL GENERATED ALWAYS AS (${completeReceipt}) VIRTUAL,
      cache_hit_rate ${receiptHitRate}, PRIMARY KEY(session_id, event_seq)
    ) STRICT;
    CREATE INDEX sched_chat_day ON sched_soul_chat_usage(biz_date_bj);
  `
}, {
  version: 3,
  rebuildTable: "sched_conversation_policies",
  sql: `
    CREATE TABLE sched_conversation_policies_v3 (
      scope_key TEXT PRIMARY KEY, platform TEXT NOT NULL, account_id TEXT NOT NULL,
      conversation_type TEXT NOT NULL, conversation_id TEXT NOT NULL,
      group_id TEXT REFERENCES sched_workspace_groups,
      alias_of_scope_key TEXT REFERENCES sched_conversation_policies,
      display_name TEXT NOT NULL, tier TEXT NOT NULL DEFAULT 'daily', delay_s INTEGER NOT NULL DEFAULT 86400,
      daily_run_hhmm TEXT, allow_extract INTEGER NOT NULL DEFAULT 1, allow_urgent_check INTEGER NOT NULL DEFAULT 1,
      allow_memory_write INTEGER NOT NULL DEFAULT 1, daily_token_limit INTEGER,
      policy_version INTEGER NOT NULL DEFAULT 1, last_received_seq INTEGER NOT NULL DEFAULT 0,
      last_processed_seq INTEGER NOT NULL DEFAULT 0, last_received_at TEXT, last_processed_at TEXT,
      first_unprocessed_at TEXT, scheduled_fire_at TEXT, backlog_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'idle' CHECK(status IN ('idle','scheduled','processing','budget_paused')),
      budget_paused_since TEXT, resume_tokens INTEGER NOT NULL DEFAULT 1, claim_through_seq INTEGER, updated_at TEXT NOT NULL
    ) STRICT;
    INSERT INTO sched_conversation_policies_v3 SELECT * FROM sched_conversation_policies;
    DROP TABLE sched_conversation_policies;
    ALTER TABLE sched_conversation_policies_v3 RENAME TO sched_conversation_policies;
    ALTER TABLE sched_conversation_policies ADD COLUMN display_name_custom INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sched_conversation_policies ADD COLUMN discovered_at TEXT;
    ALTER TABLE sched_conversation_policies ADD COLUMN discovery_acknowledged INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE sched_conversation_policies ADD COLUMN historical_through_seq INTEGER NOT NULL DEFAULT 0;
  `
}, {
  version: 4,
  sql: `
    CREATE TABLE sched_policy_group_hints (
      scope_key TEXT NOT NULL REFERENCES sched_conversation_policies ON DELETE CASCADE,
      group_id TEXT NOT NULL REFERENCES sched_workspace_groups ON DELETE CASCADE,
      ord INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(scope_key, group_id)
    ) STRICT;
    CREATE INDEX sched_policy_hints_group ON sched_policy_group_hints(group_id, scope_key);
    INSERT OR IGNORE INTO sched_policy_group_hints(scope_key, group_id, ord)
      SELECT scope_key, group_id, 0 FROM sched_conversation_policies WHERE group_id IS NOT NULL;
  `
}, {
  version: 5,
  sql: `
    ALTER TABLE sched_conversation_policies ADD COLUMN trashed INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sched_conversation_policies ADD COLUMN trashed_at TEXT;
  `
}];
