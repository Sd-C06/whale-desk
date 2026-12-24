import { setTimeout as sleep } from "node:timers/promises";
import { invalid, nowUtcIso, type Clock } from "@dafeiyu/contracts";
import { createWindowsServiceAdapter } from "./service-windows.js";

const serviceNames = {
  gateway: "兼容网关",
  astrbot: "AstrBot（QQ / ClawBot）",
  qq_onebot: "QQ / SnowLuma",
  wechat: "微信 OCR 采集器",
  hindsight: "Hindsight 长期记忆",
  phone_adapter: "手机适配器",
} as const;
export type ServiceId = keyof typeof serviceNames;
export type ControllableServiceId = Exclude<ServiceId, "gateway">;
const ids = Object.keys(serviceNames) as ServiceId[];
const controllableIds = ids.filter(id => id !== "gateway");

export function controllableId(value: unknown): ControllableServiceId {
  if (value === "gateway") invalid("兼容网关由 DSH Desktop 托管，仅供查看");
  if (typeof value !== "string" || !Object.hasOwn(serviceNames, value)) invalid("未知服务 ID");
  return value as ControllableServiceId;
}

export type ServiceState = "running" | "stopped" | "starting" | "failed" | "unconfigured";
export interface ServiceProbe {
  manual_stop?: boolean;
  qq_ports?: { main: boolean; receiver: boolean };
  running: boolean;
  /** Owned dependency still running after its API exited. */
  cleanup_pending?: boolean;
  detail: string;
  pid?: number | null;
  endpoint?: string | null;
  status?: ServiceState;
}
export interface LogonRecheck {
  enabled: boolean;
  delay_minutes: number | null;
  last_run_at: string | null;
  last_result: number | null;
}
export interface ServiceControlAdapter {
  inspect(): Promise<{ services: Record<ServiceId, ServiceProbe>; autostartEnabled: boolean | null; recheck?: LogonRecheck | null }>;
  inspectOne?(id: ControllableServiceId): Promise<ServiceProbe>;
  start(id: ControllableServiceId): Promise<void>;
  stop(id: ControllableServiceId): Promise<void>;
}
export interface ServiceSupervisorOptions {
  logonRepair?: boolean;
  projectRoot?: string;
  gatewayPort?: number | (() => number | null);
  hindsightUrl?: string;
  phoneAdapterUrl?: string;
  wechatWorkDir?: string;
  phoneWorkDir?: string;
  clock: Clock;
  /** Verification window after dispatch (zero for isolated tests). */
  settleMs?: number;
  adapter?: ServiceControlAdapter;
}

export interface ServiceItemStatus {
  manual_stop?: boolean;
  qq_ports?: ServiceProbe["qq_ports"];
  id: ServiceId;
  cleanup_pending?: boolean;
  name: string;
  status: ServiceState;
  running: boolean;
  controllable: boolean;
  pid: number | null;
  endpoint: string | null;
  checked_at: string;
  detail: string;
  required: boolean;
}
export interface ServicesSnapshot {
  checked_at: string;
  autostart_enabled: boolean | null;
  autostart_task: string;
  logon_recheck?: LogonRecheck | null;
  running_count: number;
  total_count: number;
  required_count: number;
  all_ready: boolean;
  services: ServiceItemStatus[];
}
type Action = "start" | "stop";
type Outcome = "started" | "starting" | "already_running" | "stopped" | "already_stopped" | "failed";
export interface ServiceResult { id: ControllableServiceId; status: Outcome; detail: string }
export interface ServicesMutation extends ServicesSnapshot { results: ServiceResult[] }
export interface ServiceSupervisor {
  inspect(): Promise<ServicesSnapshot>;
  ensure(id?: ControllableServiceId): Promise<ServicesMutation>;
  stop(id: ControllableServiceId): Promise<ServicesMutation>;
}

