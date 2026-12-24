import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openStateDb } from "@dafeiyu/contracts";
import { FakeClock, fixture_six_groups_tea_party as tea } from "@dafeiyu/contracts/testing";
import { createArchiveService } from "@dafeiyu/archive";
import { createBrainService } from "@dafeiyu/brain";
import { createSchedulerService } from "@dafeiyu/scheduler";
import { defaultRuntimeSettings, migrate, OwnerSessions, readRuntimeSettings, registerActivityTools, registerPanel,
  registerTools, Reminders, saveRuntimeSettings, SessionBridge, soulTimeline, soulTimelineDetails } from "../dist/index.js";
import { evidenceRule, toolGuidance } from "../dist/persona.js";
import { withDesktopProfile } from "../../../tests/support/desktop-profile.mjs";
import { matter, testOutbox, until } from "./support.mjs";

test("DF-026 · isolated native tool schemas, cancellation, compaction and next turn", () => {
  withDesktopProfile("df026", ({ launch }) => {
    const child = launch(join(import.meta.dirname, "soul-native.mjs"), "exercise", 30000);
    assert.equal(child.status, 0, child.stdout + child.stderr);
  });
});

const now = "2026-12-13T03:00:00.000Z";
const scope_key = tea.policies[0].scope_key;
const invalid = { code: "INVALID_ARGUMENT" };
const forbidden = { code: "FORBIDDEN_BINDING", retryable: false };
const text = text => ({ type: "text", text });
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "dfy-soul-"));
  const clock = new FakeClock(now);
  const db = openStateDb(join(root, "state.sqlite3"));
  const archive = createArchiveService({ archive_db_path: join(root, "a.db"), search_index_db_path: join(root, "s.db"),
    attachments_root: root, fts5_enabled: true, clock });
  const scheduler = createSchedulerService({ state_db: db, clock });
  tea.groups.forEach(g => scheduler.upsertGroup(g));
  tea.policies.forEach(p => scheduler.upsertPolicy(p));
  const { ledger, processor } = createBrainService({ state_db: db, clock, markdown_root: root, llm: {} });
  const outbox = testOutbox(db);
  migrate(db);
  const agents = new Map(), tools = new Map(), routes = new Map(), schedules = new Map();
  const counts = { compact: 0, flush: 0, tick: 0, sync: 0, inspect: 0, blacklist: 0, dispatch: 0 };
  const ctx = {
    tools: { register: tool => tools.set(tool.name, tool) },
    connection: { fetch: { register: route => routes.set(route.path, route) } },
    sessions: { flush: async () => { counts.flush++; return true; } },
    schedule: {
      list: async () => [...schedules.values()],
      create: async (_, r) => { const record = { ...r, id: randomUUID() }; schedules.set(record.id, record); return record; },
      delete: async ({ id }) => schedules.delete(id),
    },
    get: name => name === "compaction" ? { async compactNow(agent, signal) {
      assert.equal(signal.aborted, false); assert.equal(agent.status, "idle"); counts.compact++;
      return { shadowedSeqs: [3, 4], shadowedTokenCount: 200 };
    } } : undefined,
    agentDefaultModel: { currentSelection: () => ({ provider: "fixture", model: "demo" }) },
    sessionController: {
      create() {
        const id = randomUUID(), log = [];
        const agent = { id, session: { id, log }, status: "idle", turn: 0,
          inject(m) { log.push({ type: "agent/inbox/spliced", data: { inserted: [m] } }); },
          followup(m) {
            this.status = "running";
            this.idle = Promise.withResolvers();
            this.inject(m);
            log.push({ type: "turn/start", data: { turn: ++this.turn } }, { type: "user/message", data: m });
          },
          whenIdle() { return this.idle.promise; },
          finish(kind, body) {
            if (body) log.push({ type: "assistant/message", data: { turn: this.turn, message: { content: [text(body)] } } });
            log.push({ type: "turn/end", data: { turn: this.turn, reason: { kind } } });
            this.status = "idle";
            this.idle.resolve();
          },
          cancel(cause) { assert.deepEqual(cause, { kind: "user" }); this.finish("aborted"); },
        };
        agents.set(id, agent);
        return { sessionId: id };
      },
      async resolveAgent(id) { return { agent: agents.get(id) }; },
    },
  };
  const api = { defineTool: def => def, createUserMessage: m => ({ ...m, id: randomUUID() }) };
  const services = { db, archive, clock, ledger, memory: {} };
  const getSoulSettings = () => readRuntimeSettings(db).soul;
  const save = soul => saveRuntimeSettings(db, { soul }, {}, clock).soul;
  const sessions = new OwnerSessions(ctx, api, db, root);
  const bridge = new SessionBridge(sessions, ledger, outbox, clock, undefined, { getSoulSettings, scheduler, archive });
  const reminders = new Reminders(sessions, ledger, clock);
  const activities = { listTasks: () => [{ status: "running" }, { status: "completed" }], dispatch() { counts.dispatch++; } };
  const supervisor = { async inspect() { counts.inspect++; return { services: Array.from({ length: 6 }, (_, id) => ({ id, running: true })) }; } };
  registerTools(ctx, api, services, () => "main", { scheduler, outbox, supervisor, activities, getSoulSettings,
    syncReminders: async () => { counts.sync++; await reminders.sync(); },
    runTickNow: () => { counts.tick++; }, syncWechatBlacklist: async () => { counts.blacklist++; },
    phoneClient: { notificationStatus: async () => ({ running: true }) },
  });
  registerActivityTools(ctx, api, services, activities, () => "main", getSoulSettings);
  registerPanel(ctx, services, scheduler, outbox, bridge);
  const tool = (name, args = {}, id = "main") => tools.get("dafeiyu_" + name).execute(args, { agent: { id } });
  const request = async (suffix, method = "GET", input) => {
    const path = "/api/dafeiyu/" + suffix;
    return routes.get(path.split("?")[0]).fetch(new Request("http://fixture" + path, { method, body: JSON.stringify(input) }));
  };
  const ingest = message => {
    const ref = archive.ingestMessage(message).source_ref;
    const { items } = archive.pullChanges({ after_seq: scheduler.getArchiveCursorSeq(), limit: 100 });
    db.runInTransaction(tx => scheduler.syncWatermarksInTx(tx, items));
    return ref;
  };
  t.after(async () => {
    await bridge.close(); await reminders.close();
    archive.close(); db.close(); rmSync(root, { recursive: true, force: true });
  });
  return { db, archive, clock, ledger, processor, scheduler, outbox, getSoulSettings, save, bridge, ctx, sessions, agents,
    schedules, counts, tool, request, ingest };
}

