import { existsSync, lstatSync } from "node:fs";
import { extname, join } from "node:path";
import { invalid, nowUtcIso, toBeijingDate, type PolicySchedulerService } from "@dafeiyu/contracts";
import { beijing, type LivingSoul } from "../living-soul.js";
import type { SoulServices } from "../tools.js";
import type { SessionBridge, RoomActivityDetail } from "../session-bridge.js";
import type { ActivityManager } from "../activity-manager.js";
import { isInQuietHours, type RuntimeSettings } from "../settings.js";
import { assets, BedroomStore, fileAt, folder, mediaName, safeName, scenes, word, writeJson } from "./bedroom-store.js";
import { actions, builtinId, defaults, once, waiting, weathers } from "./bedroom-defaults.js";
import type { Bedroom, Behaviors, Flow, FlowNode, Trigger, Weather } from "./bedroom-types.js";
import {
  arbitrateRoomPose, isPhoneReplyToolLabel, isStudyToolLabel,
  type ActiveTask, type ArbitrationMemory, type RoomActivityTracker, type SwitchPriority,
} from "./room-activity.js";
import { ThemeLibrary } from "./theme-zip.js";

type Input = Record<string, unknown>;
const publicPoses = defaults().nodes;
const DESK_NEUTRAL_SRC = "scenes/pose-desk-neutral.webp";
const DESK_NEUTRAL_LABEL = "书桌小歇";
const DESK_NEUTRAL_STATUS = "在书桌边小歇";
const DESK_NEUTRAL_BUBBLE = "刚忙完一阵，在书桌边歇一会儿～";
const mediaTypes: Record<string,string> = {
  ".webp":"image/webp", ".png":"image/png", ".jpg":"image/jpeg", ".jpeg":"image/jpeg",
  ".mp4":"video/mp4", ".webm":"video/webm",
};
interface Dependencies extends Pick<SoulServices, "clock" | "ledger" | "db"> {
  bridge: Pick<SessionBridge, "sendPanelMessage" | "roomActivity"> & Partial<Pick<SessionBridge, "roomActivityDetail">>;
  scheduler: Pick<PolicySchedulerService, "listBacklogAlerts">;
  activities: Pick<ActivityManager, "listTasks">;
  settings: () => Pick<RuntimeSettings, "urgent_rules">;
  latestArchiveSeq?: ()=>number;
  living?: LivingSoul;
  deviceOperating?: ()=>boolean;
  activity?: RoomActivityTracker;
}
export function pickPose(config: Behaviors, live: { busy: boolean; tool:string|null; phone: boolean; urgent: number; quiet: boolean;
  late:boolean; signal:string|null; device:boolean; pose?:string }, iso: string) {
  const hhmm = beijing(Date.parse(iso)).slice(11,16);
  const tool = live.tool ?? "";
  const studying = live.busy && (live.pose==="study" || isStudyToolLabel(tool));
  const replying = live.busy && (live.pose==="phone" || isPhoneReplyToolLabel(tool));
  const match: Record<Trigger, boolean> = {
    urgent_notice: !!live.urgent, device_operating: live.device,
    memory_write: studying || (!live.busy && live.signal==="memory_write"),
    journal_settle: !live.busy && live.signal==="journal_settle",
    soul_busy: live.busy && !replying && !studying, phone_activity: live.phone || replying,
    time_range: true, quiet_hours: live.quiet, late_idle:live.late, idle: !live.busy && !live.phone && !live.urgent && !live.quiet,
  };
  for (const trigger of Object.keys(match) as Trigger[]) {
    if (!match[trigger]) continue;
    const rule = config.auto_rules.find(r => {
      if (!r.enabled || trigger !== r.trigger) return false;
      if (trigger !== "time_range") return true;
      const start = r.start_hhmm!, end = r.end_hhmm!;
      return start < end ? hhmm >= start && hhmm < end : hhmm >= start || hhmm < end;
    });
    if (rule) return rule;
    // A disabled work rule must not send a busy Soul to bed.
    if (trigger === "soul_busy" || trigger === "phone_activity") break;
  }
}

