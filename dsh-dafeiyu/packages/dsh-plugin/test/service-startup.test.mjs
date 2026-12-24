import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createGatewayServer } from "@dafeiyu/gateway";
import { factories } from "./support.mjs";

const ids = ["astrbot", "qq_onebot", "wechat", "hindsight", "phone_adapter"];
const online = { running: true, status: "running", pid: 42, detail: "fixture" };
const stopped = { running: false, status: "stopped", detail: "fixture" };
const inventory = () => Object.fromEntries(ids.map(id => [id, online]));

// Bind the Windows adapter to a synthetic process inventory before loading the plugin.
// No scheduled-task command, local process scan or fixed-port HTTP request leaves the test.
const original = childProcess.execFile;
const fixtureExec = async (exe, args) => {
  if (exe === "powershell.exe") return { stdout: "True" };
  assert.equal(args.at(-1), "inspect");
  return { stdout: JSON.stringify(inventory()) };
};
childProcess.execFile = Object.assign(() => { throw Error("Expected promisified execFile"); },
  { [promisify.custom]: fixtureExec });
syncBuiltinESMExports();
const { createDafeiyuPlugin, createServiceSupervisor } = await import("../dist/index.js").finally(() => {
  childProcess.execFile = original;
  syncBuiltinESMExports();
});
const { startLogonServices } = await import("../../../scripts/start-logon-services.mjs");

test("repair respects stopped dependencies and never restores a minimized client to the foreground", async () => {
  const held = { ...stopped, manual_stop: true };
  const services = { ...inventory(), gateway: online, astrbot: held, qq_onebot: stopped, wechat: held };
  const calls = [];
  const panel = supervisor({ async inspect() { return { services }; }, async start(id) { calls.push(id); } });
  const opts = { waits: [], wechatClient: async () => calls.push("client-check") };
  const result = await startLogonServices(panel, opts);
  assert.deepEqual(result.filter(r => r.status === "manual_stop").map(r => r.id), ["astrbot", "wechat", "qq_onebot"]);
  assert.deepEqual(calls, []);
  services.wechat = { ...online, detail: "window_unavailable" };
  await startLogonServices(panel, opts);
  assert.deepEqual(calls, ["client-check"]);
});