test("DF-026 · Soul settings default, merge, validation and SQLite reopen", t => {
  const root = mkdtempSync(join(tmpdir(), "dfy-soul-settings-"));
  const path = join(root, "state.sqlite3");
  let db = openStateDb(path);
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  migrate(db);
  const defaults = defaultRuntimeSettings().soul;
  assert.deepEqual(readRuntimeSettings(db).soul, defaults);
  assert.equal(defaults.busy_ack_seconds, 5);
  assert.equal(defaults.quick_prompts.length, 6);
  assert.ok(Object.values(defaults.tool_permissions).every(Boolean));
  const save = soul => saveRuntimeSettings(db, { soul }, {}, new FakeClock(now)).soul;
  save({ busy_ack_seconds: 2, fast_reply_enabled: false, show_tool_traces: false, auto_inject_ledger_on_renew: false,
    quick_prompts: ["  今天  "], tool_permissions: { confirm_decisions: false } });
  const saved = save({ busy_ack_seconds: 30, tool_permissions: { manage_todos: false } });
  db.close();
  db = openStateDb(path);
  const actual = readRuntimeSettings(db).soul;
  assert.deepEqual(actual, saved);
  assert.deepEqual(actual.quick_prompts, ["今天"]);
  assert.equal(actual.tool_permissions.confirm_decisions, false);
  assert.equal(actual.tool_permissions.manage_todos, false);
  assert.equal(actual.tool_permissions.ack_gaps, true);
  assert.equal(actual.fast_reply_enabled, false);
  for (const bad of [null, { busy_ack_seconds: 1 }, { busy_ack_seconds: 31 }, { busy_ack_seconds: 3.5 },
    { tool_permissions: { manage_todos: 1 } }, { fast_reply_enabled: "yes" }, { quick_prompts: [0] },
    { quick_prompts: [" "] }, { quick_prompts: ["a".repeat(81)] }, { quick_prompts: Array(13).fill("x") }])
    assert.throws(() => save(bad), invalid);
  assert.deepEqual(readRuntimeSettings(db).soul, saved);
});

