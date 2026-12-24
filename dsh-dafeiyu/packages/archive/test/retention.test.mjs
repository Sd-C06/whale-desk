import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeScopeKey } from "@dafeiyu/contracts";
import { qq, setup, sqlite, wx } from "./support.mjs";

test("M1-AC6 | calendar cutoff, preview, physical purge, referenced files and tombstones", t => {
  const f = setup(t);
  const root = f.opts.attachments_root;
  mkdirSync(root);
  for (const name of ["expired.txt", "shared.txt", "unrelated.txt"]) writeFileSync(join(root, name), name);
  const marker = "RetiredUniquePayload2077";
  f.clock.set("2027-02-28T01:02:03.456Z");
  const old = { ...qq, text: "历史茶会 " + marker, attachments: ["expired.txt", { local_path: "shared.txt" }] };
  const expired = f.archive.ingestMessage(old).source_ref;
  f.clock.advance(1);
  const keep = f.archive.ingestMessage({ ...qq, message_id: "keep", text: "新记录", attachments: ["shared.txt"] }).source_ref;
  f.clock.set("2027-08-31T01:02:03.456Z");
  const run = dry_run => f.archive.runRetentionPurge({ older_than_months: 6, dry_run });
  const query = { q: "历史茶会", scope_keys: [encodeScopeKey(qq)], limit: 5 };
  const tableCount = (file, table) => sqlite(file, db => db.prepare("SELECT count(*) n FROM " + table).get().n);
  assert.deepEqual(run(true), { record_count: 1, dry_run: true, expired_refs: [expired] });
  assert.equal(tableCount(f.opts.archive_db_path, "purge_tombstones"), 0);
  assert.equal(tableCount(f.opts.search_index_db_path, "fts_docs"), 2);
  assert.equal(f.archive.searchRecords(query).total_matched, 1);
  assert.ok(existsSync(join(root, "expired.txt")));
  assert.deepEqual(run(false), { record_count: 1, dry_run: false, expired_refs: [expired] });
  assert.equal(tableCount(f.opts.archive_db_path, "records"), 1);
  assert.equal(tableCount(f.opts.search_index_db_path, "fts_docs"), 1);
  assert.equal(f.archive.searchRecords(query).total_matched, 0);
  assert.equal(f.archive.getRecord(keep.namespace, keep.record_id).text, "新记录");
  assert.ok(!existsSync(join(root, "expired.txt")));
  for (const name of ["shared.txt", "unrelated.txt"]) assert.ok(existsSync(join(root, name)));
  assert.deepEqual(run(false).expired_refs, []);
  assert.deepEqual(f.archive.pullChanges({ after_seq: 2, limit: 10 }).items.map(r => [r.op, r.record_id]), [["purged", expired.record_id]]);
  assert.deepEqual(f.archive.ingestMessage(old), { status: "ignored_purged", source_ref: expired });
  f.archive.close();
  for (const file of [f.opts.archive_db_path, f.opts.search_index_db_path])
    assert.equal(readFileSync(file).toString("latin1").toLowerCase().includes(marker.toLowerCase()), false);
});

test("M1-AC6 | failed unlink can finish after restart and returns expired refs", t => {
  const f = setup(t);
  const path = join(f.opts.attachments_root, "locked");
  mkdirSync(path, { recursive: true }); // unlink of a directory fails on Windows and POSIX.
  const ref = f.archive.ingestMessage({ ...qq, attachments: ["locked"] }).source_ref;
  f.clock.set("2027-07-01T00:00:00.000Z");
  const purge = () => f.archive.runRetentionPurge({ older_than_months: 6, dry_run: false });
  assert.throws(purge);
  assert.equal(f.archive.verifyRecordById(ref).status, "expired_after_retention");
  f.reopen();
  rmdirSync(path);
  writeFileSync(path, "retry");
  assert.deepEqual(purge().expired_refs, [ref]);
  assert.ok(!existsSync(path));
});

test("a failed change-log append rolls back the record and OCR fingerprint", t => {
  const f = setup(t);
  const message = { ...wx, message_id: "observed-atomic", capture_method: "rapidocr-screen", time_source: "observed" };
  sqlite(f.opts.archive_db_path, db => db.exec("CREATE TRIGGER fail_change BEFORE INSERT ON record_changes BEGIN SELECT raise(ABORT,'injected'); END"));
  assert.throws(() => f.archive.ingestMessage(message), /injected/);
  assert.deepEqual(sqlite(f.opts.archive_db_path, db => ["records", "record_changes", "ocr_dedup_fingerprints"].map(
    table => db.prepare("SELECT count(*) n FROM " + table).get().n)), [0, 0, 0]);
  sqlite(f.opts.archive_db_path, db => db.exec("DROP TRIGGER fail_change"));
  f.reopen();
  assert.equal(f.archive.ingestMessage(message).status, "created");
});
