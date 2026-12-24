import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { DafeiyuError, invalid, type ArchivedRecord, type ArchiveServiceOptions, type SourceRef } from "@dafeiyu/contracts";

export type Row = Record<string, SQLOutputValue>;

export function storage<T>(fn: () => T): T {
  try { return fn(); }
  catch (error) {
    if (error instanceof DafeiyuError) throw error;
    const cause = error as NodeJS.ErrnoException & { errcode?: number };
    const busy = [5, 6].includes((cause.errcode ?? 0) & 255) || ["EBUSY", "EPERM", "EACCES"].includes(cause.code ?? "");
    throw new DafeiyuError("STORAGE_ERROR", cause.message, busy);
  }
}

export function transaction<T>(db: DatabaseSync, write: boolean, fn: () => T): T {
  return storage(() => {
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  });
}

export function readRecord(row: Row): ArchivedRecord {
  return JSON.parse(String(row.body_json)) as ArchivedRecord;
}

export function sourceRef(row: Row): SourceRef {
  return {
    namespace: String(row.namespace), record_id: String(row.record_id), revision: Number(row.revision),
    scope_key: String(row.scope_key), occurred_at: String(row.occurred_at), time_source: row.time_source as ArchivedRecord["time_source"]
  };
}

export function openArchive(opts: ArchiveServiceOptions): DatabaseSync {
  const files = [opts.archive_db_path, opts.search_index_db_path];
  if (files[0] !== ":memory:" && resolve(files[0]) === resolve(files[1])) invalid("Archive and search require separate files");
  for (const path of files) if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(files[0]);
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON");
    db.prepare("ATTACH DATABASE ? AS search_idx").run(files[1]);
    db.exec("PRAGMA search_idx.journal_mode=WAL; PRAGMA search_idx.secure_delete=ON");
    transaction(db, true, () => db.exec(`
      CREATE TABLE IF NOT EXISTS records (
        namespace TEXT NOT NULL, id TEXT NOT NULL, scope_key TEXT NOT NULL, platform TEXT NOT NULL,
        account_id TEXT NOT NULL, conversation_type TEXT NOT NULL, conversation_id TEXT NOT NULL, message_id TEXT NOT NULL,
        sender_id TEXT, sender_name TEXT, occurred_at TEXT NOT NULL, observed_at TEXT, archived_at TEXT NOT NULL,
        time_source TEXT NOT NULL, capture_method TEXT, revision INTEGER NOT NULL, text TEXT NOT NULL,
        body_json TEXT NOT NULL, legacy_body TEXT, deleted_at TEXT, purged_at TEXT, ocr_hash TEXT,
        PRIMARY KEY(namespace,id)
      );
      CREATE INDEX IF NOT EXISTS records_scope_time ON records(scope_key,occurred_at,id);
      CREATE INDEX IF NOT EXISTS records_archive_time ON records(archived_at);
      CREATE INDEX IF NOT EXISTS records_ocr_time ON records(scope_key,ocr_hash,coalesce(observed_at,occurred_at)) WHERE ocr_hash IS NOT NULL;
      CREATE TABLE IF NOT EXISTS record_changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, namespace TEXT NOT NULL, record_id TEXT NOT NULL,
        scope_key TEXT NOT NULL, revision INTEGER NOT NULL, op TEXT NOT NULL, occurred_at TEXT NOT NULL,
        archived_at TEXT NOT NULL, time_source TEXT NOT NULL, docid INTEGER NOT NULL,
        change_token TEXT NOT NULL DEFAULT (hex(randomblob(16)))
      );
      CREATE INDEX IF NOT EXISTS changes_namespace ON record_changes(namespace,seq);
      CREATE TABLE IF NOT EXISTS purge_tombstones (
        namespace TEXT NOT NULL, record_id TEXT NOT NULL, dedup_hash TEXT NOT NULL, purged_at TEXT NOT NULL,
        scope_key TEXT NOT NULL, revision INTEGER NOT NULL, occurred_at TEXT NOT NULL, time_source TEXT NOT NULL,
        cleanup_pending INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(namespace,record_id)
      );
      CREATE TABLE IF NOT EXISTS ocr_dedup_fingerprints (
        scope_key TEXT NOT NULL, content_hash TEXT NOT NULL, first_record_id TEXT NOT NULL,
        last_seen_at TEXT NOT NULL, purged INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(scope_key,content_hash)
      );
      CREATE INDEX IF NOT EXISTS records_wechat_observed ON records(account_id,coalesce(observed_at,occurred_at))
        WHERE platform='wechat' AND deleted_at IS NULL;
      CREATE TABLE IF NOT EXISTS phone_notification_observations (
        observation_id TEXT PRIMARY KEY, receiver_account_ref TEXT NOT NULL, device_ref TEXT NOT NULL,
        notification_key TEXT NOT NULL, observed_at TEXT NOT NULL, archived_at TEXT NOT NULL,
        notification_when_ms INTEGER, notification_updated_ms INTEGER NOT NULL,
        notification_created_ms INTEGER, notification_ranking_ms INTEGER,
        title TEXT NOT NULL, text TEXT NOT NULL, parsed_sender TEXT, parsed_body TEXT NOT NULL,
        unread_count INTEGER, truncated INTEGER NOT NULL, source TEXT NOT NULL, content_hash TEXT NOT NULL,
        UNIQUE(receiver_account_ref,notification_key,notification_updated_ms,content_hash)
      );
      CREATE INDEX IF NOT EXISTS phone_account_time ON phone_notification_observations(receiver_account_ref,notification_updated_ms);
      CREATE INDEX IF NOT EXISTS phone_archive_time ON phone_notification_observations(archived_at);
      CREATE TABLE IF NOT EXISTS observation_source_links (
        observation_id TEXT PRIMARY KEY REFERENCES phone_notification_observations(observation_id) ON DELETE CASCADE,
        namespace TEXT NOT NULL, record_id TEXT NOT NULL, revision INTEGER NOT NULL, linked_at TEXT NOT NULL,
        FOREIGN KEY(namespace,record_id) REFERENCES records(namespace,id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS phone_link_record ON observation_source_links(namespace,record_id);
      CREATE TABLE IF NOT EXISTS capture_gaps (
        gap_id TEXT PRIMARY KEY, scope_key TEXT, platform TEXT NOT NULL, account_id TEXT NOT NULL,
        gap_start_at TEXT NOT NULL, gap_end_at TEXT NOT NULL, reason TEXT NOT NULL, detail TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS attachment_refs (
        namespace TEXT NOT NULL, record_id TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY(namespace,record_id,path),
        FOREIGN KEY(namespace,record_id) REFERENCES records(namespace,id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS attachments_by_path ON attachment_refs(path);
      CREATE TABLE IF NOT EXISTS attachment_gc (path TEXT PRIMARY KEY);
    `));
    return db;
  } catch (error) { db.close(); throw error; }
}

export function appendChange(db: DatabaseSync, docid: number, op: string, at: string) {
  db.prepare(`INSERT INTO record_changes(namespace,record_id,scope_key,revision,op,occurred_at,archived_at,time_source,docid)
    SELECT namespace,id,scope_key,revision,?,occurred_at,?,time_source,rowid FROM records WHERE rowid=?`)
    .run(op, at, docid);
}
