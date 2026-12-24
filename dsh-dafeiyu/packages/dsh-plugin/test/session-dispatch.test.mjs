import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openStateDb, systemClock, toBeijingDate } from "@dafeiyu/contracts";
import { createOutboxService } from "@dafeiyu/gateway";
import { runOwnerChatBridgeContractSuite, InMemoryLedgerReferenceFake, InMemorySchedulerReferenceFake } from "@dafeiyu/contracts/testing";
import { Config, composeFixedFactNotification, Dispatcher, migrate, OwnerSessions, Reminders, SessionBridge } from "../dist/index.js";
import { createBrainService } from "@dafeiyu/brain";
import { createMemoryService } from "@dafeiyu/memory";
import { createSchedulerService, DEFAULT_TOKEN_LIMITS } from "@dafeiyu/scheduler";
import { registerPanel, registerTools } from "../dist/index.js";
import { recordOwnerStep } from "../dist/session-bridge.js";
import { soulTimeline } from "../dist/soul-timeline.js";
import { matter, testOutbox, todo, until } from "./support.mjs";

function fixture(db, options = {}) {
  const outbox = testOutbox(db), windows = [];
  migrate(db);
  const clock = options.clock ?? systemClock;
  const creates = [];
  const create = input => {
    creates.push(input);
    if (input.preset && options.rejectPreset) return Promise.reject(new Error("Unknown preset"));
    const id = randomUUID();
    const agent = { id, status: "idle", session: { id, log: [] }, turns: 0, injected: [],
      followup(message) {
        agent.turns++;
        agent.status = "running";
        const time = clock.now().getTime();
        agent.session.log.push({ time, type: "agent/inbox/spliced", data: { inserted: [message] } },
          { time, type: "turn/start", data: { turn: agent.turns } }, { time, type: "user/message", data: message });
        agent.finish = () => {
          agent.session.log.push({ time: clock.now().getTime(), type: "assistant/message", data: { message: { content: [{ type: "text", text: "已登记" }] },
            turn: agent.turns, usage: { inputTokens: 8, outputTokens: 2, totalTokens: 10 } } },
            { type: "turn/end", data: { turn: agent.turns, reason: { kind: "completed" } } });
          agent.status = "idle";
          agent.idle.resolve();
        };
        agent.idle = Promise.withResolvers();
        if (!options.stall) queueMicrotask(agent.finish);
      }, whenIdle() { return agent.idle?.promise ?? Promise.resolve(); },
      inject(message) { agent.injected.push(message); agent.session.log.push({ type: "agent/inbox/spliced", data: { inserted: [message] } }); }
    };
    agents.set(id, agent);
    return { sessionId: id };
  };
  const agents = new Map();
  let llmCalls = 0;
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
  const llm = {
    async prepareCall(_route, _signal) {
      llmCalls++;
      if (options.failLlm) throw new Error("local provider failed");
      if (options.stallPrepare) await new Promise(() => {});
      return {
        config: {},
        async *stream() {
          if (options.stallLlm) await new Promise(r => setTimeout(r, 20000));
          yield { type: "text", text: JSON.stringify({ tone: "urgent_direct" }) };
          yield { type: "finish", usage: { inputTokens: 8, outputTokens: 2, totalTokens: 10 } };
        },
      };
    },
  };
  const ctx = { sessionController: { create, async resolveAgent(id) { return { agent: agents.get(id) }; } },
    sessions: { get: id => agents.get(id)?.session, flush: async () => true },
    agentDefaultModel: { currentSelection: () => ({ provider: "local", model: "soul" }) },
    llm,
    logger: { warn() {} } };
  const api = {
    createUserMessage: input => ({ ...input, id: randomUUID() }),
    createAssistantMessage: input => ({ ...input, id: randomUUID() }),
    BlockAssembler: FakeAssembler,
  };
  const sessions = new OwnerSessions(ctx, api, db, ".", options.config);
  const ledger = new InMemoryLedgerReferenceFake({ state_db: db, seed: { matters: [matter("mt_a", "gp_a")], todos: [todo("td_me", null)] } });
  const scheduler = new InMemorySchedulerReferenceFake({ state_db: db, clock });
  const bridge = new SessionBridge(sessions, ledger, outbox, clock, options.busyMs);
  const dispatcher = new Dispatcher(sessions, scheduler, outbox, async item => windows.push(item), clock, options.deadlineMs);
  return { db, agents, sessions, creates, ledger, scheduler, bridge, dispatcher, outbox, windows, llm, get llmCalls() { return llmCalls; } };
}
const channel = { account_id: "bot", owner_id: "owner" };
const req = (id, text) => ({ account_id: "bot", sender_id: "owner", message_id: id, request_id: id, text });
const queued = "正在处理你桌面的问题，稍后回复你";
runOwnerChatBridgeContractSuite(({ state_db, clock, t }) => {
  const s = fixture(state_db, { clock }); return s.bridge;
});
function start(t, opts) {
  const s = fixture(openStateDb(":memory:"), opts);
  t.after(async () => { await s.dispatcher.close(); await s.bridge.close(); s.db.close(); });
  return s;
}
function seed(s, event = "fixture") {
  s.db.runInTransaction(tx => tx.prepare(`INSERT INTO notify_owner_notifications
    (notification_id,event_id,version,urgency,reason,summary_json,fallback_body,created_at,expires_at)
    VALUES(?,?,1,'urgent','urgent_change','{}','台账模板',?,?)`).run("nt_" + event,event,new Date().toISOString(),new Date(Date.now()+3600000).toISOString()));
}
test("gateway binding indexes and retirement trigger apply with the delivery double", async t => {
  const { db, bridge } = start(t);
  const unique = db.runInTransaction(tx => tx.prepare("PRAGMA index_list(notify_clawbot_bindings)").all());
  assert.deepEqual(unique.filter(i => i.unique).map(i => i.name).sort(), ["notify_active_binding", "notify_binding_version"]);
  const cached = () => db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM notify_clawbot_inbound_cache").get().n);
  await bridge.bindOwnerChannel(channel);
  await bridge.sendOwnerMessage(req("read", "我的待办"));
  assert.equal(cached(), 1);
  await bridge.bindOwnerChannel({ ...channel, owner_id: "next-owner" });
  assert.equal(cached(), 0);
});