test("DF-026 · archive-only and monitored search, browse older pages, time/source and backlog hints", async t => {
  const { tool, ingest, db, processor, archive } = fixture(t);
  for (let i = 0; i < 5; i++) ingest({ ...tea.messages[0], message_id: "msg-" + i, sender_name: i === 2 ? "Alice" : "会长",
    text: "筹备安排" + i + (i === 4 ? "字".repeat(520) : ""), occurred_at: new Date(Date.parse(now) - (5 - i) * 60000).toISOString() });
  await tool("conversations", { action: "set_monitor", chat_name: "执行群", enabled: false });
  const source_ref = ingest(tea.messages[1]);
  ingest(tea.messages[2]);
  const browse = tool("search_archive", { chat_name: "筹备", limit: 2 });
  assert.deepEqual(browse.items.map(i => i.text.slice(0, 5)), ["筹备安排3", "筹备安排4"]);
  assert.equal(browse.items[1].truncated, true);
  assert.equal(browse.items[1].text.length, 500);
  assert.equal(browse.items[1].occurred_at_bj, "2026-12-13 10:59:00");
  assert.equal(browse.items[1].source_ref.scope_key, scope_key);
  assert.match(browse.policy_note, /不得自动写入记忆/);
  const older = tool("search_archive", { scope_key, limit: 2, cursor: browse.next_cursor });
  assert.deepEqual(older.items.map(i => i.text), ["筹备安排1", "筹备安排2"]);
  const page = tool("search_archive", { q: "筹备安排", limit: 1 });
  assert.equal(page.items[0].truncated, true);
  assert.equal(tool("search_archive", { q: "筹备安排", limit: 1, cursor: page.next_cursor }).items[0].text, "筹备安排3");
  assert.equal(tool("search_archive", { q: "下午茶", platform: "wechat" }).items.length, 1);
  assert.equal(tool("search_archive", { chat_name: "G2" }).items[0].source_ref.record_id, source_ref.record_id);
  assert.equal(tool("search_archive", { sender: "aLIcE", hours: 1 }).items[0].text, "筹备安排2");
  assert.equal(tool("search_archive", { since_iso: "2026-12-13T10:56:00+08:00", until_iso: "2026-12-13T02:58:00Z", sender: "FIXTURE-CHAIR" }).total_matched, 2);
  for (const args of [{}, { hours: 0 }, { hours: 721 }, { q: "x", since_iso: "invalid" }]) assert.throws(() => tool("search_archive", args), invalid);
  assert.equal(db.runInTransaction(tx => tx.prepare("SELECT value FROM plugin_counters WHERE name='search_archive'").get().value), 8);
  const m = { ...matter("mt_history", "gp_tea"), updated_at: "2026-11-30T02:00:00.000Z" };
  db.runInTransaction(tx => processor.commitChangesInTx(tx, { matters: [m], todos: [], notifications: [], pending_memories: [], local_views: [],
    conflicts: [{ conflict_id: "cf_time", status: "open", matter_id: m.matter_id, field_name: "start_time", description: "时间冲突", source_refs: [source_ref] }] }));
  const overview = tool("overview");
  assert.equal(overview.matters.length, 0);
  assert.equal(overview.summary_hints.unprocessed_chats[0].backlog_count, 5);
  assert.equal(overview.summary_hints.open_conflicts_count, 1);
  assert.equal(overview.summary_hints.running_activities_count, 1);
  assert.match(overview.summary_hints.archive_hint, /未整理/);
  const historical = tool("list_matters", { group_id: "gp_tea", q: "茶会", status: "active" });
  assert.equal(historical.conflicts.length, 1);
  assert.equal(historical.matters[0].matter_id, m.matter_id);
  assert.deepEqual(historical.unprocessed_chats, overview.summary_hints.unprocessed_chats);
  assert.deepEqual(tool("list_matters", { include_conflicts: false }).conflicts, []);
  await tool("conversations", { action: "trash", chat_name: "执行群" });
  assert.equal(tool("search_archive", { scope_key: source_ref.scope_key }).total_matched, 0);
  assert.ok(archive.getRecord(source_ref.namespace, source_ref.record_id));
});

