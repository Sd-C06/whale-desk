import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { mountDesktopServices, exchangeAuthCookie } from "../../../tests/support/native-services.mjs";
import { mockProvider, close } from "../../../tests/support/mock-provider.mjs";
import { createSchedulerService } from "@dafeiyu/scheduler";
import { openStateDb } from "@dafeiyu/contracts";
import { LivingMemory } from "@dafeiyu/memory";
import { factories, until, todo } from "./support.mjs";

const home = process.env.DSH_HOME;
assert.match(home, /[\\/]dafeiyu-df046-[^\\/]+[\\/]dsh-home$/);
const runtime = join(dirname(process.execPath), "resources", "app.asar", "dsh");
const installed = createRequire(join(runtime, "package.json"));
const pkg = name => import(pathToFileURL(installed.resolve("@deepseek-ai/" + name)));
const local = createRequire(join(process.cwd(), "profile.cjs"));
const plugin = await import(pathToFileURL(local.resolve("@dafeiyu/dsh-plugin")));
const llmPkg = await pkg("dsh-llm");
const root = new (await pkg("cordis")).Context();

const msgText = m => typeof m?.content === "string"
  ? m.content
  : Array.isArray(m?.content)
    ? m.content.map(b => b?.text ?? "").join("")
    : "";

let seededMemoryId = "";
const llmCalls = [];
const mock = await mockProvider(call => {
  llmCalls.push({
    model: call.model,
    messages: call.messages.map(m => ({ role: m.role, text: msgText(m) })),
  });
  const allText = call.messages.map(msgText).join("\n");
  if (allText.includes("记忆提炼器")) {
    return JSON.stringify([{ kind: "preference", text: "主人原生窗口里明确表示晚饭喜欢少辣清淡", tags: ["#主人偏好"] }]);
  }
  if (allText.includes("晚饭偏好测试")) {
    return `我记得哦，按记忆#${seededMemoryId}你一向爱喝乌龙茶，而且记下你现在偏好少辣清淡啦。`;
  }
  return "work-session-reply";
}, () => ({ prompt_tokens: 21, completion_tokens: 9, total_tokens: 30, prompt_tokens_details: { cached_tokens: 10 } }));

const coordination = { provider: "probe-soul", model: "soul" };
const group_notes = { provider: "probe-processor", model: "processor" };

