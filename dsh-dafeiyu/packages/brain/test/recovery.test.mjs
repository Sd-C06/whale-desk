import assert from "node:assert/strict";
import test from "node:test";
import { fixture_six_groups_tea_party as tea, fixture_5001_messages } from "@dafeiyu/contracts/testing";
import { cleanup, configure, fixtureModel, mockHindsight, openStack, rows, temp } from "./support.mjs";

test("M2 budget pause checkpoints a completed prefix, then resumes at the next source", async (t) => {
  const root = temp(),
    http = await mockHindsight(t),
    model = fixtureModel(),
    invoke = model.invoke.bind(model);
  model.invoke = async (...args) => {
    const r = await invoke(...args);
    if (model.calls.length === 1) r.usage = { prompt_tokens: 19000, completion_tokens: 1000, total_tokens: 20000 };
    return r;
  };
  const s = openStack(root, model, http.url);
  t.after(() => {
    s.close();
    cleanup(root);
  });
  configure(s, tea);
  const [p] = tea.policies;
  s.scheduler.upsertPolicy({ ...p, delay_s: 0, daily_token_limit: 20000 });
  fixture_5001_messages.slice(0, 135).forEach((m) => s.archive.ingestMessage(m));
  await s.tick();
  const after = s.scheduler.getPolicy(p.scope_key);
  assert.equal(after.last_processed_seq, 128);
  assert.equal(after.backlog_count, 7);
  assert.equal(after.status, "budget_paused");
  assert.equal(model.calls.length, 1);
  s.scheduler.applyBacklogAction(p.scope_key, "boost_budget", 20000);
  await s.tick();
  assert.equal(s.scheduler.getPolicy(p.scope_key).last_processed_seq, 135);
  assert.equal(rows(s, "SELECT count(*) AS n FROM brain_matter_field_history")[0].n, 135);
  assert.deepEqual(
    model.calls.map((c) => c.count),
    [128, 7],
  );
});

test("owner decision between merge and commit is preserved, cloned proposal replay is idempotent", async (t) => {
  const root = temp(),
    http = await mockHindsight(t),
    s = openStack(root, fixtureModel(), http.url);
  t.after(() => {
    s.close();
    cleanup(root);
  });
  configure(s, tea);
  s.archive.ingestMessage(tea.messages[0]);
  await s.tick();
  const later = { ...tea.messages[1], text: "三创下午茶 14:30 开场。" };
  const ref = s.archive.ingestMessage(later).source_ref;
  const changes = s.archive.pullChanges({ after_seq: 1, limit: 10 });
  s.state_db.runInTransaction((tx) => s.scheduler.syncWatermarksInTx(tx, changes.items));
  const [plan] = s.scheduler.claimDueConversations(s.clock.now().toISOString(), 1);
  const note = await s.processor.extractGroupNotes(
    plan,
    [s.archive.getRecord(ref.namespace, ref.record_id)],
    s.scheduler,
  );
  const draft = await s.processor.mergeGroupNotes([note], s.scheduler);
  assert.equal(draft.notifications[0].reason, "matter_conflict");
  s.ledger.applyOwnerDecision(tea.resolved_owner_decision);
  const copy = structuredClone(draft);
  s.state_db.runInTransaction((tx) => s.processor.commitChangesInTx(tx, copy));
  assert.equal(copy.notifications[0].reason, "old_notice_conflict");
  s.state_db.runInTransaction((tx) => s.processor.commitChangesInTx(tx, structuredClone(draft)));
  assert.equal(rows(s, "SELECT * FROM notify_owner_notifications").length, 1);
  const [m] = s.ledger.listMatters({});
  assert.equal(
    s.ledger.getMatterDetail(m.matter_id).fields.find((f) => f.field_name === "start_time").value,
    "15:00",
  );
  assert.deepEqual(s.ledger.listConflicts("open"), []);
});

