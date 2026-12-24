import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStateDb, toBeijingDate } from "@dafeiyu/contracts";
import { InMemoryLedgerReferenceFake } from "@dafeiyu/contracts/testing";
import { createOutboxService } from "@dafeiyu/gateway";
import { createSchedulerService, DEFAULT_TOKEN_LIMITS } from "@dafeiyu/scheduler";
import {
  allowedTonesForEvent,
  composeFixedFactNotification,
  defaultRuntimeSettings,
  Dispatcher,
  migrate,
  OwnerSessions,
  parseModelToneKey,
  ProactiveEngine,
  readRuntimeSettings,
  registerPanel,
  Reminders,
  sanitizePolishedOpener,
  saveRuntimeSettings,
  selectLocalToneKey,
  SOUL_NOTICE_TONES,
} from "../dist/index.js";
import { LivingSoul } from "../dist/living-soul.js";
import { testOutbox, todo } from "./support.mjs";

const HOUR = 3_600_000;

function makeClock(iso) {
  let now = Date.parse(iso);
  return {
    now: () => new Date(now),
    set(nextIso) { now = Date.parse(nextIso); },
    advance(ms) { now += ms; },
    ms: () => now,
  };
}

function makeConflict(id, desc = "时间有冲突", matterId = "mt_1") {
  return {
    conflict_id: id,
    matter_id: matterId,
    field_name: "time",
    status: "open",
    description: desc,
    source_refs: [],
    candidates: [],
    created_at: "2026-12-24T00:00:00.000Z",
    resolved_at: null,
  };
}

function makePolicy(id, overrides = {}) {
  return {
    platform: "qq",
    account_id: "acc1",
    conversation_type: "group",
    conversation_id: id,
    scope_key: `qq|acc1|group|${id}`,
    group_id: null,
    group_ids: [],
    alias_of_scope_key: null,
    display_name: "群_" + id,
    tier: "daily",
    delay_s: null,
    daily_run_hhmm: "21:30",
    allow_extract: true,
    allow_urgent_check: true,
    allow_memory_write: false,
    daily_token_limit: 60000,
    status: "active",
    backlog_count: 0,
    trashed: false,
    discovery_acknowledged: 1,
    ...overrides,
  };
}

function snapshotAllTables(db) {
  return db.runInTransaction(tx => {
    const tables = tx.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all().map(r => String(r.name));
    return Object.fromEntries(tables.map(name => [
      name,
      tx.prepare(`SELECT * FROM "${name}"`).all().map(r => ({ ...r })),
    ]));
  });
}

