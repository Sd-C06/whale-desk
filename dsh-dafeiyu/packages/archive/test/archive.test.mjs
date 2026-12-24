import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { copyFileSync, rmSync } from "node:fs";
import { createArchiveService } from "@dafeiyu/archive";
import { encodeScopeKey } from "@dafeiyu/contracts";
import { fixture_5001_messages, runArchiveContractSuite } from "@dafeiyu/contracts/testing";
import { changeFixtureRecord, idOf, qq, setup, sqlite, wx } from "./support.mjs";

function seedChange(archive, path, clock, message_id, revision, deleted = false) {
  const original = archive.ingestMessage({ ...qq, message_id, text: "修订前的合成原话" });
  assert.equal(original.status, "created");
  changeFixtureRecord(path, original.source_ref, { revision, text: qq.text, deleted }, clock);
  return original.source_ref;
}

runArchiveContractSuite(({ directory, clock, seed }) => {
  const archive = createArchiveService({
    archive_db_path: join(directory, "archive.sqlite3"),
    search_index_db_path: join(directory, "search_index.sqlite3"), fts5_enabled: true, clock
  });
  try {
    const path = join(directory, "archive.sqlite3");
    const [revised] = seed.records, [deleted] = seed.deleted_refs;
    assert.equal(seedChange(archive, path, clock, revised.message_id, revised.revision).record_id, revised.record_id);
    assert.equal(seedChange(archive, path, clock, "archive-deleted", deleted.revision, true).record_id, deleted.record_id);
    return archive;
  } catch (error) { archive.close(); throw error; }
});

test("replaying a lost QQ gap receipt after reopening returns the same observation", t => {
  const f = setup(t);
  const gap = { platform: "qq", account_id: "1234", reason: "onebot_6201_disconnected",
    gap_start_at: "2026-12-21T01:00:00.000Z", gap_end_at: "2026-12-21T01:02:00.000Z" };
  const first = f.archive.recordCaptureGap(gap);
  f.reopen();
  assert.deepEqual(f.archive.recordCaptureGap(gap), first);
  assert.notEqual(f.archive.recordCaptureGap({ ...gap, account_id: "4321" }).gap_id, first.gap_id);
  assert.equal(f.archive.listCaptureGaps({}).length, 2);
});

for (const first of ["rapidocr-screen", "wxocr-screen"]) test("two same-sender group bubbles deduplicate across restart and engine change from " + first, t => {
  const f = setup(t);
  const message = { ...wx, platform: "wechat", conversation_type: "group", sender_id: "member", text: "收到",
    time_source: "observed", observed_at: wx.occurred_at };
  for (const pass of [1, 2]) {
    const capture_method = pass === 1 ? first : first === "rapidocr-screen" ? "wxocr-screen" : "rapidocr-screen";
    for (const occurrence of [1, 2]) {
      const result = f.archive.ingestMessage({ ...message, capture_method, message_id: "observed-" + pass + "-" + occurrence,
        ...(occurrence === 2 ? { ocr_occurrence: 2 } : {}) });
      assert.equal(result.status, pass === 1 ? "created" : "ignored_ocr_duplicate");
      const record = f.archive.getRecord(result.source_ref.namespace, result.source_ref.record_id);
      assert.equal(record.capture_method, first);
      assert.equal(record.needs_review, true);
      assert.equal(record.ocr_occurrence ?? 1, occurrence);
    }
    f.reopen();
  }
  assert.equal(f.archive.pullChanges({ after_seq: 0, limit: 10 }).items.length, 2);
});

test("M1-AC2 | 5,001 changes, restart at 2,500 inside a 200-item page", t => {
  const f = setup(t);
  for (const m of fixture_5001_messages) assert.equal(f.archive.ingestMessage(m).status, "created");
  const seen = [];
  let cursor = 0;
  while (seen.length < fixture_5001_messages.length) {
    const page = f.archive.pullChanges({ after_seq: cursor, limit: 200 });
    assert.ok(page.items.length > 0 && page.items.length <= 200);
    assert.equal(page.next_after_seq, page.items.at(-1).seq);
    for (const change of page.items) {
      assert.equal(change.seq, cursor + 1);
      cursor = change.seq;
      seen.push(change.record_id);
      if (cursor === 2500) { f.reopen(); break; }
    }
    assert.equal(page.has_more, cursor < fixture_5001_messages.length);
  }
  assert.deepEqual(seen, fixture_5001_messages.map(idOf));
  assert.equal(new Set(seen).size, 5001);
  assert.match(f.archive.getRecord("qq-inbox", seen.at(-1)).text, /最终改期/);
  assert.deepEqual(f.archive.pullChanges({ after_seq: cursor, limit: 200 }), { items: [], next_after_seq: 5001, has_more: false });
  assert.deepEqual(f.archive.pullChanges({ namespaces: ["wechat-inbox"], after_seq: 0, limit: 200 }).items, []);
});

