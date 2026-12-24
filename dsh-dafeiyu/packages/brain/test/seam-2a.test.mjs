import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { fixture_six_groups_tea_party as tea, fixture_5001_messages as stream } from "@dafeiyu/contracts/testing";
import { cleanup, configure, fixtureModel, mockHindsight, openStack, rows, temp } from "./support.mjs";

test("Seam-2A / AC3–5 · six groups, owner correction, approved review and retention", async (t) => {
  const root = temp(t),
    endpoint = await mockHindsight(t),
    model = fixtureModel();
  const s = openStack(root, model, endpoint.url);
  t.after(() => {
    s.close();
    cleanup(root);
  });
  configure(s, tea);
  const refs = tea.messages.map((m) => s.archive.ingestMessage(m).source_ref);
  const first = await s.tick();
  assert.equal(first.archive_cursor_seq, 6);
  assert.equal(first.processed_count, 5);
  assert.equal(first.pending_event_ids.length, 1);
  assert.equal(model.calls.filter((c) => c.group === tea.policies[2].display_name).length, 0);
  assert.equal(model.calls.filter((c) => c.group === tea.policies[5].display_name).length, 1);
  assert.ok(model.calls.every((c) => c.slot === "group_notes"));
  assert.equal(s.scheduler.getPolicy(tea.water_scope_key).backlog_count, 0);
  assert.equal(s.scheduler.getPolicy(tea.water_scope_key).last_processed_seq, 5);
  const board = s.ledger.listMatters({});
  assert.equal(board.length, 2);
  const [m] = s.ledger.listMatters({ group_id: "gp_tea" });
  const [other] = s.ledger.listMatters({ group_id: "gp_survey" });
  assert.equal(m.title, "三创下午茶");
  assert.equal(s.ledger.getMatterDetail(other.matter_id).fields[0].value, "测绘实验室");
  const field = () => s.ledger.getMatterDetail(m.matter_id).fields.find((f) => f.field_name === "start_time");
  assert.equal(field().value, "14:00");
  assert.match(s.ledger.listConflicts("open")[0].description, /14:30.*14:00/);
  const alerts = () => rows(s, "SELECT * FROM notify_owner_notifications ORDER BY rowid");
  assert.equal(alerts().length, 1);
  assert.equal(alerts()[0].dispatch_status, "pending");
  assert.equal(JSON.parse(alerts()[0].summary_json).source_refs.length, 4);
  assert.match(alerts()[0].fallback_body, /我的待办 · 提交预算/);
  assert.deepEqual(
    alerts().map((a) => a.event_id),
    first.pending_event_ids,
  );
  assert.match(alerts()[0].fallback_body, /三创下午茶[\s\S]*14:30[\s\S]*14:00/);
  assert.deepEqual(
    s.ledger.listTodos({ ownership: "mine" }).map((t) => [t.title, t.assignee_person_id, t.due_at]),
    [["提交预算", "ps_fixture-owner", "2026-12-13T04:00:00.000Z"]],
  );
  assert.deepEqual(
    s.ledger.listTodos({ ownership: "organization" }).map((t) => [t.title, t.assignee_person_id]),
    [["制作海报", "ps_fixture-lin-tea"]],
  );
  const output = join(s.markdown_root, "ledger.md");
  assert.match(readFileSync(output, "utf8"), /🔴.*14:30/);
  const ambiguous = s.ledger.applyOwnerDecision(tea.owner_decision);
  assert.equal(ambiguous.code, "AMBIGUOUS_TARGET");
  assert.deepEqual(ambiguous.candidates.map((m) => m.matter_id).sort(), board.map((m) => m.matter_id).sort());
  assert.equal(field().value, "14:00");
  assert.equal(s.ledger.applyOwnerDecision(tea.resolved_owner_decision).status, "applied");
  assert.equal(field().value, "15:00");
  assert.equal(field().confidence_level, "owner_confirmed");
  assert.deepEqual(s.ledger.listConflicts("open"), []);
  tea.after_decision.forEach((m) => s.archive.ingestMessage(m));
  const second = await s.tick();
  assert.equal(second.pending_event_ids.length, 1);
  assert.equal(field().value, "15:00");
  const [old] = alerts().filter((a) => a.reason === "old_notice_conflict");
  assert.equal(old.urgency, "attention");
  assert.equal(old.dispatch_status, "pending");
  assert.match(old.fallback_body, /宣传群仍在发 14:00，与你确认的 15:00 不一致/);
  await s.tick();
  assert.equal(alerts().length, 2);
  assert.equal(
    s.ledger.getMatterDetail(other.matter_id).fields.some((f) => f.value === "15:00"),
    false,
  );

  const finish = { ...tea.messages[0], message_id: "finish", text: "三创下午茶活动已完结。" };
  s.archive.ingestMessage(finish);
  await s.tick();
  const [review] = s.ledger.listPendingMemories();
  assert.equal(review.matter_id, m.matter_id);
  assert.equal(s.ledger.getMatterDetail(m.matter_id).status, "completed");
  assert.equal(s.memory.getBankStatus().document_count, 0);
  assert.equal(endpoint.requests.length, 0);
  s.ledger.confirmMemoryCandidate(review.candidate_id);
  const before = endpoint.requests.length;
  await s.tick();
  assert.ok(endpoint.requests.length > before);
  assert.equal((await s.memory.getCuratedDocumentById(review.candidate_id)).content, review.content);
  assert.deepEqual(s.processor.listConfirmedMemoriesForDelivery(10), []);

  const counts = () => [
    s.ledger.listMatters({}).length,
    s.ledger.searchRoster("").length,
    s.ledger.searchRoster("").flatMap((p) => p.facts).length,
    s.ledger.listTodos({}).length,
  ];
  const initial = counts();
  assert.ok(initial.every((n) => n > 0));
  s.clock.set("2027-07-01T04:00:00.000Z");
  const expired = s.archive.runRetentionPurge({ older_than_months: 6, dry_run: false }).expired_refs;
  assert.ok(expired.length >= refs.length);
  s.state_db.runInTransaction((tx) => {
    s.ledger.markSourcesExpiredInTx(tx, expired);
    s.memory.markSourcesExpiredInTx(tx, expired);
  });
  await s.tick();
  assert.deepEqual(counts(), initial);
  assert.equal(
    s.ledger.getMatterDetail(m.matter_id).fields.find((f) => f.field_name === "location").evidence_status,
    "expired_after_retention",
  );
  assert.equal(
    s.ledger.listTodos({}).every((t) => t.evidence_status === "expired_after_retention"),
    true,
  );
  assert.equal(
    s.ledger.searchRoster("小林").flatMap((p) => p.facts)[0].evidence_status,
    "expired_after_retention",
  );
  assert.equal(
    (await s.memory.getCuratedDocumentById(review.candidate_id)).evidence_status,
    "expired_after_retention",
  );
  assert.match(readFileSync(output, "utf8"), /制作海报.*expired_after_retention/);
  const time = statSync(output).mtimeMs;
  await s.processor.flushMarkdownViews();
  assert.equal(statSync(output).mtimeMs, time);
});

