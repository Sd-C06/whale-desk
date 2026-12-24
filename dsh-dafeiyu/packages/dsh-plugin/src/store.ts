import type { StateDb, SqliteTx } from "@dafeiyu/contracts";

export function migrate(db: StateDb) {
  db.applyModuleMigrations("dsh-plugin", [{ version: 1, sql: `
    CREATE TABLE IF NOT EXISTS notify_owner_notifications (
      notification_id TEXT PRIMARY KEY, event_id TEXT NOT NULL, version INTEGER NOT NULL, urgency TEXT NOT NULL,
      matter_id TEXT, reason TEXT NOT NULL, summary_json TEXT NOT NULL, fallback_body TEXT NOT NULL,
      rendered_body TEXT, dispatch_status TEXT NOT NULL DEFAULT 'pending', expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL, dispatched_at TEXT, UNIQUE(event_id,version));
    CREATE TABLE IF NOT EXISTS notify_desktop_items (item_id TEXT PRIMARY KEY, event_id TEXT NOT NULL,
      version INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, urgency TEXT NOT NULL, read_at TEXT,
      created_at TEXT NOT NULL, UNIQUE(event_id,version));
    CREATE TABLE IF NOT EXISTS notify_clawbot_bindings (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL,
      owner_id TEXT NOT NULL, session_id TEXT NOT NULL, binding_version INTEGER NOT NULL, active INTEGER NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS notify_clawbot_inbound_cache (request_id TEXT PRIMARY KEY, account_id TEXT NOT NULL,
      sender_id TEXT NOT NULL, session_id TEXT NOT NULL, reply_text TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE plugin_session (id INTEGER PRIMARY KEY CHECK(id=1), session_id TEXT NOT NULL);
    CREATE TABLE plugin_previous_main (session_id TEXT PRIMARY KEY, binding_version INTEGER NOT NULL);
    CREATE TABLE plugin_owner_queue (request_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, binding_version INTEGER NOT NULL,
      body TEXT NOT NULL, acknowledged INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE plugin_notice_delivery (event_id TEXT NOT NULL, version INTEGER NOT NULL, session_id TEXT NOT NULL,
      needs_context INTEGER NOT NULL, windows_pending INTEGER NOT NULL, needs_binding INTEGER NOT NULL,
      PRIMARY KEY(event_id,version));
    CREATE TABLE plugin_counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
    CREATE TABLE plugin_wakeup_usage (event_id TEXT NOT NULL, version INTEGER NOT NULL, usage_id TEXT NOT NULL,
      PRIMARY KEY(event_id,version));
    CREATE TABLE plugin_reminder_sessions (session_id TEXT PRIMARY KEY);
  ` }, { version: 2, sql: `
    CREATE TABLE plugin_panel_messages (
      session_id TEXT NOT NULL, request_id TEXT NOT NULL, user_text TEXT NOT NULL, reply_text TEXT,
      fast_path INTEGER NOT NULL, created_at TEXT NOT NULL, replied_at TEXT,
      PRIMARY KEY(session_id,request_id));
    ALTER TABLE notify_clawbot_inbound_cache ADD COLUMN fast_user_text TEXT;
    ALTER TABLE plugin_owner_queue RENAME TO plugin_owner_queue_v1;
    CREATE TABLE plugin_owner_queue (
      session_id TEXT NOT NULL, source TEXT NOT NULL, request_id TEXT NOT NULL, binding_version INTEGER,
      body TEXT NOT NULL, acknowledged INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(session_id,source,request_id));
    INSERT INTO plugin_owner_queue(session_id,source,request_id,binding_version,body,acknowledged)
      SELECT session_id,'clawbot',request_id,binding_version,body,acknowledged FROM plugin_owner_queue_v1 ORDER BY rowid;
    DROP TABLE plugin_owner_queue_v1;
  ` }, { version: 3, sql: `
    CREATE TABLE IF NOT EXISTS plugin_acked_gaps (
      gap_id TEXT PRIMARY KEY,
      acked_at TEXT NOT NULL
    );
  ` }, { version: 4, sql: `
    CREATE TABLE IF NOT EXISTS plugin_activity_tasks (
      task_id TEXT PRIMARY KEY,
      activity_type TEXT NOT NULL,
      resource_key TEXT,
      session_id TEXT,
      goal TEXT NOT NULL,
      instructions TEXT,
      status TEXT NOT NULL,
      max_steps INTEGER NOT NULL,
      steps_used INTEGER NOT NULL DEFAULT 0,
      result_summary TEXT,
      error_message TEXT,
      urgent_flag INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_activity_tasks_created ON plugin_activity_tasks(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_tasks_session ON plugin_activity_tasks(session_id);
    CREATE TABLE IF NOT EXISTS plugin_activity_leases (
      resource_key TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      acquired_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plugin_activity_diaries (
      diary_id TEXT PRIMARY KEY,
      biz_date_bj TEXT NOT NULL,
      activity_type TEXT NOT NULL,
      task_id TEXT,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      highlights_json TEXT NOT NULL DEFAULT '[]',
      reported_to_soul INTEGER NOT NULL DEFAULT 0,
      promoted_memory_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_activity_diaries_date ON plugin_activity_diaries(biz_date_bj DESC, created_at DESC);
  ` }, { version: 5, sql: `
    CREATE TABLE IF NOT EXISTS plugin_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  ` }, { version: 6, sql: `
    CREATE TABLE IF NOT EXISTS plugin_owner_activity (
      binding_version INTEGER PRIMARY KEY,
      last_owner_at INTEGER NOT NULL,
      last_source TEXT NOT NULL,
      last_request_id TEXT NOT NULL
    );
    ALTER TABLE plugin_owner_queue ADD COLUMN prior_owner_at INTEGER;
    ALTER TABLE plugin_owner_queue ADD COLUMN origin TEXT;
  ` }, { version: 7, sql: `
    CREATE TABLE IF NOT EXISTS plugin_proactive_cards (
      card_id TEXT PRIMARY KEY,
      dedup_key TEXT UNIQUE NOT NULL,
      kind TEXT NOT NULL,
      biz_date_bj TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      meta_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'active',
      snooze_until TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_proactive_status_date ON plugin_proactive_cards(status, biz_date_bj DESC, created_at DESC);
    CREATE TABLE IF NOT EXISTS plugin_proactive_sent_keys (
      dedup_key TEXT PRIMARY KEY,
      card_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    ALTER TABLE plugin_wakeup_usage ADD COLUMN rendered_body TEXT;
    ALTER TABLE plugin_wakeup_usage ADD COLUMN render_mode TEXT;
  ` }, { version: 8, sql: `
    ALTER TABLE plugin_panel_messages ADD COLUMN attachments_json TEXT;
    ALTER TABLE plugin_owner_queue ADD COLUMN payload_json TEXT;
    CREATE TABLE IF NOT EXISTS plugin_outbound_drafts (
      draft_id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      account_id TEXT,
      conversation_type TEXT,
      conversation_id TEXT,
      conversation_title TEXT NOT NULL,
      scope_key TEXT,
      reply_to_source_ref_json TEXT,
      body TEXT NOT NULL,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      delivery_event_id TEXT,
      copied_at TEXT,
      sent_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_outbound_drafts_status_updated ON plugin_outbound_drafts(status, updated_at DESC);
  ` }]);
}
export function recordOwnerActivityInTx(tx: SqliteTx, bindingVersion: number, atMs: number, source: string, requestId: string) {
  if (!tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_owner_activity'").get()) return;
  tx.prepare(`INSERT INTO plugin_owner_activity(binding_version,last_owner_at,last_source,last_request_id)
    VALUES(?,?,?,?) ON CONFLICT(binding_version) DO UPDATE SET
      last_owner_at=CASE WHEN excluded.last_owner_at>=last_owner_at THEN excluded.last_owner_at ELSE last_owner_at END,
      last_source=CASE WHEN excluded.last_owner_at>=last_owner_at THEN excluded.last_source ELSE last_source END,
      last_request_id=CASE WHEN excluded.last_owner_at>=last_owner_at THEN excluded.last_request_id ELSE last_request_id END`)
    .run(bindingVersion, atMs, source, requestId);
}
export function lastOwnerActivityInTx(tx: SqliteTx, bindingVersion: number): { last_owner_at: number; last_source: string; last_request_id: string } | null {
  if (!tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_owner_activity'").get()) return null;
  const row = tx.prepare("SELECT last_owner_at,last_source,last_request_id FROM plugin_owner_activity WHERE binding_version=?").get(bindingVersion);
  return row ? { last_owner_at: Number(row.last_owner_at), last_source: String(row.last_source), last_request_id: String(row.last_request_id) } : null;
}
export function bindingInTx(tx: SqliteTx) {
  const row = tx.prepare("SELECT account_id, owner_id, session_id, binding_version FROM notify_clawbot_bindings WHERE active=1 ORDER BY binding_version DESC LIMIT 1").get();
  return row ? { account_id: String(row.account_id), owner_id: String(row.owner_id), session_id: String(row.session_id),
    binding_version: Number(row.binding_version) } : null;
}
export function storedChatMessages(tx: SqliteTx, session: string) {
  const hasAtt = Boolean(tx.prepare("SELECT 1 FROM pragma_table_info('plugin_panel_messages') WHERE name='attachments_json'").get());
  const attCol = hasAtt ? "attachments_json" : "NULL AS attachments_json";
  return tx.prepare(`SELECT 'panel' AS source,request_id,user_text,reply_text,fast_path,created_at,replied_at,${attCol}
    FROM plugin_panel_messages WHERE session_id=?
    UNION ALL SELECT 'clawbot',request_id,fast_user_text,reply_text,1,created_at,created_at,NULL
    FROM notify_clawbot_inbound_cache WHERE session_id=? AND fast_user_text IS NOT NULL ORDER BY created_at`).all(session, session);
}