test("two identical private bubbles on one screen retain two sources, re-scans keep those same two", t => {
  const f = setup(t);
  const bubble = { ...wx, conversation_type: "private", capture_method: "rapidocr-screen", time_source: "observed" };
  const post = (id, n) => f.archive.ingestMessage({ ...bubble, message_id: "observed-" + id, ...(n && { ocr_occurrence: n }) });
  const a = post("a"), b = post("b", 2);
  assert.equal(a.status, "created");
  assert.equal(b.status, "created");
  assert.notEqual(a.source_ref.record_id, b.source_ref.record_id);
  f.reopen();
  assert.deepEqual(post("again"), { status: "ignored_ocr_duplicate", source_ref: a.source_ref });
  assert.deepEqual(post("again2", 2), { status: "ignored_ocr_duplicate", source_ref: b.source_ref });
  assert.equal(f.archive.pullChanges({ after_seq: 0, limit: 10 }).items.length, 2);
});

test("M1-AC3 | QQ identity, recent OCR observations, historical fingerprint and capture gaps", t => {
  const f = setup(t);
  const first = f.archive.ingestMessage(qq);
  assert.deepEqual(f.archive.ingestMessage({ ...qq, text: "edited retransmission" }), { status: "duplicate", source_ref: first.source_ref });
  const ocr = { ...wx, capture_method: "rapidocr-screen", message_id: "observed-first", time_source: "observed", needs_review: true };
  const hit = f.archive.ingestMessage(ocr);
  assert.equal(hit.status, "created");
  const other = { ...ocr, message_id: "observed-repeat" };
  assert.deepEqual(f.archive.ingestMessage(other), { status: "ignored_ocr_duplicate", source_ref: hit.source_ref });
  f.clock.advance(6 * 60_000);
  const later = new Date(Date.parse(other.occurred_at) + 6 * 60_000).toISOString();
  assert.equal(f.archive.ingestMessage({ ...other, occurred_at: later, message_id: "observed-later" }).status, "created");
  assert.deepEqual(f.archive.ingestMessage({ ...other, message_id: "observed-late-replay" }),
    { status: "ignored_ocr_duplicate", source_ref: hit.source_ref });
  for (const delta of [{ sender_id: "another" }, { conversation_id: "another" }, { account_id: "another" },
  { message_id: "stable-platform-id" }, { capture_method: "platform", message_id: "observed-other-method" }])
    assert.equal(f.archive.ingestMessage({ ...other, ...delta }).status, "created");
  const scope_key = encodeScopeKey(wx);
  const gap = f.archive.recordCaptureGap({
    platform: "wechat", account_id: wx.account_id, scope_key,
    gap_start_at: wx.occurred_at, gap_end_at: wx.occurred_at, reason: "no_overlap", detail: "synthetic"
  });
  f.reopen();
  assert.deepEqual(f.archive.listCaptureGaps({ scope_key, since_iso: wx.occurred_at }), [gap]);
  assert.deepEqual(f.archive.listCaptureGaps({ scope_key: encodeScopeKey(qq) }), []);
  f.clock.set("2027-07-01T00:00:00.000Z");
  f.archive.runRetentionPurge({ older_than_months: 6, dry_run: false });
  f.reopen();
  assert.equal(f.archive.ingestMessage({ ...ocr, message_id: "observed-scrolled-back" }).status, "ignored_ocr_duplicate");
  assert.equal(f.archive.ingestMessage(qq).status, "ignored_purged");
  assert.equal(f.archive.searchRecords({ scope_keys: [scope_key], limit: 1 }).total_matched, 0);
});

for (const enabled of [true, false]) test("M1-AC4 | 1,000 messages, exact search and keyset pages, FTS5=" + enabled, t => {
  const f = setup(t, enabled);
  const texts = ["茶会周五", "小林报销", "报销流程", "明天开会", "茶会小林", "小林再谈林报，随后报销",
    "茶包和会议", "茶会报销", "茶会报，报销", "明天开会abc123，含有 A：会议"];
  const records = Array.from({ length: 1000 }, (_, i) => ({
    ...qq, message_id: "m" + i, text: texts[i % texts.length], sender_id: "s" + (i % 3),
    occurred_at: new Date(Date.parse(qq.occurred_at) + Math.floor(i / 25) * 1000).toISOString(),
    conversation_id: i % 7 === 0 ? "outside" : qq.conversation_id,
  }));
  for (const record of records) f.archive.ingestMessage(record);
  const scope_key = encodeScopeKey(qq);
  const groups = ["茶会", "报销", "小林", "茶会报销", "天开", "会", "bc12", "a", "A：", "，", "茶会*", "不会有"];
  for (const q of groups) {
    const query = { q, scope_keys: [scope_key], limit: 17, since_iso: records[30].occurred_at, until_iso: records[981].occurred_at };
    if (q === "报销") query.sender_id = "s2";
    const expected = records.filter(r => encodeScopeKey(r) === scope_key && r.occurred_at >= query.since_iso && r.occurred_at < query.until_iso
      && (!query.sender_id || r.sender_id === query.sender_id) && r.text.includes(q));
    const ids = [];
    let cursor;
    do {
      const page = f.archive.searchRecords({ ...query, cursor });
      assert.equal(page.total_matched, expected.length, q);
      ids.push(...page.items.map(r => r.record_id));
      assert.ok(ids.length <= expected.length);
      cursor = page.next_cursor;
    } while (cursor);
    assert.deepEqual(ids, expected.map(r => [r.occurred_at, idOf(r)]).sort().map(pair => pair[1]), q);
  }
  if (enabled) {
    const count = sqlite(f.opts.search_index_db_path, db => db.prepare("SELECT count(*) n FROM fts_docs WHERE fts_docs MATCH '茶会'").get().n);
    assert.equal(count, records.filter(r => r.text.includes("茶会")).length);
    f.archive.close();
    rmSync(f.opts.search_index_db_path);
    f.reopen();
    assert.equal(f.archive.searchRecords({ q: "茶会", scope_keys: [scope_key], limit: 1 }).total_matched,
      records.filter(r => encodeScopeKey(r) === scope_key && r.text.includes("茶会")).length);
  }
});