test("hidden login wrapper retries early Node exit and a fresh delayed invocation survives orchestration failure",
  { skip: process.platform !== "win32" }, async t => {
    const dir = temporary(t);
    const source = fileURLToPath(new URL("../../../../qq-adapter/start-at-logon.ps1", import.meta.url));
    const script = join(dir, "login.ps1");
    const entry = join(dir, "fixture.mjs");
    mkdirSync(join(dir, "Dafeiyu/service-logs"), { recursive: true });
    writeFileSync(entry, `import fs from 'node:fs';
      if (process.env.FAIL_ALL) process.exit(9);
      if (!fs.existsSync('once')) { fs.writeFileSync('once','1'); process.exit(17); }`);
    const body = readFileSync(source, "utf8").replace(/\$node = Join-Path[^\n]+/, "$node = $env:FIXTURE_NODE")
      .replace(/\$entry = Join-Path[^\n]+/, "$entry = $env:FIXTURE_ENTRY")
      .replace("Start-Sleep -Seconds $wait", "Start-Sleep -Milliseconds 1")
      .replace("try { Start-DafeiyuDesktop }", "try { $null = 1 }")
      .replace("(Get-ScheduledTask -TaskName 'Dafeiyu-QQ-Logon').Settings.Enabled", "$true");
    assert.ok(body.includes("CreateNoWindow = $true") && !body.includes("try { Start-DafeiyuDesktop }"));
    writeFileSync(script, body);
    const run = (extra, ...args) => promisify(original)("powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
      { cwd: dir, windowsHide: true, timeout: 15000, env: { ...process.env, LOCALAPPDATA: dir,
        FIXTURE_NODE: process.execPath, FIXTURE_ENTRY: entry, ...extra } });
    await assert.rejects(run({ FAIL_ALL: "1" }), { code: 1 });
    await run({}, "-Recheck");
    const log = readFileSync(join(dir, "Dafeiyu/service-logs/logon-startup.log"), "utf8");
    assert.match(log, /logon round=3 services exit=9/);
    assert.match(log, /recheck round=1 services exit=17/);
    assert.match(log, /recheck round=2 services exit=0/);
  });

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "dfy-startup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const [port, expected] of [[undefined, 47321], [47329, 47329], [0, 0]]) {
  test("plugin listener and panel probe agree for gateway_port " + (port ?? "default"), async t => {
    const dir = temporary(t);
    let cleanup, gateway, requested;
    const routes = new Map();
    const ctx = {
      effect(fn) { cleanup = fn(); }, interval: () => () => {}, on() {}, logger: { warn() {} },
      tools: { register() {} }, connection: { fetch: { register(r) { routes.set(r.path, r); } } },
      schedule: { list: async () => [] }, sessions: { get() {} },
    };
    const hostApi = { defineTool: def => def };
    const plugin = createDafeiyuPlugin(() => ({
      ...factories({ windows: [] }), hostApi,
      createGatewayServer(opts) {
        requested = opts.port;
        // Bind only the real ephemeral listener. Fixed ports may belong to the daily host.
        gateway = expected === 0 ? createGatewayServer({ ...opts, port: 0 }) : {
          async start() {}, async close() {}, address: () => ({ host: opts.host, port: opts.port }),
        };
        return gateway;
      },
    }));
    const http = globalThis.fetch;
    const probes = [];
    t.mock.method(globalThis, "fetch", async (url, init) => {
      if (url.endsWith("/api/health")) {
        probes.push(url);
        if (expected === 0 && url === "http://127.0.0.1:" + gateway.address().port + "/api/health")
          return http(url, init);
        return Response.json({ service: "bf65-console", pid: process.pid });
      }
      if (url.endsWith(":47325/health"))
        return Response.json({ ok: true, service: "dafeiyu-phone-adapter", online: false });
      return Response.json({ status: "healthy", api_version: "1.1.0" });
    });
    try {
      await plugin.apply(ctx, {
        data_root: dir, wechat_work_dir: join(dir, "wechat"),
        owner_bearer_token: "fixture-owner", clawbot_bearer_token: "fixture-channel",
        ...(port === undefined ? {} : { gateway_port: port }),
      });
      assert.equal(requested, expected);
      const actual = gateway.address().port;
      assert.ok(actual > 0);
      const path = "/api/dafeiyu/services/status";
      const response = await routes.get(path).fetch(new Request("http://fixture" + path));
      assert.equal(response.status, 200);
      const { services } = await response.json();
      const gw = services.find(row => row.id === "gateway");
      assert.deepEqual(probes, ["http://127.0.0.1:" + actual + "/api/health"]);
      assert.equal(gw.endpoint, probes[0]);
      assert.equal(gw.running, true);
      assert.equal(gw.pid, process.pid);
      if (process.platform === "win32") {
        const phone = services.find(row => row.id === "phone_adapter");
        assert.equal(phone.running, true);
        assert.equal(phone.detail, "服务在线，手机未连接");
      }
    } finally { await cleanup?.(); }
  });
}

const supervisor = adapter => createServiceSupervisor({ adapter, settleMs: 0, clock: { now: () => new Date() } });
test("logon skips running companions, then the panel can retry a failed start", async () => {
  const services = { ...inventory(), gateway: online, wechat: stopped };
  const calls = [];
  const panel = supervisor({
    async inspect() { return { services, autostartEnabled: true }; },
    async start(id) {
      calls.push(id);
      if (calls.length === 1) throw new Error("not ready");
      services[id] = online;
    },
  });
  const rows = await startLogonServices(panel, { waits: [] });
  assert.deepEqual(rows.map(r => r.id), ["astrbot", "wechat", "hindsight", "phone_adapter", "qq_onebot"]);
  assert.deepEqual(rows.map(r => r.status), ["already_running", "failed", "already_running", "already_running", "already_running"]);
  assert.equal((await panel.ensure("wechat")).results[0].status, "started");
  assert.equal((await panel.ensure("wechat")).results[0].status, "already_running");
  assert.deepEqual(calls, ["wechat", "wechat"]);
});

