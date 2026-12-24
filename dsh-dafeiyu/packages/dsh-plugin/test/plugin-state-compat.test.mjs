import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { migrations as brainMigrations } from "../../brain/dist/migrations.js";
import { createBrainService } from "@dafeiyu/brain";
import { openStateDb } from "@dafeiyu/contracts";
import { createOutboxService } from "@dafeiyu/gateway";
import { createMemoryService } from "@dafeiyu/memory";
import { createSchedulerService, DEFAULT_TOKEN_LIMITS } from "@dafeiyu/scheduler";
import { ActivityManager } from "../dist/activity-manager.js";
import { migrate } from "../dist/store.js";

const created = "2026-12-16T02:00:00.000Z";
const restart = "2026-12-16T02:05:00.000Z";
const expires = "2026-12-16T02:30:00.000Z";
const clock = { now: () => new Date(restart) };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "dfy-plugin-state-"));
  const path = join(root, "state.sqlite3");
  let db = openStateDb(path);
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    root,
    get db() { return db; },
    reopen() {
      db.close();
      db = openStateDb(path);
      createOutboxService({ state_db: db, clock });
      migrate(db);
      return db;
    },
  };
}

function versions(db, moduleName = "dsh-plugin") {
  return db.runInTransaction(tx => tx.prepare(
    "SELECT version FROM _module_migrations WHERE module_name=? ORDER BY version"
  ).all(moduleName).map(row => row.version));
}

const existing = ["plugin_session", "plugin_previous_main", "plugin_panel_messages", "plugin_owner_queue",
  "plugin_acked_gaps", "notify_owner_notifications", "notify_desktop_items", "plugin_notice_delivery"];
const activity = ["plugin_activity_tasks", "plugin_activity_leases", "plugin_activity_diaries"];

function expectedAfterV8(before) {
  return {
    ...before,
    plugin_panel_messages: before.plugin_panel_messages.map(r => ({ ...r, attachments_json: null })),
    plugin_owner_queue: before.plugin_owner_queue.map(r => ({ ...r, prior_owner_at: null, origin: null, payload_json: null })),
  };
}
function rows(db, tables) {
  return db.runInTransaction(tx => Object.fromEntries(tables.map(table =>
    [table, tx.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map(row => ({ ...row }))])));
}

function seedExisting(db) {
  db.runInTransaction(tx => {
    tx.exec(`
      INSERT INTO plugin_session VALUES (1,'main');
      INSERT INTO plugin_previous_main VALUES ('previous',2);
      INSERT INTO plugin_owner_queue(session_id,source,request_id,binding_version,body,acknowledged) VALUES ('main','panel','same',NULL,'first',0),
        ('main','clawbot','same',3,'second',1);
      INSERT INTO plugin_notice_delivery VALUES ('event',2,'main',0,1,0);
    `);
    tx.prepare("INSERT INTO plugin_panel_messages(session_id,request_id,user_text,reply_text,fast_path,created_at,replied_at) VALUES ('main','panel-1','question','reply',1,?,?)").run(created, created);
    tx.prepare("INSERT INTO plugin_acked_gaps VALUES ('gap-1',?)").run(created);
    tx.prepare(`INSERT INTO notify_owner_notifications
      (notification_id,event_id,version,urgency,reason,summary_json,fallback_body,rendered_body,
       dispatch_status,expires_at,created_at,dispatched_at)
      VALUES ('notice','event',2,'urgent','fixture','{}','fallback','rendered','dispatched',?,?,?)`)
      .run(expires, created, created);
    tx.prepare("INSERT INTO notify_desktop_items VALUES ('item','event',2,'title','rendered','urgent',NULL,?)").run(created);
  });
}