class FakeAssembler {
  #chunks = [];
  usage = undefined;
  finish = { kind: "stop" };
  push(chunk) {
    if (chunk.type === "text") this.#chunks.push({ type: "text", text: chunk.text });
    if (chunk.type === "finish") this.usage = chunk.usage;
  }
  blocks() { return this.#chunks; }
}

test("DF-036A · ProactiveSettings defaults off, deep-merges partial saves and rejects invalid HH:mm", t => {
  const db = openStateDb(":memory:");
  t.after(() => db.close());
  migrate(db);
  const clock = makeClock("2026-12-24T00:00:00.000Z");

  const def = readRuntimeSettings(db);
  assert.equal(def.soul.proactive.enabled, false);
  assert.equal(def.soul.proactive.morning_time, "08:30");
  assert.equal(def.soul.proactive.evening_time, "21:30");

  // Legacy soul settings without proactive section still default proactive.enabled=false
  db.runInTransaction(tx => tx.prepare("INSERT OR REPLACE INTO plugin_settings VALUES('soul',?,?)")
    .run(JSON.stringify({ fast_reply_enabled: false, tool_permissions: { manage_todos: false } }), clock.now().toISOString()));
  const legacy = readRuntimeSettings(db);
  assert.equal(legacy.soul.fast_reply_enabled, false);
  assert.equal(legacy.soul.tool_permissions.manage_todos, false);
  assert.equal(legacy.soul.proactive.enabled, false);

  const saved = saveRuntimeSettings(db, { soul: { proactive: { enabled: true, morning_time: "08:15" } } }, {}, clock);
  assert.equal(saved.soul.proactive.enabled, true);
  assert.equal(saved.soul.proactive.morning_time, "08:15");
  assert.equal(saved.soul.proactive.evening_time, "21:30");
  assert.equal(saved.soul.tool_permissions.manage_todos, false);
  assert.equal(saved.soul.fast_reply_enabled, false);

  assert.throws(() => saveRuntimeSettings(db, { soul: { proactive: { morning_time: "25:00" } } }, {}, clock), /HH:mm/);
  assert.throws(() => saveRuntimeSettings(db, { soul: { proactive: { enabled: "yes" } } }, {}, clock), /布尔值/);
});

test("DF-036A · briefs, cross-midnight 60m window, quiet hours, empty agenda, malformed/+08:00 due_at, mine-only done_today and backlog filtering", async t => {
  const db = openStateDb(":memory:");
  t.after(() => db.close());
  migrate(db);
  // 2026-12-24 08:30 Beijing = 2026-12-24T00:30:00.000Z
  const clock = makeClock("2026-12-24T00:30:00.000Z");
  const settings = defaultRuntimeSettings();
  const todos = [
    todo("td_today", "2026-12-24T14:00:00+08:00", { title: "提交周报", priority: "high" }), // +08:00 offset normalized!
    todo("td_bad_due", "not-a-real-date", { title: "脏日期高优", priority: "high" }), // malformed due_at must not throw!
    todo("td_overdue", "2026-12-23T12:00:00.000Z", { title: "核对报销单", priority: "normal" }),
    todo("td_tomorrow", "2026-12-25T02:00:00.000Z", { title: "准备明早演示", priority: "normal" }),
    todo("td_team_done", null, { title: "团队已完成任务", ownership: "organization", status: "done" }),
  ];
  let conflicts = [makeConflict("cf_1", "会议室改到三楼")];
  const ledger = new InMemoryLedgerReferenceFake({ state_db: db, seed: { matters: [], todos } });
  ledger.listTodos = () => todos;
  ledger.listConflicts = status => status === "open" ? conflicts : [];
  const policies = [
    makePolicy("active_grp", { display_name: "项目组", backlog_count: 14 }),
    makePolicy("trash_grp", { display_name: "垃圾群", backlog_count: 99, trashed: true }),
    makePolicy("archive_grp", { display_name: "归档群", backlog_count: 88, tier: "archive_only", allow_extract: false }),
    makePolicy("alias_grp", { display_name: "别名群", backlog_count: 77, alias_of_scope_key: "qq|acc1|group|active_grp" }),
  ];
  const scheduler = { listPolicies: () => policies };
  let todoReadsWhenDisabled = 0;
  const origListTodos = ledger.listTodos;
  ledger.listTodos = (...a) => { todoReadsWhenDisabled++; return origListTodos(...a); };

  const engine = new ProactiveEngine({
    db, ledger, scheduler, clock,
    getProactiveSettings: () => settings.soul.proactive,
    getUrgentRules: () => settings.urgent_rules,
  });

  // Disabled with zero live cards -> zero DB/ledger reads (P2-6)
  assert.equal((await engine.tick(clock.ms(), { force: true })).length, 0);
  assert.deepEqual(engine.listCards(clock.ms()), { active: [], snoozed_count: 0, enabled: false });
  assert.equal(todoReadsWhenDisabled, 0, "disabled engine with no live cards must not scan ledger");

  // Enable briefs (followup disabled here to isolate brief window assertions)
  settings.soul.proactive.enabled = true;
  settings.soul.proactive.followup_enabled = false;
  const morning = await engine.tick(clock.ms(), { force: true });
  assert.equal(morning.length, 1);
  assert.equal(morning[0].kind, "morning");
  assert.match(morning[0].body, /提交周报/);
  assert.match(morning[0].body, /核对报销单/);
  assert.match(morning[0].body, /会议室改到三楼/);
  assert.match(morning[0].body, /待整理消息 14 条/);
  assert.doesNotMatch(morning[0].body, /垃圾群|归档群|别名群/);

  // Duplicate tick in same window is strictly idempotent
  assert.equal((await engine.tick(clock.ms() + 120_000, { force: true })).length, 0);

  // Quiet hours 23:00–07:00 exact boundaries & blocks evening brief
  clock.set("2026-12-24T13:30:00.000Z"); // 21:30 BJ
  settings.urgent_rules.quiet_hours_start = "21:00";
  settings.urgent_rules.quiet_hours_end = "08:00";
  assert.equal((await engine.tick(clock.ms(), { force: true })).length, 0);

  // Lift quiet hours -> evening brief counts ONLY mine completed todos (excludes td_team_done, P2-4)
  settings.urgent_rules.quiet_hours_start = null;
  settings.urgent_rules.quiet_hours_end = null;
  db.runInTransaction(tx => {
    tx.exec("CREATE TABLE IF NOT EXISTS life_completed(todo_id TEXT PRIMARY KEY, day TEXT)");
    tx.prepare("INSERT INTO life_completed VALUES('td_done_mine','2026-12-24'),('td_team_done','2026-12-24')").run();
  });
  clock.set("2026-12-24T13:45:00.000Z"); // 21:45 BJ
  const evening = await engine.tick(clock.ms(), { force: true });
  assert.equal(evening.length, 1);
  assert.equal(evening[0].kind, "evening");
  assert.match(evening[0].body, /今日划掉 1 项待办/);
  assert.match(evening[0].body, /准备明早演示/);

  // Missed-window cap: 2026-12-25 09:35 BJ (>60m after 08:30) -> skips morning brief
  clock.set("2026-12-25T01:35:00.000Z");
  assert.equal((await engine.tick(clock.ms(), { force: true })).length, 0);

  // Cross-midnight full 60m window (P1-7 / P1-3): evening_time="23:30" -> 00:10 next day (40m elapsed)
  // MUST classify 26日 03:10 todo as [明日] (NOT [未清]) and exclude 27日 08:15 todo from 25日's evening brief!
  settings.soul.proactive.evening_time = "23:30";
  const dec26EarlyTodos = [
    todo("td_dec26_0310", "2026-12-26T03:10:00+08:00", { title: "26日到期事项", priority: "normal" }),
    todo("td_dec27_0815", "2026-12-27T08:15:00+08:00", { title: "27日到期事项", priority: "normal" }),
  ];
  ledger.listTodos = () => dec26EarlyTodos;
  conflicts = [];
  policies[0].backlog_count = 0;
  clock.set("2026-12-25T16:10:00.000Z"); // 2026-12-26 00:10 BJ (40m after 2026-12-25 23:30 BJ)
  const crossMid = await engine.tick(clock.ms(), { force: true });
  assert.equal(crossMid.length, 1);
  assert.equal(crossMid[0].kind, "evening");
  assert.equal(crossMid[0].biz_date_bj, "2026-12-25");
  assert.match(crossMid[0].title, /12月25日/);
  assert.match(crossMid[0].body, /明日到期 1 项/);
  assert.match(crossMid[0].body, /\[明日\] 26日到期事项（明天 03:10）/);
  assert.doesNotMatch(crossMid[0].body, /遗留\/逾期|\[未清\]|27日到期事项/);
  // Re-tick at 00:25 BJ is idempotent (same evening:2026-12-25 dedup key)
  assert.equal((await engine.tick(Date.parse("2026-12-25T16:25:00.000Z"), { force: true })).length, 0);

  // Exact 59m boundary (00:29 BJ) fires; exact 60m boundary (00:30 BJ) skips!
  ledger.listTodos = () => [todo("td_dec27_0310", "2026-12-27T03:10:00+08:00", { title: "次日任务" })];
  assert.equal((await engine.tick(Date.parse("2026-12-26T16:29:00.000Z"), { force: true })).length, 1); // 2026-12-27 00:29 BJ -> biz 12-26
  assert.equal((await engine.tick(Date.parse("2026-12-27T16:30:00.000Z"), { force: true })).length, 0); // 2026-12-28 00:30 BJ -> 60m cap!

  // Empty agenda skips auto-card, while preview still returns friendly empty state
  ledger.listTodos = () => [];
  conflicts = [];
  policies[0].backlog_count = 0;
  clock.set("2026-12-29T00:35:00.000Z");
  assert.equal((await engine.tick(clock.ms(), { force: true })).length, 0);
  const emptyPreview = engine.preview("morning", clock.ms());
  assert.equal(emptyPreview.preview, true);
  assert.equal(emptyPreview.has_content, false);
  assert.match(emptyPreview.body, /没有到期/);
});

test("DF-036A · followup discipline: brief absorption, positive near-brief control, partial reconcile (with real LivingSoul persona), 5-item cap, quiet/disabled snooze guard, terminal act, rollback cooldown", async t => {
  const dir = mkdtempSync(join(tmpdir(), "dfy-proactive-follow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openStateDb(":memory:");
  t.after(() => db.close());
  migrate(db);
  const clock = makeClock("2026-12-24T00:00:00.000Z"); // 2026-12-24 08:00 BJ
  const settings = defaultRuntimeSettings();
  settings.soul.proactive.enabled = true;
  // Wire real LivingSoul + OwnerSessions so persona.name exercises readRuntimeSettings(db) — proving ZERO nested transactions (P1-1)!
  const living = new LivingSoul({ db, root: dir, clock, tools: { keys: () => [] }, settings: () => readRuntimeSettings(db).soul, backlog: () => 0 });
  const sessions = new OwnerSessions({ logger: { warn() {} } }, {}, db, dir, {}, living);

  // 1. Positive control for ±60m near-brief merge window + true brief absorption (P1-7):
  // Todo due at 11:00 BJ (03:00 UTC) is eligible at BOTH 08:00 BJ (rem=3h) AND 09:31 BJ (rem=89m)!
  const list = [
    todo("td_absorbed", "2026-12-24T03:00:00.000Z", { title: "十一点高优会议", priority: "high" }),
  ];
  const ledger = new InMemoryLedgerReferenceFake({ state_db: db, seed: { matters: [], todos: list } });
  ledger.listTodos = () => list;
  ledger.listConflicts = () => [];
  const engine = new ProactiveEngine({
    db, ledger, clock,
    getProactiveSettings: () => settings.soul.proactive,
    getUrgentRules: () => settings.urgent_rules,
    personaName: () => sessions.persona.name,
  });

  // At 08:00 BJ with morning_enabled=true (within 60m of 08:30): suppressed!
  assert.equal((await engine.tick(Date.parse("2026-12-24T00:00:00.000Z"), { force: true })).length, 0);
  // At 08:30 BJ: morning brief renders td_absorbed AND consumes its pre4h followup key!
  const mb = await engine.tick(Date.parse("2026-12-24T00:30:00.000Z"), { force: true });
  assert.equal(mb.length, 1);
  assert.equal(mb[0].kind, "morning");
  assert.match(mb[0].body, /十一点高优会议/);
  // At 09:31 BJ (outside ±60m merge window, rem=89m): must NOT duplicate-nag td_absorbed!
  assert.equal((await engine.tick(Date.parse("2026-12-24T01:31:00.000Z"), { force: true })).length, 0);

  // Positive control on next day: at 08:00 BJ with morning_enabled=false, an eligible 11:00 todo DOES fire followup!
  settings.soul.proactive.morning_enabled = false;
  list.length = 0;
  list.push(todo("td_pos_ctrl", "2026-12-25T03:00:00.000Z", { title: "正对照高优任务", priority: "high" }));
  const posCards = await engine.tick(Date.parse("2026-12-25T00:00:00.000Z"), { force: true });
  assert.equal(posCards.length, 1);
  assert.equal(posCards[0].kind, "followup");
  settings.soul.proactive.morning_enabled = true;

  // 2. Partial reconcile (P1-5) + <=1h exclusion + snooze quiet-hours/disabled guard (P1-6) + terminal/expiry guards (P2-1/P2-2):
  const day3 = Date.parse("2026-12-26T06:00:00.000Z"); // 2026-12-26 14:00 BJ
  list.length = 0;
  list.push(
    todo("td_hi3h", new Date(day3 + 3 * HOUR).toISOString(), { title: "高优三小时后", priority: "high" }),
    todo("td_hi30m", new Date(day3 + 30 * 60_000).toISOString(), { title: "一小时内归reminders", priority: "high" }),
    todo("td_ov3h", new Date(day3 - 3 * HOUR).toISOString(), { title: "逾期三小时事项", priority: "normal" }),
  );
  const merged = await engine.tick(day3, { force: true });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].meta.todo_refs.length, 2);
  assert.doesNotMatch(merged[0].body, /一小时内归reminders/);

  // Complete ONLY td_hi3h -> card stays active with SAME card_id/created_at, but body & meta now contain ONLY td_ov3h!
  list[0].status = "done";
  const afterPartial = engine.listCards(day3 + 60_000).active;
  assert.equal(afterPartial.length, 1);
  assert.equal(afterPartial[0].card_id, merged[0].card_id);
  assert.equal(afterPartial[0].created_at, merged[0].created_at);
  assert.equal(afterPartial[0].meta.todo_refs.length, 1);
  assert.equal(afterPartial[0].meta.todo_refs[0].todo_id, "td_ov3h");
  assert.doesNotMatch(afterPartial[0].body, /高优三小时后/);
  assert.match(afterPartial[0].body, /逾期三小时事项/);

  // Snooze across quiet hours (P1-6): snooze at 22:30 BJ for 60m with quiet 23:00-07:00 -> stays snoozed at 23:30 BJ!
  const t2230 = Date.parse("2026-12-26T14:30:00.000Z"); // 22:30 BJ (card expires at day3+12h = 02:00 next day)
  settings.urgent_rules.quiet_hours_start = "23:00";
  settings.urgent_rules.quiet_hours_end = "07:00";
  engine.act(merged[0].card_id, "snooze", { snooze_minutes: 60, nowMs: t2230 });
  assert.equal(engine.listCards(t2230 + 65 * 60_000).active.length, 0, "must NOT wake during quiet hours");
  assert.equal(engine.listCards(t2230 + 65 * 60_000).snoozed_count, 1);

  // Snooze exceeding remaining expires_at rejected (P2-2)
  assert.throws(() => engine.act(merged[0].card_id, "snooze", { snooze_minutes: 720, nowMs: t2230 }), /临近过期/);
  // Extra snooze_minutes on dismiss rejected (P2-7)
  assert.throws(() => engine.act(merged[0].card_id, "dismiss", { snooze_minutes: 60, nowMs: t2230 }), /snooze_minutes/);

  // Disabling proactive immediately hides cards and does not wake snoozed cards (P1-6)
  settings.urgent_rules.quiet_hours_start = null;
  settings.urgent_rules.quiet_hours_end = null;
  settings.soul.proactive.enabled = false;
  assert.deepEqual(engine.listCards(t2230 + 70 * 60_000), { active: [], snoozed_count: 0, enabled: false });
  settings.soul.proactive.enabled = true;
  assert.equal(engine.listCards(t2230 + 70 * 60_000).active.length, 1);

  // Rescheduling remaining td_ov3h resolves card -> terminal status rejects reopen/dismiss/snooze (P2-1)
  list[2].due_at = new Date(day3 + 48 * HOUR).toISOString();
  assert.equal(engine.listCards(t2230 + 75 * 60_000).active.length, 0);
  assert.throws(() => engine.act(merged[0].card_id, "reopen", { nowMs: t2230 + 75 * 60_000 }), /已过期或已自动完结/);

  // 3. 5+ eligible todos cap at 4 displayed + only consume 4 sent keys (P2-5)
  const day4 = Date.parse("2026-12-27T06:00:00.000Z"); // 14:00 BJ
  list.length = 0;
  for (let i = 1; i <= 5; i++) {
    list.push(todo(`td_cap_${i}`, new Date(day4 - (3 + i) * HOUR).toISOString(), { title: `超额待办${i}` }));
  }
  const capped = await engine.tick(day4, { force: true });
  assert.equal(capped.length, 1);
  assert.equal(capped[0].meta.todo_refs.length, 4);
  assert.match(capped[0].body, /另有 1 项待办未展开/);
  const sentCapKeys = db.runInTransaction(tx => tx.prepare("SELECT dedup_key FROM plugin_proactive_sent_keys WHERE card_id=?").all(capped[0].card_id));
  assert.equal(sentCapKeys.length, 4);

  // 4. Clock rollback after future-dated card does NOT freeze cooldown on earlier dates (P1-8):
  // Card was created on 2026-12-27 14:00 BJ above. Now roll clock back to 2026-12-23 14:00 BJ!
  const dec23 = Date.parse("2026-12-23T06:00:00.000Z");
  list.length = 0;
  list.push(todo("td_dec23", new Date(dec23 + 3 * HOUR).toISOString(), { title: "回拨日高优任务", priority: "high" }));
  // First rollback tick re-anchors cleanly
  assert.equal((await engine.tick(dec23)).length, 0);
  // Next minute tick on Dec 23 MUST NOT be frozen by Dec 27's future created_at!
  const afterRollback = await engine.tick(dec23 + 120_000);
  assert.equal(afterRollback.length, 1);
  assert.equal(afterRollback[0].biz_date_bj, "2026-12-23");
});

test("DF-036A · zero-side-effect preview & strict registerPanel proactive HTTP routes", async t => {
  const dir = mkdtempSync(join(tmpdir(), "dfy-proactive-preview-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openStateDb(":memory:");
  t.after(() => db.close());
  migrate(db);
  const clock = makeClock("2026-12-24T00:30:00.000Z");
  const settings = defaultRuntimeSettings(); // enabled: false!
  const living = new LivingSoul({
    db, root: dir, clock, tools: { keys: () => [] }, settings: () => settings.soul, backlog: () => 0,
  });
  let sideEffects = 0;
  living.diary = () => { sideEffects++; throw new Error("diary forbidden"); };
  living.memory.recall = () => { sideEffects++; throw new Error("recall forbidden"); };

  const ledger = new InMemoryLedgerReferenceFake({
    state_db: db,
    seed: { matters: [], todos: [todo("td_p", "2026-12-24T06:00:00.000Z", { title: "预览事项", priority: "high" })] },
  });
  ledger.listConflicts = () => [makeConflict("cf_p", "冲突预览项")];
  const scheduler = createSchedulerService({ state_db: db, clock, default_token_limits: DEFAULT_TOKEN_LIMITS });
  const schedulerView = { ...scheduler, listPolicies: () => [makePolicy("g1", { display_name: "核心群", backlog_count: 5 })] };
  const engine = new ProactiveEngine({
    db, ledger, scheduler: schedulerView, clock,
    getProactiveSettings: () => settings.soul.proactive,
    getUrgentRules: () => settings.urgent_rules,
    personaName: () => living.anchors.current.core.name,
  });

  // Register real panel routes and test preview/cards/action HTTP contract (P2-7 & P2-10)
  const routes = new Map();
  const ctx = { connection: { fetch: { register: r => routes.set(r.path, r) } } };
  const outbox = testOutbox(db);
  registerPanel(ctx, { db, ledger, memory: { getBankStatus: () => ({ active_bank: "b" }) }, clock, archive: { listCaptureGaps: () => [] } },
    schedulerView, outbox, { getBinding: () => null, sessions: { id: () => null } }, undefined, undefined, undefined, undefined, undefined,
    { proactive: engine });

  const before = snapshotAllTables(db);
  const resWithBacklog = await routes.get("/api/dafeiyu/proactive/preview").fetch(new Request("http://local/?kind=morning&backlog=1"));
  assert.equal(resWithBacklog.status, 200);
  const m1 = await resWithBacklog.json();
  assert.match(m1.body, /核心群/);
  const resNoBacklog = await routes.get("/api/dafeiyu/proactive/preview").fetch(new Request("http://local/?kind=morning&backlog=0"));
  assert.equal(resNoBacklog.status, 200);
  const m0 = await resNoBacklog.json();
  assert.doesNotMatch(m0.body, /核心群/);
  assert.equal((await routes.get("/api/dafeiyu/proactive/preview").fetch(new Request("http://local/?kind=morning&backlog=maybe"))).status, 400);
  assert.equal(sideEffects, 0);
  assert.deepEqual(snapshotAllTables(db), before, "preview HTTP calls must produce ZERO SQLite mutations");

  // Strict action route validation
  settings.soul.proactive.enabled = true;
  const [liveCard] = await engine.tick(clock.ms(), { force: true });
  const postAct = body => routes.get("/api/dafeiyu/proactive/action").fetch(
    new Request("http://local/", { method: "POST", body: JSON.stringify(body) }),
  );
  assert.equal((await postAct({ card_id: liveCard.card_id, action: "dismiss", extra: 1 })).status, 400);
  assert.equal((await postAct({ card_id: "x".repeat(129), action: "dismiss" })).status, 400);
  assert.equal((await postAct({ card_id: liveCard.card_id, action: "dismiss", snooze_minutes: 60 })).status, 400);
  assert.equal((await postAct({ card_id: liveCard.card_id, action: "snooze", snooze_minutes: 9999 })).status, 400);
  const snoozeRes = await postAct({ card_id: liveCard.card_id, action: "snooze", snooze_minutes: 60 });
  assert.equal(snoozeRes.status, 200);
  assert.equal((await snoozeRes.json()).card.status, "snoozed");
  const reopenRes = await postAct({ card_id: liveCard.card_id, action: "reopen" });
  assert.equal(reopenRes.status, 200);
  assert.equal((await reopenRes.json()).card.status, "active");

  // Board overview returns global cross-day open_conflicts + conflict_titles even when today's overview.conflicts is empty (P1-9)
  ledger.getDailyOverview = () => ({ biz_date_bj: "2026-12-24", matters: [], todos: [], conflicts: [] });
  ledger.getMatterDetail = id => id === "mt_1" ? { matter_id: "mt_1", title: "昨日跨日冲突事项", fields: [], field_history: [] } : null;
  const boardRes = await routes.get("/api/dafeiyu/overview").fetch(new Request("http://local/?scope=board"));
  assert.equal(boardRes.status, 200);
  const boardJson = await boardRes.json();
  assert.equal(boardJson.overview.conflicts.length, 0);
  assert.equal(boardJson.open_conflicts.length, 1);
  assert.equal(boardJson.open_conflicts[0].conflict_id, "cf_p");
  assert.equal(boardJson.conflict_titles.mt_1, "昨日跨日冲突事项");
});

test("DF-036B · real scheduler replay accounting, prepareCall hang timeout, fact-safe tone whitelist and P0-1 dynamic channel toggles", async t => {
  const db = openStateDb(":memory:");
  t.after(() => db.close());
  migrate(db);
  const outbox = testOutbox(db);
  const clock = makeClock("2026-12-24T06:00:00.000Z");
  // Real SQLite PolicySchedulerService (NOT in-memory fake!)
  const scheduler = createSchedulerService({ state_db: db, clock, default_token_limits: DEFAULT_TOKEN_LIMITS });
  const windows = [];

  // 1. Fact-safe tone whitelist (P1-4): model cannot fabricate schedule_change / todo_due / gentle_warm on unrelated events
  assert.deepEqual(allowedTonesForEvent({ reason: "urgent_change", urgency: "urgent" }), ["urgent_direct"]);
  assert.deepEqual(allowedTonesForEvent({ reason: "urgent_change", urgency: "attention" }), ["urgent_direct"]);
  assert.equal(parseModelToneKey('{"tone":"gentle_warm"}', { reason: "urgent_change", urgency: "attention" }), null);
  assert.equal(parseModelToneKey('{"tone":"schedule_change"}', { reason: "urgent_change", urgency: "urgent" }), null);
  assert.equal(parseModelToneKey('{"tone":"todo_due"}', { reason: "urgent_change", urgency: "urgent" }), null);
  assert.equal(parseModelToneKey('{"tone":"gentle_warm"}', { reason: "urgent_change", urgency: "urgent" }), null);
  assert.equal(parseModelToneKey('{"tone":"urgent_direct"}', { reason: "urgent_change", urgency: "urgent" }), "urgent_direct");
  assert.equal(parseModelToneKey('{"tone":"schedule_change"}', { reason: "todo_due", urgency: "urgent" }), null);
  assert.equal(parseModelToneKey('{"tone":"schedule_change"}', { reason: "schedule_reschedule", urgency: "urgent" }), "schedule_change");
  assert.equal(selectLocalToneKey({ reason: "urgent_change", urgency: "urgent" }), "urgent_direct");

  let llmCalls = 0;
  let behavior = "ok";
  let currentSessionId = "sess-1";
  const sessionsMap = new Map();
  const makeAgent = id => ({
    id, status: "idle", session: { id, log: [] }, injected: [],
    inject(m) { this.injected.push(m); this.session.log.push({ type: "agent/inbox/spliced", data: { inserted: [m] } }); },
    followup() { assert.fail("tool-less notification path must NEVER call agent.followup"); },
    whenIdle: async () => {},
  });
  sessionsMap.set("sess-1", makeAgent("sess-1"));
  sessionsMap.set("sess-2", makeAgent("sess-2"));

  const ctx = {
    logger: { warn() {} },
    sessionController: {
      create: async () => ({ sessionId: currentSessionId }),
      resolveAgent: async id => ({ agent: sessionsMap.get(id) }),
    },
    sessions: { flush: async () => true },
    agentDefaultModel: { currentSelection: () => ({ provider: "mock", model: "soul-lite" }) },
    llm: {
      async prepareCall(_route, _signal) {
        llmCalls++;
        if (behavior === "prepare_throw") throw new Error("prepare failed");
        if (behavior === "prepare_hang") await new Promise(() => {}); // ignores AbortSignal completely (P1-3)
        return {
          config: {},
          async *stream() {
            if (behavior === "stream_throw") throw new Error("stream dropped");
            if (behavior === "garbage") {
              yield { type: "text", text: "您好，我已帮您改成明天十点" };
            } else if (behavior === "ok_reschedule") {
              yield { type: "text", text: '{"tone":"schedule_change"}' };
            } else {
              yield { type: "text", text: '{"tone":"urgent_direct"}' };
            }
            yield { type: "finish", usage: { inputTokens: 12, outputTokens: 6, totalTokens: 18 } };
          },
        };
      },
    },
  };
  const api = {
    createUserMessage: m => ({ ...m, id: "u-" + Math.random().toString(36).slice(2) }),
    createAssistantMessage: m => ({ ...m, id: "a-" + Math.random().toString(36).slice(2) }),
    BlockAssembler: FakeAssembler,
  };
  db.runInTransaction(tx => {
    tx.prepare("INSERT INTO plugin_session VALUES(1,'sess-1')").run();
    tx.prepare("INSERT INTO notify_clawbot_bindings(account_id,owner_id,session_id,binding_version,active,created_at) VALUES('bot','owner','sess-1',1,1,?)")
      .run(clock.now().toISOString());
  });
  const rules = defaultRuntimeSettings().urgent_rules;
  const sessions = new OwnerSessions(ctx, api, db, ".", {});
  const dispatcher = new Dispatcher(sessions, scheduler, outbox, async item => windows.push(item), clock, 80, () => rules);
  t.after(() => dispatcher.close());

  const seedNotice = (id, reason, fact, expiresIso = new Date(clock.ms() + HOUR).toISOString()) => db.runInTransaction(tx => tx.prepare(`INSERT INTO notify_owner_notifications
    (notification_id,event_id,version,urgency,reason,summary_json,fallback_body,created_at,expires_at)
    VALUES(?,?,1,'urgent',?,'{}',?,?,?)`).run("nt_" + id, id, reason, fact, clock.now().toISOString(), expiresIso));

  const usageRows = () => db.runInTransaction(tx => tx.prepare(
    "SELECT usage_id, status, COALESCE(total_tokens, estimated_tokens) AS settled_tokens FROM sched_token_ledger WHERE slot_role='soul_wakeup' ORDER BY rowid"
  ).all());

  // 2. Failure + Outbox commit error replay accounting across prepare_throw, stream_throw, garbage, prepare_hang (P1-1 & P1-3)
  for (const [idx, mode] of ["prepare_throw", "stream_throw", "garbage", "prepare_hang"].entries()) {
    behavior = mode;
    const evId = "fail_" + mode;
    const beforeCalls = llmCalls;
    const beforeLedger = usageRows().length;
    seedNotice(evId, "urgent_change", `事实正文_${mode}`);
    const origEnqueue = outbox.enqueueInTx;
    outbox.enqueueInTx = () => { throw new Error("transient outbox fail"); };
    const t0 = performance.now();
    await assert.rejects(() => dispatcher.drainPendingNotifications(clock.now().toISOString()), /transient outbox fail/);
    if (mode === "prepare_hang") assert.ok(performance.now() - t0 < 500, "prepareCall hang must abort at deadline");
    assert.equal(llmCalls, beforeCalls + 1);
    const midLedger = usageRows();
    assert.equal(midLedger.length, beforeLedger + 1, "exactly one usage reservation created");
    const expectedStatus = mode === "garbage" ? "settled" : "unknown_usage";
    assert.equal(midLedger.at(-1).status, expectedStatus);
    const savedTokens = midLedger.at(-1).settled_tokens;

    // Replay: must NOT re-call LLM, must NOT create new reservation, must NOT overwrite ledger status/tokens!
    outbox.enqueueInTx = origEnqueue;
    behavior = "ok"; // even if LLM is healthy now, replay uses persisted fallback!
    const rep = await dispatcher.drainPendingNotifications(clock.now().toISOString());
    assert.deepEqual(rep, { dispatched_count: 1, fallback_count: 1, pending_count: 0 });
    assert.equal(llmCalls, beforeCalls + 1, `replay for ${mode} must not call LLM again`);
    assert.equal(usageRows().length, beforeLedger + 1);
    assert.equal(usageRows().at(-1).status, expectedStatus);
    assert.equal(usageRows().at(-1).settled_tokens, savedTokens);
    assert.equal(windows[idx].body, composeFixedFactNotification(`事实正文_${mode}`, "urgent_direct"));
  }

  // 3. Real Reminders.recordDue() with ISO inside title NEVER alters the title ISO (P2-14)
  behavior = "ok";
  const dueIso = new Date(clock.ms() + 30 * 60_000).toISOString();
  const remLedger = { listTodos: () => [todo("td_real_rem", dueIso, { title: `核对 ${dueIso} 备份`, ownership: "mine", status: "open" })] };
  const reminders = new Reminders(sessions, remLedger, clock);
  reminders.recordDue();
  const seededRem = db.runInTransaction(tx => tx.prepare("SELECT fallback_body FROM notify_owner_notifications WHERE reason='todo_due' ORDER BY rowid DESC LIMIT 1").get());
  await dispatcher.drainPendingNotifications(clock.now().toISOString());
  const todoBody = windows.at(-1).body;
  assert.ok(todoBody.endsWith(String(seededRem.fallback_body)), "real Reminders body with ISO in title must remain verbatim: " + todoBody);
  await reminders.close();

  // 4. P0-1 Dynamic channel toggles & master switch:
  // (a) Unbound ClawBot -> disable clawbot -> bind -> drain must cancel needs_binding and NEVER enqueue!
  db.runInTransaction(tx => tx.prepare("UPDATE notify_clawbot_bindings SET active=0").run());
  rules.channels = { desktop: true, soul: false, clawbot: true };
  seedNotice("ev_claw_off", "urgent_change", "停发微信测试");
  const rNoSoul = await dispatcher.drainPendingNotifications(clock.now().toISOString());
  assert.equal(rNoSoul.fallback_count, 0, "intentionally disabled Soul channel must not count as fallback (P2-14)");
  const outboxBefore = outbox.listOutboxStatus().length;
  rules.channels.clawbot = false;
  db.runInTransaction(tx => tx.prepare("INSERT INTO notify_clawbot_bindings(account_id,owner_id,session_id,binding_version,active,created_at) VALUES('bot','owner','sess-1',2,1,?)").run(clock.now().toISOString()));
  await dispatcher.drainPendingNotifications(clock.now().toISOString());
  assert.equal(outbox.listOutboxStatus().length, outboxBefore, "disabled ClawBot must NOT enqueue stale needs_binding");
  // Even if re-enabled later, already cancelled notice stays cancelled!
  rules.channels.clawbot = true;
  await dispatcher.drainPendingNotifications(clock.now().toISOString());
  assert.equal(outbox.listOutboxStatus().length, outboxBefore);

  // (b) Failed Windows toast -> enter quiet hours -> drain cancels windows_pending and does NOT pop!
  rules.channels = { desktop: true, soul: false, clawbot: false };
  let failWin = true;
  const dispWin = new Dispatcher(sessions, scheduler, outbox, async item => {
    if (failWin) throw new Error("toast busy");
    windows.push(item);
  }, clock, 80, () => rules);
  t.after(() => dispWin.close());
  const winCountBefore = windows.length;
  seedNotice("ev_win_quiet", "urgent_change", "弹窗转免打扰测试");
  await dispWin.drainPendingNotifications(clock.now().toISOString());
  assert.equal(windows.length, winCountBefore);
  failWin = false;
  rules.quiet_hours_start = "13:00";
  rules.quiet_hours_end = "15:00"; // 06:00 UTC = 14:00 BJ (inside quiet hours)
  await dispWin.drainPendingNotifications(clock.now().toISOString());
  assert.equal(windows.length, winCountBefore, "quiet hours must cancel pending Windows toast retry");
  rules.quiet_hours_start = null;
  rules.quiet_hours_end = null;

  // (c) Busy main session -> disable Soul -> idle -> must cancel needs_context and NEVER inject!
  rules.channels = { desktop: false, soul: true, clawbot: false };
  sessionsMap.get("sess-1").status = "running";
  const injBefore = sessionsMap.get("sess-1").injected.length;
  seedNotice("ev_soul_off", "urgent_change", "关闭Soul补记测试");
  await dispatcher.drainPendingNotifications(clock.now().toISOString());
  assert.equal(sessionsMap.get("sess-1").injected.length, injBefore);
  rules.channels.soul = false;
  sessionsMap.get("sess-1").status = "idle";
  await dispatcher.drainPendingNotifications(clock.now().toISOString());
  assert.equal(sessionsMap.get("sess-1").injected.length, injBefore, "disabled Soul must not inject stale needs_context");

  // (d) Renew main session while needs_context=1 -> injects into NEW sess-2 and updates session_id (P2-13)!
  rules.channels = { desktop: false, soul: true, clawbot: false };
  sessionsMap.get("sess-1").status = "running";
  seedNotice("ev_renew_inject", "urgent_change", "续建主会话补记测试");
  await dispatcher.drainPendingNotifications(clock.now().toISOString());
  currentSessionId = "sess-2";
  db.runInTransaction(tx => {
    tx.prepare("UPDATE plugin_session SET session_id='sess-2' WHERE id=1").run();
    tx.prepare("UPDATE notify_clawbot_bindings SET session_id='sess-2' WHERE active=1").run();
    tx.prepare("INSERT OR REPLACE INTO plugin_previous_main VALUES('sess-1',2)").run();
  });
  await dispatcher.drainPendingNotifications(clock.now().toISOString());
  assert.ok(sessionsMap.get("sess-2").injected.some(m => m.source.eventId === "ev_renew_inject"));
  assert.equal(db.runInTransaction(tx => tx.prepare("SELECT session_id FROM plugin_notice_delivery WHERE event_id='ev_renew_inject'").get()).session_id, "sess-2");

  // (e) Master switch urgent_rules.enabled=false suppresses all 3 active outputs while keeping notify_desktop_items!
  rules.enabled = false;
  rules.channels = { desktop: true, soul: true, clawbot: true };
  const wBeforeMaster = windows.length;
  const oBeforeMaster = outbox.listOutboxStatus().length;
  const s2BeforeMaster = sessionsMap.get("sess-2").injected.length;
  seedNotice("ev_master_off", "urgent_change", "总开关关闭测试");
  await dispatcher.drainPendingNotifications(clock.now().toISOString());
  assert.equal(windows.length, wBeforeMaster);
  assert.equal(outbox.listOutboxStatus().length, oBeforeMaster);
  assert.equal(sessionsMap.get("sess-2").injected.length, s2BeforeMaster);
  assert.ok(db.runInTransaction(tx => tx.prepare("SELECT 1 FROM notify_desktop_items WHERE event_id='ev_master_off'").get()));

  // (f) P0-1 Real Outbox: genuinely untouched 'pending', 'waiting_context', retryable 'unknown', in-flight late
  // platform_accepted after 60s lease expiry, AND 'owner-reply:' Q&A survival!
  const oDb = openStateDb(":memory:");
  t.after(() => oDb.close());
  migrate(oDb);
  const oClock = makeClock("2026-12-24T06:00:00.000Z");
  const oBox = createOutboxService({ state_db: oDb, clock: oClock });
  saveRuntimeSettings(oDb, { urgent_rules: { enabled: true, channels: { desktop: true, soul: true, clawbot: true } } }, {}, oClock);
  const expIso = new Date(oClock.ms() + HOUR).toISOString();
  oDb.runInTransaction(tx => {
    tx.prepare("INSERT INTO notify_clawbot_bindings(account_id,owner_id,session_id,binding_version,active,created_at) VALUES('bot','owner','s1',1,1,?)").run(oClock.now().toISOString());
    oBox.enqueueInTx(tx, { event_id: "nt_wait", version: 1, binding_version: 1, account_id: "bot", owner_id: "owner", route: "clawbot", body: "等上下文通知", available_at: oClock.now().toISOString(), expires_at: expIso });
    oBox.enqueueInTx(tx, { event_id: "nt_unknown", version: 1, binding_version: 1, account_id: "bot", owner_id: "owner", route: "clawbot", body: "可重试未知通知", available_at: oClock.now().toISOString(), expires_at: expIso });
    oBox.enqueueInTx(tx, { event_id: "nt_inflight_late", version: 1, binding_version: 1, account_id: "bot", owner_id: "owner", route: "clawbot", body: "在途超期补回执通知", available_at: oClock.now().toISOString(), expires_at: expIso });
    oBox.enqueueInTx(tx, { event_id: "nt_still_pending", version: 1, binding_version: 1, account_id: "bot", owner_id: "owner", route: "clawbot", body: "真正未领取待发通知", available_at: oClock.now().toISOString(), expires_at: expIso });
    oBox.enqueueInTx(tx, { event_id: "owner-reply:q1", version: 1, binding_version: 1, account_id: "bot", owner_id: "owner", route: "clawbot", body: "主人问答补答", available_at: oClock.now().toISOString(), expires_at: expIso });
  });
  // Claim ONLY the first 3 so nt_still_pending stays genuinely 'pending'!
  const c1 = oBox.claimOutbox({ account_id: "bot", owner_id: "owner", limit: 3 });
  assert.equal(c1.some(i => i.event_id === "nt_still_pending"), false, "nt_still_pending must remain untouched pending before disable");
  const waitItem = c1.find(i => i.event_id === "nt_wait");
  const unknownItem = c1.find(i => i.event_id === "nt_unknown");
  const inflightLate = c1.find(i => i.event_id === "nt_inflight_late");
  oBox.reportOutboxResult({ delivery_id: waitItem.delivery_id, lease_token: waitItem.lease_token, status: "waiting_context" });
  oBox.reportOutboxResult({ delivery_id: unknownItem.delivery_id, lease_token: unknownItem.lease_token, status: "unknown" });
  // Disable ClawBot while nt_still_pending='pending', nt_wait='waiting_context', nt_unknown='unknown'(0), nt_inflight_late='sending'
  saveRuntimeSettings(oDb, { urgent_rules: { channels: { clawbot: false } } }, {}, oClock);
  // Advance past 60s lease expiry so nt_inflight_late expires lease while disabled -> late platform_accepted MUST STILL SUCCEED!
  oClock.advance(75_000);
  const lateOk = oBox.reportOutboxResult({ delivery_id: inflightLate.delivery_id, lease_token: inflightLate.lease_token, status: "platform_accepted" });
  assert.equal(lateOk.status, "platform_accepted");
  // Verify statuses: nt_still_pending & nt_wait expired, nt_unknown unclaimable (retry exhausted), ONLY owner-reply:q1 claims!
  const statuses = Object.fromEntries(oBox.listOutboxStatus({}).map(i => [i.event_id, i.status]));
  assert.equal(statuses.nt_still_pending, "expired");
  assert.equal(statuses.nt_wait, "expired");
  assert.equal(statuses.nt_inflight_late, "platform_accepted");
  assert.equal(oBox.wakeWaitingContextForOwner("bot", "owner", oClock.now().toISOString()), 0);
  const claimedWhileOff = oBox.claimOutbox({ account_id: "bot", owner_id: "owner", limit: 10 });
  assert.deepEqual(claimedWhileOff.map(i => i.event_id), ["owner-reply:q1"]);
  oBox.reportOutboxResult({ delivery_id: claimedWhileOff[0].delivery_id, lease_token: claimedWhileOff[0].lease_token, status: "platform_accepted" });
  // Re-enable ClawBot later: cancelled & retry-exhausted notifications stay unclaimable forever!
  saveRuntimeSettings(oDb, { urgent_rules: { channels: { clawbot: true } } }, {}, oClock);
  assert.equal(oBox.wakeWaitingContextForOwner("bot", "owner", oClock.now().toISOString()), 0);
  assert.deepEqual(oBox.claimOutbox({ account_id: "bot", owner_id: "owner", limit: 10 }), []);

  // P1-B Exact timeline: claim at t=0s -> disable at t=5s -> re-enable at t=10s -> lease expires at t=75s:
  // (1) MUST NOT be re-claimed at t=75s, yet late platform_accepted for original lease MUST STILL succeed!
  // (2) Late waiting_context on the exact same timeline MUST turn into 'expired' and NEVER resurrect on wake/claim!
  oDb.runInTransaction(tx => {
    oBox.enqueueInTx(tx, { event_id: "nt_t5_t10_t75", version: 1, binding_version: 1, account_id: "bot", owner_id: "owner", route: "clawbot", body: "早重开防再领", available_at: oClock.now().toISOString(), expires_at: new Date(oClock.ms() + HOUR).toISOString() });
    oBox.enqueueInTx(tx, { event_id: "nt_t5_t10_t75_wait", version: 1, binding_version: 1, account_id: "bot", owner_id: "owner", route: "clawbot", body: "早重开迟到等上下文防复活", available_at: oClock.now().toISOString(), expires_at: new Date(oClock.ms() + HOUR).toISOString() });
  });
  const claimedPair = oBox.claimOutbox({ account_id: "bot", owner_id: "owner", limit: 2 });
  const claimedEarly = claimedPair.find(i => i.event_id === "nt_t5_t10_t75");
  const claimedEarlyWait = claimedPair.find(i => i.event_id === "nt_t5_t10_t75_wait");
  assert.ok(claimedEarly && claimedEarlyWait);
  oClock.advance(5_000);
  saveRuntimeSettings(oDb, { urgent_rules: { channels: { clawbot: false } } }, {}, oClock);
  oClock.advance(5_000);
  saveRuntimeSettings(oDb, { urgent_rules: { channels: { clawbot: true } } }, {}, oClock);
  oClock.advance(65_000); // t=75s: lease expired while ClawBot is back ON!
  assert.deepEqual(oBox.claimOutbox({ account_id: "bot", owner_id: "owner", limit: 10 }), [], "in-flight leases disabled at t=5s must NEVER be re-claimed after t=10s re-enable");
  const lateAfterReenable = oBox.reportOutboxResult({ delivery_id: claimedEarly.delivery_id, lease_token: claimedEarly.lease_token, status: "platform_accepted" });
  assert.equal(lateAfterReenable.status, "platform_accepted");
  const lateWaitAfterReenable = oBox.reportOutboxResult({ delivery_id: claimedEarlyWait.delivery_id, lease_token: claimedEarlyWait.lease_token, status: "waiting_context" });
  assert.equal(lateWaitAfterReenable.status, "expired", "late waiting_context on disabled lease must expire instead of resurrecting");
  // Idempotent replay of the exact same late waiting_context receipt also returns expired cleanly
  assert.equal(oBox.reportOutboxResult({ delivery_id: claimedEarlyWait.delivery_id, lease_token: claimedEarlyWait.lease_token, status: "waiting_context" }).status, "expired");
  assert.equal(oBox.wakeWaitingContextForOwner("bot", "owner", oClock.now().toISOString()), 0);
  assert.deepEqual(oBox.claimOutbox({ account_id: "bot", owner_id: "owner", limit: 10 }), []);

  // P2 Zero-retry history preservation: max_unknown_retries=0 already-exhausted & reported unknown keeps original diagnostic across disable/re-enable
  const zBox = createOutboxService({ state_db: oDb, clock: oClock, max_unknown_retries: 0 });
  oDb.runInTransaction(tx => {
    zBox.enqueueInTx(tx, { event_id: "nt_zero_retry_hist", version: 1, binding_version: 1, account_id: "bot", owner_id: "owner", route: "clawbot", body: "零重试历史诊断保留", available_at: oClock.now().toISOString(), expires_at: new Date(oClock.ms() + HOUR).toISOString() });
  });
  const [zClaimed] = zBox.claimOutbox({ account_id: "bot", owner_id: "owner", limit: 1 });
  zBox.reportOutboxResult({ delivery_id: zClaimed.delivery_id, lease_token: zClaimed.lease_token, status: "unknown", error_code: "segment_rejected", error_message: "消息段被拒" });
  saveRuntimeSettings(oDb, { urgent_rules: { channels: { clawbot: false } } }, {}, oClock);
  saveRuntimeSettings(oDb, { urgent_rules: { channels: { clawbot: true } } }, {}, oClock);
  const zAfter = zBox.listOutboxStatus({ event_id: "nt_zero_retry_hist" })[0];
  assert.equal(zAfter.status, "unknown");
  assert.equal(zAfter.unknown_retry_count, 0);
  assert.equal(zAfter.last_error_code, "unknown_retry_exhausted");
  assert.ok(String(zAfter.last_error_msg).includes("segment_rejected"), "original diagnostic must survive disable/re-enable under max_unknown_retries=0");

  // (g) P0 + P1-2 + P1-A Async races: rebind during render(), cancel+re-enable during resolveAgent(), cancel+re-enable across multi-row deliverReceipts()
  const rDb = openStateDb(":memory:");
  t.after(() => rDb.close());
  migrate(rDb);
  const rOutbox = createOutboxService({ state_db: rDb, clock });
  const rSched = createSchedulerService({ state_db: rDb, clock, default_token_limits: DEFAULT_TOKEN_LIMITS });
  const rRules = defaultRuntimeSettings().urgent_rules;
  rRules.channels = { desktop: false, soul: true, clawbot: true };
  const oldAgent = makeAgent("sess-old");
  const newAgent = makeAgent("sess-new");
  const rebindAgent = makeAgent("sess-rebind");
  const agentMap = new Map([["sess-old", oldAgent], ["sess-new", newAgent], ["sess-rebind", rebindAgent]]);
  let gate = null;
  let renderGate = null;
  const rCtx = {
    logger: { warn() {} },
    sessionController: {
      create: async () => ({ sessionId: "sess-old" }),
      async resolveAgent(id) {
        if (id === "sess-old" && gate) await gate.promise;
        return { agent: agentMap.get(id) };
      },
    },
    sessions: { flush: async () => true },
    agentDefaultModel: { currentSelection: () => renderGate ? ({ provider: "mock", model: "soul" }) : undefined },
    llm: {
      async prepareCall() {
        if (renderGate) await renderGate.promise;
        return {
          config: {},
          async *stream() {
            yield { type: "text", text: '{"tone":"urgent_direct"}' };
            yield { type: "finish", usage: { inputTokens: 8, outputTokens: 2, totalTokens: 10 } };
          },
        };
      },
    },
  };
  rDb.runInTransaction(tx => {
    tx.prepare("INSERT INTO plugin_session VALUES(1,'sess-old')").run();
    tx.prepare("INSERT INTO notify_clawbot_bindings(account_id,owner_id,session_id,binding_version,active,created_at) VALUES('bot','owner-1','sess-old',1,1,?)").run(clock.now().toISOString());
  });
  const rSessions = new OwnerSessions(rCtx, api, rDb, ".", {});
  const rDisp = new Dispatcher(rSessions, rSched, rOutbox, async () => {}, clock, 5000, () => rRules);
  t.after(() => rDisp.close());

  // Race 0 (P0): Owner A has TWO pending notices in the same batch; rebind A -> B WHILE notice #1's render is awaiting
  // -> NEITHER notice #1 NOR notice #2 may leak into owner B's Outbox or main session!
  rDb.runInTransaction(tx => {
    tx.prepare(`INSERT INTO notify_owner_notifications
      (notification_id,event_id,version,urgency,reason,summary_json,fallback_body,created_at,expires_at)
      VALUES('nr0a','ev_rebind_render_1',1,'urgent','urgent_change','{}','渲染期换绑隔离1',?,?),
            ('nr0b','ev_rebind_render_2',1,'urgent','urgent_change','{}','渲染期换绑隔离2',?,?)`)
      .run(clock.now().toISOString(), expIso, clock.now().toISOString(), expIso);
  });
  renderGate = Promise.withResolvers();
  const p0 = rDisp.drainPendingNotifications(clock.now().toISOString());
  await new Promise(r => setTimeout(r, 15));
  rDb.runInTransaction(tx => {
    tx.prepare("UPDATE notify_clawbot_bindings SET active=0 WHERE active=1").run();
    tx.prepare("INSERT INTO notify_clawbot_bindings(account_id,owner_id,session_id,binding_version,active,created_at) VALUES('bot','owner-B','sess-rebind',2,1,?)").run(clock.now().toISOString());
    tx.prepare("UPDATE plugin_session SET session_id='sess-rebind' WHERE id=1").run();
  });
  renderGate.resolve();
  await p0;
  renderGate = null;
  assert.equal(rebindAgent.injected.length, 0, "owner B must NEVER receive EITHER notice from owner A's batch");
  assert.equal(rOutbox.listOutboxStatus({ event_id: "ev_rebind_render_1" }).length, 0);
  assert.equal(rOutbox.listOutboxStatus({ event_id: "ev_rebind_render_2" }).length, 0, "second notice in same batch must also be isolated from owner B");

  // Reset binding to v1 ('sess-old') for Races 1-4
  rRules.channels = { desktop: false, soul: true, clawbot: false };
  rDb.runInTransaction(tx => {
    tx.prepare("DELETE FROM notify_clawbot_bindings").run();
    tx.prepare("INSERT INTO notify_clawbot_bindings(account_id,owner_id,session_id,binding_version,active,created_at) VALUES('bot','owner-1','sess-old',1,1,?)").run(clock.now().toISOString());
    tx.prepare("UPDATE plugin_session SET session_id='sess-old' WHERE id=1").run();
  });

  // Race 1 (P1-A): Soul disabled (DB needs_context cleared) AND RE-ENABLED while resolveAgent('sess-old') is pending -> MUST NOT resurrect!
  rDb.runInTransaction(tx => tx.prepare(`INSERT INTO notify_owner_notifications
    (notification_id,event_id,version,urgency,reason,summary_json,fallback_body,created_at,expires_at)
    VALUES('nr1','ev_race_off_on',1,'urgent','urgent_change','{}','竞态关后再开不复活',?,?)`).run(clock.now().toISOString(), expIso));
  gate = Promise.withResolvers();
  const p1 = rDisp.drainPendingNotifications(clock.now().toISOString());
  await new Promise(r => setTimeout(r, 15));
  // Simulate settings save disabling Soul (which clears needs_context=0 in DB) and then re-enabling Soul before gate resolves!
  rRules.channels.soul = false;
  rDb.runInTransaction(tx => tx.prepare("UPDATE plugin_notice_delivery SET needs_context=0 WHERE needs_context=1").run());
  rRules.channels.soul = true;
  gate.resolve();
  await p1;
  assert.equal(oldAgent.injected.length, 0, "already-cancelled needs_context must NOT resurrect after Soul re-enabled");

  // Race 2: Ordinary renew (same binding_version=1, Soul enabled) during resolveAgent('sess-old') -> redirects cleanly to 'sess-new'!
  rDb.runInTransaction(tx => {
    tx.prepare("UPDATE plugin_session SET session_id='sess-old' WHERE id=1").run();
    tx.prepare("UPDATE notify_clawbot_bindings SET session_id='sess-old' WHERE active=1").run();
    tx.prepare(`INSERT INTO notify_owner_notifications
      (notification_id,event_id,version,urgency,reason,summary_json,fallback_body,created_at,expires_at)
      VALUES('nr2','ev_race_renew',1,'urgent','urgent_change','{}','竞态续建测试',?,?)`).run(clock.now().toISOString(), expIso);
  });
  gate = Promise.withResolvers();
  const p2 = rDisp.drainPendingNotifications(clock.now().toISOString());
  await new Promise(r => setTimeout(r, 15));
  rDb.runInTransaction(tx => {
    tx.prepare("UPDATE plugin_session SET session_id='sess-new' WHERE id=1").run();
    tx.prepare("UPDATE notify_clawbot_bindings SET session_id='sess-new' WHERE active=1").run();
    tx.prepare("INSERT OR REPLACE INTO plugin_previous_main VALUES('sess-old',1)").run();
  });
  gate.resolve();
  await p2;
  assert.equal(oldAgent.injected.length, 0);
  assert.equal(newAgent.injected.length, 1);
  assert.equal(rDb.runInTransaction(tx => tx.prepare("SELECT session_id FROM plugin_notice_delivery WHERE event_id='ev_race_renew'").get()).session_id, "sess-new");

  // Race 3: Owner rebind (binding_version 1 -> 2) during resolveAgent('sess-old') -> ZERO injection into either session!
  rDb.runInTransaction(tx => {
    tx.prepare("UPDATE plugin_session SET session_id='sess-old' WHERE id=1").run();
    tx.prepare("UPDATE notify_clawbot_bindings SET session_id='sess-old' WHERE active=1").run();
    tx.prepare(`INSERT INTO notify_owner_notifications
      (notification_id,event_id,version,urgency,reason,summary_json,fallback_body,created_at,expires_at)
      VALUES('nr3','ev_race_rebind',1,'urgent','urgent_change','{}','换绑隔离测试',?,?)`).run(clock.now().toISOString(), expIso);
  });
  gate = Promise.withResolvers();
  const p3 = rDisp.drainPendingNotifications(clock.now().toISOString());
  await new Promise(r => setTimeout(r, 15));
  rDb.runInTransaction(tx => {
    tx.prepare("UPDATE notify_clawbot_bindings SET active=0 WHERE active=1").run();
    tx.prepare("INSERT INTO notify_clawbot_bindings(account_id,owner_id,session_id,binding_version,active,created_at) VALUES('bot','owner-2','sess-rebind',2,1,?)").run(clock.now().toISOString());
    tx.prepare("UPDATE plugin_session SET session_id='sess-rebind' WHERE id=1").run();
  });
  gate.resolve();
  await p3;
  assert.equal(oldAgent.injected.length, 0);
  assert.equal(rebindAgent.injected.length, 0);
  assert.equal(rDb.runInTransaction(tx => tx.prepare("SELECT needs_context FROM plugin_notice_delivery WHERE event_id='ev_race_rebind'").get()).needs_context, 0);

  // Race 4 (P1-A): Two needs_binding=1 notices in one deliverReceipts() pass; during row 1's async windows notify,
  // ClawBot is turned OFF (clearing both needs_binding=0), bound, and turned back ON -> row 2 MUST NOT enqueue!
  rRules.channels = { desktop: true, soul: false, clawbot: true };
  let winGate = Promise.withResolvers();
  let winIdx = 0;
  const rDispMulti = new Dispatcher(rSessions, rSched, rOutbox, async () => {
    if (winIdx++ === 0) await winGate.promise;
  }, clock, 5000, () => rRules);
  t.after(() => rDispMulti.close());
  rDb.runInTransaction(tx => {
    tx.prepare("UPDATE notify_clawbot_bindings SET active=0").run();
    for (const ev of ["ev_nb_1", "ev_nb_2"]) {
      tx.prepare(`INSERT INTO notify_owner_notifications
        (notification_id,event_id,version,urgency,reason,summary_json,fallback_body,dispatch_status,rendered_body,created_at,expires_at)
        VALUES(?,?,1,'urgent','urgent_change','{}','多条待绑定','dispatched','多条待绑定',?,?)`).run("n_" + ev, ev, clock.now().toISOString(), expIso);
      tx.prepare("INSERT INTO plugin_notice_delivery VALUES(?,1,'',0,1,1)").run(ev);
    }
  });
  const p4 = rDispMulti.drainPendingNotifications(clock.now().toISOString());
  await new Promise(r => setTimeout(r, 15));
  // Disable ClawBot (clears both needs_binding), bind owner, then re-enable ClawBot BEFORE row 2 runs!
  rRules.channels.clawbot = false;
  rDb.runInTransaction(tx => {
    tx.prepare("UPDATE plugin_notice_delivery SET needs_binding=0 WHERE needs_binding=1").run();
    tx.prepare("INSERT INTO notify_clawbot_bindings(account_id,owner_id,session_id,binding_version,active,created_at) VALUES('bot','owner-3','sess-rebind',3,1,?)").run(clock.now().toISOString());
  });
  rRules.channels.clawbot = true;
  winGate.resolve();
  await p4;
  assert.equal(rOutbox.listOutboxStatus({ event_id: "ev_nb_2" }).length, 0, "second cancelled needs_binding row must NOT resurrect");
});

test("DF-040 · Proactive v2: no-tool fixed-fact opener polishing, budget/dedup guards, opt-in ClawBot delivery & disable non-resurrection", async t => {
  // 1. Opener sanitizer rejects digits, avoid words, quotes & multi-line; keeps clean warm CJK
  assert.equal(sanitizePolishedOpener("窗外有点凉，先喝口热茶再看今天的安排吧。", ["您", "很高兴为你服务"]), "窗外有点凉，先喝口热茶再看今天的安排吧。");
  assert.equal(sanitizePolishedOpener("今天还有3件待办没做完哦", []), null, "digits must be rejected to protect fixed facts");
  assert.equal(sanitizePolishedOpener("很高兴为你服务，今天加油", ["很高兴为你服务"]), null, "avoid phrases must be rejected");
  assert.equal(sanitizePolishedOpener("原话里说今天很忙", []), null);
  assert.equal(sanitizePolishedOpener("ok", []), null);

  const root = mkdtempSync(join(tmpdir(), "dfy-pro40-"));
  const db = openStateDb(join(root, "state.sqlite3"));
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  migrate(db);
  const clock = makeClock("2026-12-24T00:35:00.000Z"); // 08:35 Beijing
  const outbox = createOutboxService({ state_db: db, clock });
  // Seed life_budget via LivingSoul so budget accounting runs end-to-end
  const living = new LivingSoul({
    db, root, clock, tools: new Map(), backlog: () => 0,
    settings: () => readRuntimeSettings(db).soul,
  });

  // Defaults: polish_enabled=true, clawbot_enabled=false; strict validation
  const def = readRuntimeSettings(db).soul.proactive;
  assert.equal(def.polish_enabled, true);
  assert.equal(def.clawbot_enabled, false);
  assert.throws(() => saveRuntimeSettings(db, { soul: { proactive: { polish_enabled: "yes" } } }, {}, clock));
  assert.throws(() => saveRuntimeSettings(db, { soul: { proactive: { clawbot_enabled: 1 } } }, {}, clock));

  // Bind owner to ClawBot
  db.runInTransaction(tx => {
    tx.prepare("INSERT INTO notify_clawbot_bindings(account_id,owner_id,session_id,binding_version,active,created_at) VALUES('bot1','owner1','s-main',1,1,?)")
      .run(clock.now().toISOString());
  });

  const td1 = todo("td_p40_1", "2026-12-24T06:00:00.000Z", { title: "提交周度进度表", priority: "high", ownership: "mine" });
  const ledger = new InMemoryLedgerReferenceFake({ state_db: db, seed: { matters: [], todos: [td1] } });

  let polishCalls = 0;
  let polishReply = "早安呀，我泡好茶等你一起看今天的重点。";
  const engine = new ProactiveEngine({
    db, ledger, clock, outbox,
    getProactiveSettings: () => readRuntimeSettings(db).soul.proactive,
    getUrgentRules: () => readRuntimeSettings(db).urgent_rules,
    getBudgetLimit: () => readRuntimeSettings(db).soul.life_daily_token_budget,
    getAvoidWords: () => living.anchors.current.expression.avoid,
    getMoodLabel: () => living.life.mood_label,
    polisher: async () => {
      polishCalls++;
      return { text: polishReply, usage: { total_tokens: 95 } };
    },
  });

  // Preview stays 100% zero-side-effect: 0 DB writes, 0 polish calls, 0 Outbox rows
  const beforeSnap = snapshotAllTables(db);
  const prev = engine.preview("morning");
  assert.equal(prev.has_content, true);
  assert.equal(polishCalls, 0);
  assert.deepEqual(snapshotAllTables(db), beforeSnap);

  // Enable proactive (clawbot_enabled remains false by default!)
  saveRuntimeSettings(db, { soul: { proactive: { enabled: true, polish_enabled: true, clawbot_enabled: false } } }, {}, clock);
  const created1 = await engine.tick(clock.ms(), { force: true });
  assert.equal(created1.length, 1);
  assert.equal(polishCalls, 1);
  assert.equal(created1[0].meta.polished, true);
  assert.equal(created1[0].meta.clawbot_enqueued, undefined);
  assert.ok(created1[0].body.startsWith("早安呀，我泡好茶等你一起看今天的重点。\n"));
  assert.match(created1[0].body, /提交周度进度表/);
  assert.equal(living.snapshot().tokens, 95);
  assert.equal(outbox.listOutboxStatus({}).length, 0, "default clawbot_enabled=false must never enqueue Outbox");

  // Second tick in same morning window must NOT call polisher again (pre-dedup guard)
  clock.advance(120_000);
  const dupTick = await engine.tick(clock.ms(), { force: true });
  assert.equal(dupTick.length, 0);
  assert.equal(polishCalls, 1);

  // Evening brief with clawbot_enabled=true + digit-hallucinating polisher -> falls back to template body & enqueues Outbox
  polishReply = "今晚还有99件事别忘了"; // rejected due to digits!
  saveRuntimeSettings(db, { soul: { proactive: { clawbot_enabled: true } } }, {}, clock);
  clock.set("2026-12-24T13:35:00.000Z"); // 21:35 Beijing
  const created2 = await engine.tick(clock.ms(), { force: true });
  assert.equal(created2.length, 1);
  assert.equal(polishCalls, 2);
  assert.equal(created2[0].meta.polished, undefined, "digit opener must be rejected without mutating facts");
  assert.equal(created2[0].meta.clawbot_enqueued, true);
  const outRows = outbox.listOutboxStatus({ event_id: `proactive:${created2[0].dedup_key}` });
  assert.equal(outRows.length, 1);
  assert.equal(outRows[0].status, "pending");
  assert.match(outRows[0].body, /提交周度进度表/);

  // Dismissing the card before ClawBot claims expires the pending Outbox push
  engine.act(created2[0].card_id, "dismiss", { nowMs: clock.ms() });
  assert.equal(outbox.listOutboxStatus({ event_id: `proactive:${created2[0].dedup_key}` })[0].status, "expired");

  // In-flight lease non-resurrection when proactive.clawbot_enabled is disabled then re-enabled
  clock.set("2026-12-25T00:35:00.000Z"); // Next morning 08:35 BJ
  saveRuntimeSettings(db, { soul: { life_daily_token_budget: 0, proactive: { enabled: true, clawbot_enabled: true } } }, {}, clock);
  const callsBeforeZeroBudget = polishCalls;
  const created3 = await engine.tick(clock.ms(), { force: true });
  assert.equal(created3.length, 1);
  assert.equal(polishCalls, callsBeforeZeroBudget, "budget=0 must skip polisher cleanly");
  assert.equal(created3[0].meta.clawbot_enqueued, true);
  const claimed = outbox.claimOutbox({ account_id: "bot1", owner_id: "owner1", limit: 5 });
  assert.equal(claimed.length, 1);
  // Turn OFF proactive.clawbot_enabled while lease is in-flight, then turn it back ON before late waiting_context!
  saveRuntimeSettings(db, { soul: { proactive: { clawbot_enabled: false } } }, {}, clock);
  saveRuntimeSettings(db, { soul: { proactive: { clawbot_enabled: true } } }, {}, clock);
  const late = outbox.reportOutboxResult({
    delivery_id: claimed[0].delivery_id,
    lease_token: claimed[0].lease_token,
    status: "waiting_context",
  });
  assert.equal(late.status, "expired", "late waiting_context after disabling proactive.clawbot_enabled must NEVER resurrect");
  assert.equal(outbox.claimOutbox({ account_id: "bot1", owner_id: "owner1", limit: 5 }).length, 0);
});