test("AC2 / Seam-2A · three seeded transaction faults, file reopen, 5,001 unique sources", async (t) => {
  const root = temp(t),
    endpoint = await mockHindsight(t),
    model = fixtureModel();
  let s = openStack(root, model, endpoint.url);
  t.after(() => {
    s.close();
    cleanup(root);
  });
  configure(s, tea);
  const ingest = (m) => s.archive.ingestMessage(m).source_ref.record_id;
  const refs = stream.slice(0, 100).map(ingest);
  await s.tick();
  refs.push(...stream.slice(100).map(ingest));
  let seed = 2718;
  const faults = [0, 1, 2].map((i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (i * 32 + 2 + (seed % 29)) * 48;
  });
  const key = tea.policies[0].scope_key;
  const state = () => ({
    seq: s.scheduler.getPolicy(key).last_processed_seq,
    history: rows(s, "SELECT count(*) AS n FROM brain_matter_field_history")[0].n,
    todos: s.ledger.listTodos({}).length,
    events: rows(s, "SELECT count(*) AS n FROM notify_owner_notifications")[0].n,
  });
  for (const target of faults) {
    s.state_db.runInTransaction((tx) =>
      tx.exec(`CREATE TEMP TRIGGER crash_in_history AFTER INSERT ON brain_matter_field_history
      WHEN NEW.field_name='progress' AND NEW.value_json='${target}' BEGIN SELECT RAISE(ABORT,'injected history fault'); END`),
    );
    const before = state();
    assert.equal(before.seq, 100);
    assert.equal(before.history, 100);
    await assert.rejects(s.tick(), /injected history fault/);
    assert.deepEqual(state(), before);
    s.close();
    s = openStack(root, model, endpoint.url);
    assert.deepEqual(state(), before);
    assert.equal(s.scheduler.getArchiveCursorSeq(), 5001);
  }
  await s.tick();
  assert.equal(state().seq, 5001);
  assert.equal(s.scheduler.getPolicy(key).backlog_count, 0);
  assert.equal(s.ledger.listMatters({}).length, 1);
  const [m] = s.ledger.listMatters({});
  const field = s.ledger.getMatterDetail(m.matter_id).fields.find((f) => f.field_name === "start_time");
  assert.equal(field.value, "15:00");
  assert.equal(field.source_ref.record_id, refs[5000]);
  const stored = rows(s, "SELECT source_record_id FROM brain_matter_field_history").map((r) => r.source_record_id);
  assert.equal(stored.length, 5001);
  assert.deepEqual(new Set(stored), new Set(refs));
  assert.deepEqual(
    s.ledger.listTodos({}).map((t) => t.title),
    ["核对最终改期"],
  );
  assert.equal((await s.tick()).processed_count, 0);
  t.diagnostic("Injected history faults at " + faults.join(", ") + "; verified 5001 unique evidence identifiers.");
});

test("AC5 · failed Markdown publication retries on idle tick", async (t) => {
  const root = temp(),
    endpoint = await mockHindsight(t),
    s = openStack(root, fixtureModel(), endpoint.url);
  t.after(() => {
    s.close();
    cleanup(root);
  });
  configure(s, tea);
  s.archive.ingestMessage(tea.messages[0]);
  writeFileSync(s.markdown_root, "simulate a blocked directory");
  await assert.rejects(s.tick());
  assert.equal(s.scheduler.getPolicy(tea.policies[0].scope_key).last_processed_seq, 1);
  assert.equal(rows(s, "SELECT * FROM brain_markdown_dirty").length, 1);
  unlinkSync(s.markdown_root);
  await s.tick();
  assert.match(readFileSync(join(s.markdown_root, "ledger.md"), "utf8"), /三创下午茶/);
  assert.equal(rows(s, "SELECT * FROM brain_markdown_dirty").length, 0);
});
