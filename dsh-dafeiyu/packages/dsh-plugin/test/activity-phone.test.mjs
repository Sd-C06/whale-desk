import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStateDb } from "@dafeiyu/contracts";
import { createDafeiyuPlugin } from "../dist/index.js";
import { factories, until } from "./support.mjs";

function makeFakePhone(state) {
  return {
    baseUrl: "http://127.0.0.1:47325",
    async health() { return { ok: true, service: "dafeiyu-phone-adapter", online: state.online ?? true, serial: "TEST_NOVA7", screen_size: [1080, 2340] }; },
    async device() { return { serial: "TEST_NOVA7", online: true, model: "JER-AN10", android_version: "12", harmony_version: "4.2.0", screen_size: [1080, 2340], density: 480, screen_on: true, battery_level: 95, battery_temp_c: 29, foreground_package: "tv.danmaku.bili", foreground_activity: ".Main", last_action_at: null, has_adb_keyboard: false }; },
    async wake() { state.wakes++; return { screen_on: true, stay_on_usb: true }; },
    async observe() {
      state.observes++;
      if (state.observeGate) await state.observeGate;
      return {
        observation_id: "obs_test_" + state.observes,
        captured_at: "2026-12-10T10:00:00.000Z",
        elapsed_ms: 120,
        foreground_package: "tv.danmaku.bili",
        foreground_activity: ".Main",
        screen_size: [1080, 2340],
        image_size: [540, 1170],
        ui_tree_ok: true,
        element_count: 1,
        elements: [{ id: 1, label: "推荐", class: "TextView", package: "tv.danmaku.bili", bounds: [100, 200, 300, 280], center: [200, 240], norm_center: [185, 103], clickable: true, editable: false, scrollable: false, selected: false, checked: false }],
        image_media_type: "image/jpeg",
        image_bytes: 4,
        image_base64: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64"),
      };
    },
    async act(payload) {
      state.acts.push(payload);
      return { ok: true, at: "2026-12-10T10:00:01.000Z", task_id: payload.task_id ?? null, action: String(payload.action), resolved: { element_id: payload.element_id }, foreground_package: "tv.danmaku.bili", foreground_activity: ".Main", elapsed_ms: 50 };
    },
    async apps() { return { apps: [{ package: "tv.danmaku.bili", aliases: ["b站", "哔哩哔哩"] }] }; },
    async audit() { return { entries: [] }; },
    async previewJpeg() { return { jpg: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), captured_at: "2026-12-20T00:00:00.000Z" }; },
  };
}

function makeTestHost(state, workerGates) {
  const agents = new Map();
  const tools = new Map();
  const routes = new Map();
  let cleanup;

  const ctx = {
    effect(fn) { cleanup = fn(); },
    interval() { return () => {}; },
    on() { return () => {}; },
    logger: { warn() {} },
    get(name) {
      if (name !== "attachments") return undefined;
      return {
        async saveImage({ data, mediaType, name: fileName }) {
          const ref = { attachmentId: "sha256:test" + (state.savedImages.length + 1), mediaType, bytes: data.length, width: 540, height: 1170, name: fileName };
          state.savedImages.push(ref);
          return ref;
        },
      };
    },
    sessionController: {
      async create() {
        const id = randomUUID();
        const agent = {
          id, status: "idle", session: { id, log: [] }, turns: 0,
          followup(msg) {
            agent.turns++;
            agent.status = "running";
            agent.session.log.push({ type: "agent/inbox/spliced", data: { inserted: [msg] } },
              { type: "turn/start", data: { turn: agent.turns } }, { type: "user/message", data: msg });
            agent.idle = Promise.withResolvers();
            const finish = (text = "已完成") => {
              agent.session.log.push({ type: "assistant/message", data: { message: { content: [{ type: "text", text }] }, turn: agent.turns } },
                { type: "turn/end", data: { turn: agent.turns, reason: { kind: "completed" } } });
              agent.status = "idle";
              agent.idle.resolve();
            };
            if (msg.source?.kind === "dafeiyu-activity-goal") {
              const gate = Promise.withResolvers();
              workerGates.set(id, gate);
              gate.promise.then(txt => finish(txt));
            } else {
              queueMicrotask(() => finish("已收到"));
            }
          },
          whenIdle() { return agent.idle?.promise ?? Promise.resolve(); },
          inject(msg) {
            agent.session.log.push({ type: "agent/inbox/spliced", data: { inserted: [msg] } });
          },
        };
        agents.set(id, agent);
        return { sessionId: id };
      },
      async resolveAgent(id) {
        const agent = agents.get(id);
        return agent ? { agent } : { error: new Error("Unknown session " + id) };
      },
    },
    sessions: { get: id => agents.get(id)?.session, flush: async () => true },
    agentDefaultModel: { currentSelection: () => ({ provider: "deepseek-official", model: "deepseek-flash" }) },
    llm: { async prepareCall() { throw new Error("unused"); } },
    tools: {
      register(def) { tools.set(def.name, def); return () => tools.delete(def.name); },
    },
    connection: {
      fetch: {
        register(route) { routes.set(route.path, route); },
      },
    },
    schedule: { create: async () => ({ id: "sc_1", prompt: "" }), list: async () => [], delete: async () => {} },
  };

  const hostApi = {
    createUserMessage: input => ({ ...input, id: randomUUID() }),
    createAssistantMessage: input => ({ ...input, id: randomUUID() }),
    BlockAssembler: class {},
    defineTool: def => def,
  };

  return { ctx, hostApi, tools, routes, agents, close: () => cleanup?.() };
}

