import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createArchiveService } from "@dafeiyu/archive";
import { encodeScopeKey, openStateDb } from "@dafeiyu/contracts";
import { FakeClock } from "@dafeiyu/contracts/testing";
import { createSchedulerService } from "@dafeiyu/scheduler";

const start = "2026-12-12T00:00:00.000Z";
const teaDue = "2026-12-12T00:05:00.000Z";
const courseDue = "2026-12-12T00:30:00.000Z";
const minute = 60_000;

function groupChat(platform, conversation_id) {
  return { platform, account_id: "fixture-" + platform, conversation_type: "group", conversation_id };
}

const tea = groupChat("wechat", "茶艺协会筹备群");
const renamedTea = groupChat("wechat", "茶艺协会活动群");
const course = groupChat("qq", "课程学习群");
const water = groupChat("qq", "水群");

function policy(chat, group_id, tier, delay_s, alias = null) {
  return {
    ...chat, scope_key: encodeScopeKey(chat), alias_of_scope_key: alias, display_name: chat.conversation_id,
    group_id, tier, delay_s, allow_extract: true, allow_urgent_check: false,
    allow_memory_write: false, daily_token_limit: 1000,
  };
}

function ingest(archive, chat, sequence, at) {
  const result = archive.ingestMessage({
    ...chat, message_id: "seam-" + sequence, occurred_at: at, sender_id: "fixture-member",
    text: chat.conversation_id + " 合成消息 " + sequence,
  });
  assert.equal(result.status, "created");
  assert.equal(result.source_ref.scope_key, encodeScopeKey(chat));
  return result.source_ref;
}

