import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  computeLegacyQqRecordId, DafeiyuError, encodeScopeKey, nowUtcIso, openStateDb, toBeijingDate,
  type ArchiveChangeItem, type ArchivedRecord, type ArchiveService, type CuratedDocument, type ErrorCode,
  type LedgerQueryService, type MatterDetail, type MemoryService, type OwnerChatBridge,
  type PolicySchedulerService, type SourceRef, type StateDb,
} from "../index.js";
import { FakeClock } from "./fake-clock.js";
import { fixture_six_groups_tea_party as tea } from "./fixtures.js";
import type { LedgerSeed } from "./reference/ledger.js";

export interface ContractTestContext {
  clock: FakeClock;
  state_db: StateDb;
  directory: string;
  test: TestContext;
}
type Factory<S, Seed = object> = (ctx: ContractTestContext & Seed) => S | Promise<S>;
function context(t: TestContext): ContractTestContext {
  const directory = mkdtempSync(join(tmpdir(), "dafeiyu-contract-"));
  const state_db = openStateDb(":memory:");
  t.after(() => { state_db.close(); rmSync(directory, { force: true, recursive: true }); });
  return { clock: new FakeClock(), state_db, directory, test: t };
}
function errorCode(code: ErrorCode) {
  return (error: unknown) => error instanceof DafeiyuError && error.code === code;
}
const source: SourceRef = { namespace: "qq-inbox", record_id: computeLegacyQqRecordId(tea.messages[0]), revision: 1 };
function archiveSeed(): { records: ArchivedRecord[]; deleted_refs: SourceRef[] } {
  const item = { ...tea.messages[0], message_id: "archive-revised" };
  const deleted = { ...item, message_id: "archive-deleted" };
  return {
    records: [{ ...item, scope_key: encodeScopeKey(item), namespace: "qq-inbox", record_id: computeLegacyQqRecordId(item),
      revision: 2, time_source: "platform", archived_at: item.occurred_at }],
    deleted_refs: [{ namespace: "qq-inbox", record_id: computeLegacyQqRecordId(deleted), revision: 2 }],
  };
}
export function runArchiveContractSuite(createArchive: Factory<ArchiveService, { seed: ReturnType<typeof archiveSeed> }>) {
  return test("ArchiveService contract", async t => {
    const ctx = context(t);
    const seed = archiveSeed();
    const archive = await createArchive({ ...ctx, seed });
    let closed = false;
    try {
      const first = tea.messages[0];
      const a = archive.ingestMessage(first);
      assert.equal(a.status, "created");
      assert.equal(a.source_ref.record_id, source.record_id);
      assert.equal(a.source_ref.namespace, source.namespace);
      assert.equal(a.source_ref.revision, 1);
      const dup = archive.ingestMessage({ ...first, text: "重传仍指向首条" });
      assert.equal(dup.status, "duplicate");
      assert.deepEqual(dup.source_ref, a.source_ref);
      assert.equal(archive.getRecord(source.namespace, source.record_id)?.text, first.text);
      const wx = { ...tea.messages[2], message_id: "observed-one", time_source: "observed" as const, capture_method: "rapidocr-screen", needs_review: true };
      const w = archive.ingestMessage(wx);
      const wr = archive.getRecord(w.source_ref.namespace, w.source_ref.record_id);
      assert.equal(wr?.observed_at, wx.occurred_at);
      assert.equal(wr?.needs_review, true);
      const ocr = archive.ingestMessage({ ...wx, message_id: "observed-two" });
      assert.equal(ocr.status, "ignored_ocr_duplicate");
      assert.deepEqual(ocr.source_ref, w.source_ref);
      const batch = archive.pullChanges({ after_seq: 0, limit: 1 });
      assert.equal(batch.items.length, 1);
      assert.equal(batch.has_more, true);
      let page = batch;
      const changes: ArchiveChangeItem[] = [];
      for (;;) {
        assert.ok(page.items.length && page.next_after_seq === page.items.at(-1)!.seq);
        assert.ok(!changes.length || page.items[0].seq > changes.at(-1)!.seq);
        changes.push(...page.items);
        if (!page.has_more) break;
        page = archive.pullChanges({ after_seq: page.next_after_seq, limit: 1 });
      }
      assert.equal(changes.filter(c => c.record_id === a.source_ref.record_id).length, 1);
      assert.equal(changes.filter(c => c.record_id === w.source_ref.record_id).length, 1);
      assert.deepEqual(archive.pullChanges({ after_seq: page.next_after_seq, limit: 1 }).items, []);
      const scope_key = encodeScopeKey(first);
      const gap = archive.recordCaptureGap({ platform: "qq", account_id: first.account_id, scope_key, reason: "capture_paused",
        gap_start_at: first.occurred_at, gap_end_at: first.occurred_at });
      assert.deepEqual(archive.listCaptureGaps({ scope_key }), [gap]);
      assert.equal(archive.listCaptureGaps({ scope_key: encodeScopeKey(wx) }).length, 0);
      const query = { scope_keys: [scope_key], q: "三创", limit: 1 };
      archive.ingestMessage({ ...first, message_id: "second-hit" });
      const search = archive.searchRecords(query);
      assert.ok(search.total_matched >= 2 && search.next_cursor && search.items.length === 1);
      const second = archive.searchRecords({ ...query, cursor: search.next_cursor });
      assert.ok(second.items.length === 1 && second.items[0].record_id !== search.items[0].record_id);
      assert.deepEqual(archive.searchRecords({ ...query, scope_keys: [] }).items, []);
      assert.equal(archive.verifyRecordById(a.source_ref).status, "found_exact");
      const revised = archive.verifyRecordById({ ...seed.records[0], expected_revision: 1 });
      assert.equal(revised.status, "found_revised");
      assert.equal(revised.record?.revision, 2);
      assert.equal(archive.verifyRecordById(seed.deleted_refs[0]).status, "deleted");
      assert.equal(archive.verifyRecordById({ ...source, record_id: "missing" }).status, "not_found");
      assert.equal(archive.getRecord(source.namespace, "missing"), null);
      ctx.clock.set("2027-07-01T00:00:00.000Z");
      const preview = archive.runRetentionPurge({ older_than_months: 6, dry_run: true });
      assert.ok(preview.record_count >= 2);
      assert.ok(archive.getRecord(source.namespace, source.record_id));
      const purged = archive.runRetentionPurge({ older_than_months: 6, dry_run: false });
      assert.equal(purged.record_count, preview.record_count);
      assert.ok(purged.expired_refs.some(r => r.record_id === source.record_id && r.namespace === source.namespace));
      assert.equal(archive.verifyRecordById(a.source_ref).status, "expired_after_retention");
      assert.equal(archive.getRecord(source.namespace, source.record_id), null);
      assert.equal(archive.ingestMessage(first).status, "ignored_purged");
      assert.equal(archive.ingestMessage({ ...wx, message_id: "observed-three" }).status, "ignored_ocr_duplicate");
      archive.close();
      closed = true;
      assert.equal(archive.verifyRecordById(a.source_ref).status, "unavailable");
    } finally { if (!closed) archive.close(); }
  });
}