test("1+2 hybrid activity session lifecycle, multimodal observe, lease isolation, and urgent escalation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dafeiyu-act-"));
  const state = { ticks: 0, windows: [], online: true, wakes: 0, observes: 0, acts: [], recalls: [], savedImages: [] };
  const workerGates = new Map();
  const host = makeTestHost(state, workerGates);

  const baseFactories = factories(state);
  const plugin = createDafeiyuPlugin(() => ({
    ...baseFactories,
    createMemoryService(opts) {
      const mem = baseFactories.createMemoryService(opts);
      return {
        ...mem,
        recallReadOnlyForExternalBot(req) {
          state.recalls.push(req);
          return { results: [{ document_id: "doc_pref", content: "大肥鱼喜欢看科技和测绘科普视频" }] };
        },
      };
    },
    hostApi: host.hostApi,
    clock: { now: () => new Date("2026-12-10T10:00:00.000Z") },
    phoneClient: makeFakePhone(state),
  }));

  try {
    await plugin.apply(host.ctx, {
      data_root: dir,
      owner_bearer_token: "synthetic-owner",
      clawbot_bearer_token: "synthetic-channel",
      gateway_port: 0,
      runner_interval_ms: 60_000,
    });

    // Establish Soul main session via panel endpoint
    const openRes = await host.routes.get("/api/dafeiyu/main-session").fetch(new Request("http://local/api/dafeiyu/main-session", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ renew: false }),
    }));
    assert.equal(openRes.status, 200);
    const soulId = (await openRes.json()).session_id;
    assert.ok(soulId);

    const execTool = async (name, args, agentId) => {
      const def = host.tools.get("dafeiyu_" + name);
      assert.ok(def, "missing tool dafeiyu_" + name);
      return def.execute(args, { agent: { id: agentId } });
    };

    // 1. Soul cannot call phone worker tools directly
    await assert.rejects(() => execTool("phone_observe", {}, soulId), /专职活动执行会话/);
    await assert.rejects(() => execTool("phone_act", { action: "tap", element_id: 1 }, soulId), /专职活动执行会话/);

    // 2. Soul dispatches a phone activity (max_steps = 2)
    const dispatched = await execTool("activity_dispatch", {
      activity_type: "phone",
      goal: "去B站刷一会儿科技视频",
      max_steps: 2,
    }, soulId);
    assert.equal(dispatched.status, "running");
    assert.ok(dispatched.session_id && dispatched.session_id !== soulId);
    const workerId = dispatched.session_id;
    await until(() => workerGates.has(workerId));

    // 3. Concurrent dispatch is blocked by device:phone lease
    await assert.rejects(
      () => execTool("activity_dispatch", { activity_type: "phone", goal: "同时再刷抖音" }, soulId),
      /device:phone/,
    );

    // 4. Worker cannot call Soul tools
    await assert.rejects(() => execTool("activity_dispatch", { activity_type: "phone", goal: "嵌套" }, workerId), /大肥鱼主会话/);
    await assert.rejects(() => execTool("overview", {}, workerId), /大肥鱼主会话/);

    // 5. Worker calls multimodal phone_observe -> returns image attachment block without base64 in text
    const obsTool = host.tools.get("dafeiyu_phone_observe");
    const obsVal = await obsTool.execute({}, { agent: { id: workerId } });
    const rendered = obsTool.output.render({}, obsVal);
    assert.equal(rendered.length, 2);
    assert.equal(rendered[0].type, "text");
    assert.ok(!rendered[0].text.includes("image_base64"));
    assert.equal(rendered[1].type, "image");
    assert.equal(rendered[1].attachment.attachmentId, "sha256:test1");
    assert.equal(state.savedImages.length, 1);

    // 6. Worker reads curated memory read-only
    const recalled = await execTool("activity_memory_recall", { q: "喜欢看什么" }, workerId);
    assert.equal(recalled.results.length, 1);
    assert.equal(state.recalls.length, 1);

    // 7. Worker acts up to max_steps=2, 3rd step blocked by BUDGET_EXCEEDED
    const act1 = await execTool("phone_act", { action: "tap", element_id: 1 }, workerId);
    assert.equal(act1.budget.steps_used, 1);
    const act2 = await execTool("phone_act", { action: "swipe", direction: "up" }, workerId);
    assert.equal(act2.budget.remaining, 0);
    assert.ok(act2.hint.includes("dafeiyu_activity_report"));
    await assert.rejects(() => execTool("phone_act", { action: "swipe", direction: "up" }, workerId), /动作上限/);

    // 8. Worker submits normal completion report -> diary written, lease released, Soul notified
    const reported = await execTool("activity_report", {
      title: "B站科技视频速览",
      summary: "看了两个深海探测和开源模型测评视频。",
      highlights: ["开源多模态测评", "新无人机航测"],
      urgent: false,
    }, workerId);
    assert.equal(reported.task.status, "completed");
    assert.equal(reported.diary.title, "B站科技视频速览");
    workerGates.get(workerId).resolve("已完成");

    const statusAfter = await execTool("activity_status", {}, soulId);
    assert.equal(statusAfter.leases.length, 0);
    assert.equal(statusAfter.tasks[0].status, "completed");

    const diaryRes = await execTool("activity_diary", {}, soulId);
    assert.equal(diaryRes.diaries.length, 1);
    assert.equal(diaryRes.diaries[0].highlights.length, 2);

    // Verify Soul received compact idle report
    await until(() => host.agents.get(soulId)?.session.log.some(e =>
      e.data?.inserted?.some(m => m.source?.kind === "dafeiyu-activity-report")
    ));

    // 9. Urgent escalation path + preview endpoint
    const urgentTask = await execTool("activity_dispatch", { activity_type: "phone", goal: "检查订单状态", max_steps: 5 }, soulId);
    await until(() => workerGates.has(urgentTask.session_id));
    await execTool("activity_report", {
      title: "需要主人确认收货地址",
      summary: "购物结算页地址待核对。",
      urgent: true,
    }, urgentTask.session_id);
    workerGates.get(urgentTask.session_id).resolve("已紧急上报");

    const db = openStateDb(join(dir, "state.sqlite3"));
    const urgentRow = db.runInTransaction(tx =>
      tx.prepare("SELECT urgency, reason, fallback_body FROM notify_owner_notifications WHERE event_id=?").get("act:" + urgentTask.task_id)
    );
    db.close();
    assert.equal(urgentRow.urgency, "urgent");
    assert.equal(urgentRow.reason, "activity_urgent");

    // 10. Panel preview endpoint returns JPEG + activities JSON endpoint
    const prevRes = await host.routes.get("/api/dafeiyu/phone/preview").fetch(new Request("http://local/api/dafeiyu/phone/preview?fresh=1"));
    assert.equal(prevRes.status, 200);
    assert.equal(prevRes.headers.get("x-captured-at"), "2026-12-20T00:00:00.000Z");
    assert.equal(prevRes.headers.get("content-type"), "image/jpeg");
    const prevBytes = new Uint8Array(await prevRes.arrayBuffer());
    assert.equal(prevBytes[0], 0xff);
    assert.equal(prevBytes[1], 0xd8);

    const actRes = await host.routes.get("/api/dafeiyu/activities").fetch(new Request("http://local/api/dafeiyu/activities"));
    assert.equal(actRes.status, 200);
    const actBody = await actRes.json();
    assert.equal(actBody.tasks.length, 2);
    assert.equal(actBody.diaries.length, 2);

    const prior = await execTool("activity_dispatch", { activity_type: "phone", goal: "观察后取消" }, soulId);
    await until(() => workerGates.has(prior.session_id));
    const gate = Promise.withResolvers();
    state.observeGate = gate.promise;
    const late = execTool("phone_observe", {}, prior.session_id);
    await until(() => state.observes === 2);
    await execTool("activity_cancel", { task_id: prior.task_id }, soulId);
    const next = await execTool("activity_dispatch", { activity_type: "phone", goal: "新任务" }, soulId);
    gate.resolve();
    await assert.rejects(late, /已丢弃迟到/);
    await assert.rejects(execTool("phone_act", { action: "tap", element_id: 1 }, prior.session_id), /专职活动/);
    assert.equal(state.savedImages.length, 1);
    assert.equal(state.acts.length, 2);
    assert.equal((await execTool("activity_status", {}, soulId)).leases[0].task_id, next.task_id);
    assert.equal((await execTool("phone_observe", {}, next.session_id)).meta.observation_id, "obs_test_3");
    await execTool("activity_cancel", { task_id: next.task_id }, soulId);
  } finally {
    for (const gate of workerGates.values()) gate.resolve("cleanup");
    await host.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