test("DF-026 · sender lookup uses confirmed account-specific roster aliases before pagination", t => {
  const { ledger, tool, ingest } = fixture(t);
  ledger.importRoster("json", JSON.stringify(tea.roster));
  ingest({ ...tea.messages[5], sender_name: null });
  ingest({ ...tea.messages[2], sender_id: tea.messages[5].sender_id, sender_name: null });
  const page = tool("search_archive", { sender: "本人", hours: 48 });
  assert.equal(page.total_matched, 1);
  assert.equal(page.items[0].platform, "qq");
  assert.equal(page.items[0].sender_name, "本人");
});

test("DF-026 · todo source preview, self-created labels, reminder schedule and all update actions", async t => {
  const { tool, ledger, schedules, counts, request, ingest } = fixture(t);
  const source_ref = ingest(tea.messages[0]);
  ledger.createTodo({ title: "备茶", ownership: "organization", source_ref });
  const [item] = await tool("manage_todo", { action: "list", chat_name: "筹备群", q: "活动室" });
  assert.equal(item.source_context.sender_name, "会长");
  assert.equal(item.source_context.platform, "qq");
  assert.match(item.source_context.excerpt, /活动室/);
  const mine = await tool("manage_todo", { action: "create", title: "准备清单", due_at: "2026-12-13 14:00", note: "仅展示" });
  assert.equal(mine.note, "仅展示");
  assert.equal([...schedules.values()][0].at, "2026-12-13T05:00:00.000Z");
  const list = await (await request("todos")).json();
  const context = list.find(t => t.todo_id === mine.todo_id).source_context;
  assert.equal(context.conversation_name, "大肥鱼对话（主人自建）");
  assert.equal(context.platform, "soul");
  assert.equal(context.sender_name, "主人");
  for (const [action, status, n] of [["complete", "done", 0], ["reopen", "open", 1], ["dismiss", "dismissed", 0]]) {
    assert.equal((await tool("manage_todo", { action, todo_id: mine.todo_id })).status, status);
    assert.equal(schedules.size, n);
  }
  assert.equal((await tool("manage_todo", { action: "claim", todo_id: item.todo_id })).ownership, "mine");
  assert.equal(counts.sync, 5);
});

test("DF-026 · conversation ambiguity, monitoring, scheduling, pause and trash/restore", async t => {
  const { tool, counts, ingest, scheduler, db } = fixture(t);
  const change = (action, args = {}) => tool("conversations", { scope_key, action, ...args });
  const ambiguous = await tool("conversations", { action: "trash", chat_name: "茶艺", platform: "qq" });
  assert.equal(ambiguous.status, "ambiguous");
  assert.equal(ambiguous.candidates.length, 3);
  assert.equal(counts.blacklist, 0);
  assert.equal((await change("ack_discovery")).discovery_acknowledged, 1);
  assert.equal((await change("set_monitor", { enabled: false })).tier, "archive_only");
  await assert.rejects(change("run_now"), invalid);
  assert.equal((await change("set_monitor", { enabled: true, tier: "custom", delay_s: 3600 })).delay_s, 3600);
  assert.deepEqual(await change("run_now"), { ok: true, triggered: false, reason: "该会话当前没有未处理的积压消息", policy: scheduler.getPolicy(scope_key) });
  ingest(tea.messages[0]);
  assert.equal((await change("list", { filter: "backlog" })).items.length, 1);
  const run = await change("run_now");
  assert.equal(run.triggered, true);
  assert.equal(run.policy.scheduled_fire_at, now);
  assert.equal(counts.tick, 1);
  assert.equal(scheduler.claimDueConversations(now, 1)[0].scope_key, scope_key);
  assert.equal((await change("run_now")).triggered, false);
  db.runInTransaction(tx => tx.prepare("UPDATE sched_conversation_policies SET status='budget_paused' WHERE scope_key=?").run(scope_key));
  assert.match((await change("run_now")).reason, /扩容预算/);
  assert.equal(counts.tick, 1);
  const boosted = await change("backlog_action", { backlog_action_type: "boost_budget", extra_tokens: 3000 });
  assert.equal(boosted.daily_token_limit, 13000);
  assert.equal((await change("backlog_action", { backlog_action_type: "fast_forward" })).backlog_count, 0);
  assert.equal((await change("trash")).trashed, true);
  assert.equal((await change("list", { filter: "trashed" })).total, 1);
  assert.equal((await change("restore")).tier, "archive_only");
  assert.equal(counts.blacklist, 2);
});