test("slow Desktop, conflicting port and failed collector recover without relaunching healthy processes", async () => {
  const services = { ...inventory(), gateway: stopped, astrbot: { ...stopped, status: "failed", detail: "端口 6201 被占用" },
    qq_onebot: stopped, wechat: stopped };
  const calls = [], log = [];
  let elapsed = 0;
  const panel = supervisor({
    async inspect() { return { services, autostartEnabled: true }; },
    async start(id) {
      calls.push(id);
      if (id === "wechat" && !elapsed) throw Error("private-string");
      if (id === "qq_onebot") assert.ok(services.astrbot.running);
      services[id] = online;
    },
  });
  const rows = await startLogonServices(panel, { waits: [1000, 2000], now: () => elapsed,
    log: line => log.push(line), listening: async () => false,
    sleep: async ms => {
      elapsed += ms;
      if (elapsed === 1000) services.astrbot = stopped;
      if (elapsed === 3000) services.gateway = online;
    } });
  assert.deepEqual(calls, ["wechat", "astrbot", "wechat", "qq_onebot"]);
  assert.ok(rows.every(row => row.status === "already_running"));
  assert.ok(log.some(line => line.includes("elapsed_ms=3000 ready")));
  assert.ok(log.includes("astrbot failed port_conflict=6201"));
  assert.ok(!log.join("").includes("private-string"));
});

test("bounded retries report a blocked gateway and disconnected main, without duplicating SnowLuma", async () => {
  const services = { ...inventory(), gateway: stopped, qq_onebot: { ...online,
    running: false, status: "starting", detail: "主号 6201 未连接" } };
  const calls = [], log = [];
  const panel = supervisor({ async inspect() { return { services }; }, async start(id) { calls.push(id); } });
  let elapsed = 0;
  const rows = await startLogonServices(panel, { waits: [45000, 60000], now: () => elapsed,
    listening: async () => true, log: line => log.push(line), sleep: async ms => { elapsed += ms; },
    checkClient: async () => calls.push("client") });
  assert.deepEqual(calls, ["client"]);
  assert.equal(log.filter(line => line.endsWith("listening_health_failed")).length, 3);
  assert.ok(log.includes("qq_onebot starting disconnected=6201"));
  assert.deepEqual(rows.at(-1), { id: "gateway", status: "failed" });
});

test("a long-lived service releases the login caller's output pipes immediately",
  { skip: process.platform !== "win32" }, async t => {
    const dir = temporary(t);
    const python = process.env.CLAWBOT_PYTHON || join(process.env.APPDATA, "uv/tools/astrbot/Scripts/python.exe");
    const fixture = fileURLToPath(new URL("./startup-fixture.py", import.meta.url));
    const start = Date.now();
    try {
      await promisify(original)(python, ["-I", "-B", "-X", "utf8", fixture, dir, "streams", "fixture"],
        { windowsHide: true, timeout: 6000 });
      assert.ok(Date.now() - start < 6000);
      for (let i = 0; i < 60 && !existsSync(join(dir, "active")); i++)
        await new Promise(resolve => setTimeout(resolve, 50));
      assert.ok(existsSync(join(dir, "active")));
    } finally {
      writeFileSync(join(dir, "release"), "");
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  });

test("concurrent logon and panel requests launch one collector and leave the client running",
  { skip: process.platform !== "win32" }, async t => {
    const dir = temporary(t);
    const python = process.env.CLAWBOT_PYTHON || join(process.env.APPDATA, "uv/tools/astrbot/Scripts/python.exe");
    const fixture = fileURLToPath(new URL("./startup-fixture.py", import.meta.url));
    const run = promisify(original);
    const client = join(dir, "client");
    const collector = join(dir, "collector");
    writeFileSync(client, "running");
    const inspect = () => ({ services: { ...inventory(), gateway: online,
      wechat: existsSync(collector) ? online : stopped }, autostartEnabled: true });
    const calls = [];
    const command = async (action, id) => {
      calls.push([action, id]);
      await run(python, ["-I", "-B", "-X", "utf8", fixture, dir, action, id], { windowsHide: true, timeout: 15000 });
    };
    const adapter = { inspect: async () => inspect(), start: id => command("start", id), stop: id => command("stop", id) };
    const panel = supervisor(adapter);
    const [login, clicked] = await Promise.all([startLogonServices(supervisor(adapter)), panel.ensure("wechat")]);
    assert.equal(login.find(r => r.id === "wechat").status, "started");
    assert.equal(clicked.results[0].status, "started");
    assert.deepEqual(calls, [["start", "wechat"], ["start", "wechat"]]);
    assert.equal(readFileSync(join(dir, "launches"), "utf8"), "1");
    assert.equal((await panel.stop("wechat")).results[0].status, "stopped");
    assert.equal(existsSync(collector), false);
    assert.equal(readFileSync(client, "utf8"), "running");
    await command("repair", "wechat");
    assert.equal(existsSync(collector), false);
    await command("start", "wechat");
    assert.equal(existsSync(collector), true);
    assert.equal(readFileSync(join(dir, "launches"), "utf8"), "11");
  });