test("empty state initializes plugin v1–v8 alongside the host's shared migrations", t => {
  const { db, root } = fixture(t);
  const opts = { state_db: db, clock };
  const unused = async () => assert.fail("unexpected external call");
  createSchedulerService({ ...opts, default_token_limits: DEFAULT_TOKEN_LIMITS });
  createMemoryService({ ...opts, hindsight_url: "http://127.0.0.1:1", active_bank: "fixture", fetch_impl: unused });
  createBrainService({ ...opts, markdown_root: join(root, "markdown"), llm: { invoke: unused } });
  createOutboxService(opts);
  assert.deepEqual(versions(db), []);
  migrate(db);
  assert.deepEqual(versions(db), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(versions(db, "scheduler"), [1, 2, 3, 4, 5]);
  assert.deepEqual(versions(db, "memory"), [1]);
  assert.deepEqual(versions(db, "brain"), [1, 2, 3]);
  assert.deepEqual(versions(db, "gateway_notify"), [1]);
  const tables = [...existing, ...activity, "plugin_settings", "plugin_owner_activity", "plugin_counters", "plugin_wakeup_usage", "plugin_reminder_sessions",
    "plugin_proactive_cards", "plugin_proactive_sent_keys", "plugin_outbound_drafts", "notify_clawbot_bindings", "notify_clawbot_inbound_cache"];
  for (const [name, data] of Object.entries(rows(db, tables))) assert.deepEqual(data, [], name);
  const indexes = db.runInTransaction(tx => tx.prepare(
    "SELECT name FROM sqlite_schema WHERE type='index' AND name GLOB 'idx_activity_*' ORDER BY name"
  ).all());
  assert.deepEqual(indexes.map(row => row.name), ["idx_activity_diaries_date", "idx_activity_tasks_created", "idx_activity_tasks_session"]);
});

test("v3 upgrade preserves sessions, ordered owner requests, acknowledged gaps and notifications", t => {
  const f = fixture(t);
  createOutboxService({ state_db: f.db, clock });
  // Apply the original migrations up to v3, without creating any v4 objects.
  migrate({ applyModuleMigrations: (name, steps) => f.db.applyModuleMigrations(name, steps.filter(s => s.version <= 3)) });
  assert.deepEqual(versions(f.db), [1, 2, 3]);
  assert.equal(f.db.runInTransaction(tx => tx.prepare(
    "SELECT count(*) AS n FROM sqlite_schema WHERE name GLOB 'plugin_activity_*'"
  ).get().n), 0);
  seedExisting(f.db);
  const before = rows(f.db, existing);
  const db = f.reopen();
  assert.deepEqual(versions(db), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(rows(db, existing), expectedAfterV8(before));
  for (const data of Object.values(rows(db, [...activity, "plugin_settings", "plugin_owner_activity", "plugin_proactive_cards", "plugin_proactive_sent_keys", "plugin_outbound_drafts"]))) assert.deepEqual(data, []);
});

test("v4 upgrade creates plugin_settings without losing existing activity or session rows", t => {
  const f = fixture(t);
  createOutboxService({ state_db: f.db, clock });
  migrate({ applyModuleMigrations: (name, steps) => f.db.applyModuleMigrations(name, steps.filter(s => s.version <= 4)) });
  assert.deepEqual(versions(f.db), [1, 2, 3, 4]);
  seedExisting(f.db);
  const before = rows(f.db, [...existing, ...activity]);
  const db = f.reopen();
  assert.deepEqual(versions(db), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(rows(db, [...existing, ...activity]), expectedAfterV8(before));
  assert.deepEqual(rows(db, ["plugin_settings"]).plugin_settings, []);
});

test("v5 upgrade creates plugin_owner_activity without losing existing settings or session rows, and v6/v7/v8 preserve queue, proactive & drafts across reopen", async t => {
  const f = fixture(t);
  createOutboxService({ state_db: f.db, clock });
  migrate({ applyModuleMigrations: (name, steps) => f.db.applyModuleMigrations(name, steps.filter(s => s.version <= 5)) });
  assert.deepEqual(versions(f.db), [1, 2, 3, 4, 5]);
  seedExisting(f.db);
  f.db.runInTransaction(tx => tx.prepare("INSERT INTO plugin_settings VALUES('soul','{}',?)").run(created));
  const before = rows(f.db, [...existing, ...activity, "plugin_settings"]);
  const db = f.reopen();
  assert.deepEqual(versions(db), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(rows(db, [...existing, ...activity, "plugin_settings"]), expectedAfterV8(before));
  assert.deepEqual(rows(db, ["plugin_owner_activity", "plugin_proactive_cards", "plugin_proactive_sent_keys", "plugin_outbound_drafts"]), {
    plugin_owner_activity: [],
    plugin_proactive_cards: [],
    plugin_proactive_sent_keys: [],
    plugin_outbound_drafts: [],
  });

  // Write non-null prior_owner_at + origin='room' into v6 queue & a v7 proactive card + wakeup rendered_body, reopen DB & verify readback
  const priorAt = Date.parse(created) - 9 * 3600_000;
  db.runInTransaction(tx => {
    tx.prepare("DELETE FROM plugin_owner_queue").run();
    tx.prepare("INSERT INTO plugin_owner_queue(session_id,source,request_id,binding_version,body,acknowledged,prior_owner_at,origin) VALUES(?,?,?,?,?,0,?,?)")
      .run("sess-main", "panel", "req-room-reopen", null, "从卧室发来的消息", priorAt, "room");
    tx.prepare(`INSERT INTO plugin_proactive_cards(card_id,dedup_key,kind,biz_date_bj,title,body,meta_json,status,snooze_until,expires_at,created_at,updated_at)
      VALUES('pc_reopen','morning:2026-12-16','morning','2026-12-16','晨报','内容','{}','active',NULL,?,?,?)`).run(expires, created, created);
    tx.prepare("INSERT INTO plugin_wakeup_usage(event_id,version,usage_id,rendered_body) VALUES('ev_v7',1,'usg_1','固定事实正文')").run();
  });
  const db2 = f.reopen();
  const persisted = db2.runInTransaction(tx => tx.prepare("SELECT prior_owner_at, origin FROM plugin_owner_queue WHERE request_id='req-room-reopen'").get());
  assert.equal(persisted.prior_owner_at, priorAt);
  assert.equal(persisted.origin, "room");
  assert.equal(db2.runInTransaction(tx => tx.prepare("SELECT title FROM plugin_proactive_cards WHERE card_id='pc_reopen'").get()).title, "晨报");
  assert.equal(db2.runInTransaction(tx => tx.prepare("SELECT rendered_body FROM plugin_wakeup_usage WHERE event_id='ev_v7'").get()).rendered_body, "固定事实正文");
});

test("v6->v7 upgrade recovers prior wakeup reservation without re-calling LLM and preserves proactive sent keys across reopen", async t => {
  const f = fixture(t);
  createOutboxService({ state_db: f.db, clock });
  const preScheduler = createSchedulerService({ state_db: f.db, clock, default_token_limits: DEFAULT_TOKEN_LIMITS });
  migrate({ applyModuleMigrations: (name, steps) => f.db.applyModuleMigrations(name, steps.filter(s => s.version <= 6)) });
  assert.deepEqual(versions(f.db), [1, 2, 3, 4, 5, 6]);
  // Create a REAL sched_token_ledger reservation before simulated v6 crash!
  const reserved = preScheduler.reserveTokens({ scope_key: "owner-main", model_id: "mock/soul", slot_role: "soul_wakeup", estimated_tokens: 128 });
  f.db.runInTransaction(tx => {
    tx.prepare("INSERT INTO plugin_session VALUES(1,'main')").run();
    tx.prepare("INSERT INTO plugin_wakeup_usage(event_id,version,usage_id) VALUES('ev_v6_crash',1,?)").run(reserved.usage_id);
    tx.prepare(`INSERT INTO notify_owner_notifications
      (notification_id,event_id,version,urgency,reason,summary_json,fallback_body,dispatch_status,expires_at,created_at)
      VALUES('nt_v6','ev_v6_crash',1,'urgent','urgent_change','{}','v6 崩溃恢复事实','pending',?,?)`).run(expires, created);
  });
  const db = f.reopen();
  assert.deepEqual(versions(db), [1, 2, 3, 4, 5, 6, 7, 8]);
  const { Dispatcher, OwnerSessions, ProactiveEngine, defaultRuntimeSettings } = await import("../dist/index.js");
  let llmCalled = 0;
  const ctx = {
    logger: { warn() {} },
    sessionController: { create: async () => ({ sessionId: "main" }), resolveAgent: async () => ({ agent: { id: "main", status: "idle", session: { id: "main", log: [] }, inject() {}, whenIdle: async () => {} } }) },
    sessions: { flush: async () => true },
    agentDefaultModel: { currentSelection: () => ({ provider: "mock", model: "soul" }) },
    llm: { async prepareCall() { llmCalled++; throw new Error("must not call LLM when v6 usage_id already exists"); } },
  };
  const api = { createUserMessage: m => ({ ...m, id: "u1" }), createAssistantMessage: m => ({ ...m, id: "a1" }), BlockAssembler: class {} };
  const sessions = new OwnerSessions(ctx, api, db, f.root, {});
  const scheduler = createSchedulerService({ state_db: db, clock, default_token_limits: DEFAULT_TOKEN_LIMITS });
  const outbox = createOutboxService({ state_db: db, clock });
  const windows = [];
  const dispatcher = new Dispatcher(sessions, scheduler, outbox, async item => windows.push(item), clock, 5000);
  try {
    const rep = await dispatcher.drainPendingNotifications(restart);
    assert.deepEqual(rep, { dispatched_count: 1, fallback_count: 1, pending_count: 0 });
    assert.equal(llmCalled, 0);
    assert.match(windows[0].body, /v6 崩溃恢复事实/);
    const usageRow = db.runInTransaction(tx => tx.prepare("SELECT rendered_body, render_mode FROM plugin_wakeup_usage WHERE event_id='ev_v6_crash'").get());
    assert.match(usageRow.rendered_body, /v6 崩溃恢复事实/);
    assert.equal(usageRow.render_mode, "fallback");
    // Verify real sched_token_ledger row was NOT duplicated or overwritten with fake actual usage
    const ledgerRows = db.runInTransaction(tx => tx.prepare("SELECT usage_id, status, estimated_tokens, total_tokens FROM sched_token_ledger WHERE slot_role='soul_wakeup'").all());
    assert.equal(ledgerRows.length, 1);
    assert.equal(ledgerRows[0].usage_id, reserved.usage_id);
    assert.equal(ledgerRows[0].status, "reserved");
    assert.equal(ledgerRows[0].total_tokens, null);
  } finally {
    await dispatcher.close();
  }

  // Proactive sent keys INDEPENDENTLY block duplicate morning brief across reopen even if card row is deleted!
  const settings = defaultRuntimeSettings();
  settings.soul.proactive.enabled = true;
  settings.soul.proactive.followup_enabled = false;
  const ledger = { listTodos: () => [{ todo_id: "td_1", ownership: "mine", status: "open", priority: "high", title: "重开去重任务", due_at: "2026-12-16T06:00:00.000Z" }], listConflicts: () => [] };
  const morningMs = Date.parse("2026-12-16T00:35:00.000Z"); // 08:35 BJ
  const eng1 = new ProactiveEngine({ db, ledger, clock, getProactiveSettings: () => settings.soul.proactive, getUrgentRules: () => settings.urgent_rules });
  assert.equal((await eng1.tick(morningMs, { force: true })).length, 1);
  // Remove card row so same-day card count is 0 — ONLY plugin_proactive_sent_keys can prevent duplicate!
  db.runInTransaction(tx => tx.prepare("DELETE FROM plugin_proactive_cards").run());
  const dbReopened = f.reopen();
  const eng2 = new ProactiveEngine({ db: dbReopened, ledger, clock, getProactiveSettings: () => settings.soul.proactive, getUrgentRules: () => settings.urgent_rules });
  assert.equal((await eng2.tick(morningMs + 120_000, { force: true })).length, 0);
});

test("v4 reopen preserves rows, then host recovery fails only interrupted tasks and frees the lease", async t => {
  const f = fixture(t);
  createOutboxService({ state_db: f.db, clock });
  migrate(f.db);
  seedExisting(f.db);
  f.db.runInTransaction(tx => {
    tx.prepare(`INSERT INTO plugin_activity_tasks
      (task_id,activity_type,resource_key,session_id,goal,status,max_steps,steps_used,created_at,started_at,finished_at,result_summary)
      VALUES ('done','phone','device:phone','worker-1','first','completed',5,2,?,?,?,'saved'),
             ('busy','phone','device:phone','worker-2','second','running',5,1,?,?,NULL,NULL),
             ('next','phone',NULL,NULL,'third','queued',5,0,?,NULL,NULL,NULL)`)
      .run(created, created, created, created, created, created);
    tx.prepare("INSERT INTO plugin_activity_leases VALUES ('device:phone','busy','worker-2',?,?)").run(created, expires);
    tx.prepare(`INSERT INTO plugin_activity_diaries
      VALUES ('diary','2026-12-16','phone','done','title','saved','["one","two"]',1,NULL,?)`).run(created);
  });
  const tables = [...existing, ...activity, "_module_migrations"];
  const before = rows(f.db, tables);
  const db = f.reopen();
  assert.deepEqual(rows(db, tables), before);

  // The constructor runs the same startup recovery as the plugin entry point.
  const expected = {
    ...before,
    plugin_activity_leases: [],
    plugin_activity_tasks: before.plugin_activity_tasks.map(task => task.task_id === "done" ? task : {
      ...task, status: "failed", finished_at: restart, error_message: "宿主重启，活动任务已终止",
    }),
  };
  const manager = new ActivityManager({}, {}, db, {}, {}, clock, () => {}, f.root);
  try {
    assert.deepEqual(manager.listLeases(), []);
    assert.equal(manager.getTask("done").status, "completed");
    assert.deepEqual(manager.listDiaries("2026-12-16")[0].highlights, ["one", "two"]);
    assert.deepEqual(rows(db, tables), expected);
  } finally {
    await manager.close();
  }
  assert.deepEqual(rows(f.reopen(), tables), expected);
});

test("brain v2 history and open tasks survive v3 migration, claim and reopen", t => {
  const f = fixture(t);
  f.db.applyModuleMigrations("brain", brainMigrations.filter(s => s.version <= 2));
  const ref = JSON.stringify({ namespace: "test", record_id:"r", revision:1 });
  f.db.runInTransaction(tx => {
    tx.prepare("INSERT INTO brain_shared_matters VALUES('m','g','旧事项','[]','activity','active','旧时间',1,?)").run(created);
    for (const table of ["brain_matter_fields", "brain_matter_field_history"])
      tx.prepare(`INSERT INTO ${table}(matter_id,field_name,source_namespace,source_record_id,value_json,confidence_level,source_ref,evidence_status) VALUES('m','status','test','r','"cancelled"','tentative',?,'active')`).run(ref);
    tx.prepare(`INSERT INTO brain_shared_todos VALUES('t','m','team',NULL,'清单',NULL,'normal','open','test','r',?,'active',0)`).run(ref);
  });
  const open = () => createBrainService({ state_db:f.db, clock, markdown_root:f.root, llm:{} }).ledger;
  const ledger = open();
  assert.equal(ledger.getMatterDetail("m").status, "cancelled");
  assert.deepEqual(ledger.listMatters({ status:"active" }), []);
  const [view] = ledger.listMatters({ status:"cancelled" });
  assert.match(view.summary, /^已取消/);
  assert.equal(view.schedule_status, "cancelled");
  assert.equal(f.db.runInTransaction(tx => tx.prepare("SELECT status FROM brain_shared_matters").get().status), "active");
  assert.equal(ledger.getMatterDetail("m").field_history[0].source_ref.record_id, "r");
  assert.equal(ledger.updateTodo("t","claim").ownership, "mine");
  assert.equal(ledger.updateTodo("t","complete").status, "done");
  f.reopen();
  assert.equal(open().listTodos({ ownership:"mine" })[0].status, "done");
  assert.equal(open().updateTodo("t","reopen").status, "open");
  assert.deepEqual(versions(f.db, "brain"), [1,2,3]);
});
