import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { registerPanel } from "../dist/panel-api.js";
import { createServiceSupervisor } from "../dist/service-supervisor.js";

const ids = ["gateway", "astrbot", "qq_onebot", "wechat", "hindsight", "phone_adapter"];
function fixture(overrides = {}) {
  const calls = [];
  const states = Object.fromEntries(ids.map(id => [id, { running: id === "gateway", detail: "synthetic" }]));
  const adapter = {
    async inspect() { return { services: structuredClone(states), autostartEnabled: true,
      recheck: { enabled: true, delay_minutes: 5, last_run_at: null, last_result: null } }; },
    async start(id) { calls.push("start " + id); states[id] = { running: true, pid: 123, detail: "ready" }; },
    async stop(id) { calls.push("stop " + id); states[id] = { running: false, detail: "stopped" }; },
    ...overrides,
  };
  const supervisor = createServiceSupervisor({ adapter, clock: { now: () => new Date("2026-12-10T18:20:00.000Z") }, settleMs: 0 });
  return { supervisor, states, calls };
}

test("sweep and single start share locks, report confirmed readiness, and skip the read-only host", async () => {
  const { supervisor, states, calls } = fixture();
  states.astrbot.running = true;
  const before = await supervisor.inspect();
  assert.deepEqual(before.logon_recheck, { enabled: true, delay_minutes: 5, last_run_at: null, last_result: null });
  assert.equal(before.running_count, 2);
  assert.equal(before.required_count, 5);
  assert.equal(before.total_count, 6);
  assert.equal(before.services.every(s => s.checked_at === before.checked_at), true);
  assert.deepEqual(before.services.filter(s => !s.controllable).map(s => s.id), ["gateway"]);
  const [first, repeated, single] = await Promise.all([supervisor.ensure(), supervisor.ensure(), supervisor.ensure("wechat")]);
  assert.deepEqual(first, repeated);
  assert.equal(single.results[0].status, "started");
  assert.deepEqual(first.results.map(r => r.status), ["already_running", "started", "started", "started", "started"]);
  assert.deepEqual(calls.sort(), ["start hindsight", "start phone_adapter", "start qq_onebot", "start wechat"]);
  assert.equal(first.running_count, 6);
  assert.equal(first.all_ready, true);
  assert.equal((await supervisor.ensure()).results.every(r => r.status === "already_running"), true);
  assert.equal(calls.length, 4);
});

test("missing main account keeps the bridge controllable without counting it as ready", async () => {
  const { supervisor, states, calls } = fixture();
  await supervisor.ensure();
  states.qq_onebot = { running: false, pid: 12, status: "starting", detail: "主号 6201 未连接" };
  const snapshot = await supervisor.ensure("qq_onebot");
  assert.equal(snapshot.all_ready, false);
  assert.equal(snapshot.running_count, 5);
  assert.equal(snapshot.results[0].status, "starting");
  assert.equal(calls.filter(x => x === "start qq_onebot").length, 1);
  states.qq_onebot.running = true;
  states.qq_onebot.status = "running";
  assert.equal((await supervisor.inspect()).all_ready, true);
});

test("opposite actions run in request order, including a full start after an overlapping stop", async () => {
  const { supervisor, calls } = fixture();
  const [first, stopped, repeated, last] = await Promise.all([
    supervisor.ensure(), supervisor.stop("wechat"), supervisor.stop("wechat"), supervisor.ensure(),
  ]);
  assert.equal(first.results.find(r => r.id === "wechat").status, "started");
  assert.deepEqual(stopped.results, repeated.results);
  assert.equal(stopped.results[0].status, "stopped");
  assert.equal(last.results.find(r => r.id === "wechat").status, "started");
  assert.deepEqual(calls.filter(v => v.endsWith("wechat")), ["start wechat", "stop wechat", "start wechat"]);
  assert.equal((await supervisor.stop("wechat")).results[0].status, "stopped");
  assert.equal((await supervisor.stop("wechat")).results[0].status, "already_stopped");
});

test("a row action polls only its service before refreshing the final panel snapshot", async () => {
  const reads = [];
  const { supervisor, states } = fixture({
    async inspectOne(id) { reads.push(id); return structuredClone(states[id]); },
    async inspect() { reads.push("summary"); return { services: structuredClone(states), autostartEnabled: null }; },
  });
  assert.equal((await supervisor.ensure("wechat")).results[0].status, "started");
  assert.deepEqual(reads, ["wechat", "wechat", "summary"]);
  reads.length = 0;
  assert.equal((await supervisor.stop("wechat")).results[0].status, "stopped");
  assert.deepEqual(reads, ["wechat", "wechat", "summary"]);
});

