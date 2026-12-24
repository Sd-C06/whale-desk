export const migrations = [{ version: 1, sql: `
  CREATE TABLE IF NOT EXISTS notify_owner_notifications (
    notification_id TEXT PRIMARY KEY, event_id TEXT NOT NULL, version INTEGER NOT NULL, urgency TEXT NOT NULL,
    matter_id TEXT, reason TEXT NOT NULL, summary_json TEXT NOT NULL, fallback_body TEXT NOT NULL, rendered_body TEXT,
    dispatch_status TEXT NOT NULL DEFAULT 'pending', expires_at TEXT NOT NULL, created_at TEXT NOT NULL, dispatched_at TEXT,
    UNIQUE(event_id,version)
  );
  CREATE TABLE IF NOT EXISTS notify_clawbot_bindings (
    id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, owner_id TEXT NOT NULL, session_id TEXT NOT NULL,
    binding_version INTEGER NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX notify_active_binding ON notify_clawbot_bindings(active) WHERE active=1;
  CREATE UNIQUE INDEX notify_binding_version ON notify_clawbot_bindings(binding_version);
  CREATE TABLE notify_clawbot_outbox (
    delivery_id TEXT PRIMARY KEY, event_id TEXT NOT NULL, version INTEGER NOT NULL, route TEXT NOT NULL,
    binding_version INTEGER NOT NULL, account_id TEXT NOT NULL, owner_id TEXT NOT NULL, body TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','sending','waiting_context','platform_accepted','failed','unknown','expired')),
    available_at TEXT NOT NULL, expires_at TEXT NOT NULL, lease_token TEXT, lease_until TEXT, last_lease TEXT,
    attempt INTEGER NOT NULL DEFAULT 0, unknown_retry_count INTEGER NOT NULL DEFAULT 0 CHECK(unknown_retry_count IN (0,1)),
    last_error_code TEXT, last_error_msg TEXT, receipt_json TEXT, reported_leases TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(event_id,version,route,binding_version)
  );
  CREATE INDEX notify_outbox_claim ON notify_clawbot_outbox(account_id,owner_id,status,available_at);
  CREATE TABLE IF NOT EXISTS notify_clawbot_inbound_cache (
    request_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, sender_id TEXT NOT NULL,
    session_id TEXT NOT NULL, reply_text TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TRIGGER notify_binding_retired AFTER UPDATE OF active ON notify_clawbot_bindings
  WHEN OLD.active=1 AND NEW.active=0 BEGIN
    DELETE FROM notify_clawbot_inbound_cache WHERE account_id=OLD.account_id AND sender_id=OLD.owner_id;
    UPDATE notify_clawbot_outbox SET status='expired',lease_token=NULL,lease_until=NULL,
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE binding_version=OLD.binding_version AND status IN ('pending','sending','waiting_context','unknown');
  END;
  CREATE TABLE notify_owner_read_receipts (
    event_id TEXT NOT NULL, version INTEGER NOT NULL, channel TEXT NOT NULL, read_at TEXT NOT NULL,
    PRIMARY KEY(event_id,version,channel)
  );
  CREATE TABLE IF NOT EXISTS notify_desktop_items (
    item_id TEXT PRIMARY KEY, event_id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL,
    body TEXT NOT NULL, urgency TEXT NOT NULL, read_at TEXT, created_at TEXT NOT NULL, UNIQUE(event_id,version)
  );
` }];
