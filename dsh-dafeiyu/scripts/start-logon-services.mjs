import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const ids = ["astrbot", "wechat", "hindsight", "phone_adapter", "qq_onebot"];
const retryDelays = [1000, 2000, 4000, 8000, 15000, 20000, 30000, 30000];
const ok = row => ["started", "already_running"].includes(row.status);
const settled = row => ok(row) || row.status === "manual_stop";

// Keep free-form subprocess errors, account details and command lines out of the log.
function reason(row) {
  const detail = row.detail ?? "";
  if (row.id === "qq_onebot" && detail.includes("未连接"))
    return "disconnected=" + [6201, 6200].filter(port => detail.includes(port + " 未连接")).join(",");
  if (detail.includes("占用")) return "port_conflict=" + (detail.match(/\b\d{4,5}\b/)?.[0] ?? "unknown");
  if (/归属|相同入口/.test(detail)) return "instance_conflict";
  if (/配置|缺少/.test(detail)) return "configuration";
  if (/心跳/.test(detail)) return "waiting_heartbeat";
  if (/监听/.test(detail)) return "waiting_listener";
  if (/健康检查/.test(detail)) return "waiting_health";
  return row.status === "starting" ? "waiting_connection" : "start_or_probe_failed";
}

function gatewayListening() {
  return new Promise(resolve => {
    const socket = connect({ host: "127.0.0.1", port: 47321, timeout: 1000 });
    const finish = value => { socket.destroy(); resolve(value); };
    socket.once("connect", () => finish(true)).once("timeout", () => finish(false)).once("error", () => finish(false));
  });
}

async function checkQQClient() {
  const script = fileURLToPath(new URL("../../qq-adapter/ensure-snowluma.ps1", import.meta.url));
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", script, "-ClientOnly"],
    { windowsHide: true, timeout: 10000 });
}

async function checkWechatClient() {
  const script = fileURLToPath(new URL("../../wechat-adapter/start.ps1", import.meta.url));
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", script, "-Action", "logon-client"],
    { windowsHide: true, timeout: 15000 });
}

export async function startLogonServices(supervisor, {
  waits = retryDelays, sleep = delay, log = () => {}, now = Date.now,
  listening = gatewayListening, checkClient = checkQQClient, wechatClient,
} = {}) {
  const begin = now();
  let checkedClient = false;
  let wechatReady = !wechatClient;
  let rows;
  for (let attempt = 0; attempt <= waits.length; attempt++) {
    const { services } = await supervisor.inspect();
    const current = Object.fromEntries(services.map(row => [row.id, row]));
    const ready = current.gateway.running;
    const gateway = ready ? "ready" : await listening() ? "listening_health_failed" : "not_listening";
    log(`gateway port=47321 attempt=${attempt + 1} elapsed_ms=${now() - begin} ${gateway}`);
    async function ensure(id) {
      const row = current[id];
      if (row.manual_stop || (id === "qq_onebot" && current.astrbot.manual_stop && !row.running)) {
        log(id + " manual_stop");
        return { id, status: "manual_stop" };
      }
      if (id === "wechat" && !wechatReady) {
        try { await wechatClient(); wechatReady = true; log("wechat-client checked"); }
        catch { log("wechat-client check_failed"); }
      }
      let result;
      if (row.running) result = { id, status: "already_running" };
      else if (row.pid || row.status !== "stopped") result = { ...row, status: row.status === "starting" ? "starting" : "failed" };
      else {
        log(id + " launch");
        try { result = (await supervisor.ensure(id)).results[0]; }
        catch { result = { id, status: "failed" }; }
      }
      log(id + " " + result.status + (ok(result) ? "" : " " + reason(result)));
      return result;
    }
    // Both channels spool offline. A slow Desktop must not hold up capture.
    const astr = ensure("astrbot");
    const bridge = astr.then(result => {
      if (settled(result) || current.qq_onebot.running || current.qq_onebot.manual_stop) return ensure("qq_onebot");
      log("qq_onebot waiting_astrbot");
      return { id: "qq_onebot", status: "starting" };
    });
    rows = await Promise.all([astr, ...ids.slice(1, -1).map(ensure), bridge]);
    const qq = rows.at(-1);
    if (!checkedClient && now() - begin >= 45000 && ok(rows[0]) && !ok(qq) && qq.status === "starting") {
      checkedClient = true;
      try { await checkClient(); log("qq-client checked"); }
      catch { log("qq-client check_failed"); }
    }
    if (!wechatReady && !current.wechat.manual_stop) rows.push({ id: "wechat-client", status: "failed" });
    const missing = [...(ready ? [] : ["gateway"]), ...rows.filter(r => !settled(r)).map(r => r.id)];
    log(`attempt=${attempt + 1} pending=${missing.join(",") || "none"}`);
    if (!missing.length) return rows;
    if (attempt === waits.length) {
      if (!ready) rows.push({ id: "gateway", status: "failed" });
      break;
    }
    log("retry backoff_ms=" + waits[attempt]);
    await sleep(waits[attempt]);
  }
  return rows;
}

if (import.meta.main) {
  const file = join(process.env.LOCALAPPDATA, "Dafeiyu", "service-logs", "logon-startup.log");
  const log = line => appendFileSync(file, new Date().toISOString() + " " + line + "\n");
  try {
    const fromPlugin = createRequire(new URL("../packages/dsh-plugin/package.json", import.meta.url));
    const { createServiceSupervisor } = fromPlugin("@dafeiyu/dsh-plugin/service-supervisor");
    const supervisor = createServiceSupervisor({ clock: { now: () => new Date() }, settleMs: 3000, logonRepair: true });
    const rows = await startLogonServices(supervisor, { log, wechatClient: checkWechatClient });
    if (rows.some(row => !settled(row) && row.id !== "phone_adapter")) process.exitCode = 1;
    log("orchestration exit=" + (process.exitCode ?? 0));
  } catch (error) {
    log("orchestration failed " + error.name);
    process.exitCode = 1;
  }
}