function node(flow: Flow, id: unknown) {
  return flow.nodes.find(n => n.id === id) ?? invalid("节点不存在，请重新选择");
}
function enter(state: Bedroom, target: FlowNode, now: number, say?: string) {
  state.prev_node_id = state.current_node_id;
  state.current_node_id = target.id;
  state.node_entered_at = now;
  state.node_advance_at = once(target) ? now + (target.duration_sec ?? (target.media_kind === "video" ? 120 : 5)) * 1000 : null;
  state.lamp = target.lamp_default ?? state.lamp;
  const text = say || target.prompt_bubble;
  state.bubble = text ? { text, until: now + 6000 } : null;
  delete state.route;
  delete state.route_say;
  delete state.route_trigger;
}
// Breadth-first traversal only through transition clips. Never detour through a stable pose.
function route(flow: Flow, from: string, to: string) {
  const queue = [[from]], seen = new Set([from]);
  for (const path of queue) {
    for (const edge of flow.edges) {
      if (edge.from !== path.at(-1) || seen.has(edge.to)) continue;
      if (edge.to === to) return [...path.slice(1), to];
      seen.add(edge.to);
      if (node(flow, edge.to).role === "transition") queue.push([...path, edge.to]);
    }
  }
  return [to];
}
function interact(state: Bedroom, flow: Flow, input: Input, now: number) {
  const action = String(input.action);
  const role = (name: string) => flow.nodes.find(n => n.role === name);
  const say = (text: string, seconds = 5) => { state.bubble = { text, until: now + seconds * 1000 }; };
  if (action === "visit") {
    if (!state.last_visit_at || now-state.last_visit_at>=30*60_000) state.visits++;
    state.last_visit_at = now;
  } else {
    state.last_interaction_at = now;
    state.manual_until = now + 90_000;
    if (action === "goto") enter(state, node(flow, input.node_id ?? input.spot), now);
    else if (action === "sleep" || action === "wake") enter(state, action === "sleep" && role("sleep") || waiting(flow), now);
    else if (action === "lamp") {
      if (input.on !== undefined && typeof input.on !== "boolean") invalid("请指定台灯开关");
      state.lamp = input.on ?? !state.lamp;
      say(state.lamp ? "留一盏暖暖的小灯～" : ["work","study"].includes(node(flow,state.current_node_id).role)
        ? "诶我还在写呢……（摸黑写字）" : "关好台灯啦～");
    } else if (action === "weather") {
      const value = input.weather ?? weathers[(weathers.indexOf(state.weather) + 1) % weathers.length];
      if (!weathers.includes(value as Weather)) invalid("请选择天气");
      state.weather = value as Weather;
      say(({ auto: "跟着北京时间看天色～", rain: "听着窗外雨声发会儿呆～", clear: "一起看星星吧！",
        snow: "下雪啦，窗外好安静…", day: "今天阳光真好～" })[state.weather]);
    } else if (action === "talk") {
      state.notes = [...state.notes, { at: now, text: word(input.text, "留言", 240) }].slice(-30);
      say("把你的留言钉在软木板上啦！");
    } else if (action === "bubble") {
      const ttl = Number(input.ttl_seconds ?? 6);
      if (!Number.isInteger(ttl) || ttl < 2 || ttl > 30) invalid("气泡时间为 2 至 30 秒");
      say(word(input.text, "气泡"), ttl);
    } else if (["pet", "poke", "feed", "play"].includes(action)) {
      const happy = role("action");
      if (happy) enter(state, happy, now);
      state.affection = Math.min(100, state.affection + 1);
      state.happiness = Math.min(100, state.happiness + 4);
      if (action === "feed") state.energy = Math.min(100, state.energy + 5);
      say(action === "pet" ? (input.long_press ? "唔，摸得好舒服……尾巴自己摇起来了～" : "嘿嘿，再摸摸我的头～") : action === "poke" ? "咦，你在戳我嘛？" :
        action === "feed" ? "啊呜，吃饱啦！" : "嘿嘿，谢谢主人陪我玩！");
    } else invalid("未知房间动作");
  }
  state.events = [...state.events, { at: now, action, node_id: state.current_node_id }].slice(-40);
}