export function createServiceSupervisor(options: ServiceSupervisorOptions): ServiceSupervisor {
  const adapter = options.adapter ?? createWindowsServiceAdapter(options);
  const settleMs = options.settleMs ?? 10_000;
  // Concurrent rows in one sweep share one CIM inventory and the same HTTP probes.
  let inventory: ReturnType<ServiceControlAdapter["inspect"]> | undefined;
  function probe() {
    return inventory ??= adapter.inspect().catch((error: unknown) => {
      const detail = "状态检查失败：" + (error instanceof Error ? error.message : String(error));
      const services = {} as Record<ServiceId, ServiceProbe>;
      for (const id of ids) services[id] = { running: false, status: "failed", detail };
      return { services, autostartEnabled: null, recheck: null };
    }).finally(() => { inventory = undefined; });
  }

  async function inspect(): Promise<ServicesSnapshot> {
    const { services: probes, autostartEnabled, recheck } = await probe();
    const checked_at = nowUtcIso(options.clock);
    const services = ids.map((id): ServiceItemStatus => {
      const p = probes[id];
      return {
        id, name: serviceNames[id], running: p.running, status: p.status ?? (p.running ? "running" : "stopped"),
        ...(p.cleanup_pending && !p.pid && !p.running ? { cleanup_pending: true } : {}),
        ...(p.qq_ports && { qq_ports: p.qq_ports }),
        ...(p.manual_stop && { manual_stop: true }),
        pid: p.pid ?? null, endpoint: p.endpoint ?? null, detail: p.detail, checked_at,
        controllable: id !== "gateway", required: id !== "phone_adapter",
      };
    });
    return {
      services, checked_at, total_count: services.length, running_count: services.filter(row => row.running).length,
      required_count: services.filter(row => row.required).length, all_ready: services.every(row => !row.required || row.running),
      autostart_task: "Dafeiyu-QQ-Logon", autostart_enabled: autostartEnabled, logon_recheck: recheck ?? null,
    };
  }

  async function apply(id: ControllableServiceId, action: Action, single: boolean): Promise<ServiceResult> {
    const result = (status: Outcome, detail: string) => ({ id, status, detail });
    const active = (p: ServiceProbe) => p.running || !!p.pid || p.status === "starting";
    try {
      const check = () => single && adapter.inspectOne ? adapter.inspectOne(id) : probe().then(p => p.services[id]);
      const before = await check();
      // A failed identity check or unknown inventory must never be interpreted as "stopped".
      if (before.status === "failed") return result("failed", before.detail);
      if (action === "start") {
        if (before.running) {
          if (before.manual_stop && !options.logonRepair) await adapter.start(id);
          return result("already_running", before.detail);
        }
        if (before.status === "unconfigured") return result("failed", before.detail);
        if (!active(before)) await adapter.start(id);
      } else {
        if (!active(before) && !before.cleanup_pending) {
          if (!before.manual_stop) await adapter.stop(id);
          return result("already_stopped", before.detail);
        }
        await adapter.stop(id);
      }
      const until = performance.now() + settleMs;
      for (;;) {
        const p = await check();
        if (p.status === "failed") return result("failed", p.detail);
        if (action === "start" && p.running) return result("started", p.detail);
        if (action === "stop" && !active(p) && !p.cleanup_pending) return result("stopped", p.detail);
        const remaining = until - performance.now();
        if (remaining <= 0) {
          if (action === "start" && active(p)) return result("starting", p.detail);
          return result("failed", action === "stop" ? "等待服务退出超时：" + p.detail : "启动后未检测到服务：" + p.detail);
        }
        await sleep(Math.min(600, remaining));
      }
    } catch (error) {
      return result("failed", error instanceof Error ? error.message : String(error));
    }
  }

  // Adjacent equal requests coalesce. Opposite requests run in arrival order for that service.
  const queue = new Map<ControllableServiceId, { action: Action; done: Promise<ServiceResult> }>();
  function enqueue(id: ControllableServiceId, action: Action, single: boolean): Promise<ServiceResult> {
    const previous = queue.get(id);
    if (previous?.action === action) return previous.done;
    const done = (previous?.done ?? Promise.resolve()).then(() => apply(id, action, single)).finally(() => {
      if (queue.get(id)?.done === done) queue.delete(id);
    });
    queue.set(id, { action, done });
    return done;
  }
  async function mutate(targets: ControllableServiceId[], action: Action): Promise<ServicesMutation> {
    const results = await Promise.all(targets.map(id => enqueue(id, action, targets.length === 1)));
    return { ...await inspect(), results };
  }
  let globalStart: Promise<ServicesMutation> | undefined;
  return {
    inspect,
    async ensure(id) {
      if (id !== undefined) return mutate([controllableId(id)], "start");
      if (globalStart) return globalStart;
      const current = mutate(controllableIds, "start").finally(() => {
        if (globalStart === current) globalStart = undefined;
      });
      globalStart = current;
      return current;
    },
    async stop(id) {
      const target = controllableId(id);
      globalStart = undefined; // A later full start must queue after this stop.
      return mutate([target], "stop");
    },
  };
}