test("M6-AC4 · 5s admission limit, concurrent ledger reads, durable queued reply delivered once", async t => {
  const s = start(t);
  const { session_id } = await s.bridge.bindOwnerChannel(channel);
  const agent = s.agents.get(session_id);
  agent.status = "running";
  const started = performance.now();
  const write = req("r1", "请将茶会改为下午三点");
  const copies = Promise.all([s.bridge.sendOwnerMessage(write), s.bridge.sendOwnerMessage(write)]);
  const [read, overview] = await Promise.all([s.bridge.sendOwnerMessage(req("r2", "今天的待办")),
    s.bridge.sendOwnerMessage(req("overview", "今日概览"))]);
  assert.match(overview.reply, /茶会/);
  assert.match(read.reply, /提交预算/); assert.ok(performance.now() - started < 500);
  const [a,b] = await copies;
  assert.equal(a.reply, queued); assert.deepEqual(b,a);
  const elapsed = performance.now() - started;
  assert.ok(elapsed >= 4800 && elapsed <= 5000, String(elapsed));
  console.log("M6-AC4 busy reply ms", Math.round(elapsed));
  assert.equal(agent.turns, 0);
  await delay(Math.max(0, 12000 - elapsed));
  const reopened = new SessionBridge(s.sessions,s.ledger,s.outbox,systemClock);
  agent.status = "idle";
  await Promise.all([reopened.pump(), reopened.pump()]);
  assert.equal(agent.turns, 1);
  assert.equal(s.outbox.listOutboxStatus()[0].body, "已登记");
  assert.deepEqual(await reopened.sendOwnerMessage(write), a);
  assert.equal((await reopened.sendOwnerMessage(req("r3", "登记地点"))).reply, "已登记");
  await reopened.close();
});
test("M6-AC3 · model stalls for 20s (ignoring AbortSignal), real 15s fallback, late idle injects without redispatch", async t => {
  const s = start(t, { stallPrepare: true });
  const { session_id } = await s.bridge.bindOwnerChannel(channel);
  const agent = s.agents.get(session_id);
  agent.status = "running";
  agent.idle = Promise.withResolvers();
  seed(s);
  const finish = setTimeout(() => { agent.status = "idle"; agent.idle.resolve(); }, 16500); t.after(() => clearTimeout(finish));
  const started = performance.now();
  const report = await s.dispatcher.drainPendingNotifications(new Date().toISOString());
  const elapsed = performance.now() - started;
  assert.ok(elapsed >= 14500 && elapsed <= 15200, String(elapsed));
  assert.deepEqual(report, { dispatched_count: 1, fallback_count: 1, pending_count: 0 });
  const expectedBody = composeFixedFactNotification("台账模板", "urgent_direct");
  assert.equal(s.windows[0].body, expectedBody); assert.equal(s.outbox.listOutboxStatus()[0].body, expectedBody);
  const urgentInjections = () => agent.injected.filter(m => m.source.kind === "dafeiyu-urgent");
  assert.equal(urgentInjections().length, 0);
  await agent.whenIdle();
  await s.dispatcher.drainPendingNotifications(new Date().toISOString());
  assert.equal(urgentInjections()[0].content[0].text, expectedBody);
  assert.equal(urgentInjections()[0].source.eventId, "fixture");
  assert.equal(s.windows.length, 1); assert.equal(agent.turns, 0); assert.equal(s.llmCalls, 1);
  console.log("M6-AC3 model timeout ms", Math.round(elapsed));
});
test("M6-AC3 · failed model falls back and outbox failure rolls back desktop/dispatch without duplicate LLM call", async t => {
  const s = start(t);
  const { session_id } = await s.bridge.bindOwnerChannel(channel);
  const agent = s.agents.get(session_id);
  agent.status = "running"; seed(s);
  const enqueue = s.outbox.enqueueInTx;
  s.outbox.enqueueInTx = () => { throw Error("outbox unavailable"); };
  await assert.rejects(s.dispatcher.drainPendingNotifications(new Date().toISOString()), /outbox unavailable/);
  const inspect = sql => s.db.runInTransaction(tx => tx.prepare(sql).get());
  assert.equal(inspect("SELECT dispatch_status FROM notify_owner_notifications").dispatch_status, "pending");
  assert.equal(inspect("SELECT COUNT(*) AS n FROM notify_desktop_items").n, 0);
  assert.equal(s.windows.length, 0);
  assert.equal(s.llmCalls, 1);
  s.outbox.enqueueInTx = enqueue;
  await s.dispatcher.drainPendingNotifications(new Date().toISOString());
  assert.equal(agent.turns, 0); assert.equal(s.llmCalls, 1); assert.equal(s.windows.length, 1);
  agent.status = "idle";
  s.llm.prepareCall = async () => { throw Error("local provider failed"); };
  seed(s, "err");
  const report = await s.dispatcher.drainPendingNotifications(new Date().toISOString());
  assert.equal(report.fallback_count, 1); assert.equal(s.windows.length, 2);
  assert.equal(agent.injected.filter(m => m.source.kind === "dafeiyu-urgent").length, 2);
});
test("M6-AC4 · deadline, cancellation, reschedule, completed and organization todos", async t => {
  const s = start(t, { deadlineMs: 30 });
  const { session_id } = await s.bridge.bindOwnerChannel(channel);
  s.agents.get(session_id).status = "running";
  const active = new Map();
  s.sessions.ctx.schedule = {
    list: async () => [...active.values()],
    create: async (_id, r) => { const record = { ...r, id: randomUUID() }; active.set(record.id, record); return record; },
    delete: async ({ id }) => active.delete(id)
  };
  const at = ms => new Date(Date.now()+ms).toISOString();
  const rows = [todo("td_due", at(60000)), todo("td_later", at(7200000)), todo("td_org", at(60000), { ownership:"organization" }),
    todo("td_done", at(60000), { status:"done" }), todo("td_nil", null)];
  s.ledger.listTodos = () => rows;
  const reminders = new Reminders(s.sessions, s.ledger, systemClock);
  await reminders.sync();
  assert.equal(active.size, 1);
  assert.equal([...active.values()][0].at, new Date(Date.parse(rows[1].due_at)-3600000).toISOString());
  rows[1].due_at = at(10800000);
  await reminders.sync(); assert.equal(active.size, 1);
  rows[1].status = "done";
  await reminders.sync(); assert.equal(active.size, 0);
  assert.equal(s.db.runInTransaction(tx => tx.prepare("SELECT COUNT(*) AS n FROM notify_owner_notifications WHERE dispatch_status='pending'").get().n),1);
  await s.dispatcher.drainPendingNotifications(new Date().toISOString());
  assert.equal(s.outbox.listOutboxStatus().length,1); assert.equal(s.windows.length,1);
  await reminders.close();
});
test("DF-045 · Reminders adapts to DSH 0.3.0 schedule API (catalog / edit delete / target session)", async t => {
  const s = start(t, { deadlineMs: 30 });
  const { session_id } = await s.bridge.bindOwnerChannel(channel);
  const items = new Map();
  const deleted = [];
  s.sessions.ctx.schedule = {
    catalog: async () => [...items.values()],
    list: async () => ({ items: [...items.values()], shown: items.size, total: items.size }),
    create: async (req, actorSessionId) => {
      assert.equal(actorSessionId, session_id);
      assert.equal(req.timing?.kind, "at");
      assert.equal(req.target?.kind, "session");
      assert.equal(req.target?.sessionId, session_id);
      const record = { id: randomUUID(), prompt: req.prompt, status: "active", target: req.target, involvedSessionIds: [session_id], at: req.timing.at };
      items.set(record.id, record);
      return record;
    },
    edit: async (req, actorSessionId) => {
      assert.equal(req.action, "delete");
      assert.equal(actorSessionId, session_id);
      deleted.push(req.id);
      items.delete(req.id);
    },
  };
  const at = ms => new Date(Date.now() + ms).toISOString();
  const rows = [todo("td_v3_later", at(7200000))];
  s.ledger.listTodos = () => rows;
  const reminders = new Reminders(s.sessions, s.ledger, systemClock);
  await reminders.sync();
  assert.equal(items.size, 1);
  const first = [...items.values()][0];
  assert.equal(first.at, new Date(Date.parse(rows[0].due_at) - 3600000).toISOString());
  // Unrelated session schedule must stay untouched; inactive dafeiyu reminder is cleaned and recreated.
  items.set("other-session", { id: "other-session", prompt: "dafeiyu:todo:foreign", status: "active", target: { kind: "session", sessionId: "other" } });
  first.status = "completed";
  await reminders.sync();
  assert.ok(deleted.includes(first.id));
  assert.ok(items.has("other-session"));
  assert.equal([...items.values()].filter(r => r.target?.sessionId === session_id).length, 1);
  rows[0].status = "done";
  await reminders.sync();
  assert.equal([...items.values()].filter(r => r.target?.sessionId === session_id).length, 0);
  assert.ok(items.has("other-session"));
  await reminders.close();
});
test("notification replay reuses the persisted tool-less reply and the same Soul token reservation", async t => {
  const s = start(t);
  const binding = await s.bridge.bindOwnerChannel(channel);
  seed(s);
  const enqueue = s.outbox.enqueueInTx;
  s.outbox.enqueueInTx = () => { throw Error("interrupted commit"); };
  const date = new Date().toISOString();
  await assert.rejects(s.dispatcher.drainPendingNotifications(date), /interrupted commit/);
  s.outbox.enqueueInTx = enqueue;
  await s.dispatcher.drainPendingNotifications(date);
  assert.equal(s.agents.get(binding.session_id).turns, 0);
  assert.equal(s.llmCalls, 1);
  assert.equal(s.scheduler.listBudgetSummary(toBeijingDate(date))[0].settled_tokens, 10);
  assert.equal(s.windows.length, 1);
});