export function runSchedulerContractSuite(createScheduler: Factory<PolicySchedulerService>) {
  test("DF-002 | directory and live chats stay idle until explicitly monitored", async t => {
    const ctx = context(t), s = await createScheduler(ctx);
    const directory = (["group", "private"] as const).map(conversation_type => ({
      platform: "qq" as const, account_id: "fixture", conversation_type, conversation_id: "known", display_name: "目录"
    }));
    const live = directory.map(item => ({ ...item, conversation_id: "new", display_name: "新会话" }));
    const keys = [...directory, ...live].map(item => encodeScopeKey(item));
    const now = () => nowUtcIso(ctx.clock);
    const sync = (seq: number, scopes: string[]) => ctx.state_db.runInTransaction(tx =>
      s.syncWatermarksInTx(tx, scopes.map((scope_key, i) => ({
        ...source, seq: seq + i, scope_key, op: "created", archived_at: now(), occurred_at: now(),
      }))));
    s.syncConversationMetadata(directory);
    assert.equal(s.getArchiveCursorSeq(), 0);
    assert.equal(s.listPolicies().length, 2);
    sync(1, keys);
    const discovered = now();
    ctx.clock.advance(86_400_000);
    s.syncConversationMetadata(live);
    sync(5, keys);
    for (const [i, key] of keys.entries()) {
      const p = s.getPolicy(key)!;
      assert.deepEqual([p.tier, p.allow_extract, p.delay_s, p.daily_run_hhmm, p.discovery_acknowledged, p.discovered_at],
        ["archive_only", false, 0, null, i < 2 ? 1 : 0, i < 2 ? null : discovered]);
      assert.deepEqual([p.backlog_count, p.scheduled_fire_at, p.first_unprocessed_at, p.status, p.last_received_seq, p.last_processed_seq],
        [0, null, null, "idle", i + 5, i + 5]);
    }
    assert.deepEqual(s.claimDueConversations(now(), 10), []);
    assert.deepEqual(s.listBudgetSummary(toBeijingDate(now())), []);
    const known = s.acknowledgeConversation(keys[2]);
    assert.deepEqual([known.discovery_acknowledged, known.allow_extract], [1, false]);
    s.upsertPolicy({ ...s.getPolicy(keys[3])!, tier: "30m", delay_s: 1800, allow_extract: true }, { acknowledge: true });
    sync(9, keys.slice(2));
    ctx.clock.advance(1_800_000);
    assert.deepEqual(s.claimDueConversations(now(), 10).map(p => [p.scope_key, p.after_seq, p.through_seq]), [[keys[3], 8, 10]]);
  });
  return test("PolicySchedulerService contract", async t => {
    const ctx = context(t);
    const s = await createScheduler(ctx);
    for (const g of tea.groups) s.upsertGroup(g);
    assert.equal(s.listGroups().length, 2);
    const [p, other] = tea.policies;
    s.upsertPolicy({ ...p, daily_token_limit: 100 });
    s.upsertPolicy({ ...other, tier: "archive_only" });
    const alias = { ...p, conversation_id: "renamed" };
    s.upsertPolicy({ ...alias, scope_key: encodeScopeKey(alias), alias_of_scope_key: p.scope_key });
    assert.equal(s.resolveCanonicalScopeKey(encodeScopeKey(alias)), p.scope_key);
    assert.equal(s.getPolicy(tea.water_scope_key), null);
    const changed = (seq: number, scope_key: string): ArchiveChangeItem => ({
      ...source, record_id: "test-" + seq, seq, scope_key, op: "created",
      occurred_at: "2026-12-11T10:00:00.000Z", archived_at: nowUtcIso(ctx.clock),
    });
    const changes = [changed(1, p.scope_key), changed(2, other.scope_key)];
    assert.throws(() => ctx.state_db.runInTransaction(tx => { s.syncWatermarksInTx(tx, changes); throw Error("abort"); }), /abort/);
    assert.equal(s.getArchiveCursorSeq(), 0);
    const sync = () => ctx.state_db.runInTransaction(tx => s.syncWatermarksInTx(tx, changes));
    assert.equal(sync().archive_cursor_seq, 2);
    sync();
    assert.equal(s.getPolicy(p.scope_key)?.backlog_count, 1);
    ctx.clock.advance(180000);
    ctx.state_db.runInTransaction(tx => s.syncWatermarksInTx(tx, [changed(3, encodeScopeKey(alias))]));
    assert.equal(s.getPolicy(p.scope_key)?.scheduled_fire_at, "2026-12-12T00:05:00.000Z");
    ctx.clock.advance(119999);
    assert.deepEqual(s.claimDueConversations(nowUtcIso(ctx.clock), 5), []);
    ctx.clock.advance(1);
    const due = s.claimDueConversations(nowUtcIso(ctx.clock), 5);
    assert.deepEqual(due.map(d => d.scope_key), [p.scope_key]);
    assert.equal(due[0].through_seq, 3);
    assert.equal(due[0].workspace_group?.group_id, p.group_id);
    assert.equal(due[0].workspace_group?.board_enabled, true);
    assert.deepEqual(s.claimDueConversations(nowUtcIso(ctx.clock), 5), []);
    ctx.state_db.runInTransaction(tx => s.commitProcessedSeqInTx(tx, p.scope_key, 3, nowUtcIso(ctx.clock), 0));
    assert.equal(s.getPolicy(p.scope_key)?.last_processed_seq, 3);
    assert.equal(s.getPolicy(p.scope_key)?.first_unprocessed_at, null);
    assert.equal(s.getPolicy(p.scope_key)?.scheduled_fire_at, null);
    const req = { scope_key: p.scope_key, slot_role: "group_notes" as const, model_id: "synthetic", estimated_tokens: 80 };
    const reservation = s.reserveTokens(req);
    assert.match(reservation.usage_id, /^us_/);
    assert.equal(Date.parse(reservation.expires_at) - Date.parse(reservation.created_at), 600000);
    assert.throws(() => s.reserveTokens(req), errorCode("BUDGET_EXCEEDED"));
    ctx.clock.advance(599999);
    assert.equal(s.reclaimExpiredReservations(nowUtcIso(ctx.clock)), 0);
    ctx.clock.advance(1);
    assert.equal(s.reclaimExpiredReservations(nowUtcIso(ctx.clock)), 1);
    assert.equal(s.reclaimExpiredReservations(nowUtcIso(ctx.clock)), 0);
    const day = toBeijingDate(nowUtcIso(ctx.clock));
    for (const role of ["group_notes", "coordination", "soul_wakeup"] as const) {
      const row = s.reserveTokens({ ...req, slot_role: role, estimated_tokens: 10 });
      const usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 };
      s.settleTokens(row.usage_id, usage);
      s.settleTokens(row.usage_id, usage);
      assert.equal(s.listBudgetSummary(day).find(r => r.slot_role === role)?.settled_tokens, 5);
    }
    assert.equal(s.applyBacklogAction(p.scope_key, "boost_budget", 50).daily_token_limit, 150);
    // Actual usage can exceed the reservation. Archive watermarks continue advancing during the pause.
    const over = s.reserveTokens({ ...req, estimated_tokens: 10 });
    s.settleTokens(over.usage_id, { prompt_tokens: 140, completion_tokens: 11, total_tokens: 151 });
    assert.equal(s.getPolicy(p.scope_key)?.status, "budget_paused");
    ctx.state_db.runInTransaction(tx => s.syncWatermarksInTx(tx, [changed(4, p.scope_key)]));
    ctx.clock.set("2026-12-12T15:59:59.999Z");
    assert.deepEqual(s.claimDueConversations(nowUtcIso(ctx.clock), 1), []);
    ctx.clock.advance(1);
    assert.deepEqual(s.claimDueConversations(nowUtcIso(ctx.clock), 1).map(v => v.scope_key), [p.scope_key]);
    ctx.state_db.runInTransaction(tx => s.commitProcessedSeqInTx(tx, p.scope_key, 4, nowUtcIso(ctx.clock), 0));
    const backlog = Array.from({ length: 2001 }, (_, i) => changed(5 + i, p.scope_key));
    ctx.state_db.runInTransaction(tx => s.syncWatermarksInTx(tx, backlog));
    assert.ok(s.listBacklogAlerts().some(alert => alert.scope_key === p.scope_key && alert.reason === "high_backlog"));
    assert.equal(s.applyBacklogAction(p.scope_key, "fast_forward").last_processed_seq, backlog.at(-1)!.seq);
    assert.equal(s.applyBacklogAction(p.scope_key, "archive_only").tier, "archive_only");
    assert.deepEqual(s.listBacklogAlerts(), []);
  });
}
export function runMemoryContractSuite(createMemory: Factory<MemoryService, {
  active_bank: string; legacy_banks: string[]; legacy_document: CuratedDocument;
}>) {
  return test("MemoryService contract", async t => {
    const ctx = context(t);
    const doc: CuratedDocument = { document_id: "fixture-review", content_version: 1, category: "activity_review",
      content: "旧场地", reason: "主人确认", source_refs: [source] };
    const legacy_document = { ...doc, content: "旧库独有内容" };
    const memory = await createMemory({ ...ctx, active_bank: "fixture-active", legacy_banks: ["fixture-legacy"], legacy_document });
    assert.equal(memory.getBankStatus().active_bank, "fixture-active");
    assert.deepEqual(memory.getBankStatus().legacy_banks, ["fixture-legacy"]);
    const oldQuery = { q: legacy_document.content, limit: 10 };
    assert.deepEqual(await memory.recallCurated(oldQuery), []);
    assert.deepEqual(await memory.recallReadOnlyForExternalBot(oldQuery), []);
    await assert.rejects(async () => memory.upsertCuratedDocument({ ...doc, source_refs: [] }), errorCode("INVALID_ARGUMENT"));
    await assert.rejects(async () => memory.upsertCuratedDocument({ ...doc, reason: "" }), errorCode("INVALID_ARGUMENT"));
    assert.equal((await memory.upsertCuratedDocument(doc)).status, "upserted");
    const readback = await memory.getCuratedDocumentById(doc.document_id);
    assert.equal(readback?.content, doc.content);
    assert.deepEqual(readback?.source_refs, doc.source_refs);
    await memory.upsertCuratedDocument(doc);
    await memory.upsertCuratedDocument({ ...doc, content_version: 2, content: "新场地" });
    assert.equal(memory.getBankStatus().document_count, 1);
    const q = { q: "新场地", limit: 5 };
    const external = () => memory.recallReadOnlyForExternalBot(q);
    const hits = await external();
    assert.equal(hits.length, 1);
    assert.equal(hits[0].bank_id, "fixture-active");
    assert.equal(hits[0].content_version, 2);
    assert.equal((await memory.recallCurated({ ...q, q: "旧场地" })).some(h => h.content === "旧场地"), false);
    assert.throws(() => ctx.state_db.runInTransaction(tx => { memory.markSourcesExpiredInTx(tx, [source]); throw Error("abort"); }), /abort/);
    assert.equal((await external())[0].evidence_status, "active");
    ctx.state_db.runInTransaction(tx => memory.markSourcesExpiredInTx(tx, [source]));
    assert.equal((await external())[0].evidence_status, "expired_after_retention");
    assert.equal((await memory.deleteCuratedDocument(doc.document_id)).status, "deleted");
    assert.equal(await memory.getCuratedDocumentById(doc.document_id), null);
    assert.equal(memory.getBankStatus().document_count, 0);
    assert.deepEqual(await external(), []);
  });
}
function ledgerSeed(): LedgerSeed {
  const matters: MatterDetail[] = tea.groups.map((g, i) => ({
    group_id: g.group_id, matter_id: "mt_test" + i, title: "周末茶会", aliases: ["下午茶"], status: "active",
    summary: g.name, category: "activity", updated_at: "2026-12-12T01:00:00.000Z", board_visible: true,
    fields: [{ field_name: "start_time", value: "14:00", confidence_level: "tentative", source_ref: source, evidence_status: "active" }],
  }));
  return { matters, conflicts: [{ conflict_id: "cf_test", matter_id: matters[0].matter_id, field_name: "start_time", description: "14:00 / 14:30",
    source_refs: [source], status: "open" }], pending_memories: [0, 1].map(i => ({
      candidate_id: "mc_test" + i, matter_id: matters[0].matter_id, category: "activity_review", content: "茶会复盘", reason: "待主人确认",
      status: "pending", source_refs: [source], created_at: matters[0].updated_at, decided_at: null,
    })), local_views: [{ scope_key: tea.water_scope_key, projects: [{ project_slug: "local", title: "志愿活动", summary: "", source_refs: [source] }] }],
    todos: [{ todo_id: "td_test", matter_id: matters[0].matter_id, ownership: "mine", assignee_person_id: null, title: "提交预算",
      status: "open", priority: "high", due_at: matters[0].updated_at, source_ref: source, evidence_status: "active" }] };
}
export function runLedgerContractSuite(createLedger: Factory<LedgerQueryService, { seed: LedgerSeed }>) {
  return test("LedgerQueryService contract", async t => {
    const ctx = context(t);
    const seed = ledgerSeed();
    const ledger = await createLedger({ ...ctx, seed });
    const [one, two] = seed.matters!;
    assert.deepEqual(ledger.listMatters({ group_id: two.group_id }).map(m => m.matter_id), [two.matter_id]);
    const decision = { ...tea.owner_decision, source_ref: source };
    const ambiguous = ledger.applyOwnerDecision(decision);
    assert.equal(ambiguous.status, "ambiguous");
    assert.equal(ambiguous.code, "AMBIGUOUS_TARGET");
    assert.deepEqual(ambiguous.candidates.map(m => m.matter_id).sort(), [one.matter_id, two.matter_id].sort());
    assert.equal(ledger.getMatterDetail(one.matter_id)?.fields[0].value, "14:00");
    const result = ledger.applyOwnerDecision({ ...decision, matter_id: one.matter_id });
    assert.equal(result.status, "applied");
    assert.equal(result.matter.fields[0].confidence_level, "owner_confirmed");
    assert.equal(result.matter.fields[0].value, "15:00");
    assert.equal(ledger.getMatterDetail(two.matter_id)?.fields[0].value, "14:00");
    assert.deepEqual(ledger.listConflicts("open"), []);
    assert.equal(ledger.getMatterDetail("mt_missing"), null);
    assert.equal(ledger.getGroupLocalView(tea.water_scope_key).projects[0].title, "志愿活动");
    assert.deepEqual(ledger.getGroupLocalView(tea.empty_scope_key).projects, []);
    assert.equal(ledger.listTodos({ ownership: "mine" })[0].title, "提交预算");
    assert.equal(ledger.getDailyOverview("2026-12-12").biz_date_bj, "2026-12-12");
    const people = tea.groups.map((g, i) => ({ person_id: "ps_test" + i, display_name: "小林", org_name: g.name, is_owner: false,
      facts: [{ fact_type: "role", content: "茶会联络人", source_ref: source, evidence_status: "active" }] }));
    assert.equal(ledger.importRoster("json", JSON.stringify(people)).imported_count, 2);
    assert.deepEqual(ledger.searchRoster("小林").map(p => p.person_id).sort(), people.map(p => p.person_id));
    assert.equal(ledger.listPendingMemories().length, 2);
    assert.equal(ledger.confirmMemoryCandidate("mc_test0").status, "confirmed");
    assert.equal(ledger.rejectMemoryCandidate("mc_test1").status, "rejected");
    assert.deepEqual(ledger.listPendingMemories(), []);
    assert.throws(() => ctx.state_db.runInTransaction(tx => { ledger.markSourcesExpiredInTx(tx, [source]); throw Error("abort"); }), /abort/);
    assert.equal(ledger.getMatterDetail(one.matter_id)?.fields[0].evidence_status, "active");
    ctx.state_db.runInTransaction(tx => ledger.markSourcesExpiredInTx(tx, [source]));
    assert.equal(ledger.getMatterDetail(one.matter_id)?.fields[0].evidence_status, "expired_after_retention");
    assert.equal(ledger.listTodos({})[0].evidence_status, "expired_after_retention");
    assert.equal(ledger.searchRoster("小林")[0].facts?.[0].evidence_status, "expired_after_retention");
  });
}
export function runOwnerChatBridgeContractSuite(createBridge: Factory<OwnerChatBridge>) {
  return test("OwnerChatBridge contract", async t => {
    const bridge = await createBridge(context(t));
    assert.equal(bridge.getBinding(), null);
    const channel = { account_id: "fixture-bot", owner_id: "fixture-owner" };
    const req = { account_id: channel.account_id, sender_id: channel.owner_id, message_id: "fixture-m1", request_id: "fixture-r1", text: "今天的待办" };
    await assert.rejects(() => bridge.sendOwnerMessage(req), errorCode("FORBIDDEN_BINDING"));
    const b = await bridge.bindOwnerChannel(channel);
    assert.ok(b.ok && b.session_id && b.binding_version >= 1);
    assert.deepEqual(await bridge.bindOwnerChannel(channel), b);
    assert.equal(bridge.getBinding()?.owner_id, channel.owner_id);
    const results = await Promise.all([bridge.sendOwnerMessage(req), bridge.sendOwnerMessage(req)]);
    assert.deepEqual(results[0], results[1]);
    assert.ok(results[0].reply.trim());
    assert.equal(results[0].session_id, b.session_id);
    assert.equal(results[0].request_id, req.request_id);
    const rebound = await bridge.bindOwnerChannel({ ...channel, owner_id: "fixture-owner-two" });
    assert.ok(rebound.binding_version > b.binding_version);
    await assert.rejects(() => bridge.sendOwnerMessage(req), errorCode("FORBIDDEN_BINDING"));
  });
}