test("M1-AC5 | six verification states and scoped chronological context", t => {
  const f = setup(t);
  const ref = seedChange(f.archive, f.opts.archive_db_path, f.clock, "revised", 2);
  const deleted = seedChange(f.archive, f.opts.archive_db_path, f.clock, "deleted", 3, true);
  assert.deepEqual(f.archive.pullChanges({ after_seq: 0, limit: 10 }).items.map(r => [r.op, r.record_id, r.revision]), [
    ["created", ref.record_id, 1], ["revised", ref.record_id, 2],
    ["created", deleted.record_id, 1], ["deleted", deleted.record_id, 3]
  ]);
  const before = f.archive.ingestMessage({ ...qq, message_id: "before", occurred_at: "2026-12-10T00:00:00.000Z" }).source_ref;
  const after = f.archive.ingestMessage({ ...qq, message_id: "after", occurred_at: "2026-12-14T00:00:00.000Z" }).source_ref;
  f.archive.ingestMessage({ ...wx, occurred_at: qq.occurred_at });
  const found = f.archive.verifyRecordById({ ...ref, expected_revision: 2, context_window: 1 });
  assert.equal(found.status, "found_exact");
  assert.equal(found.record.text, qq.text);
  assert.equal(found.record.revision, 2);
  assert.deepEqual(found.context.map(r => r.record_id), [before.record_id, after.record_id]);
  assert.equal(f.archive.verifyRecordById({ ...ref, expected_revision: 1 }).status, "found_revised");
  assert.equal(f.archive.verifyRecordById(deleted).status, "deleted");
  assert.equal(f.archive.verifyRecordById({ ...ref, record_id: "missing" }).status, "not_found");
  f.clock.set("2027-07-01T00:00:00.000Z");
  f.archive.runRetentionPurge({ older_than_months: 6, dry_run: false });
  assert.equal(f.archive.verifyRecordById(ref).status, "expired_after_retention");
  f.archive.close();
  assert.equal(f.archive.verifyRecordById(ref).status, "unavailable");
});

test("reopening and deduplicating an existing record preserves its legacy_body", t => {
  const f = setup(t);
  const { source_ref: ref } = f.archive.ingestMessage(qq);
  const record = f.archive.getRecord(ref.namespace, ref.record_id);
  const body = JSON.stringify({ namespace: ref.namespace, id: ref.record_id, text: qq.text,
    revision: record.revision, created_at: "2026-12-12T00:00:00.000123Z", tags: ["historical"] });
  sqlite(f.opts.archive_db_path, db => db.prepare("UPDATE records SET legacy_body=? WHERE namespace=? AND id=?")
    .run(body, ref.namespace, ref.record_id));
  f.reopen();
  assert.deepEqual(f.archive.ingestMessage({ ...qq, text: "重传" }), { status: "duplicate", source_ref: ref });
  assert.deepEqual(f.archive.getRecord(ref.namespace, ref.record_id), record);
  assert.equal(f.archive.verifyRecordById(ref).status, "found_exact");
  assert.equal(sqlite(f.opts.archive_db_path, db => db.prepare("SELECT legacy_body FROM records WHERE namespace=? AND id=?")
    .get(ref.namespace, ref.record_id).legacy_body), body);
});

test("an index from a different commit at the same seq is rebuilt from the archive", t => {
  const first = setup(t), second = setup(t);
  first.archive.ingestMessage({ ...qq, text: "当前茶会" });
  second.archive.ingestMessage({ ...qq, text: "历史报销" });
  first.archive.close();
  second.archive.close();
  copyFileSync(second.opts.search_index_db_path, first.opts.search_index_db_path);
  first.reopen();
  const search = q => first.archive.searchRecords({ scope_keys: [encodeScopeKey(qq)], q, limit: 1 }).total_matched;
  assert.equal(search("茶会"), 1);
  assert.equal(search("报销"), 0);
});
