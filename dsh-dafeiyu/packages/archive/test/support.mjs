import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { computeLegacyQqRecordId, computeLegacyWechatRecordId } from "@dafeiyu/contracts";
import { FakeClock, fixture_six_groups_tea_party } from "@dafeiyu/contracts/testing";
import { createArchiveService } from "@dafeiyu/archive";
import { appendChange, transaction } from "../dist/schema.js";

export const [qq, , wx] = fixture_six_groups_tea_party.messages;
export const idOf = message => message.platform === "qq" ? computeLegacyQqRecordId(message) : computeLegacyWechatRecordId(message);
export function setup(t, enabled = true) {
  const directory = mkdtempSync(join(tmpdir(), "dafeiyu-m1-"));
  const clock = new FakeClock();
  const opts = {
    archive_db_path: join(directory, "archive.sqlite3"), search_index_db_path: join(directory, "search_index.sqlite3"),
    attachments_root: join(directory, "attachments"), fts5_enabled: enabled, clock
  };
  let archive = createArchiveService(opts);
  t.after(() => { try { archive.close(); } finally { rmSync(directory, { recursive: true, force: true }); } });
  return {
    directory, clock, opts, get archive() { return archive; },
    reopen() { archive.close(); archive = createArchiveService(opts); return archive; }
  };
}
export function sqlite(path, fn) {
  const db = new DatabaseSync(path);
  try { return fn(db); } finally { db.close(); }
}

// Only for disposable DSH archives. The original must already exist via live ingestion.
export function changeFixtureRecord(path, ref, { revision, text, deleted = false }, clock) {
  const at = clock.now().toISOString();
  sqlite(path, db => transaction(db, true, () => {
    const row = db.prepare(`UPDATE records SET revision=?, text=?, deleted_at=?,
      body_json=json_set(body_json, '$.revision', ?, '$.text', ?)
      WHERE namespace=? AND id=? AND revision<? RETURNING rowid AS docid`)
      .get(revision, text, deleted ? at : null, revision, text, ref.namespace, ref.record_id, revision);
    assert.ok(row, "expected an earlier fixture revision for " + ref.record_id);
    appendChange(db, row.docid, deleted ? "deleted" : "revised", at);
  }));
}
