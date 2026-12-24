import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { combineServiceHealth, createWindowsServiceAdapter } from "../dist/service-windows.js";

test("only logon metadata is cached and a control command invalidates it", async t => {
  if (process.platform !== "win32") return t.skip("Windows adapter");
  let time = 0, logon = 0, inspections = 0;
  t.mock.method(Date, "now", () => time);
  t.mock.method(globalThis, "fetch", async () => ({ ok: false }));
  const adapter = createWindowsServiceAdapter({}, async (_, args) => {
    if (args.includes("logon")) {
      if (++logon === 3) throw Error("task service unavailable");
      return { stdout: JSON.stringify({ autostartEnabled: logon === 1, recheck: null }) };
    }
    if (args.includes("inspect")) inspections++;
    const rows = Object.fromEntries(["astrbot", "qq_onebot", "wechat", "hindsight", "phone_adapter"]
      .map(id => [id, { running: false, status: "stopped", pid: null, detail: String(inspections) }]));
    return { stdout: JSON.stringify(rows) };
  });
  assert.equal((await adapter.inspect()).autostartEnabled, true);
  time = 14_999;
  assert.equal((await adapter.inspect()).services.wechat.detail, "2");
  assert.equal(logon, 1);
  time++;
  assert.equal((await adapter.inspect()).autostartEnabled, false);
  await adapter.stop("wechat");
  assert.equal((await adapter.inspect()).autostartEnabled, null);
  await adapter.start("wechat");
  assert.equal((await adapter.inspect()).autostartEnabled, false);
  assert.equal(logon, 4);
});

test("Windows ownership, heartbeat, safe termination and allowlist fixtures", () => {
  const fixture = fileURLToPath(new URL("./service-windows-fixtures.py", import.meta.url));
  execFileSync(process.platform === "win32" ? "py" : "python3",
    [...(process.platform === "win32" ? ["-3"] : []), "-B", fixture], { windowsHide: true, stdio: "pipe" });
});

test("HTTP health needs matching local listener and identity", () => {
  const base = "http://127.0.0.1:47325";
  const listening = { running: true, pid: 1234, status: "running", detail: "listening" };
  assert.equal(combineServiceHealth(listening, base, true, "phone disconnected").running, true);
  assert.equal(combineServiceHealth(listening, base, false, "wrong HTTP identity").status, "starting");
  assert.equal(combineServiceHealth({running: false, detail: "unknown listener"}, base, true, "").status, "failed");
  assert.equal(combineServiceHealth(listening, null, true, "").status, "failed");
});
