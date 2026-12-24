import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { encodeScopeKey, nowUtcIso, openStateDb, toBeijingDate } from "@dafeiyu/contracts";
import { migrations } from "../dist/migrations.js";
import { FakeClock } from "@dafeiyu/contracts/testing";
import { createSchedulerService, DEFAULT_TOKEN_LIMITS, patchPoliciesInTx } from "@dafeiyu/scheduler";

const midnight = "2026-12-12T00:00:00.000Z";
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

function setup(t, { file = false, at = midnight, schedulerOptions = {
  default_token_limits: { important: 500, normal: 100, soul_wakeup: 30 },
} } = {}) {
  const directory = file ? mkdtempSync(join(tmpdir(), "dafeiyu-scheduler-")) : null;
  const path = directory ? join(directory, "state.sqlite3") : ":memory:";
  const clock = new FakeClock(at);
  const ctx = {
    clock,
    now: () => nowUtcIso(clock),
    reopen() {
      ctx.db?.close();
      ctx.db = openStateDb(path);
      ctx.scheduler = createSchedulerService({ state_db: ctx.db, clock, ...schedulerOptions });
    },
    sync(...changes) { return ctx.db.runInTransaction(tx => ctx.scheduler.syncWatermarksInTx(tx, changes)); },
    due(max = 10) { return ctx.scheduler.claimDueConversations(ctx.now(), max); },
    commit(key, through, remaining) {
      ctx.db.runInTransaction(tx => ctx.scheduler.commitProcessedSeqInTx(tx, key, through, ctx.now(), remaining));
    },
    policy(name, overrides) { return ctx.scheduler.upsertPolicy(policy(name, overrides)); },
    reserve(key, estimate, slot_role = "group_notes") {
      return ctx.scheduler.reserveTokens({ scope_key: key, model_id: "synthetic", slot_role, estimated_tokens: estimate });
    },
  };
  ctx.reopen();
  t.after(() => {
    ctx.db.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  return ctx;
}

function policy(name, overrides = {}) {
  const input = { platform: "wechat", account_id: "fixture", conversation_type: "group", conversation_id: name,
    display_name: name, group_id: null, alias_of_scope_key: null, tier: "5m", delay_s: 300, daily_run_hhmm: null,
    allow_extract: true, allow_urgent_check: true, allow_memory_write: true, daily_token_limit: 100, ...overrides };
  return { ...input, scope_key: encodeScopeKey(input) };
}

function change(seq, key, op = "created", archived_at = midnight) {
  return { seq, scope_key: key, op, namespace: "wechat-inbox", record_id: "test-" + seq,
    revision: 1, occurred_at: archived_at, archived_at };
}

const budgetExceeded = { code: "BUDGET_EXCEEDED" };
const invalidArgument = { code: "INVALID_ARGUMENT" };
const actual = total => ({ prompt_tokens: total - 1, completion_tokens: 1, total_tokens: total });

test("batch monitoring, tier precedence and independent policy fields", t => {
  const c = setup(t);
  const group = c.policy("group").scope_key, privateKey = c.policy("peer", { conversation_type: "private" }).scope_key;
  const keys = [group, privateKey, group];
  const patch = fields => c.db.runInTransaction(tx => patchPoliciesInTx(tx, keys, fields, c.now()));
  const get = key => c.scheduler.getPolicy(key);
  const settings = key => {
    const p = get(key);
    return [p.tier, p.delay_s, p.daily_run_hhmm, p.allow_extract, p.discovery_acknowledged];
  };
  c.sync(change(1, group), change(2, privateKey));
  assert.deepEqual(patch({ monitoring: "blacklist" }), { updated_count: 2, group_id: null });
  assert.deepEqual(settings(group), ["archive_only", 0, null, false, 1]);
  assert.deepEqual(settings(privateKey), settings(group));
  patch({ monitoring: "enable" });
  assert.deepEqual(settings(group), ["daily", 86400, "21:30", true, 1]);
  assert.deepEqual(settings(privateKey), ["30m", 1800, null, true, 1]);
  for (const [tier, seconds] of [["5m", 300], ["10m", 600], ["30m", 1800], ["3h", 10800]]) {
    patch({ tier, monitoring: "blacklist" });
    assert.deepEqual(settings(group), [tier, seconds, null, true, 1]);
  }
  patch({ tier: "daily", daily_run_hhmm: null, allow_extract: false });
  assert.deepEqual(settings(privateKey), ["daily", 86400, null, false, 1]);
  patch({ tier: "archive_only", allow_extract: true });
  assert.deepEqual(settings(privateKey), ["archive_only", 0, null, false, 1]);
  patch({ tier: "custom", delay_s: 420, daily_token_limit: null });
  patch({ monitoring: "enable", allow_memory_write: false, allow_urgent_check: false, discovery_acknowledged: false });
  assert.deepEqual(settings(group), ["custom", 420, null, true, 0]);
  const saved = get(group);
  assert.equal(saved.daily_token_limit, null);
  assert.equal(saved.allow_memory_write, false);
  assert.equal(saved.allow_urgent_check, false);
  assert.equal(saved.last_received_seq, 1);
  assert.equal(saved.backlog_count, 1);
  patch({ allow_extract: false, delay_s: 480 });
  assert.deepEqual(settings(group), ["custom", 480, null, false, 0]);
});

test("batch group edits preserve alias identities and roll back a late invalid result", t => {
  const c = setup(t);
  const master = c.policy("master"), alias = c.policy("alias", { alias_of_scope_key: master.scope_key, tier: "custom" });
  c.scheduler.upsertPolicy({ ...alias, display_name: "手动名" }, { manual_name: true });
  const patch = (keys, fields) => c.db.runInTransaction(tx => patchPoliciesInTx(tx, keys, fields, c.now()));
  const selected = [master.scope_key, alias.scope_key];
  const before = c.scheduler.listPolicies(), new_group = { name: "合成主题", topic_kind: "课程" };
  assert.throws(() => patch(selected, { new_group, delay_s: 10 }), invalidArgument);
  assert.deepEqual(c.scheduler.listGroups(), []);
  assert.deepEqual(c.scheduler.listPolicies(), before);
  const { group_id } = patch([alias.scope_key], { new_group });
  assert.deepEqual(c.scheduler.getPolicy(master.scope_key), master);
  const saved = c.scheduler.getPolicy(alias.scope_key);
  assert.deepEqual([saved.alias_of_scope_key, saved.group_id, saved.display_name_custom, saved.display_name],
    [master.scope_key, group_id, 1, "手动名"]);
  assert.equal(c.scheduler.listGroups()[0].board_enabled, true);
  assert.equal(c.scheduler.listGroups()[0].description, null);
  assert.deepEqual(patch(selected, { group_id }), { updated_count: 2, group_id });
  patch(selected, { group_id: null });
  assert.ok(c.scheduler.listPolicies().every(p => p.group_id === null));
});

test("M2-AC4 | calibrated defaults apply at discovery, explicit policy selection and global Soul reservation", t => {
  const c = setup(t, { schedulerOptions: {} });
  const normal = policy("new group").scope_key;
  c.sync(change(1, normal));
  assert.equal(c.scheduler.getPolicy(normal).daily_token_limit, 15_000);
  assert.equal(c.scheduler.getPolicy(normal).scheduled_fire_at, null);
  c.db.runInTransaction(tx => patchPoliciesInTx(tx, [normal], { monitoring: "enable" }, c.now()));
  c.sync(change(2, normal));
  assert.equal(c.scheduler.getPolicy(normal).daily_run_hhmm, "21:30");
  assert.equal(c.scheduler.getPolicy(normal).scheduled_fire_at, "2026-12-12T13:30:00.000Z");
  const important = c.policy("important", { daily_token_limit: DEFAULT_TOKEN_LIMITS.important }).scope_key;
  c.reserve(normal, 15_000);
  assert.throws(() => c.reserve(normal, 1, "coordination"), budgetExceeded);
  c.reserve(important, 30_000);
  assert.throws(() => c.reserve(important, 1, "coordination"), budgetExceeded);
  c.reserve(normal, 30_000, "soul_wakeup");
  assert.throws(() => c.reserve(important, 1, "soul_wakeup"), budgetExceeded);
});

test("M2-AC2 | fixed first-arrival deadline, hot chat, 30m, disabled extraction, archive-only and empty groups", t => {
  const c = setup(t);
  const a = c.policy("A").scope_key;
  const b = c.policy("B", { tier: "30m", delay_s: 1800 }).scope_key;
  const archive = c.policy("C", { tier: "archive_only" }).scope_key;
  const empty = c.policy("D").scope_key;
  const disabled = c.policy("E", { allow_extract: false, allow_urgent_check: true }).scope_key;
  const oldArchiveTime = "2026-12-11T12:00:00.000Z";
  c.sync(change(1, a, "created", oldArchiveTime), change(2, b), change(3, archive), change(4, disabled));
  assert.equal(c.scheduler.getPolicy(a).last_received_at, oldArchiveTime);
  assert.equal(c.scheduler.getPolicy(a).first_unprocessed_at, midnight);
  c.clock.advance(3 * minute);
  const hot = Array.from({ length: 50 }, (_, i) => change(i + 5, a));
  c.sync(...hot.toReversed());
  c.sync(...hot);
  assert.equal(c.scheduler.getPolicy(a).scheduled_fire_at, "2026-12-12T00:05:00.000Z");
  assert.equal(c.scheduler.getPolicy(a).backlog_count, 51);
  c.clock.advance(2 * minute - 1);
  assert.deepEqual(c.due(), []);
  c.clock.advance(1);
  assert.deepEqual(c.due().map(p => [p.scope_key, p.after_seq, p.through_seq]), [[a, 0, 54]]);
  assert.deepEqual(c.due(), []);
  c.commit(a, 54, 0);
  const drained = c.scheduler.getPolicy(a);
  assert.deepEqual([drained.status, drained.backlog_count, drained.first_unprocessed_at, drained.scheduled_fire_at],
    ["idle", 0, null, null]);
  c.clock.advance(25 * minute);
  assert.deepEqual(c.due().map(p => p.scope_key), [b]);
  c.commit(b, 2, 0);
  c.clock.advance(day);
  assert.deepEqual(c.due(), []);
  for (const key of [empty, archive, disabled]) assert.equal(c.scheduler.getPolicy(key).scheduled_fire_at, null);
  c.policy("E");
  c.clock.advance(5 * minute);
  assert.deepEqual(c.due().map(p => p.scope_key), [disabled]);
});

test("M2-AC2 | daily HH:mm uses Beijing wall time and a new window after a partial batch", t => {
  const c = setup(t, { at: "2026-12-12T15:59:00.000Z" });
  const key = c.policy("Daily", { tier: "daily", daily_run_hhmm: "00:00" }).scope_key;
  c.sync(change(1, key), change(2, key));
  assert.equal(c.scheduler.getPolicy(key).scheduled_fire_at, "2026-12-12T16:00:00.000Z");
  c.clock.advance(minute);
  assert.equal(c.due().length, 1);
  c.commit(key, 1, 1);
  assert.equal(c.scheduler.getPolicy(key).scheduled_fire_at, "2026-12-13T16:00:00.000Z");
  assert.deepEqual(c.due(), []);
});

test("M2-AC3 | file reopen before deadline coalesces 8h offline, restart after claim replays once", t => {
  const c = setup(t, { file: true });
  const key = c.policy("A").scope_key;
  c.sync(change(1, key));
  c.clock.advance(4 * minute);
  c.reopen();
  assert.deepEqual(c.due(), []);
  c.clock.set("2026-12-12T08:30:00.000Z");
  assert.deepEqual(c.due().map(p => p.scope_key), [key]);
  const secondHandle = createSchedulerService({ state_db: c.db, clock: c.clock });
  assert.deepEqual(secondHandle.claimDueConversations(c.now(), 10), []);
  c.reopen();
  assert.deepEqual(c.due().map(p => [p.after_seq, p.through_seq]), [[0, 1]]);
  assert.deepEqual(c.due(), []);
  c.commit(key, 1, 0);
  c.reopen();
  assert.equal(c.scheduler.getArchiveCursorSeq(), 1);
  assert.deepEqual(c.due(), []);
});

test("M2-AC2/3 | sparse sequences, new arrivals while processing, atomic ledger and cursor rollback", t => {
  const c = setup(t);
  const a = c.policy("A", { delay_s: 0 }).scope_key;
  const b = policy("new unassigned group").scope_key;
  c.sync(change(2, a), change(5, b), change(7, a, "revised"), change(8, a, "purged"), change(10, a, "deleted"));
  assert.equal(c.scheduler.getArchiveCursorSeq(), 10);
  assert.equal(c.scheduler.getPolicy(b).daily_token_limit, 100);
  assert.equal(c.scheduler.getPolicy(a).backlog_count, 2);
  assert.equal(c.due()[0].through_seq, 7);
  c.sync(change(14, b), change(18, a));
  const reservation = c.reserve(a, 5);
  const commitBatch = tx => {
    tx.prepare(`UPDATE sched_token_ledger SET status='settled', prompt_tokens=2, completion_tokens=1,
      total_tokens=3, settled_at=? WHERE usage_id=?`).run(c.now(), reservation.usage_id);
    c.scheduler.commitProcessedSeqInTx(tx, a, 7, c.now(), 0);
  };
  assert.throws(() => c.db.runInTransaction(tx => {
    commitBatch(tx);
    throw new Error("simulated interruption");
  }), /simulated interruption/);
  assert.equal(c.scheduler.getPolicy(a).last_processed_seq, 0);
  const amounts = () => c.scheduler.listBudgetSummary(reservation.biz_date_bj).map(s => [s.reserved_tokens, s.settled_tokens]);
  assert.deepEqual(amounts(), [[5, 0]]);
  assert.throws(() => c.commit(a, 7, 2), invalidArgument);
  c.db.runInTransaction(commitBatch);
  assert.equal(c.scheduler.getPolicy(a).backlog_count, 1);
  assert.deepEqual(c.due().map(p => [p.after_seq, p.through_seq]), [[7, 18]]);
  c.commit(a, 18, 0);
  assert.deepEqual(amounts(), [[0, 3]]);
  assert.throws(() => c.db.runInTransaction(tx => {
    c.scheduler.syncWatermarksInTx(tx, [change(19, a), change(20, "malformed")]);
  }), invalidArgument);
  assert.equal(c.scheduler.getArchiveCursorSeq(), 18);
  assert.equal(c.scheduler.getPolicy(a).backlog_count, 0);
});

test("M2-AC4 | reservation expiry after crash, missing usage retained, exact Beijing midnight resumes", t => {
  const c = setup(t, { file: true, at: "2026-12-12T15:30:00.000Z" });
  const key = c.policy("A", { delay_s: 0 }).scope_key;
  const reserved = c.reserve(key, 80);
  c.reopen();
  c.clock.advance(11 * minute);
  assert.equal(c.scheduler.reclaimExpiredReservations(c.now()), 1);
  assert.equal(c.scheduler.reclaimExpiredReservations(c.now()), 0);
  const row = id => c.db.runInTransaction(tx => tx.prepare(
    "SELECT status,prompt_tokens,completion_tokens,total_tokens FROM sched_token_ledger WHERE usage_id=?").get(id));
  assert.equal(row(reserved.usage_id).status, "expired_release");
  const unknown = c.reserve(key, 80);
  c.scheduler.settleTokens(unknown.usage_id);
  c.clock.advance(11 * minute);
  assert.equal(c.scheduler.reclaimExpiredReservations(c.now()), 0);
  assert.deepEqual({ ...row(unknown.usage_id) },
    { status: "unknown_usage", prompt_tokens: null, completion_tokens: null, total_tokens: null });
  assert.deepEqual(c.scheduler.listBudgetSummary("2026-12-12").map(s => [s.reserved_tokens, s.settled_tokens]), [[0, 80]]);
  const over = c.reserve(key, 20, "coordination");
  c.scheduler.settleTokens(over.usage_id, actual(30));
  c.scheduler.settleTokens(over.usage_id, actual(30));
  assert.equal(c.scheduler.getPolicy(key).status, "budget_paused");
  c.sync(change(1, key));
  assert.throws(() => c.reserve(key, 1), budgetExceeded);
  c.clock.set("2026-12-12T15:59:59.999Z");
  assert.deepEqual(c.due(), []);
  c.clock.advance(1);
  assert.deepEqual(c.due().map(p => p.scope_key), [key]);
  assert.equal(c.reserve(key, 100).biz_date_bj, "2026-12-13");
  assert.deepEqual(c.scheduler.listBudgetSummary("2026-12-12").map(s => [s.slot_role, s.settled_tokens]),
    [["coordination", 30], ["group_notes", 80]]);
  c.scheduler.settleTokens(unknown.usage_id, actual(60));
  c.scheduler.settleTokens(reserved.usage_id, actual(7));
  c.scheduler.settleTokens(reserved.usage_id, actual(7));
  assert.equal(row(unknown.usage_id).status, "settled");
  assert.deepEqual(c.scheduler.listBudgetSummary("2026-12-12").map(s => [s.slot_role, s.settled_tokens]),
    [["coordination", 30], ["group_notes", 67]]);
  assert.equal(c.scheduler.getPolicy(key).status, "processing");
});

test("M2-AC4 | shared group slots, independent global Soul cap, rejection and automatic TTL release at claim", t => {
  const c = setup(t);
  const a = c.policy("A", { delay_s: 0 }).scope_key;
  const b = c.policy("B", { delay_s: 0 }).scope_key;
  c.sync(change(1, a), change(2, b));
  c.reserve(a, 100);
  c.reserve(a, 25, "soul_wakeup");
  assert.throws(() => c.reserve(b, 6, "soul_wakeup"), budgetExceeded);
  assert.deepEqual(c.due(1).map(p => p.scope_key), [b]);
  assert.equal(c.scheduler.getPolicy(a).status, "budget_paused");
  assert.deepEqual(c.due(1), []);
  c.commit(b, 2, 0);
  c.clock.advance(10 * minute);
  assert.deepEqual(c.due().map(p => p.scope_key), [a]);
  c.reserve(a, 80, "group_notes");
  assert.throws(() => c.reserve(a, 30, "coordination"), budgetExceeded);
  assert.deepEqual(c.due(), []);
  c.scheduler.applyBacklogAction(a, "boost_budget", 10);
  assert.deepEqual(c.due().map(p => p.scope_key), [a]);
});

test("M2-AC5 | 2,000/2,001 and 48h boundaries, all three governance actions", t => {
  const c = setup(t);
  const a = c.policy("A", { delay_s: 0 }).scope_key;
  const b = c.policy("B", { daily_token_limit: 0, delay_s: 0 }).scope_key;
  const changes = Array.from({ length: 2000 }, (_, i) => change(i + 1, a));
  c.sync(...changes, change(2001, b));
  assert.deepEqual(c.due().map(p => p.scope_key), [a]);
  assert.deepEqual(c.scheduler.listBacklogAlerts(), []);
  c.sync(change(2002, a));
  const high = { scope_key: a, backlog_count: 2001, reason: "high_backlog" };
  const paused = { scope_key: b, backlog_count: 1, reason: "budget_paused" };
  c.clock.advance(48 * hour - 1);
  assert.deepEqual(c.due(), []);
  assert.deepEqual(c.scheduler.listBacklogAlerts(), [high]);
  c.clock.advance(1);
  assert.deepEqual(c.scheduler.listBacklogAlerts(), [high, paused]);
  const boosted = c.scheduler.applyBacklogAction(b, "boost_budget", 20);
  assert.deepEqual([boosted.status, boosted.daily_token_limit, boosted.budget_paused_since], ["scheduled", 20, null]);
  assert.deepEqual(c.due().map(p => p.scope_key), [b]);
  const skipped = c.scheduler.applyBacklogAction(a, "fast_forward");
  assert.deepEqual([skipped.last_processed_seq, skipped.last_received_seq, skipped.backlog_count, skipped.scheduled_fire_at],
    [2002, 2002, 0, null]);
  c.sync(change(2003, a));
  const archived = c.scheduler.applyBacklogAction(a, "archive_only");
  assert.deepEqual([archived.tier, archived.last_received_seq, archived.last_processed_seq, archived.scheduled_fire_at],
    ["archive_only", 2003, 2002, null]);
  assert.deepEqual(c.scheduler.listBacklogAlerts(), []);
  assert.deepEqual(c.due(), []);
});

test("M2-AC6 | renamed WeChat history and usage fold into one policy, each board keeps its own domain", t => {
  const c = setup(t);
  const s = c.scheduler;
  for (const [id, name, on] of [["club", "社团", true], ["study", "学习", false], ["project", "项目", true]]) {
    s.upsertGroup({ group_id: "gp_" + id, name, topic_kind: id, board_enabled: on, description: null });
  }
  const old = c.policy("社团旧名", { group_id: "gp_club" }).scope_key;
  const renamed = c.policy("社团新名").scope_key;
  const study = c.policy("课群", { group_id: "gp_study" }).scope_key;
  const project = c.policy("项目群", { group_id: "gp_project" }).scope_key;
  const unassigned = c.policy("未分组").scope_key;
  c.sync(change(1, old), change(2, renamed), change(3, study), change(4, project), change(5, unassigned));
  s.settleTokens(c.reserve(renamed, 20).usage_id, actual(15));
  c.policy("社团新名", { alias_of_scope_key: old });
  assert.equal(s.getPolicy(renamed).group_id, "gp_club");
  const newest = c.policy("社团第三名", { alias_of_scope_key: renamed }).scope_key;
  c.sync(change(6, newest));
  assert.equal(s.resolveCanonicalScopeKey(newest), old);
  assert.equal(s.getPolicy(old).backlog_count, 3);
  assert.equal(s.getPolicy(renamed).backlog_count, 0);
  assert.throws(() => c.policy("社团旧名", { alias_of_scope_key: newest }), invalidArgument);
  assert.throws(() => c.policy("社团另一个账号", { account_id: "other", alias_of_scope_key: old }), invalidArgument);
  assert.throws(() => c.reserve(renamed, 86), budgetExceeded);
  s.applyBacklogAction(renamed, "boost_budget", 1);
  assert.deepEqual(s.listBudgetSummary(toBeijingDate(c.now())).map(i => [i.scope_key, i.settled_tokens]), [[old, 15]]);
  c.clock.advance(5 * minute);
  const due = new Map(c.due().map(p => [p.scope_key, p]));
  assert.equal(due.size, 4);
  assert.equal(due.get(old).through_seq, 6);
  assert.equal(due.get(study).workspace_group.board_enabled, false);
  assert.equal(due.get(project).workspace_group.topic_kind, "project");
  assert.equal(due.get(unassigned).workspace_group, null);
  c.commit(newest, 6, 0);
  assert.equal(s.getPolicy(old).last_processed_seq, 6);
  c.policy("社团旧名", { group_id: "gp_project" });
  assert.equal(s.getPolicy(newest).group_id, "gp_project");
  assert.equal(s.getPolicy(renamed).group_id, "gp_project");
  assert.equal(s.listGroups().length, 3);
});

test("T9 | v1 ledger migration preserves historical charges, budgets and daily settings", t => {
  const dir = mkdtempSync(join(tmpdir(), "dafeiyu-scheduler-v1-"));
  const path = join(dir, "old.db");
  const legacy = openStateDb(path);
  const key = policy("old group").scope_key;
  legacy.applyModuleMigrations("scheduler", migrations.filter(m => m.version === 1));
  legacy.runInTransaction(tx => {
    tx.prepare(`INSERT INTO sched_conversation_policies
      (scope_key,platform,account_id,conversation_type,conversation_id,display_name,daily_token_limit,daily_run_hhmm,updated_at)
      VALUES(?,'wechat','fixture','group','old group','old group',60000,'20:00',?)`).run(key, midnight);
    tx.prepare(`INSERT INTO sched_token_ledger
      (usage_id,biz_date_bj,scope_key,slot_role,model_id,estimated_tokens,prompt_tokens,completion_tokens,total_tokens,status,expires_at,created_at)
      VALUES('old','2026-12-12',?,'group_notes','synthetic',15,13,2,15,'settled',?,?)`).run(key, midnight, midnight);
  });
  legacy.close();
  const db = openStateDb(path);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const s = createSchedulerService({ state_db: db });
  createSchedulerService({ state_db: db });
  assert.equal(s.getPolicy(key).daily_token_limit, 60000);
  assert.equal(s.getPolicy(key).daily_run_hhmm, "20:00");
  const [row] = s.listBudgetSummary("2026-12-12");
  assert.equal(row.settled_tokens, 15);
  assert.equal(row.cache_hit_tokens, null);
  assert.equal(row.cache_miss_tokens, null);
  assert.equal(row.coverage_rate, 0);
  assert.equal(row.flash_offpeak_cny, null);
  const entry = () => db.runInTransaction(tx => tx.prepare("SELECT cache_hit_rate,coverage_rate FROM sched_token_ledger WHERE usage_id='old'").get());
  assert.deepEqual({ ...entry() }, { cache_hit_rate: null, coverage_rate: 0 });
  s.settleTokens("old", { prompt_tokens: 13, completion_tokens: 2, total_tokens: 15, cache_hit_tokens: 0 });
  s.settleTokens("old", { prompt_tokens: 13, completion_tokens: 2, total_tokens: 15, cache_hit_tokens: 8, cache_miss_tokens: 5 });
  assert.equal(s.listBudgetSummary("2026-12-12")[0].cache_miss_tokens, null);
  s.settleTokens("old", { prompt_tokens: 13, completion_tokens: 2, total_tokens: 15, cache_hit_tokens: 0, cache_miss_tokens: 13 });
  const [corrected] = s.listBudgetSummary("2026-12-12");
  assert.equal(corrected.coverage_rate, 1);
  assert.equal(corrected.cache_hit_rate, 0);
  assert.equal(corrected.settled_tokens, 15);
  assert.deepEqual({ ...entry() }, { cache_hit_rate: 0, coverage_rate: 1 });
});

test("T9 | cache rates weight complete receipts, coverage tracks missing and late receipts", t => {
  const c = setup(t);
  const key = c.policy("metered", { daily_token_limit: 2000 }).scope_key;
  const reserve = () => c.reserve(key, 4).usage_id;
  const read = () => c.scheduler.listBudgetSummary("2026-12-12")[0];
  const first = reserve();
  assert.equal(read().coverage_rate, null);
  c.scheduler.settleTokens(first, { ...actual(901), cache_hit_tokens: 800, cache_miss_tokens: 100 });
  c.scheduler.settleTokens(reserve(), { ...actual(101), prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100 });
  const late = reserve();
  c.scheduler.settleTokens(late);
  reserve(); // A reservation still in flight is outside coverage.
  let row = read();
  assert.equal(row.cache_hit_rate, 0.8);
  assert.equal(row.coverage_rate, 2/3);
  assert.equal(row.cache_hit_tokens, 800);
  assert.equal(row.cache_miss_tokens, 200);
  assert.equal(row.flash_offpeak_cny, (800 * .02 + 200 + 2 * 4) / 1e6);
  const receipt = { ...actual(1), cache_hit_tokens: 0, cache_miss_tokens: 0 };
  c.scheduler.settleTokens(late, receipt);
  c.scheduler.settleTokens(late, receipt);
  row = read();
  assert.equal(row.coverage_rate, 1);
  assert.equal(row.settled_tokens, 1003);
  assert.equal(row.receipt_count, 3);
});

test("custom interval, unlimited budget releases a pause and retains complete receipts", t => {
  const c = setup(t), p = c.policy("custom", { tier: "custom", delay_s: 420, daily_token_limit: 10 });
  assert.throws(() => c.policy("invalid", { tier: "custom", delay_s: 59 }), invalidArgument);
  c.sync(change(1, p.scope_key));
  assert.equal(c.scheduler.getPolicy(p.scope_key).scheduled_fire_at, new Date(Date.parse(midnight) + 420000).toISOString());
  assert.throws(() => c.reserve(p.scope_key, 50), budgetExceeded);
  c.scheduler.upsertPolicy({ ...p, daily_token_limit: null });
  assert.equal(c.scheduler.getPolicy(p.scope_key).status, "scheduled");
  const receipt = c.reserve(p.scope_key, 150000);
  c.scheduler.settleTokens(receipt.usage_id, { prompt_tokens: 98000, completion_tokens: 2000, total_tokens: 100000,
    cache_hit_tokens: 20000, cache_miss_tokens: 78000 });
  const [row] = c.scheduler.listBudgetSummary("2026-12-12");
  assert.deepEqual([row.settled_tokens,row.covered_count,row.covered_hit_tokens,row.covered_prompt_tokens],
    [100000,1,20000,98000]);
  assert.equal(c.scheduler.getPolicy(p.scope_key).budget_paused_since, null);
  assert.equal(c.scheduler.applyBacklogAction(p.scope_key, "boost_budget", 100).daily_token_limit, null);
});

test("DF-002 | new groups and private chats queue only post-enable arrivals at 21:30 Beijing and 30m", t => {
  const c = setup(t, { file: true });
  const group = policy("new").scope_key, peer = policy("new", { conversation_type: "private" }).scope_key;
  const keys = [group, peer];
  const get = key => c.scheduler.getPolicy(key);
  c.sync(change(1, group), change(2, peer));
  c.reopen();
  for (const [i, key] of keys.entries()) {
    const p = get(key);
    assert.deepEqual([p.tier, p.allow_extract, p.discovery_acknowledged, p.discovered_at, p.last_received_seq],
      ["archive_only", false, 0, midnight, i + 1]);
    assert.deepEqual([p.backlog_count, p.scheduled_fire_at, p.status], [0, null, "idle"]);
    assert.deepEqual(c.scheduler.listPendingSequences(key, 0, 2), []);
  }
  c.clock.advance(day);
  assert.deepEqual(c.due(), []);
  assert.deepEqual(c.scheduler.listBudgetSummary(toBeijingDate(midnight)), []);
  c.db.runInTransaction(tx => patchPoliciesInTx(tx, keys, { monitoring: "enable" }, c.now()));
  assert.deepEqual(keys.map(key => [get(key).tier, get(key).discovery_acknowledged, get(key).scheduled_fire_at]),
    [["daily", 1, null], ["30m", 1, null]]);
  c.sync(change(3, peer), change(4, group));
  c.reopen();
  assert.deepEqual(keys.map(key => c.scheduler.listPendingSequences(key, 0, 4)), [[4], [3]]);
  const claim = () => c.due().map(p => [p.scope_key, p.after_seq, p.through_seq]);
  c.clock.advance(30 * minute - 1);
  assert.deepEqual(claim(), []);
  c.clock.advance(1);
  assert.deepEqual(claim(), [[peer, 2, 3]]);
  c.commit(peer, 3, 0);
  c.clock.advance(13 * hour - 1);
  assert.deepEqual(claim(), []);
  c.clock.advance(1);
  assert.deepEqual(claim(), [[group, 1, 4]]);
  c.commit(group, 4, 0);
  assert.deepEqual(keys.map(key => get(key).last_processed_seq), [4, 3]);
});

test("DF-002 | directory sync and new arrivals preserve custom windows, acknowledged archive and earlier pending work", t => {
  const c = setup(t, { file: true });
  const active = c.policy("active", { tier: "custom", delay_s: 420, daily_token_limit: 789 });
  const paused = c.policy("paused"), quiet = policy("quiet");
  const get = p => c.scheduler.getPolicy(p.scope_key);
  const patch = (p, fields) => c.db.runInTransaction(tx => patchPoliciesInTx(tx, [p.scope_key], fields, c.now()));
  c.sync(change(1, active.scope_key), change(2, paused.scope_key), change(3, quiet.scope_key));
  patch(paused, { monitoring: "blacklist" });
  c.scheduler.acknowledgeConversation(quiet.scope_key);
  const before = [active, paused, quiet].map(get);
  c.clock.advance(minute);
  c.scheduler.syncConversationMetadata(before.map(p => ({ ...p, display_name: p.display_name + "目录" })));
  c.sync(change(4, active.scope_key), change(5, paused.scope_key), change(6, quiet.scope_key, "revised"));
  c.reopen();
  for (const old of before) {
    const p = get(old);
    for (const field of ["tier", "delay_s", "daily_token_limit", "allow_extract", "policy_version", "discovered_at",
      "discovery_acknowledged", "first_unprocessed_at", "scheduled_fire_at"])
      assert.equal(p[field], old[field], field);
  }
  assert.deepEqual([active, paused, quiet].map(p => c.scheduler.listPendingSequences(p.scope_key, 0, 6)), [[1, 4], [2], []]);
  assert.deepEqual([get(paused).last_processed_seq, get(paused).last_received_seq, get(paused).backlog_count], [0, 5, 1]);
  assert.deepEqual([get(quiet).discovery_acknowledged, get(quiet).backlog_count, get(quiet).last_received_seq], [1, 0, 6]);
  patch(paused, { monitoring: "enable", tier: "custom", delay_s: 360 });
  c.clock.advance(6 * minute);
  assert.deepEqual(c.due().map(p => [p.scope_key, p.through_seq]), [[active.scope_key, 4], [paused.scope_key, 5]]);
});

test("directory, live discovery, acknowledgement and protected manual names", t => {
  const c = setup(t), s = c.scheduler;
  const p = policy("friend", { platform:"qq", conversation_type:"private" });
  const directory = Array.from({length:115}, (_,i) => ({...p, conversation_id:"dir"+i, display_name:"好友"+i}));
  s.syncConversationMetadata(directory);
  const first = s.getPolicy(encodeScopeKey(directory[0]));
  assert.deepEqual([s.listPolicies().length, first.tier, first.allow_extract, first.discovery_acknowledged],
    [115, "archive_only", false, 1]);
  c.sync(change(1,p.scope_key), {...change(2,p.scope_key), display_name:"新好友"});
  const live = s.getPolicy(p.scope_key);
  assert.deepEqual([live.display_name,live.tier,live.discovery_acknowledged,live.discovered_at],["新好友","archive_only",0,midnight]);
  s.syncConversationMetadata([{...p,display_name:"新备注"}]);
  s.syncConversationMetadata([{...p,display_name:p.conversation_id}]); // A directory placeholder carries no new name.
  assert.equal(s.getPolicy(p.scope_key).display_name, "新备注");
  assert.deepEqual({...s.getPolicy(p.scope_key),display_name:live.display_name}, live);
  s.upsertPolicy({...live,display_name:"手动名"}, {manual_name:true});
  s.syncConversationMetadata([{...p,display_name:"目录名"}]);
  c.sync({...change(3,p.scope_key),display_name:"后来的归档名称"});
  assert.equal(s.acknowledgeConversation(p.scope_key).display_name, "手动名");
  assert.equal(s.getPolicy(p.scope_key).discovery_acknowledged,1);
});

test("v3 atomic policy rebuild retains alias, pending change, indexes and foreign keys", t => {
  const db = openStateDb(":memory:"); t.after(() => db.close());
  db.applyModuleMigrations("scheduler", migrations.slice(0,2));
  db.runInTransaction(tx => {
    tx.exec(`INSERT INTO sched_conversation_policies
      (scope_key,platform,account_id,conversation_type,conversation_id,display_name,daily_token_limit,updated_at)
      VALUES ('qq|a|group|1','qq','a','group','1','one',200,'old'),('qq|a|group|2','qq','a','group','2','two',100,'old');
      UPDATE sched_conversation_policies SET alias_of_scope_key='qq|a|group|1' WHERE conversation_id='2';
      INSERT INTO sched_pending_changes VALUES (3,'qq|a|group|1','old');
      CREATE INDEX fixture_index ON sched_conversation_policies(display_name)`);
  });
  const bad = {...migrations[2],sql:migrations[2].sql+"; DELETE FROM sched_conversation_policies"};
  assert.throws(() => db.applyModuleMigrations("scheduler", [bad]), /Foreign key/);
  assert.equal(db.runInTransaction(tx => tx.prepare("PRAGMA foreign_keys").get().foreign_keys),1);
  const s = createSchedulerService({state_db:db});
  assert.equal(s.getPolicy("qq|a|group|2").alias_of_scope_key,"qq|a|group|1");
  assert.deepEqual(s.listPolicies().map(p => [p.daily_token_limit,p.discovery_acknowledged]), [[200,1],[100,1]]);
  db.runInTransaction(tx => {
    assert.deepEqual(tx.prepare("PRAGMA foreign_key_check").all(),[]);
    assert.equal(tx.prepare("SELECT count(*) n FROM sched_pending_changes").get().n,1);
    assert.equal(tx.prepare("SELECT count(*) n FROM sqlite_schema WHERE name IN ('fixture_index','sched_due','sched_aliases')").get().n,3);
  });
});

test("zero-token watchdog groups complete receipts by Beijing date and slot across scopes", t => {
  const c = setup(t), s = c.scheduler;
  const record = (key, seq, hit, miss, at = midnight) => s.recordSoulChat(key,seq,at,"synthetic",
    {prompt_tokens:hit+miss,completion_tokens:0,total_tokens:hit+miss,cache_hit_tokens:hit,cache_miss_tokens:miss});
  record("one",1,0,10); record("two",2,0,10);
  assert.deepEqual(s.listUsageWarnings(),[]);
  record("three",3,0,10);
  assert.deepEqual({...s.listUsageWarnings()[0]}, {biz_date_bj:"2026-12-12",slot_role:"soul_chat",low_hit_rate:0,daily_flash_offpeak_cny:null});
  record("four",4,20,0); // 40% is outside the warning threshold.
  assert.deepEqual(s.listUsageWarnings(),[]);
  record("next",1,0,500000,"2026-12-12T16:00:00.000Z");
  assert.deepEqual({...s.listUsageWarnings()[0]}, {biz_date_bj:"2026-12-13",slot_role:"soul_chat",low_hit_rate:null,daily_flash_offpeak_cny:0.5});
});

test("a blacklisted alias cannot enqueue originals under its monitored target", t => {
  const c = setup(t), master = c.policy("master"), alias = c.policy("alias", {
    alias_of_scope_key:master.scope_key,tier:"archive_only",delay_s:0,allow_extract:false
  });
  c.sync(change(1,alias.scope_key),change(2,master.scope_key));
  assert.deepEqual(c.scheduler.listPendingSequences(master.scope_key,0,2),[2]);
  assert.equal(c.scheduler.getPolicy(alias.scope_key).last_processed_seq,1);
  assert.equal(c.scheduler.getPolicy(master.scope_key).backlog_count,1);
});

test("v4 migrates non-null primary hints and preserves ordered CRUD, alias union and due plans on reopen", t => {
  const c = setup(t, { file: true });
  for (const id of ["a", "b", "c"]) c.scheduler.upsertGroup({
    group_id: "gp_" + id, name: id, topic_kind: "topic", board_enabled: id !== "c", description: null,
  });
  const canonical = c.policy("main", { group_id: "gp_b" });
  const alias = c.policy("renamed");
  c.db.runInTransaction(tx => {
    tx.exec("DROP TABLE sched_policy_group_hints");
    tx.prepare("DELETE FROM _module_migrations WHERE module_name='scheduler' AND version=4").run();
  });
  c.reopen();
  assert.deepEqual(c.scheduler.getPolicy(canonical.scope_key).group_ids, ["gp_b"]);
  assert.deepEqual(c.scheduler.getPolicy(alias.scope_key).group_ids, []);
  c.policy("main", { group_ids: ["gp_b", "gp_c", "gp_b"] });
  c.policy("renamed", { group_ids: ["gp_a", "gp_b"] });
  assert.throws(() => c.policy("renamed", { group_ids: ["gp_a", "gp_missing"] }), invalidArgument);
  assert.throws(() => c.policy("renamed", { group_ids: "gp_a" }), invalidArgument);
  c.policy("renamed", { alias_of_scope_key: canonical.scope_key });
  c.reopen();
  for (const p of c.scheduler.listPolicies()) {
    assert.deepEqual(p.group_ids, ["gp_b", "gp_c", "gp_a"]);
    assert.equal(p.group_id, "gp_b");
  }
  c.sync(change(1, alias.scope_key));
  c.clock.advance(5 * minute);
  const [plan] = c.due();
  assert.deepEqual(plan.workspace_groups.map(g => g.group_id), plan.group_ids);
  assert.equal(plan.workspace_group.group_id, plan.group_ids[0]);
  c.commit(canonical.scope_key, 1, 0);
  c.policy("main", { group_ids: [] });
  assert.ok(c.scheduler.listPolicies().every(p => p.group_id === null && !p.group_ids.length));
  c.policy("main", { group_id: "gp_c" });
  assert.deepEqual(c.scheduler.getPolicy(alias.scope_key).group_ids, ["gp_c"]);
});

test("v5 preserves existing policies and defaults their trash state", t => {
  const db = openStateDb(":memory:");
  t.after(() => db.close());
  db.applyModuleMigrations("scheduler", migrations.filter(m => m.version < 5));
  db.runInTransaction(tx => tx.prepare(`INSERT INTO sched_conversation_policies
    (scope_key,platform,account_id,conversation_type,conversation_id,display_name,updated_at,discovery_acknowledged)
    VALUES ('qq|a|group|1','qq','a','group','1','legacy',?,0)`).run(midnight));
  const scheduler = createSchedulerService({ state_db: db });
  const [p] = scheduler.listPolicies();
  assert.deepEqual([p.display_name, p.tier, p.discovery_acknowledged, p.trashed, p.trashed_at],
    ["legacy", "daily", 0, false, null]);
});

test("trash survives directory refresh, new messages, policy edits and restart until explicit restore", t => {
  const c = setup(t, { file: true });
  const source = policy("noisy", { platform: "qq" });
  const key = source.scope_key;
  const get = () => c.scheduler.getPolicy(key);
  const patch = fields => c.db.runInTransaction(tx => patchPoliciesInTx(tx, [key], fields, c.now()));
  c.sync(change(1, key));
  assert.equal(get().discovery_acknowledged, 0);
  assert.equal(get().scheduled_fire_at, null);
  c.scheduler.upsertPolicy({ ...get(), tier: "5m", delay_s: 300, allow_extract: true });
  c.sync(change(2, key));
  assert.ok(get().scheduled_fire_at);
  patch({ monitoring: "trash" });
  function assertOff(trashed) {
    const p = get();
    assert.deepEqual([p.trashed, p.trashed_at, p.tier, p.delay_s, p.daily_run_hhmm, p.allow_extract,
      p.allow_urgent_check, p.allow_memory_write, p.discovery_acknowledged, p.scheduled_fire_at,
      p.first_unprocessed_at, p.status], [trashed, trashed ? midnight : null, "archive_only", 0, null,
      false, false, false, 1, null, null, "idle"]);
    assert.deepEqual(c.due(), []);
  }
  assertOff(true);
  c.clock.advance(day);
  c.sync(...Array.from({ length: 2001 }, (_, i) => change(i + 3, key)));
  c.scheduler.syncConversationMetadata([{ ...source, display_name: "目录新名称" }]);
  c.reopen();
  assert.equal(get().display_name, "目录新名称");
  assert.equal(get().backlog_count, 2002);
  assert.deepEqual([get().last_processed_seq, get().last_received_seq], [1, 2003]);
  assert.deepEqual(c.scheduler.listBacklogAlerts(), []);
  patch({ monitoring: "enable", discovery_acknowledged: false });
  c.scheduler.upsertPolicy(source);
  assertOff(true);
  patch({ monitoring: "restore", tier: "5m", allow_urgent_check: true });
  assertOff(false);
  assert.equal(get().updated_at, c.now());
  patch({ monitoring: "restore", tier: "5m", allow_urgent_check: true });
  assertOff(false);
  patch({ monitoring: "enable" });
  assert.equal(get().allow_extract, true);
  assert.ok(get().scheduled_fire_at);
});