test("Seam-1 | SQLite archive changes drive durable per-conversation deadlines across restart and purge", t => {
  const directory = mkdtempSync(join(tmpdir(), "dafeiyu-seam-1-"));
  const clock = new FakeClock(start);
  const now = () => clock.now().toISOString();
  let archive, stateDb, scheduler;

  function openServices() {
    archive = createArchiveService({
      archive_db_path: join(directory, "archive.sqlite3"),
      search_index_db_path: join(directory, "search_index.sqlite3"),
      fts5_enabled: true, clock,
    });
    stateDb = openStateDb(join(directory, "state.sqlite3"));
    scheduler = createSchedulerService({ state_db: stateDb, clock });
  }
  t.after(() => {
    archive?.close();
    stateDb?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  openServices();

  // Pull each page from the committed consumer cursor, including after a retry or reopen.
  function* syncPages(op) {
    let batch;
    do {
      const after_seq = scheduler.getArchiveCursorSeq();
      batch = archive.pullChanges({ after_seq, limit: 200 });
      assert.ok(batch.items.length > 0 && batch.items.length <= 200);
      for (const [i, item] of batch.items.entries()) {
        assert.equal(item.seq, after_seq + i + 1);
        assert.equal(item.op, op);
      }
      const { archive_cursor_seq } = stateDb.runInTransaction(tx => scheduler.syncWatermarksInTx(tx, batch.items));
      assert.equal(archive_cursor_seq, batch.items.at(-1).seq);
      assert.equal(batch.next_after_seq, archive_cursor_seq);
      assert.equal(scheduler.getArchiveCursorSeq(), archive_cursor_seq);
      yield batch.items;
    } while (batch.has_more);
  }

  const teaKey = encodeScopeKey(tea);
  const aliasKey = encodeScopeKey(renamedTea);
  const courseKey = encodeScopeKey(course);
  const waterKey = encodeScopeKey(water);
  scheduler.upsertGroup({ group_id: "gp_tea", name: "茶艺协会", topic_kind: "club", board_enabled: true, description: null });
  scheduler.upsertGroup({ group_id: "gp_course", name: "课程学习", topic_kind: "study", board_enabled: true, description: null });
  scheduler.upsertPolicy(policy(tea, "gp_tea", "5m", 300));
  scheduler.upsertPolicy(policy(course, "gp_course", "30m", 1800));

  const refs = [];
  for (let seq = 1; seq <= 500; seq++) {
    let chat = seq <= 200 ? tea : renamedTea;
    if (seq % 4 === 2) chat = course;
    if (seq % 4 === 0) chat = water;
    refs.push(ingest(archive, chat, seq, now()));
  }

  const first = archive.pullChanges({ after_seq: 0, limit: 200 });
  assert.throws(() => stateDb.runInTransaction(tx => {
    scheduler.syncWatermarksInTx(tx, first.items);
    throw new Error("interrupt before commit");
  }), /interrupt before commit/);
  assert.equal(scheduler.getArchiveCursorSeq(), 0);
  for (const key of [teaKey, courseKey]) assert.equal(scheduler.getPolicy(key).backlog_count, 0);
  assert.equal(scheduler.getPolicy(waterKey), null);

  const created = [];
  for (const page of syncPages("created")) {
    created.push(page);
    if (created.length === 1) {
      assert.equal(scheduler.getPolicy(teaKey).backlog_count, 100);
      clock.advance(3 * minute);
      scheduler.upsertPolicy(policy(renamedTea, "gp_tea", "5m", 300, teaKey));
    }
  }
  assert.deepEqual(created.map(page => page.length), [200, 200, 100]);
  assert.deepEqual(created.flat().map(item => item.record_id), refs.map(ref => ref.record_id));
  assert.equal(scheduler.getArchiveCursorSeq(), 500);

  archive.close();
  stateDb.close();
  openServices();

  function assertPolicy(key, backlog, fire, received, processed, status) {
    const p = scheduler.getPolicy(key);
    assert.deepEqual(
      [p.backlog_count, p.scheduled_fire_at, p.last_received_seq, p.last_processed_seq, p.status],
      [backlog, fire, received, processed, status], key,
    );
    if (fire === null) assert.equal(p.first_unprocessed_at, null);
  }
  assert.equal(scheduler.getArchiveCursorSeq(), 500);
  assert.deepEqual(archive.pullChanges({ after_seq: 500, limit: 200 }), { items: [], next_after_seq: 500, has_more: false });
  assert.equal(scheduler.resolveCanonicalScopeKey(aliasKey), teaKey);
  assert.equal(scheduler.getPolicy(aliasKey).group_id, "gp_tea");
  assertPolicy(teaKey, 250, teaDue, 499, 0, "scheduled");
  assertPolicy(courseKey, 125, courseDue, 498, 0, "scheduled");
  assertPolicy(waterKey, 0, null, 500, 500, "idle");
  const discovered = scheduler.getPolicy(waterKey);
  assert.deepEqual([discovered.tier, discovered.allow_extract, discovered.discovery_acknowledged, discovered.discovered_at],
    ["archive_only", false, 0, start]);
  assert.deepEqual(scheduler.listPendingSequences(waterKey, 0, 500), []);
  assert.equal(archive.searchRecords({ scope_keys: [waterKey], q: "合成消息", limit: 1 }).total_matched, 125);
  assertPolicy(aliasKey, 0, null, 0, 0, "idle");
  const teaSearch = { scope_keys: [teaKey, aliasKey], q: "合成消息", limit: 1 };
  assert.equal(archive.searchRecords(teaSearch).total_matched, 250);

  const due = () => scheduler.claimDueConversations(now(), 10);
  function processAt(deadline, key, groupId, after, through) {
    clock.set(new Date(Date.parse(deadline) - 1).toISOString());
    assert.deepEqual(due(), []);
    clock.advance(1);
    const plans = due();
    assert.deepEqual(plans.map(p => [p.scope_key, p.workspace_group.group_id, p.after_seq, p.through_seq]),
      [[key, groupId, after, through]]);
    assert.deepEqual(due(), []);
    const [plan] = plans;
    stateDb.runInTransaction(tx => scheduler.commitProcessedSeqInTx(tx, plan.scope_key, plan.through_seq, now(), 0));
    assertPolicy(key, 0, null, through, through, "idle");
  }
  processAt(teaDue, teaKey, "gp_tea", 0, 499);
  processAt(courseDue, courseKey, "gp_course", 0, 498);

  clock.set("2027-06-12T00:00:00.000Z");
  assert.deepEqual(due(), []);
  const purge = archive.runRetentionPurge({ older_than_months: 6, dry_run: false });
  assert.equal(purge.record_count, 500);
  assert.deepEqual(new Set(purge.expired_refs.map(ref => ref.record_id)), new Set(refs.map(ref => ref.record_id)));
  assert.equal(archive.verifyRecordById(refs[0]).status, "expired_after_retention");
  assert.equal(archive.searchRecords(teaSearch).total_matched, 0);
  const purged = [...syncPages("purged")];
  assert.deepEqual(purged.map(page => page.length), [200, 200, 100]);
  assert.deepEqual(new Set(purged.flat().map(item => item.record_id)), new Set(refs.map(ref => ref.record_id)));
  assert.equal(scheduler.getArchiveCursorSeq(), 1000);
  assertPolicy(teaKey, 0, null, 499, 499, "idle");
  assertPolicy(courseKey, 0, null, 498, 498, "idle");
  assertPolicy(waterKey, 0, null, 500, 500, "idle");
  assert.deepEqual(due(), []);

  const fresh = ingest(archive, renamedTea, 501, now());
  const [newPage] = [...syncPages("created")];
  assert.deepEqual(newPage.map(item => [item.seq, item.record_id]), [[1001, fresh.record_id]]);
  assert.equal(archive.searchRecords(teaSearch).items[0].record_id, fresh.record_id);
  const nextDue = "2027-06-12T00:05:00.000Z";
  assertPolicy(teaKey, 1, nextDue, 1001, 499, "scheduled");
  processAt(nextDue, teaKey, "gp_tea", 499, 1001);
  assert.deepEqual(due(), []);
});