test("Soul panel opens passively, seeds BF65 persona and falls back from a missing preset on create and renew", async t => {
  const dir = mkdtempSync(join(tmpdir(), "dfy-persona-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "persona.json");
  writeFileSync(file, JSON.stringify({ core: { name: "鲸鱼娘", identity: "助手", traits: ["认真"], principles: ["求证"] },
    expression: { tone: "自然", habits: ["先听"], taboos: ["空谈"] }, preferences: { 称呼: "主人" } }));
  const s = start(t, { config: { soul_persona_file: file, soul_preset: "soul" }, rejectPreset: true });
  assert.deepEqual(await s.bridge.getSoulChatSnapshot(), { session_id: null, persona_name: "鲸鱼娘", busy: false, queued_count: 0, messages: [] });
  assert.equal(s.creates.length, 0);
  for (const renew of [false, true]) {
    const { session_id } = await s.bridge.openMainSession(renew);
    const agent = s.agents.get(session_id);
    const [seed] = agent.injected;
    assert.equal(seed.source.kind, "dafeiyu-soul-persona");
    assert.match(seed.content[0].text, /dafeiyu_memory.*recall/);
    for (const term of ["鲸鱼娘", "认真", "求证", "自然", "先听", "空谈", "主人", "dafeiyu_*"]) assert.ok(seed.content[0].text.includes(term));
    assert.equal(agent.turns, 0);
    assert.deepEqual((await s.bridge.getSoulChatSnapshot()).messages.map(m => m.source), renew ? ["ledger"] : []);
  }
  assert.deepEqual(s.creates, [{ cwd: ".", preset: "soul" }, { cwd: "." }, { cwd: ".", preset: "soul" }, { cwd: "." }]);
});

test("Persona supports plain text, missing or invalid files, and a successful preset", async t => {
  const dir = mkdtempSync(join(tmpdir(), "dfy-persona-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, contents] of [["persona.md", "说话简练。"], ["broken.json", "{broken"], ["absent.json", null]]) {
    const path = join(dir, file);
    if (contents) writeFileSync(path, contents);
    const s = start(t, { config: { soul_persona_file: path, soul_preset: "installed" } });
    const id = await s.sessions.ensure();
    const seed = s.agents.get(id).injected[0].content[0].text;
    assert.match(seed, /大肥鱼 Soul/);
    assert.doesNotMatch(seed, /broken/);
    if (file.endsWith(".md")) assert.match(seed, /说话简练/);
    assert.deepEqual(s.creates, [{ cwd: ".", preset: "installed" }]);
  }
  for (const field of ["soul_preset", "soul_persona_file"]) {
    for (const value of [null, 123, " "]) assert.ok(Config["~standard"].validate({ [field]: value }).issues);
  }
});

test("Panel request retries and fast exchanges survive SQLite reopen without a ClawBot binding", async t => {
  const dir = mkdtempSync(join(tmpdir(), "dfy-panel-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.sqlite3");
  const s = fixture(openStateDb(path));
  const quick = await s.bridge.sendPanelMessage({ text: "今天的安排", request_id: "read" });
  assert.equal(quick.fast_path, true);
  assert.match(quick.reply, /茶会/);
  const write = { text: "请记录茶会时间", request_id: "write" };
  const [a,b] = await Promise.all([s.bridge.sendPanelMessage(write), s.bridge.sendPanelMessage(write)]);
  assert.deepEqual(a, b);
  assert.equal(a.fast_path, false);
  const agent = s.agents.get(a.session_id);
  assert.equal(agent.turns, 1);
  await s.bridge.close(); await s.dispatcher.close(); s.db.close();

  const db = openStateDb(path);
  const outbox = testOutbox(db);
  migrate(db);
  const sessions = new OwnerSessions(s.sessions.ctx, s.sessions.api, db, ".");
  const bridge = new SessionBridge(sessions, s.ledger, outbox, systemClock);
  try {
    assert.deepEqual(await bridge.sendPanelMessage(write), a);
    assert.deepEqual(await bridge.sendPanelMessage({ text: "今天的安排", request_id: "read" }), quick);
    await assert.rejects(() => bridge.sendPanelMessage({ text: "其他", request_id: "read" }), /请求编号/);
    const snap = await bridge.getSoulChatSnapshot();
    assert.equal(snap.session_id, a.session_id);
    assert.equal(snap.messages.length, 4);
    assert.equal(snap.messages.filter(m => m.fast_path).length, 1);
    assert.equal(agent.turns, 1);
  } finally { await bridge.close(); db.close(); }
});

test("Busy panel and ClawBot turns share the durable FIFO across reload and never cross-deliver", async t => {
  const s = start(t, { busyMs: 40, stall: true });
  const { session_id } = await s.bridge.bindOwnerChannel(channel);
  const agent = s.agents.get(session_id);
  agent.status = "running";
  const ask = { text: "来自桌面的请求", request_id: "shared-id" };
  const panel = s.bridge.sendPanelMessage(ask);
  await until(() => s.db.runInTransaction(tx => tx.prepare("SELECT 1 FROM plugin_owner_queue WHERE source='panel'").get()));
  const wx = s.bridge.sendOwnerMessage(req(ask.request_id, "来自微信的请求"));
  assert.deepEqual(await panel, { ok: true, session_id, request_id: ask.request_id, fast_path: false, queued: true, reply: queued });
  assert.equal((await wx).reply, queued);
  assert.equal((await s.bridge.getSoulChatSnapshot()).queued_count, 2);
  await assert.rejects(() => s.bridge.openMainSession(true), /已排队/);
  const fast = await s.bridge.sendPanelMessage({ text: "我的待办" });
  assert.equal(fast.fast_path, true);
  assert.equal(agent.turns, 0);
  await s.bridge.close();
  const reopened = new SessionBridge(s.sessions, s.ledger, s.outbox, systemClock, 40);
  try {
    agent.status = "idle";
    const drain = reopened.pump();
    await until(() => agent.turns === 1);
    const retry = reopened.sendPanelMessage(ask);
    await delay(60);
    agent.finish();
    await until(() => agent.turns === 2);
    agent.finish();
    await drain;
    assert.equal((await retry).reply, "已登记");
    assert.deepEqual(agent.session.log.filter(e => e.type === "user/message").map(e => e.data.source.kind), ["dafeiyu-panel", "dafeiyu-owner"]);
    const done = await reopened.getSoulChatSnapshot();
    assert.equal(done.queued_count, 0);
    assert.equal(done.busy, false);
    assert.equal(done.messages.filter(m => m.role === "assistant" && m.source === "panel" && !m.fast_path).length, 1);
    assert.equal(done.messages.filter(m => m.role === "assistant" && m.source === "clawbot").length, 1);
    assert.deepEqual(s.outbox.listOutboxStatus().map(i => i.event_id), ["owner-reply:shared-id"]);
  } finally { await reopened.close(); }
});

test("Plugin migration v2 preserves v1 ClawBot queue order and acknowledgements", t => {
  const db = openStateDb(":memory:");
  t.after(() => db.close());
  createOutboxService({ state_db: db });
  migrate({ applyModuleMigrations: (name, migrations) => db.applyModuleMigrations(name, migrations.slice(0, 1)) });
  db.runInTransaction(tx => {
    tx.prepare("INSERT INTO plugin_owner_queue VALUES('old-b','main',3,'first',1),('old-a','main',3,'second',0)").run();
  });
  migrate(db); migrate(db);
  const rows = db.runInTransaction(tx => tx.prepare("SELECT * FROM plugin_owner_queue ORDER BY rowid").all());
  assert.deepEqual(rows.map(r => [r.body, r.source, r.session_id, r.binding_version, r.acknowledged]),
    [["first", "clawbot", "main", 3, 1], ["second", "clawbot", "main", 3, 0]]);
});

test("Soul timeline and metering preserve ClawBot, activity reports, and external channels across DSH internal context injections", () => {
  const base = Date.parse("2026-12-10T16:30:00.000Z");
  const session = {
    id: "main",
    log: [
      { seq: 0, type: "agent/inbox/spliced", time: base, data: { inserted: [{ id: "a1", source: { kind: "dafeiyu-activity-report", eventId: "act-1" }, content: [{ type: "text", text: "刷手机完成，看到两条提醒" }] }] } },
      { seq: 1, type: "turn/start", time: base + 1000, data: { turn: 1 } },
      { seq: 2, type: "user/message", time: base + 1010, data: { id: "u1", source: { kind: "dafeiyu-owner", requestId: "wx-1" }, content: [{ type: "text", text: "手机上看完了吗？" }] } },
      { seq: 3, type: "user/message", time: base + 1011, data: { id: "ctx1", source: { kind: "agent-instructions" }, content: [{ type: "text", text: "AGENTS" }] } },
      { seq: 4, type: "user/message", time: base + 1012, data: { id: "ctx2", source: { kind: "runtime-context" }, content: [{ type: "text", text: "RUNTIME" }] } },
      { seq: 5, type: "user/message", time: base + 1013, data: { id: "ctx3", source: { kind: "skill-catalog" }, content: [{ type: "text", text: "SKILLS" }] } },
      { seq: 6, type: "user/message", time: base + 1014, data: { id: "ctx4", source: { kind: "time-context" }, content: [{ type: "text", text: "TIME" }] } },
      { seq: 7, type: "assistant/message", time: base + 2000, data: { turn: 1, interrupted: false, message: { content: [{ type: "text", text: "看完了，已经记在台账里。" }], source: { provider: "deepseek-official", model: "deepseek-flash" } }, usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } } },
      { seq: 8, type: "turn/end", time: base + 2010, data: { turn: 1, reason: { kind: "completed" } } },
      { seq: 9, type: "turn/start", time: base + 3000, data: { turn: 2 } },
      { seq: 10, type: "user/message", time: base + 3010, data: { id: "u2", source: { kind: "channel-qq", requestId: "qq-1" }, content: [{ type: "text", text: "QQ 那边发来的测试" }] } },
      { seq: 11, type: "user/message", time: base + 3011, data: { id: "ctx5", source: { kind: "time-context" }, content: [{ type: "text", text: "TIME2" }] } },
      { seq: 12, type: "assistant/message", time: base + 4000, data: { turn: 2, interrupted: false, message: { content: [{ type: "text", text: "收到 QQ 渠道消息。" }] } } },
      { seq: 13, type: "turn/end", time: base + 4010, data: { turn: 2, reason: { kind: "completed" } } },
      { seq: 14, type: "agent/inbox/spliced", time: base + 5000, data: { inserted: [{ id: "a2", source: { kind: "dafeiyu-activity-report", eventId: "act-2" }, content: [{ type: "text", text: "第二条活动回报" }] }] } },
    ],
  };
  const timeline = soulTimeline(session, []);
  assert.deepEqual(timeline.map(m => [m.role, m.source, m.text]), [
    ["user", "activity", "刷手机完成，看到两条提醒"],
    ["user", "clawbot", "手机上看完了吗？"],
    ["assistant", "clawbot", "看完了，已经记在台账里。"],
    ["user", "other", "QQ 那边发来的测试"],
    ["assistant", "other", "收到 QQ 渠道消息。"],
    ["user", "activity", "第二条活动回报"],
  ]);
  assert.equal(timeline[3].source_label, "channel-qq");
  assert.equal(timeline[4].source_label, "channel-qq");

  const recorded = [];
  recordOwnerStep({ recordSoulChat: (...args) => recorded.push(args) }, session, session.log[7]);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0][1], 7);
});

test("todo actions reconcile the live schedule, render Beijing time, and expose cancellations and undated work", async t => {
  const clock = { now: () => new Date("2026-12-20T20:10:00.000Z") };
  const s = start(t, { clock });
  const { ledger, processor } = createBrainService({ state_db: s.db, clock, markdown_root: ".", llm: {} });
  const m = { ...matter("mt_cancel","gp_a"), status: "cancelled", updated_at: clock.now().toISOString() };
  const due = "2026-12-20T21:51:00.000Z";
  const tasks = [todo("td_team", due, { ownership:"organization", matter_id:m.matter_id }),
    todo("td_undated", null, { title:"待定", matter_id:m.matter_id })];
  s.db.runInTransaction(tx => processor.commitChangesInTx(tx, { matters:[m], todos:tasks, conflicts:[],
    notifications:[], pending_memories:[], local_views:[] }));
  const schedules = new Map(), routes = new Map(), tools = new Map();
  const ctx = s.sessions.ctx;
  ctx.schedule = {
    list: async () => [...schedules.values()],
    create: async (_id, r) => { const item = { ...r, id: randomUUID() }; schedules.set(item.id, item); return item; },
    delete: async ({ id }) => schedules.delete(id),
  };
  const reminders = new Reminders(s.sessions, ledger, clock);
  t.after(() => reminders.close());
  ctx.connection = { fetch: { register: r => routes.set(r.path, r) } };
  ctx.tools = { register: tool => tools.set(tool.name, tool) };
  const services = { db:s.db, ledger, clock };
  registerPanel(ctx, services, s.scheduler, s.outbox, s.bridge, undefined, undefined, undefined, undefined, () => reminders.sync());
  registerTools(ctx, { defineTool: tool => tool }, services, () => "main");
  const tool = (name, args = {}) => tools.get("dafeiyu_" + name).execute(args, { agent:{ id:"main" } });
  const post = async action => {
    const res = await routes.get("/api/dafeiyu/todo-action").fetch(new Request("http://local/", {
      method:"POST", body:JSON.stringify({ action, todo_id:"td_team" }) }));
    assert.equal(res.status, 200);
    return res.json();
  };
  assert.equal((await post("claim")).ownership, "mine");
  assert.equal([...schedules.values()][0].at, "2026-12-20T20:51:00.000Z");
  assert.equal((await post("complete")).status, "done");
  assert.equal(schedules.size, 0);
  assert.equal((await post("reopen")).status, "open");
  assert.equal(schedules.size, 1);
  assert.equal(tool("overview").cancelled_matters.length, 1);
  assert.equal(tool("overview").undated_todos[0].todo_id, "td_undated");
  const detail = tool("matter_detail", { matter_id:m.matter_id });
  assert.equal(detail.schedule_status, "cancelled");
  assert.equal(detail.undated_todos.length, 1);
  assert.deepEqual(detail.candidate_sources, [tasks[0].source_ref]);
  assert.match(s.sessions.persona.prompt, /dafeiyu_verify_source.*严禁.*pwsh.*archive.sqlite3.*临时文件/);
  clock.now = () => new Date("2026-12-20T20:51:00.000Z");
  await reminders.sync();
  await s.dispatcher.drainPendingNotifications(clock.now().toISOString());
  const body = s.db.runInTransaction(tx => tx.prepare("SELECT body FROM notify_desktop_items").get().body);
  assert.match(body, /北京时间 2026-12-21 05:51/);
  assert.doesNotMatch(body, /21:51:00/);
});

test("panel keeps daily scope, adds undated work, current evidence and local memory receipts", async t => {
  const clock = { now: () => new Date("2026-12-21T01:10:00.000Z") };
  const s = start(t, { clock });
  const db = s.db, now = clock.now().toISOString();
  const scheduler = createSchedulerService({ state_db:db, clock, default_token_limits:DEFAULT_TOKEN_LIMITS });
  const memory = createMemoryService({ state_db:db, clock, active_bank:"fixture", hindsight_url:"http://127.0.0.1:1",
    fetch_impl: async () => { throw Error("panel must read local receipts"); } });
  const { ledger, processor } = createBrainService({ state_db:db, clock, markdown_root:".", llm:{} });
  const source_ref = { namespace:"fixture", record_id:"new", revision:1, occurred_at:now };
  const m = { ...matter("mt_panel","gp_a"), updated_at:now, fields:[{ field_name:"location", value:"乙厅", source_ref,
    confidence_level:"group_confirmed", evidence_status:"active", intent:"reschedule" }] };
  const pending = { candidate_id:"mc_panel", matter_id:m.matter_id, category:"activity_review", content:"复盘合成",
    reason:"测试", source_refs:[source_ref], status:"pending", created_at:now, decided_at:null };
  db.runInTransaction(tx => processor.commitChangesInTx(tx, { matters:[m], todos:[todo("td_no_date",null)],
    conflicts:[], notifications:[], pending_memories:[pending], local_views:[] }));
  const routes = new Map();
  const ctx = { connection:{ fetch:{ register: r => routes.set(r.path,r) } } };
  registerPanel(ctx, { db, ledger, memory, clock, archive:{ listCaptureGaps:()=>[] } }, scheduler, s.outbox, s.bridge);
  const read = async () => {
    const res = await routes.get("/api/dafeiyu/overview").fetch(new Request("http://local/"));
    const row = await res.json();
    assert.equal(res.status,200,JSON.stringify(row.error));
    return row;
  };
  const first = await read();
  assert.equal(first.overview.todos.length,0);
  assert.equal(first.board_todos[0].todo_id,"td_no_date");
  assert.equal(first.evidence[0].fields[0].value,"乙厅");
  assert.equal(first.reviewed_memories.length,0);
  ledger.confirmMemoryCandidate("mc_panel");
  assert.equal((await read()).reviewed_memories[0].remote_status,null);
  db.runInTransaction(tx => tx.prepare(`INSERT INTO mem_hindsight_documents
    (bank_id,document_id,content_version,category,content_hash,source_refs_json,reason,remote_status,updated_at)
    VALUES ('fixture','mc_panel',1,'activity_review','x','[]','test','upserted',?)`).run(now));
  assert.equal((await read()).reviewed_memories[0].remote_status,"upserted");
  db.runInTransaction(tx => tx.prepare("UPDATE mem_hindsight_documents SET remote_status='deleted' WHERE document_id='mc_panel'").run());
  const last = (await read()).reviewed_memories[0];
  assert.equal(last.status,"confirmed");
  assert.equal(last.remote_status,"deleted");
});
