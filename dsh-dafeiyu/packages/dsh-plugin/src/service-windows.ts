import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { LogonRecheck, ControllableServiceId, ServiceControlAdapter, ServiceProbe, ServiceSupervisorOptions } from "./service-supervisor.js";

export const DEFAULT_GATEWAY_PORT = 47321;
const execute = promisify(execFile);
const managed: ControllableServiceId[] = ["astrbot", "qq_onebot", "wechat", "hindsight", "phone_adapter"];
type Inventory = Record<ControllableServiceId, ServiceProbe>;
type Json = Record<string, unknown>;

function failed(detail: string): ServiceProbe {
  return { running: false, status: "failed", detail };
}

// The health port and exact listener must agree with the launch manifest.
function endpoint(configured: string | undefined, port: number) {
  const expected = "http://127.0.0.1:" + port;
  return (configured ?? expected).replace(/\/+$/, "") === expected ? expected : null;
}

async function readHealth(url: string): Promise<Json | null> {
  try {
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(1800) });
    return res.ok ? await res.json() as Json : null;
  } catch {
    return null;
  }
}

export function combineServiceHealth(process: ServiceProbe, base: string | null, healthy: boolean, detail: string): ServiceProbe {
  if (!base) return failed("端点与本机服务配置不符");
  const endpoint = base + "/health";
  if (process.status === "failed") return { ...process, endpoint };
  if (!process.pid && healthy) return { ...failed("服务响应正常，但尚未核实监听进程的归属"), endpoint };
  if (!process.running) return { ...process, endpoint };
  if (!healthy) return { ...process, status: "starting", running: false, detail: "进程已运行，等待健康检查", endpoint };
  return { ...process, endpoint, detail };
}

export function createWindowsServiceAdapter(options: ServiceSupervisorOptions, run = execute): ServiceControlAdapter {
  const root = options.projectRoot ?? fileURLToPath(new URL("../../../../", import.meta.url));
  const script = join(root, "dsh-dafeiyu", "scripts", "windows-services.py");
  // AstrBot's installed Python provides psutil and pywin32 for cwd, argv and
  // WinSta0 desktop control. Never infer ownership from an executable name.
  const python = join(process.env.APPDATA ?? "", "uv", "tools", "astrbot", "Scripts", "python.exe");
  const hs = endpoint(options.hindsightUrl, 18965);
  const ph = endpoint(options.phoneAdapterUrl, 47325);
  function configError(id: ControllableServiceId) {
    const local = process.env.LOCALAPPDATA;
    if (!local || process.platform !== "win32") return "需要 Windows 本机服务环境";
    const work = id === "wechat" ? options.wechatWorkDir : id === "phone_adapter" ? options.phoneWorkDir : undefined;
    const folder = id === "wechat" ? "wechat" : "phone";
    const expected = process.env["DAFEIYU_" + folder.toUpperCase() + "_DIR"] || join(local, "Dafeiyu", folder);
    if (work && resolve(work).toLowerCase() !== resolve(expected).toLowerCase()) {
      return "工作目录与本机服务配置不符";
    }
    if ((id === "hindsight" && !hs) || (id === "phone_adapter" && !ph)) return "端点与本机服务配置不符";
    return null;
  }
  async function command(action: "inspect" | "start" | "stop", id?: ControllableServiceId) {
    if (id !== undefined) {
      if (!managed.includes(id)) throw new Error("未知或只读的服务");
      const error = configError(id);
      if (error) throw new Error(error);
    }
    try {
      const op = action === "start" && options.logonRepair ? "repair" : action;
      const args = ["-I", "-X", "utf8", script, op, ...(id ? [id] : [])];
      const { stdout } = await run(python, args, { windowsHide: true, timeout: action === "inspect" ? 5000 : 25_000, encoding: "utf8" });
      return JSON.parse(stdout.trim()) as Inventory;
    } catch (err) {
      const e = err as { code?: string; stderr?: string };
      throw new Error(e.code === "ENOENT" ? "缺少 AstrBot 专用 Python 环境" :
        e.stderr?.trim().split(/\r?\n/).at(-1)?.slice(0, 220) || "Windows 服务管理器执行失败");
    } finally {
      if (action !== "inspect") cachedTask = undefined;
    }
  }

  // The task registration changes independently of the services. Avoid starting
  // a second process on every health-poll tick.
  type Logon = { autostartEnabled: boolean | null; recheck: LogonRecheck | null };
  let cachedTask: { expires: number; result: Promise<Logon> } | undefined;
  function autostart() {
    if (cachedTask && Date.now() < cachedTask.expires) return cachedTask.result;
    const result = run(python, ["-I", "-B", "-X", "utf8", script, "logon"],
      { windowsHide: true, timeout: 4000, encoding: "utf8" }).then(r => JSON.parse(r.stdout) as Logon)
      .catch(() => ({ autostartEnabled: null, recheck: null }));
    cachedTask = { expires: Date.now() + 15_000, result };
    return result;
  }
  async function probeService(id: ControllableServiceId, inventory: Promise<Inventory>): Promise<ServiceProbe> {
    const error = configError(id);
    if (error) return failed(error);
    if (id === "hindsight" && hs) {
      const [procs, health, version] = await Promise.all([inventory, readHealth(hs + "/health"), readHealth(hs + "/version")]);
      return combineServiceHealth(procs[id], hs, health?.status === "healthy" && version?.api_version === "1.1.0", "Hindsight 1.1.0 健康在线");
    }
    if (id === "phone_adapter" && ph) {
      const [procs, phone] = await Promise.all([inventory, readHealth(ph + "/health")]);
      return combineServiceHealth(procs[id], ph, phone?.service === "dafeiyu-phone-adapter" && phone.ok === true,
        phone?.online === true ? "服务在线，手机已连接" : "服务在线，手机未连接");
    }
    return (await inventory)[id];
  }
  function inventory(id?: ControllableServiceId) {
    return command("inspect", id).catch((error: Error) =>
      Object.fromEntries(managed.map(key => [key, failed(error.message)])) as Inventory);
  }
  return {
    inspectOne(id) { return probeService(id, inventory(id)); },
    async inspect() {
      const port = typeof options.gatewayPort === "function" ? options.gatewayPort() : options.gatewayPort ?? DEFAULT_GATEWAY_PORT;
      const gateway = port !== null && Number.isInteger(port) && port >= 1 && port <= 65535
        ? "http://127.0.0.1:" + port + "/api/health" : null;
      const allProcesses = inventory();
      const [rows, gw, logon] = await Promise.all([
        Promise.all(managed.map(async id => [id, await probeService(id, allProcesses)] as const)),
        gateway ? readHealth(gateway) : null, autostart(),
      ]);
      const gatewayProbe: ServiceProbe = gw?.service === "bf65-console"
        ? { running: true, status: "running", detail: "宿主健康检查正常", pid: Number.isSafeInteger(gw.pid) ? Number(gw.pid) : null }
        : { running: false, status: "failed", detail: "宿主健康检查未通过" };
      const procs = Object.fromEntries(rows) as Inventory;
      return { services: { ...procs, gateway: { ...gatewayProbe, endpoint: gateway } }, ...logon };
    },
    async start(id) { await command("start", id); },
    async stop(id) { await command("stop", id); },
  };
}