export class FeiyuRoomService {
  readonly store: BedroomStore;
  readonly themes: ThemeLibrary;
  private statusText = "";
  private feedback: Bedroom["bubble"] = null;
  private counts?: { day: string; at: number; matters: number; todos: number; pending: number; backlog: number };
  private refreshed = 0;
  private nextAdvance = Infinity;
  private lastSeq?: number;
  private pingSeq = 0;
  private pingUntil = 0;
  private transient?: Bedroom;
  private latest?: { state: Bedroom; active: FlowNode; config: Flow; now: number; iso: string; visualPose?: "desk_neutral"; visualSince?: number; switchPriority: SwitchPriority };
  private wallpaperRefresh?: Promise<void>;
  private unread = 0;
  private lastActive?: number;
  private lateChecks = 0;
  private murmurAt = 0;
  private arbMemory: ArbitrationMemory = { deskIdleSince: null, phoneDwellUntil: 0, hadRunningPhone: false };
  private switchPriority: SwitchPriority = "normal";

  constructor(dataRoot: string, private readonly deps: Dependencies) {
    this.store = new BedroomStore(join(dataRoot, "feiyu-room"));
    this.themes = new ThemeLibrary(this.store);
    this.lastSeq = deps.latestArchiveSeq?.();
    this.murmurAt = this.now()+15*60_000;
  }
  private now() { return Date.parse(nowUtcIso(this.deps.clock)); }
  saveFlow(flow: Flow, reset = false) {
    const before = this.store.read();
    const state = this.store.state(before, this.now());
    const config = this.store.save(flow);
    const current = config.nodes.find(n => n.id === state.current_node_id);
    const prior = node(before, state.current_node_id);
    if (reset || !current || current.src !== prior.src || once(current) !== once(prior) || current.duration_sec !== prior.duration_sec) {
      enter(state, reset || !current ? waiting(config) : current, this.now());
      state.manual_until = 0;
      this.feedback = null;
      this.refreshed = 0;
      state.prev_node_id = null;
    } else if (JSON.stringify(before.edges) !== JSON.stringify(config.edges)) { delete state.route; delete state.route_say; delete state.route_trigger; }
    writeJson(this.store.statePath, state);
    this.arbMemory = { deskIdleSince: null, phoneDwellUntil: 0, hadRunningPhone: false };
    this.switchPriority = "normal";
    this.latest = undefined;
    return config;
  }
  // Keep full ledger records and source references out of the room and its saves.
  private board(iso: string, now: number) {
    const day = toBeijingDate(iso);
    if (!this.counts || day !== this.counts.day || now - this.counts.at >= 15_000) {
      const { ledger, scheduler } = this.deps;
      this.counts = { day, at: now,
        matters: ledger.getDailyOverview(day).matters.filter(m => m.status === "active").length,
        todos: ledger.listTodos({ status: "open", ownership: "mine" }).length,
        pending: ledger.listPendingMemories().length, backlog: scheduler.listBacklogAlerts().length };
    }
    return this.counts;
  }
  private async refresh(input?: Input, ended?: Input, background=false) {
    const soul: RoomActivityDetail = this.deps.bridge.roomActivityDetail
      ? await this.deps.bridge.roomActivityDetail().catch((): RoomActivityDetail => ({ busy: false, tool: null, foreground: false, channel: null, unavailable: true }))
      : await this.deps.bridge.roomActivity().then(r => ({
          busy: r.busy, tool: r.tool,
          ...("pose" in r && r.pose ? { pose: r.pose as RoomActivityDetail["pose"] } : {}),
          foreground: false, channel: null as RoomActivityDetail["channel"],
        })).catch((): RoomActivityDetail => ({ busy: false, tool: null, foreground: false, channel: null, unavailable: true }));
    const now = this.now(), iso = new Date(now).toISOString();
    const saved = existsSync(this.store.statePath);
    const persist = !background || saved;
    const config = this.store.read(persist);
    const task = this.deps.activities.listTasks().find(t => t.status === "running");
    const urgentRow = this.deps.db.runInTransaction(tx => tx.prepare(
      "SELECT count(*) AS n, COALESCE(max(rowid), 0) AS max_id FROM notify_desktop_items WHERE urgency='urgent' AND read_at IS NULL").get());
    const urgent = Number(urgentRow?.n ?? 0);
    const urgentMaxId = Number(urgentRow?.max_id ?? 0);
    const quiet = isInQuietHours(this.deps.settings().urgent_rules, iso);
    const state = !saved && this.transient && config.nodes.some(n=>n.id===this.transient?.current_node_id)
      ? this.transient : this.store.state(config, now);
    if (state.bubble && state.bubble.until <= now) state.bubble = null;
    const current = node(config, state.current_node_id);
    const hhmm = beijing(now).slice(11,16);
    const isNightWindow = hhmm >= "23:30" || hhmm < "07:00";
    // Restore real historical activity on startup from saved state (never reset lastActive to now or use auto node_entered_at/updated_at).
    if (this.lastActive === undefined) {
      if (saved) {
        const persisted = Math.max(state.last_active_at ?? 0, state.last_interaction_at ?? 0);
        if (persisted > 0) {
          this.lastActive = persisted;
        } else if (current.role === "sleep" && isNightWindow) {
          this.lastActive = Math.min(state.node_entered_at, now) - 41 * 60_000;
        } else {
          this.lastActive = state.updated_at;
        }
        if (current.role === "sleep" && isNightWindow && now - this.lastActive > 40 * 60_000) {
          this.lateChecks = 2;
        }
      } else {
        this.lastActive = now;
        state.last_active_at = now;
      }
    } else if (state.last_interaction_at !== undefined) {
      this.lastActive = Math.max(this.lastActive, state.last_interaction_at);
    }
    const seq = this.deps.latestArchiveSeq?.();
    if (seq !== undefined) {
      if (this.lastSeq !== undefined && seq>this.lastSeq) {
        this.pingSeq++;
        this.pingUntil=now+5500;
        this.unread+=seq-this.lastSeq;
      }
      this.lastSeq=seq;
    }
    if ((input?.action==="goto" && input.node_id==="bed_phone") || (input?.action==="quick" && input.id==="phone")) this.unread=0;

    const tracked = this.deps.activity?.snapshot(now);
    const runningTasks: ActiveTask[] = tracked ? [...tracked.running] : [];
    const pulseTasks: ActiveTask[] = tracked ? [...tracked.pulses] : [];
    const signal = this.deps.living?.recentSignal(now) ?? null;
    if (!this.deps.activity && (signal === "memory_write" || signal === "journal_settle")) {
      pulseTasks.push({ id: "legacy:" + signal, kind: "study", trigger: signal, foreground: false, startedAt: now });
    }
    if (soul.busy) {
      const studyTool = soul.pose === "study" || (!this.deps.bridge.roomActivityDetail && isStudyToolLabel(soul.tool));
      const phoneTool = soul.pose === "phone" || isPhoneReplyToolLabel(soul.tool);
      if (studyTool) {
        runningTasks.push({ id: "soul:study", kind: "study", trigger: "memory_write", foreground: soul.foreground, startedAt: now, label: soul.tool ?? undefined });
      } else if (phoneTool) {
        runningTasks.push({ id: "soul:phone", kind: "phone", trigger: "phone_activity", foreground: false, startedAt: now, label: soul.tool ?? undefined });
      } else {
        runningTasks.push({ id: "soul:work", kind: "work", trigger: "soul_busy", foreground: soul.foreground, startedAt: now, label: soul.tool ?? undefined });
      }
    }
    if (task) {
      runningTasks.push({ id: "activity:phone", kind: "phone", trigger: "phone_activity", foreground: false, startedAt: now, label: task.goal });
    }
    const device = this.deps.deviceOperating?.() ?? false;
    if (device) {
      runningTasks.push({ id: "device:operating", kind: "work", trigger: "device_operating", foreground: true, startedAt: now });
    }
    const prevAlert = state.alert_seen;
    let alertBackfilled = false;
    if (!urgent) delete state.alert_seen;
    else if (state.alert_seen && state.alert_seen.last_id === undefined && urgentMaxId > 0) {
      // Backfill rowid baseline for legacy bedroom-state.json saves so subsequent 2->1->2 alerts trigger reliably.
      state.alert_seen = { ...state.alert_seen, last_id: urgentMaxId };
      alertBackfilled = true;
    }
    const alertEligible = urgent > 0 && (
      !state.alert_seen ||
      urgent > state.alert_seen.count ||
      (urgentMaxId > 0 && state.alert_seen.last_id !== undefined && urgentMaxId > state.alert_seen.last_id) ||
      now >= state.alert_seen.again
    );
    const alertActive = urgent > 0 && !!state.alert_seen && !alertEligible && now < state.alert_seen.until;
    if (alertEligible || alertActive) {
      runningTasks.push({ id: "urgent:notice", kind: "alert", trigger: "urgent_notice", foreground: false, startedAt: now });
    }

    const hasTrackedPhone = runningTasks.some(t => t.kind === "phone");
    const hasTrackedStudy = runningTasks.some(t => t.kind === "study") || pulseTasks.some(t => t.kind === "study");
    const hasTrackedDevice = runningTasks.some(t => t.trigger === "device_operating");
    const busy = runningTasks.some(t => t.kind !== "alert") || pulseTasks.length > 0;
    const hasManualInput = !!input && input.action !== "visit";
    const prevLastActive = state.last_active_at;
    if (busy || hasManualInput) {
      this.lastActive=now;
      state.last_active_at=now;
      this.murmurAt=now+15*60_000;
    }
    const late = isNightWindow && now-this.lastActive>40*60_000;
    this.lateChecks = late ? this.lateChecks+1 : 0;
    const live = { busy: soul.busy, tool: soul.tool, phone: hasTrackedPhone, urgent, quiet,
      late:this.lateChecks>=2, signal, device: hasTrackedDevice, pose: soul.pose };
    const elapsed = Math.max(0, now - state.updated_at);
    // On a pose change settle the fractional minute under the previous role.
    let dirty = !saved || elapsed >= 60_000 || prevAlert !== state.alert_seen || alertBackfilled || prevLastActive !== state.last_active_at;
    if (elapsed > 0) {
      const hours = elapsed / 3600_000;
      const effRole = this.arbMemory.visualPose === "desk_neutral" ? "wait" : current.role;
      state.energy = Math.max(0, Math.min(100, state.energy + hours * (effRole === "sleep" ? 6 : effRole === "wait" ? 1 : -3)));
      state.happiness = Math.max(0, state.happiness - hours * .5);
      state.updated_at = now;
    }
    const prevVisualPose = this.arbMemory.visualPose;
    const manual = now < state.manual_until || hasManualInput;
    const initialWait = !state.prev_node_id && current.role === "wait" && !this.refreshed;
    const stayed = initialWait || now - state.node_entered_at >= 4000;
    const decision = arbitrateRoomPose({
      now, iso, flow: config, current, enteredAt: state.node_entered_at,
      initialWait, manual, quiet, late: this.lateChecks >= 2,
      running: runningTasks, pulses: pulseTasks, memory: this.arbMemory,
    });
    this.arbMemory = decision.nextMemory;
    this.switchPriority = decision.priority;
    const due = state.node_advance_at !== null && now >= state.node_advance_at;
    const finished = ended && ended.node_id === current.id && (ended.node_entered_at === undefined || ended.node_entered_at === state.node_entered_at);
    let arrivedTrigger: Trigger | null = null;
    if (once(current) && (due || finished)) {
      const path = state.route?.slice() ?? [];
      const savedRouteSay = state.route_say;
      const savedRouteTrigger = state.route_trigger;
      const id = path.shift() || config.edges.find(e => e.from === current.id)?.to || waiting(config).id;
      const say = path.length ? undefined : (savedRouteSay ?? (decision.targetNodeId === id ? decision.ruleSay : undefined));
      if (!path.length && savedRouteTrigger) arrivedTrigger = savedRouteTrigger;
      // When a one-shot alert node finishes naturally, close its display window while keeping the 10m cooldown.
      if (current.role === "alert" && state.alert_seen && state.alert_seen.until > now) {
        state.alert_seen = { ...state.alert_seen, until: now };
      }
      enter(state, node(config, id), now, say);
      if (path.length) {
        state.route = path;
        if (savedRouteSay) state.route_say = savedRouteSay;
        if (savedRouteTrigger) state.route_trigger = savedRouteTrigger;
      }
      dirty = true;
    } else if (decision.shouldSwitch && !once(current) && !hasManualInput) {
      const path = route(config, current.id, decision.targetNodeId);
      enter(state, node(config, path.shift()), now, path.length ? undefined : decision.ruleSay);
      if (path.length) {
        state.route = path;
        if (decision.ruleSay) state.route_say = decision.ruleSay;
        if (decision.selectedTrigger) state.route_trigger = decision.selectedTrigger;
      }
      dirty = true;
    }
    // Stamp urgent_notice 8s display window ONLY when actually entering/holding the alert target (including after custom transitions).
    const enteredAlert = arrivedTrigger === "urgent_notice" ||
      (decision.selectedTrigger === "urgent_notice" && state.current_node_id === decision.targetNodeId);
    if (!hasManualInput && urgent && enteredAlert && alertEligible) {
      state.alert_seen = { count: urgent, last_id: urgentMaxId, until: now + 8000, again: now + 600_000 };
      dirty = true;
    }
    const returning = input?.action==="visit" && !!state.last_visit_at && now-state.last_visit_at>7200_000;
    let command: string | undefined;
    if (input) {
      if (hasManualInput) {
        // Unify effective visual lamp toggle (false -> true) for both direct lamp hotspot and bottom-bar quick button.
        const isLampToggle = (input.action === "lamp" && input.on === undefined) ||
          (input.action === "quick" && config.quick_actions.find(q => q.id === (input.id ?? input.quick_id))?.action === "lamp");
        if (isLampToggle && prevVisualPose === "desk_neutral") state.lamp = false;
        this.feedback = null;
        this.arbMemory = { ...this.arbMemory, deskIdleSince: null, visualPose: undefined, visualSince: undefined };
        this.switchPriority = "manual";
      }
      if (input.action === "quick") {
        const q = config.quick_actions.find(q => q.id === (input.id ?? input.quick_id)) ?? invalid("找不到快捷按钮");
        if (q.node_id) interact(state, config, { action: "goto", node_id: q.node_id }, now);
        if (q.action) interact(state, config, { action: q.action, text: q.say }, now);
        if (q.say && q.action !== "talk") interact(state, config, { action: "bubble", text: q.say }, now);
        state.manual_until = now + 90_000;
        command = q.send_to_soul;
      } else interact(state, config, input, now);
      dirty = true;
    }
    let active = node(config, state.current_node_id);
    if (!busy && !urgent && !quiet && active.role==="wait") {
      const date = beijing(now).slice(0,10);
      const phase = hhmm>="07:00" && hhmm<"10:30" ? "morning" : hhmm>="23:30" ? "night" : "";
      const greeting = date+phase;
      let line = "";
      if (returning && !manual) {
        line = "你回来啦～";
        const welcome = config.nodes.find(n=>n.id==="desk_alert" && n.media_kind==="builtin");
        if (welcome && config.auto_sync && stayed) {
          enter(state,welcome,now,line);
          active=welcome;
        }
      }
      else if (!background && this.deps.living && phase && state.greeted!==greeting && this.deps.living.settings().life_rhythm_room_bubbles &&
          !manual && (!input || input.action==="visit") && (!state.bubble || input?.action==="visit")) {
        line = phase==="morning" ? "早呀，昨晚睡得还行～今天有 " + this.board(iso,now).matters + " 项安排。" : "夜深啦，手账合上，留一盏小灯。晚安～";
        state.greeted=greeting;
      } else if (!background && this.deps.living && now>=this.murmurAt && !manual && !state.bubble) {
        const board=this.board(iso,now);
        line = ["还有 " + board.todos + " 件待办，我先守着。","今天有 " + board.matters + " 件事，数完刚好伸个懒腰。","有 " + board.pending + " 条记忆等着核对呢。"][Math.floor(now/900_000)%3];
        this.murmurAt=now+15*60_000;
      }
      if (line) { state.bubble={text:line,until:now+6000}; dirty=true; }
    }
    // Derive effective visual pose/lamp/role AFTER all switches (including long-absence welcome).
    const visualPose = now < state.manual_until || hasManualInput || active.id !== current.id ? undefined : decision.visualPose;
    const visualSince = visualPose ? decision.visualSince : undefined;
    const effectiveLamp = visualPose === "desk_neutral" ? false : state.lamp;
    const effectiveRole = visualPose === "desk_neutral" ? "wait" : active.role;
    const effectiveSrc = visualPose === "desk_neutral" ? DESK_NEUTRAL_SRC : active.src;
    if (persist) this.deps.living?.observe(effectiveRole,state.weather,hasManualInput);
    if (this.deps.living) state.energy = this.deps.living.life.energy;
    state.mood = effectiveRole === "sleep" ? "安睡" : effectiveRole === "action" ? "开心" : state.energy < 30 ? "有点累" :
      effectiveRole === "work" || effectiveRole === "study" ? "专注" : effectiveRole === "alert" ? "挂心" : "平静";
    if (this.deps.living && effectiveRole === "wait") state.mood = this.deps.living.life.mood_label;
    const statusText = visualPose === "desk_neutral" ? DESK_NEUTRAL_STATUS
      : soul.busy ? (soul.tool ? "正在" + soul.tool : "正在思考回复…")
      : task ? "手机 · " + task.goal.slice(0, 48)
      : hasTrackedPhone ? "正在整理群聊速记"
      : urgent ? "有 " + urgent + " 条要紧提醒"
      : (hasTrackedStudy && active.role === "study") ? "在灯下写手账"
      : quiet ? "免打扰时段" : soul.unavailable ? "主会话暂时不可用" : "";
    this.statusText = statusText || "在家休息";
    if (persist && dirty) writeJson(this.store.statePath, state);
    this.transient = persist ? undefined : state;
    this.latest = { state, active, config, now, iso, visualPose, visualSince, switchPriority: this.switchPriority };
    this.refreshed = now;
    this.nextAdvance = state.node_advance_at ?? Infinity;
    return { state, config, active, iso, now, command, visualPose, visualSince, effectiveLamp, effectiveSrc,
      switchPriority: this.switchPriority,
      live: { ...live, statusText: this.statusText,
        manual: now < state.manual_until, rule_id: now < state.manual_until ? null : decision.ruleId } };
  }
  async background() {
    const now = this.now();
    if ((now >= this.nextAdvance || now - this.refreshed >= 4500) && existsSync(this.store.statePath)) await this.refresh(undefined,undefined,true);
  }
  async wallpaperSnapshot() {
    if (!this.latest || this.now()-this.latest.now >= 1500) {
      this.wallpaperRefresh ??= this.refresh(undefined,undefined,true).then(()=>{}).finally(()=>{this.wallpaperRefresh=undefined;});
      await this.wallpaperRefresh;
    }
    const { state, active, config, now, iso, visualPose, visualSince, switchPriority } = this.latest!;
    const { matters, todos, pending, backlog } = this.board(iso,now);
    const living = this.deps.living;
    const neutral = visualPose === "desk_neutral";
    const pose = neutral ? undefined : publicPoses.find(n=>n.role===active.role);
    const effectiveSrc = neutral ? DESK_NEUTRAL_SRC : active.src;
    const [group,file] = effectiveSrc.split("/");
    const media = new URLSearchParams({ file });
    if (group === "videos") media.set("theme", config.theme_id);
    if (group === "scenes") media.set("theme", builtinId);
    // Room bubbles, task goals, tool names, notes and replies may contain private text.
    // Derive public prose from a fixed pose vocabulary, never from the current dialogue.
    return {
      ok:true, enabled:true, online:true, service:"dafeiyu-wallpaper",
      theme_id:config.theme_id, theme_name:config.theme_name, node_id:active.id,
      node_label:neutral ? DESK_NEUTRAL_LABEL : active.label,
      ...(neutral ? { visual_pose: "desk_neutral" as const, visual_since: visualSince ?? now } : {}),
      switch_priority: switchPriority,
      role:neutral ? "wait" : active.role, media_kind:neutral ? "builtin" : active.media_kind,
      src:effectiveSrc, media_url:"/api/wallpaper/media?"+media,
      lamp:neutral ? false : state.lamp, weather:state.weather, mood:living?.life.mood ?? 50, mood_label:state.mood,
      energy:state.energy, affection:state.affection, status_text:neutral ? DESK_NEUTRAL_STATUS : (pose?.label ?? "切换场景"),
      bubble:config.show_bubble ? (neutral ? DESK_NEUTRAL_BUBBLE : (pose?.prompt_bubble ?? "")) : "",
      phone_ping_seq:this.pingSeq, phone_ping_until:this.pingUntil, unread:this.unread,
      counts:{ matters, todos, pending, backlog },
      senses:living?.senses.status(now).map(({sense,state})=>({sense,state})) ?? [],
      diary_preview:living?.wallpaperDiary() ?? "", crossfade_ms:config.crossfade_ms, now,
    };
  }
  wallpaperMedia(file: string, theme?: string) {
    try {
      const name = mediaName(file);
      if (theme !== undefined) safeName(theme);
      const root = lstatSync(this.store.root,{throwIfNoEntry:false});
      if (root && !root.isDirectory()) return null;
      let path = theme === undefined ? fileAt(this.store.custom(),name)
        : theme === builtinId ? null : this.store.path("videos/"+name,theme);
      if (!path && (theme === undefined || theme === builtinId) && scenes.includes("scenes/"+name))
        path = fileAt(folder(assets,"scenes"),name);
      return path ? { path, content_type:mediaTypes[extname(name).toLowerCase()] } : null;
    } catch { return null; }
  }
  private bubble(state: Bedroom, now: number) {
    return this.feedback && now < this.feedback.until ? this.feedback : state.bubble;
  }
  async home(input?: Input, ended?: Input) {
    let view = await this.refresh(input, ended);
    if (view.command) { await this.chat({ text: view.command }); view = await this.refresh(); }
    const { state, config, active, live, now, iso, visualPose, visualSince, effectiveLamp, effectiveSrc, switchPriority } = view;
    const { matters, todos, pending, backlog } = this.board(iso, now);
    return { home: { ...state, lamp: effectiveLamp,
      ...(visualPose ? { visual_pose: visualPose, visual_since: visualSince, visual_src: effectiveSrc } : {}),
      switch_priority: switchPriority,
      bubble: this.bubble(state, now), now, config, node: active, live_status: live,
      phone_ping_seq:this.pingSeq, phone_ping_until:this.pingUntil, unread:this.unread, life:this.deps.living?.life, senses:this.deps.living?.senses.status(now),
      memory: { matters, todos, pending, backlog } } };
  }
  status() {
    const config = this.store.read(), now = this.now(), state = this.store.state(config, now);
    const current = node(config, state.current_node_id);
    const neutral = this.latest?.visualPose === "desk_neutral" && this.latest.active.id === current.id && now >= state.manual_until;
    return { ok: true, current_node_id: current.id, label: neutral ? DESK_NEUTRAL_LABEL : current.label, role: neutral ? "wait" : current.role,
      ...(neutral ? { visual_pose: "desk_neutral" as const, visual_since: this.latest!.visualSince } : {}),
      nodes: config.nodes.map(({ id, label, role }) => ({ id, label, role })),
      edges: config.edges.filter(e => e.from === current.id), lamp: neutral ? false : state.lamp, weather: state.weather,
      mood: state.mood, affection: state.affection, bubble: this.bubble(state, now), theme_name: config.theme_name,
      interactions: state.events.slice(-6), auto_sync: config.auto_sync,
      statusText: !this.statusText || this.statusText === "在家休息" ? state.mood : this.statusText };
  }
  async control(input: Input) {
    if (input.action === "status") return this.status();
    const action = input.action === "move" || input.action === "goto" ? "goto" : input.action === "bubble" ? "bubble"
      : input.action === "act" && actions.includes(String(input.home_action)) ? input.home_action : invalid("请选择节点或房间互动");
    await this.refresh({ ...input, action });
    return this.status();
  }
  async chat(input: Input) {
    const text = word(input.text, "消息", 4000);
    const now = this.now(), state = this.store.state(this.store.read(true), now);
    this.lastActive=now;
    this.deps.living?.observe(node(this.store.read(),state.current_node_id).role,state.weather,true);
    state.last_interaction_at=now;
    state.last_active_at=now;
    writeJson(this.store.statePath, state);
    const result = await this.deps.bridge.sendPanelMessage({ text }, { origin: "room" });
    // The bridge owns the transcript. This short projection lives only in process memory.
    this.feedback = { text: result.reply.slice(0, 120), until: this.now() + 12_000 };
    return result;
  }
}