test("DF-026 · read-only health and masked notification parity, receipt-weighted cache, durable acknowledgements", async t => {
  const { tool, request, archive, scheduler, counts, outbox } = fixture(t);
  for (let i = 0; i < 21; i++) archive.recordCaptureGap({ platform: "wechat", account_id: "mock", reason: "gap-" + i,
    gap_start_at: "2026-12-13T02:00:00.000Z", gap_end_at: now });
  scheduler.recordSoulChat("main", 1, now, "mock", { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105,
    cache_hit_tokens: 80, cache_miss_tokens: 20 });
  outbox.listOutboxStatus = () => [{ status: "unknown", body: "不显示内容" }, { status: "platform_accepted" }];
  const health = await tool("system_health");
  assert.equal(health.services.services.length, 6);
  assert.equal(health.unread_gaps_count, 21);
  assert.equal(health.gaps.length, 20);
  assert.equal(health.today_tokens.total_tokens, 105);
  assert.equal(health.today_tokens.cache_hit_rate, .8);
  assert.equal(health.outbox_issues.length, 1);
  assert.ok(!("body" in health.outbox_issues[0]));
  assert.equal(tool("overview").summary_hints.unread_gaps_count, 21);
  await tool("system_health", { include_services: false });
  assert.equal(counts.inspect, 1);
  assert.deepEqual(await tool("system_health", { action: "ack_gaps", gap_ids: [health.gaps[0].gap_id] }), { acked_count: 1, remaining: 20 });
  assert.deepEqual(await tool("system_health", { action: "ack_gaps", ack_all_gaps: true }), { acked_count: 20, remaining: 0 });
  assert.equal(archive.listCaptureGaps({}).length, 21);
  archive.ingestPhoneNotification({ receiver_account_ref: "private-receiver", device_ref: "device", title: "private-title",
    text: "private-text", parsed_body: "private-text", parsed_sender: null, notification_key: "private-key", observed_at: now,
    notification_when_ms: null, notification_updated_ms: 123, source: "adb-notification", unread_count: 1, truncated: true });
  const { monitor, ...phone } = await tool("phone_notifications", { status: "truncated_pending" });
  const panel = await (await request("phone/notifications?status=truncated_pending")).json();
  assert.deepEqual(phone, panel);
  assert.equal(phone.items[0].receiver_account_ref, createHash("sha256").update("private-receiver").digest("hex").slice(0, 16));
  assert.doesNotMatch(JSON.stringify(phone), /private-/);
  assert.equal(monitor.running, true);
});

test("DF-026 · live permission switches leave reads available and separate coordinator from workers", async t => {
  const { tool, save, counts } = fixture(t);
  for (const name of ["search_archive", "list_matters", "manage_todo", "conversations", "system_health", "phone_notifications"])
    assert.throws(() => tool(name, {}, "worker"), forbidden);
  save({ tool_permissions: { manage_todos: false, manage_conversations: false, ack_gaps: false, confirm_decisions: false, dispatch_activities: false } });
  assert.deepEqual(await tool("manage_todo", { action: "list" }), []);
  assert.equal((await tool("conversations", { action: "list" })).total, 6);
  await tool("system_health");
  await assert.rejects(tool("manage_todo", { action: "create", title: "不能创建" }), forbidden);
  await assert.rejects(tool("conversations", { action: "run_now", scope_key }), forbidden);
  await assert.rejects(tool("system_health", { action: "ack_gaps", ack_all_gaps: true }), forbidden);
  assert.throws(() => tool("confirm_decision"), forbidden);
  for (const action of ["confirm", "reject", "upsert", "delete", "remember", "propose", "pin", "retract", "diary"])
    assert.throws(() => tool("memory", { action }), forbidden);
  assert.throws(() => tool("activity_dispatch", { activity_type: "phone", goal: "测试" }), forbidden);
  assert.equal(counts.dispatch, 0);
  assert.equal(counts.sync, 0);
  save({ tool_permissions: { dispatch_activities: true } });
  tool("activity_dispatch", { activity_type: "phone", goal: "测试" });
  assert.equal(counts.dispatch, 1);
});

