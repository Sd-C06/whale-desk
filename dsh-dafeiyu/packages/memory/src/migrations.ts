import type { ModuleMigration } from "@dafeiyu/contracts";

export const migrations: ModuleMigration[] = [{
  version: 1,
  sql: `
    CREATE TABLE mem_bank_state (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE mem_hindsight_documents (
      bank_id TEXT NOT NULL, document_id TEXT NOT NULL, content_version INTEGER NOT NULL,
      category TEXT NOT NULL, content_hash TEXT NOT NULL, source_refs_json TEXT NOT NULL,
      evidence_status TEXT NOT NULL DEFAULT 'active', reason TEXT NOT NULL,
      remote_status TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (bank_id, document_id)
    );
    CREATE TABLE mem_hindsight_operations (
      op_id TEXT PRIMARY KEY, bank_id TEXT NOT NULL, document_id TEXT NOT NULL,
      content_version INTEGER NOT NULL, op_type TEXT NOT NULL, status TEXT NOT NULL,
      last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      attempt_id TEXT, lease_until TEXT,
      UNIQUE (bank_id, document_id, content_version, op_type)
    );
    CREATE TABLE mem_expired_sources (
      namespace TEXT NOT NULL, record_id TEXT NOT NULL, PRIMARY KEY (namespace, record_id)
    );`
}];
