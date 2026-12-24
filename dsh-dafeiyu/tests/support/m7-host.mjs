import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createServer } from "node:net";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { FakeClock } from "@dafeiyu/contracts/testing";
import { fixtureModel } from "../../packages/brain/test/support.mjs";
import { mockHindsight } from "../../packages/memory/test/mock-hindsight.mjs";
import { mockProvider, close } from "./mock-provider.mjs";
import { mountDesktopServices } from "./native-services.mjs";
import { scenarios } from "./m7-scenarios.mjs";

const phase = process.argv[2], profile = process.cwd(), home = process.env.DSH_HOME;
assert.equal(profile, join(home, "profiles", "m7"));
assert.match(home, /[\\/]dafeiyu-m7-[^\\/]+[\\/]dsh-home$/);
const runtime = join(dirname(process.execPath), "resources", "app.asar", "dsh");
assert.equal(JSON.parse(readFileSync(join(runtime, "package.json"))).version, "0.2.1-rc.2");
const native = createRequire(join(runtime, "package.json")), local = createRequire(join(profile, "profile.cjs"));
const pkg = name => import(pathToFileURL(native.resolve("@deepseek-ai/" + name)));
const installed = name => import(pathToFileURL(local.resolve("@dafeiyu/" + name)));
const plugin = await installed("dsh-plugin"), brain = await installed("brain"), gateway = await installed("gateway");
const root = new (await pkg("cordis")).Context();
// Crash recovery reloads the default system clock, and DSH schedule fires on wall time.
// Calendar, retention and budget boundary cases use the same instant on every run.
const clock = phase.startsWith("T1-") || phase === "T5"
  ? { now: () => new Date() }
  : new FakeClock("2026-12-13T03:00:00.000Z");
const model = fixtureModel(), cleanup = [];
const hs = await mockHindsight({ after: cb => cleanup.push(cb) });
const env = { root, clock, hs, model, profile, phase, stall: false, stalls: 0 };
const mock = await mockProvider(async call => {
  const content = call.messages.at(-1).content;
  const prompt = typeof content === "string" ? content : content.map(b => b.text ?? "").join("");
  if (call.model === "processor" || call.messages[0].content === brain.processingSystemPrompts.coordination) {
    const slot = call.model === "processor" ? "group_notes" : "coordination";
    assert.ok(["system", "developer"].includes(call.messages[0].role));
    assert.equal(call.messages[0].content, brain.processingSystemPrompts[slot]);
    const { text } = await model.invoke(slot, prompt);
    if (phase !== "T5") return text;
    return text.replaceAll("2026-12-13T04:00:00.000Z", new Date(Date.now() + 3632000).toISOString());
  }
  if (env.stall) { env.stalls++; await delay(17000); }
  return "隔离主会话回执";
}, phase === "T2" ? { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18, prompt_tokens_details: { cached_tokens: 8 } } : undefined);
let state, fiber;
const coordination = { provider: "probe-soul", model: "soul" };
try {
  await mountDesktopServices(root, pkg, home, mock, coordination);
  // The observations are handles to the shipped implementations. Only wall time,
  // the external HTTP providers and the Windows toast sink are controlled.
  const config = {
    data_root: profile, gateway_port: 0, hindsight_url: hs.url, active_bank: "isolated-m7",
    ...(phase === "T8" && { extraction_mode: "default" }),
    legacy_banks: ["old-m7"], owner_bearer_token: "m7-owner", clawbot_bearer_token: "m7-channel",
    group_notes: { provider: "probe-processor", model: "processor" }, coordination,
    runner_interval_ms: phase.startsWith("T1-") ? 3600000 : 40
  };
  const overrides = {
    clock, notifyWindows: async () => { },
    createProcessingRunner(options) {
      env.services = options;
      env.runner = brain.createProcessingRunner(options);
      return env.runner;
    },
    createGatewayServer(options) { return env.gateway = gateway.createGatewayServer(options); }
  };
  // On restart exercise the unmodified production entry point, without a factory.
  const recovery = phase === "T1-recover";
  if (recovery) {
    const socket = createServer();
    await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
    config.gateway_port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
  }
  env.activationStarted = performance.now();
  fiber = root.plugin(recovery ? plugin : plugin.createDafeiyuPlugin(() => overrides), config);
  await fiber.await();
  const port = recovery ? config.gateway_port : env.gateway.address().port;
  const origin = "http://127.0.0.1:" + port;
  const panel = "http://127.0.0.1:" + root.webServer.port;
  const exchange = await fetch(root.connection.authenticatedUrl(panel + "/connect"), { redirect: "manual" });
  assert.equal(exchange.status, 302);
  const cookie = exchange.headers.getSetCookie()[0].split(";")[0];
  async function request(url, headers, body) {
    const res = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body)
    });
    const value = await res.json();
    assert.ok(res.ok, url + " " + JSON.stringify(value));
    return value;
  }
  env.api = (path, body) => request(panel + "/api/dafeiyu/" + path, { cookie, connection: "close" }, body);
  env.http = (path, body) => request(origin + "/api/" + path, {
    authorization: "Bearer " + (path.startsWith("clawbot/") ? "m7-channel" : "m7-owner")
  }, body);
  env.ingest = m => env.http("ingest/messages", m);
  const binding = await env.http("clawbot/binding", { account_id: "fixture-bot", owner_id: "fixture-owner" });
  const { agent } = await root.sessionController.resolveAgent(binding.session_id);
  env.tool = (name, args) => root.tools.get("dafeiyu_" + name).execute(args, { agent });
  env.ask = (id, text) => env.http("clawbot/message", {
    account_id: "fixture-bot", sender_id: "fixture-owner",
    message_id: id, chat_type: "private", text
  });
  state = new DatabaseSync(join(profile, "state.sqlite3"));
  env.rows = (sql, ...args) => state.prepare(sql).all(...args);
  env.exec = sql => state.exec(sql);
  env.until = async (check, ms = 30000) => {
    const end = performance.now() + ms;
    while (performance.now() < end) { if (await check()) return; await delay(20); }
    assert.fail("Timed out: " + check);
  };
  await scenarios[phase.split("-")[0]](env);
  await fiber.dispose();
  fiber = undefined;
  assert.equal(root.tools.get("dafeiyu_overview"), undefined);
  if (env.services) {
    assert.throws(() => env.services.state_db.runInTransaction(() => 0), /closed/i);
    assert.throws(() => env.services.archive.getRecord("qq-inbox", "closed"), /closed/i);
  }
  const witness = createServer();
  await new Promise((resolve, reject) => witness.once("error", reject).listen(port, "127.0.0.1", resolve));
  await new Promise(resolve => witness.close(resolve));
  console.log(phase + " passed");
} finally {
  state?.close();
  try { if (fiber) await fiber.dispose(); }
  finally { await root.fiber.dispose(); await close(mock.server); for (const cb of cleanup) await cb(); }
}