test("DF-026 · tool continuations link by id, hide reasoning, preserve origin and sum per-turn usage", () => {
  const source = { kind: "dafeiyu-panel", requestId: "q" };
  const log = [
    { type: "turn/start", data: { turn: 1 } },
    { type: "user/message", data: { source, content: [text("查询")] } },
    { type: "user/message", data: { source: { kind: "model-selection" }, content: [text("不要显示")] } },
    { type: "assistant/message", data: { message: { content: [
      { type: "tool-call", id: "a", name: "dafeiyu_search_archive", arguments: '{"q":"不要显示"}' },
      { type: "reasoning", text: "不要显示" },
      { type: "tool_use", id: "b", name: "dafeiyu_manage_todo", input: { action: "list", title: "不要显示" } },
    ] }, usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } } },
    { type: "tool/result", data: { message: { toolCallId: "b", isError: true, content: [text("不要显示")] } } },
  ];
  const session = { id: "main", log };
  assert.deepEqual(soulTimelineDetails(session, []).active_tools.map(x => x.id), ["a"]);
  log.push({ type: "tool/result", data: { message: { source: { kind: "tool", callId: "a" }, content: [text("不要显示")] } } },
    { type: "assistant/message", data: { message: { content: [text("已查询")], source: { provider: "local", model: "demo" } },
      usage: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23 } } },
    { type: "turn/end", data: { turn: 1 } });
  const result = soulTimelineDetails(session, []);
  assert.deepEqual(result.active_tools, []);
  assert.deepEqual(result.messages, soulTimeline(session, []));
  assert.equal(result.messages.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /不要显示/);
  const answer = result.messages[1];
  assert.equal(answer.model_id, "local/demo");
  assert.equal(answer.source, "panel");
  assert.deepEqual(answer.usage, { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 });
  assert.deepEqual(answer.tools.map(x => x.status), ["completed", "failed"]);
  assert.ok(answer.tools.every(x => x.summary.length <= 120 && /[一-龥]/.test(x.label)));
});

test("DF-026 · cancel current, withdraw one before admission, clear queue and settle pending requests", async t => {
  const { bridge, agents, request, scheduler } = fixture(t);
  const { session_id } = await bridge.openMainSession(false);
  const agent = agents.get(session_id);
  scheduler.recordSoulChat(session_id, 1, now, "fixture/demo", { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112 });
  const send = id => bridge.sendPanelMessage({ request_id: id, text: "测试" + id });
  const active = send("active");
  await until(() => agent.status === "running");
  const one = send("one"), two = send("two");
  await until(async () => (await bridge.getSoulChatSnapshot()).queued_count === 2);
  const snap = await bridge.getSoulChatSnapshot();
  assert.deepEqual(snap.queued_items.map(r => r.request_id), ["one", "two"]);
  assert.equal(snap.can_cancel, true);
  assert.equal(snap.can_compact, false);
  assert.equal(snap.today_tokens, 112);
  assert.equal(snap.current_model.model, "demo");
  assert.equal((await request("soul-chat/compact", "POST")).status, 409);
  const withdraw = await request("soul-chat/cancel", "POST", { request_id: "one" });
  assert.equal((await withdraw.json()).cleared_count, 1);
  assert.match((await one).reply, /撤回/);
  assert.equal(agent.status, "running");
  assert.equal((await bridge.cancelChat({ request_id: "active" })).cancelled, false);
  assert.equal((await bridge.cancelChat({ clear_queue: true })).cleared_count, 1);
  assert.match((await two).reply, /撤回/);
  assert.equal((await active).reply, "已停止本次生成。");
  assert.equal((await send("one")).reply, "已撤回排队消息。");
  assert.equal(agent.turn, 1);
  assert.equal((await bridge.getSoulChatSnapshot()).queued_count, 0);
  const next = send("next");
  await until(() => agent.turn === 2);
  agent.finish("cancelled", "停止前的部分答复");
  assert.equal((await next).reply, "停止前的部分答复");
  assert.equal((await request("soul-chat/cancel", "POST")).status, 200);
});