test("unhealthy worker is not duplicated, failed probes never dispatch, and an offline phone does not block other services", async () => {
  const { supervisor, states, calls } = fixture();
  states.hindsight = { running: false, status: "starting", pid: 44, detail: "warming up" };
  states.phone_adapter = { running: false, status: "unconfigured", detail: "phone adapter not set up" };
  states.wechat = { running: false, status: "failed", detail: "process ownership unknown" };
  const { results } = await supervisor.ensure();
  assert.equal(results.find(r => r.id === "hindsight").status, "starting");
  assert.equal(results.find(r => r.id === "phone_adapter").status, "failed");
  assert.equal(results.find(r => r.id === "wechat").status, "failed");
  assert.deepEqual(calls.sort(), ["start astrbot", "start qq_onebot"]);
  assert.equal((await supervisor.stop("wechat")).results[0].status, "failed");
  assert.equal(calls.length, 2);
  assert.equal((await supervisor.stop("hindsight")).results[0].status, "stopped");
  states.wechat = { running: true, detail: "ready" };
  states.hindsight = { running: true, detail: "ready" };
  assert.equal((await supervisor.inspect()).all_ready, true);
});

test("commands without a confirmed effect return failed; exceptions release the service lock", async () => {
  let fail = true;
  const { supervisor, states } = fixture({
    async start() { if (fail) throw new Error("install missing"); },
    async stop() {},
  });
  const ensure = () => supervisor.ensure("wechat").then(r => r.results[0]);
  assert.deepEqual(await ensure(), { id: "wechat", status: "failed", detail: "install missing" });
  fail = false;
  assert.equal((await ensure()).status, "failed");
  states.wechat.running = true;
  assert.equal((await supervisor.stop("wechat")).results[0].status, "failed");
});

test("an unavailable process inventory reports unknown ownership and does not launch or stop anything", async () => {
  const { supervisor, calls } = fixture({ async inspect() { throw new Error("inventory unavailable"); } });
  const snapshot = await supervisor.inspect();
  assert.ok(snapshot.services.every(s => s.status === "failed" && s.detail.includes("inventory unavailable")));
  assert.equal((await supervisor.ensure()).results.every(r => r.status === "failed"), true);
  assert.equal((await supervisor.stop("wechat")).results[0].status, "failed");
  assert.deepEqual(calls, []);
});

test("Hindsight closes its dedicated database after API exit, and its pg_ctl refuses a different cluster", async () => {
  const { supervisor, states, calls } = fixture();
  states.hindsight = { running: false, cleanup_pending: true, detail: "dedicated database remains" };
  assert.equal((await supervisor.inspect()).services.find(row => row.id === "hindsight").cleanup_pending, true);
  assert.equal((await supervisor.stop("hindsight")).results[0].status, "stopped");
  states.hindsight.cleanup_pending = true;
  assert.equal((await supervisor.ensure("hindsight")).results[0].status, "started");
  assert.deepEqual(calls, ["stop hindsight", "start hindsight"]);
  const fixturePath = fileURLToPath(new URL("./hindsight-stop-fixture.py", import.meta.url));
  const windows = process.platform === "win32";
  execFileSync(windows ? "py" : "python3", [...(windows ? ["-3"] : []), "-B", fixturePath], { windowsHide: true });
});

function panelFixture() {
  const { supervisor, calls } = fixture();
  const routes = new Map();
  registerPanel({ connection: { fetch: { register(r) { routes.set(r.path, r); } } } }, {}, {}, {}, {}, undefined, undefined, undefined, supervisor);
  const call = async (name, body, method = "POST") => {
    const path = "/api/dafeiyu/services/" + name;
    const route = routes.get(path);
    assert.deepEqual(route.methods, [method]);
    return route.fetch(new Request("http://127.0.0.1" + path, { method, body: body === undefined ? undefined : JSON.stringify(body) }));
  };
  return { supervisor, calls, call };
}

test("DSH routes validate service IDs and reject command or path fields", async () => {
  const { supervisor, calls, call } = panelFixture();
  for (const id of ["gateway", "Weixin.exe", "constructor", "toString", "__proto__", 12, null]) {
    assert.equal((await call("stop", { service_id: id })).status, 400);
    assert.equal((await call("ensure-started", { service_id: id })).status, 400);
    await assert.rejects(supervisor.stop(id));
  }
  for (const bad of [{ service_id: "wechat", command: "any" }, { cwd: "any" }, [], null]) {
    assert.equal((await call("ensure-started", bad)).status, 400);
  }
  assert.equal((await call("stop", {})).status, 400);
  assert.deepEqual(calls, []);
});

test("DSH service panel reports all six services and starts or stops the five controllable services", async () => {
  const { call } = panelFixture();
  const json = async (...args) => {
    const response = await call(...args);
    assert.equal(response.status, 200);
    return response.json();
  };
  const status = () => json("status", undefined, "GET");
  assert.equal((await status()).services.length, 6);
  assert.equal((await json("ensure-started")).results.length, 5);
  const phone = { service_id: "phone_adapter" };
  assert.equal((await json("stop", phone)).results[0].status, "stopped");
  assert.equal((await status()).running_count, 5);
  assert.equal((await json("ensure-started", phone)).results[0].status, "started");
  assert.equal((await status()).running_count, 6);
  const repeated = await json("ensure-started", {});
  assert.deepEqual(repeated.results.map(r => [r.id, r.status]), ids.slice(1).map(id => [id, "already_running"]));
});