try {
  await mountDesktopServices(root, pkg, home, mock, coordination);
  const state = {
    ticks: 0,
    windows: [],
    todos: [todo("td_df046", { title: "提交 DF-046 方案 B 回归清单", ownership: "mine", priority: "high", due_at: "2026-12-25T10:00:00Z" })],
  };
  const implementation = plugin.createDafeiyuPlugin(() => ({
    ...factories(state),
    createSchedulerService: opts => state.scheduler = createSchedulerService(opts),
    createGatewayServer(opts) {
      state.bridge = opts.owner_chat_bridge;
      return {
        address: () => ({ port: 0 }),
        async start() {},
        async close() {},
      };
    },
  }));

  const fiber = root.plugin(implementation, {
    data_root: process.cwd(),
    owner_bearer_token: "synthetic-owner",
    clawbot_bearer_token: "synthetic-channel",
    gateway_port: 0,
    runner_interval_ms: 60000,
    group_notes,
    coordination,
  });
  await fiber.await();

  // 1. Verify GET /api/dafeiyu/soul-meta auth + response
  const base = "http://127.0.0.1:" + root.webServer.port;
  const anon = await fetch(base + "/api/dafeiyu/soul-meta");
  assert.equal(anon.status, 401, "anonymous /api/dafeiyu/soul-meta must return 401");
  const { cookie } = await exchangeAuthCookie(root, base);

  // Create Soul main session
  const mainRes = await fetch(base + "/api/dafeiyu/main-session", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ renew: false }),
  });
  assert.equal(mainRes.status, 200);
  const { session_id: soulSessionId } = await mainRes.json();
  assert.ok(soulSessionId, "expected Soul session_id");

  const metaRes = await fetch(base + "/api/dafeiyu/soul-meta", { headers: { cookie } });
  assert.equal(metaRes.status, 200);
  const meta = await metaRes.json();
  assert.equal(meta.session_id, soulSessionId);
  assert.equal(meta.preset_id, "dafeiyu-soul");
  assert.ok(typeof meta.persona_name === "string" && meta.persona_name.length > 0);
  assert.equal(typeof meta.active_proactive_count, "number");
  assert.equal(typeof meta.pending_draft_count, "number");

  // Seed one active living memory for recall + citation reinforcement verification
  const db = openStateDb(join(process.cwd(), "state.sqlite3"));
  const livingMem = new LivingMemory(db);
  const seeded = livingMem.remember({
    kind: "preference",
    text: "主人平时晚饭偏好喝温热的乌龙茶",
    tags: ["#主人偏好"],
    origin: "owner_said",
    status: "active",
    salience: 0.9,
  });
  seededMemoryId = seeded.id;
  assert.equal(livingMem.get(seededMemoryId)?.recall_count, 0);

  // 2. Verify native DSH slash commands (/today, /todo, /health) run at 0 LLM calls
  const soulResolved = await root.sessionController.resolveAgent(soulSessionId);
  assert.ok(!("error" in soulResolved), "resolve soul agent");
  const soulAgent = soulResolved.agent;
  const callsBeforeCmd = llmCalls.length;
  for (const [cmdName, expectedSub] of [
    ["today", "今天台账"],
    ["todo", "待办"],
    ["health", "系统健康体检"],
  ]) {
    const def = root.commands.find(soulAgent, cmdName);
    assert.ok(def, `native command /${cmdName} must be registered`);
    const out = await def.handler({ agent: soulAgent, rawInput: "" });
    assert.equal(out.kind, "success");
    assert.ok(out.text?.includes(expectedSub), `/${cmdName} output should include "${expectedSub}", got: ${out.text}`);
  }
  assert.equal(llmCalls.length, callsBeforeCmd, "native slash commands must consume 0 LLM calls");

  // 3. Send a native DSH `source.kind === "user"` message directly to Soul's session
  const callsBeforeSoul = llmCalls.length;
  soulAgent.followup(llmPkg.createUserMessage({
    content: [{ type: "text", text: "晚饭偏好测试：我最近晚饭喜欢少辣清淡，平时喝什么茶来着？" }],
    source: { kind: "user", requestId: "native-soul-req-1" },
  }));
  await soulAgent.whenIdle();
  await root.sessions.flush(soulAgent.session);

  // Verify the LLM call for Soul's native turn received Soul system prompt + living memory + presence
  const soulCall = llmCalls.slice(callsBeforeSoul).find(c => c.messages.some(m => m.text.includes("晚饭偏好测试")));
  assert.ok(soulCall, "expected Soul native turn LLM call");
  const soulSystemText = soulCall.messages.filter(m => m.role === "system").map(m => m.text).join("\n");
  const soulJoined = soulCall.messages.map(m => m.text).join("\n");
  assert.ok(soulSystemText.includes("大肥鱼"), "Soul native turn must receive Soul persona in system prompt");
  assert.ok(soulJoined.includes(seededMemoryId) && soulJoined.includes("乌龙茶"), "Soul native turn must receive agent/pre-step living memory recall");
  assert.ok(soulJoined.includes("北京时间") && soulJoined.includes("｜"), "Soul native turn must receive agent/pre-step presence line");
  assert.ok(soulAgent.session.log.some(e => e.type === "user/message" && e.data?.source?.kind === "dafeiyu-presence"), "Soul log should record dafeiyu-presence");
  assert.ok(soulAgent.session.log.some(e => e.type === "user/message" && e.data?.source?.kind === "dafeiyu-living-memory"), "Soul log should record dafeiyu-living-memory");

  // Verify citation reinforcement (markUsed) incremented recall_count on cited memory!
  await until(() => (livingMem.get(seededMemoryId)?.recall_count ?? 0) >= 1, 5000);
  assert.ok((livingMem.get(seededMemoryId)?.recall_count ?? 0) >= 1, "cited living memory must be reinforced after native Soul turn");

  // Verify post-turn harvestTurn proposed a pending_verify memory!
  await until(() => livingMem.list({ status: "pending_verify", limit: 10 }).some(m => m.text.includes("少辣清淡")), 5000);

  // Verify recordOwnerStep recorded Soul chat token metering for native `kind: "user"` turn!
  const bjDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const soulUsage = state.scheduler.listSoulChatSummary(bjDay);
  assert.ok(soulUsage.some(row => row.scope_key === soulSessionId && row.settled_tokens >= 30),
    "native Soul turn must be metered in sched_soul_chat_usage");

  // 4. Create a separate WORK session and verify ZERO Soul leakage!
  const { sessionId: workSessionId } = await root.sessionController.create({ cwd: process.cwd() });
  assert.notEqual(workSessionId, soulSessionId);
  const workResolved = await root.sessionController.resolveAgent(workSessionId);
  assert.ok(!("error" in workResolved), "resolve work agent");
  const workAgent = workResolved.agent;

  const callsBeforeWork = llmCalls.length;
  workAgent.followup(llmPkg.createUserMessage({
    content: [{ type: "text", text: "请帮我写一段 Python 排序函数（喝乌龙茶的时候看看）" }],
    source: { kind: "user", requestId: "native-work-req-1" },
  }));
  await workAgent.whenIdle();

  const workCall = llmCalls.slice(callsBeforeWork).find(c => c.messages.some(m => m.text.includes("Python 排序函数")));
  assert.ok(workCall, "expected Work session LLM call");
  const workSystemText = workCall.messages.filter(m => m.role === "system").map(m => m.text).join("\n");
  const workJoined = workCall.messages.map(m => m.text).join("\n");
  assert.ok(!workSystemText.includes("大肥鱼"), "Work session system prompt must NOT contain Soul persona");
  assert.ok(!workAgent.session.log.some(e => e.type === "user/message" && (e.data?.source?.kind === "dafeiyu-presence" || e.data?.source?.kind === "dafeiyu-living-memory")), "Work session must NOT receive Soul presence/memory injection");
  assert.ok(!workJoined.includes(seededMemoryId), "Work session must NOT receive Soul living memory injection");

  const workUsage = state.scheduler.listSoulChatSummary(bjDay).find(row => row.scope_key === workSessionId);
  assert.equal(workUsage, undefined, "Work session must NOT be metered as Soul chat usage");

  // Verify dafeiyu_* tools reject calls from Work session
  const visibleTools = root.tools.visible?.() ?? root.tools.view?.()?.visible;
  const overviewTool = visibleTools?.get?.("dafeiyu_overview");
  assert.ok(overviewTool, "dafeiyu_overview tool exists");
  await assert.rejects(
    async () => overviewTool.execute({}, { agent: { id: workSessionId } }),
    /请在大肥鱼主会话中使用台账工具/,
  );

  db.close();
  await fiber.dispose();
  console.log(JSON.stringify({
    ok: true,
    soul_session_id: soulSessionId,
    work_session_id: workSessionId,
    seeded_memory_id: seededMemoryId,
    soul_llm_calls: llmCalls.length,
    work_isolated: true,
  }));
} finally {
  try { await root.fiber.dispose(); } finally { await close(mock.server); }
}