test("DF-026 · compact flush and downgrade, live fast paths, injection settings and upgrade existing persona", async t => {
  const { bridge, sessions, agents, save, counts, ctx, request } = fixture(t);
  const { session_id } = await bridge.openMainSession(false);
  const agent = agents.get(session_id);
  const seed = agent.session.log[0].data.inserted[0].content[0];
  assert.ok(seed.text.includes(evidenceRule) && seed.text.includes(toolGuidance));
  seed.text = evidenceRule;
  for (const q of ["我的待办", "今日概览", "未决冲突", "有哪些未决冲突？", "系统健康体检", "收件与服务状态", "后台服务状态"])
    assert.equal((await bridge.sendPanelMessage({ text: q })).fast_path, true);
  assert.equal(agent.turn, 0);
  save({ fast_reply_enabled: false, busy_ack_seconds: 7, auto_inject_ledger_on_renew: false });
  assert.equal(bridge.busyMs, 7000);
  const pending = bridge.sendPanelMessage({ text: "我的待办" });
  await until(() => agent.turn === 1);
  assert.ok(agent.session.log.some(e => e.data.inserted?.some(m => m.content[0].text === toolGuidance)));
  agent.session.log.push({ type: "assistant/message", data: { turn: 1, message: { content: [
    { type: "tool-call", id: "tool", name: "dafeiyu_overview" }] } } });
  assert.equal((await bridge.getSoulChatSnapshot()).active_tools.length, 1);
  save({ show_tool_traces: false });
  assert.deepEqual((await bridge.getSoulChatSnapshot()).active_tools, []);
  agent.finish("completed", "生成答复");
  assert.equal((await pending).fast_path, false);
  assert.ok((await bridge.getSoulChatSnapshot()).messages.every(m => !m.tools));
  const before = counts.flush;
  const response = await request("soul-chat/compact", "POST");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).compacted_count, 2);
  assert.equal(counts.flush, before + 1);
  assert.equal(counts.compact, 1);
  ctx.get = undefined;
  await assert.rejects(bridge.compactMainSession(), /不支持手动压缩/);
  assert.equal((await bridge.getSoulChatSnapshot()).can_compact, false);
  await bridge.openMainSession(true);
  assert.notEqual(sessions.id(), session_id);
  assert.deepEqual((await bridge.getSoulChatSnapshot()).messages, []);
});

test("DF-026 · cross-channel same-id withdrawal is never guessed, cleared ClawBot work is not redelivered", async t => {
  const { bridge, agents, outbox } = fixture(t);
  const { session_id } = await bridge.bindOwnerChannel({ account_id: "fake", owner_id: "owner" });
  const agent = agents.get(session_id);
  const working = bridge.sendPanelMessage({ text: "第一条" });
  await until(() => agent.status === "running");
  const panel = bridge.sendPanelMessage({ text: "桌面", request_id: "same" });
  const req = { account_id: "fake", sender_id: "owner", message_id: "m", request_id: "same", text: "微信" };
  const wx = bridge.sendOwnerMessage(req);
  await until(async () => (await bridge.getSoulChatSnapshot()).queued_count === 2);
  await assert.rejects(bridge.cancelChat({ request_id: "same" }), { code: "AMBIGUOUS_TARGET" });
  assert.equal((await bridge.cancelChat({ clear_queue: true })).cleared_count, 2);
  await Promise.all([working, panel, wx]);
  assert.match((await bridge.sendOwnerMessage(req)).reply, /撤回/);
  assert.deepEqual(outbox.listOutboxStatus(), []);
  assert.equal(agent.turn, 1);
});