test("failed M3 delivery stays confirmed and is retried after restart", async (t) => {
  const root = temp(),
    http = await mockHindsight(t);
  let s = openStack(root, fixtureModel(), http.url);
  t.after(() => {
    s.close();
    cleanup(root);
  });
  configure(s, tea);
  s.archive.ingestMessage({ ...tea.messages[0], text: "三创下午茶活动已完结。" });
  await s.tick();
  const [candidate] = s.ledger.listPendingMemories();
  assert.equal(http.requests.length, 0);
  s.ledger.confirmMemoryCandidate(candidate.candidate_id);
  http.intercept = (req, reply) => {
    if (req.resource === "memories" && req.method === "POST") {
      reply(503, { detail: "test interruption" });
      return true;
    }
    return false;
  };
  await assert.rejects(s.tick());
  assert.equal(s.processor.listConfirmedMemoriesForDelivery(1)[0].document_id, candidate.candidate_id);
  s.close();
  http.intercept = null;
  s = openStack(root, fixtureModel(), http.url);
  await s.tick();
  await s.tick();
  const doc = await s.memory.getCuratedDocumentById(candidate.candidate_id);
  assert.equal(doc.content, candidate.content);
  assert.deepEqual(doc.source_refs, candidate.source_refs);
  assert.equal(s.memory.getBankStatus().document_count, 1);
  assert.deepEqual(s.processor.listConfirmedMemoriesForDelivery(1), []);
});

test("trashing a claimed conversation during extraction discards its result and releases its claim", async t => {
  const root = temp(), http = await mockHindsight(t), model = fixtureModel();
  const s = openStack(root, model, http.url);
  t.after(() => { s.close(); cleanup(root); });
  configure(s, tea);
  const [p] = tea.policies;
  s.scheduler.upsertPolicy({ ...p, delay_s: 0 });
  const invoke = model.invoke.bind(model);
  model.invoke = async (...args) => {
    s.scheduler.upsertPolicy({ ...p, trashed: true });
    return invoke(...args);
  };
  fixture_5001_messages.slice(0, 135).forEach(m => s.archive.ingestMessage(m));
  const report = await s.tick();
  assert.equal(model.calls.length, 1);
  assert.equal(report.processed_count, 0);
  assert.deepEqual(report.pending_event_ids, []);
  assert.deepEqual(s.ledger.listMatters({}), []);
  assert.equal(s.scheduler.getPolicy(p.scope_key).backlog_count, 135);
  assert.equal(rows(s, "SELECT claim_through_seq FROM sched_conversation_policies WHERE trashed=1")[0].claim_through_seq, null);
});

test("trash during a mixed merge retries only the conversations still monitored", async t => {
  const root = temp(), http = await mockHindsight(t), s = openStack(root, fixtureModel(), http.url);
  t.after(() => { s.close(); cleanup(root); });
  configure(s, tea);
  const [removed, kept] = tea.policies;
  for (const message of tea.messages.slice(0, 2)) s.archive.ingestMessage(message);
  const attempts = [];
  const merge = s.processor.mergeGroupNotes.bind(s.processor);
  s.processor.mergeGroupNotes = async (notes, budget) => {
    attempts.push(notes.map(n => n.scope_key));
    const result = await merge(notes, budget);
    if (attempts.length === 1) s.scheduler.upsertPolicy({ ...removed, trashed: true });
    return result;
  };
  const report = await s.tick();
  assert.deepEqual(attempts, [[removed.scope_key, kept.scope_key], [kept.scope_key]]);
  assert.deepEqual(report.pending_event_ids, []);
  assert.equal(report.processed_count, 1);
  assert.equal(s.scheduler.getPolicy(removed.scope_key).last_processed_seq, 0);
  assert.equal(s.scheduler.getPolicy(kept.scope_key).last_processed_seq, 2);
  assert.deepEqual(s.ledger.listConflicts("open"), []);
});
