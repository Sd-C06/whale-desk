import { beijing } from "../living-soul.js";
import { builtinId, once } from "./bedroom-defaults.js";
import type { Behaviors, Flow, FlowNode, Trigger } from "./bedroom-types.js";

export type TaskKind = "work" | "phone" | "study" | "alert";
export type PoseKind = TaskKind | "rest" | "sleep" | "neutral";
export type SwitchPriority = "normal" | "foreground" | "manual";

export interface ActiveTask {
  id: string;
  kind: TaskKind;
  trigger: Trigger;
  foreground: boolean;
  startedAt: number;
  expiresAt?: number;
  label?: string;
}

export interface RoomActivitySnapshot {
  running: ActiveTask[];
  pulses: ActiveTask[];
}

export const ROOM_TIMINGS = {
  SAME_ZONE_COOLDOWN_MS: 4_000,
  DESK_MODE_COOLDOWN_MS: 6_000,
  CROSS_ZONE_COOLDOWN_MS: 12_000,
  PHONE_DWELL_MS: 4_000,
  DESK_WORK_LINGER_MS: 12_000,
  DESK_NEUTRAL_DWELL_MS: 12_000,
  PHONE_PULSE_MS: 4_000,
  STUDY_PULSE_MS: 6_000,
} as const;

export const TASK_PRIORITY: Record<TaskKind, number> = {
  work: 4,
  phone: 3,
  alert: 2,
  study: 1,
};

export interface TrackOptions {
  trigger: Trigger;
  foreground?: boolean;
  label?: string;
  pulseMs?: number;
  pulseOnSuccessOnly?: boolean;
  key?: string;
}

export class RoomActivityTracker {
  private readonly running = new Map<string, ActiveTask>();
  private readonly pulses = new Map<string, ActiveTask>();
  private seq = 0;

  constructor(private readonly nowFn: () => number = () => Date.now()) {}

  begin(kind: TaskKind, opts: { trigger: Trigger; foreground?: boolean; label?: string }): () => void {
    const id = `${kind}:${++this.seq}`;
    this.running.set(id, {
      id,
      kind,
      trigger: opts.trigger,
      foreground: Boolean(opts.foreground),
      startedAt: this.nowFn(),
      ...(opts.label ? { label: opts.label } : {}),
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.running.delete(id);
    };
  }

  pulse(kind: TaskKind, durationMs: number, opts: { trigger: Trigger; foreground?: boolean; label?: string; key?: string }): void {
    if (durationMs <= 0) return;
    const now = this.nowFn();
    const id = opts.key ?? `pulse:${kind}:${opts.trigger}`;
    const prev = this.pulses.get(id);
    const expiresAt = Math.max(prev?.expiresAt ?? 0, now + durationMs);
    this.pulses.set(id, {
      id,
      kind,
      trigger: opts.trigger,
      foreground: Boolean(opts.foreground),
      startedAt: now,
      expiresAt,
      ...(opts.label ? { label: opts.label } : {}),
    });
  }

  async track<T>(kind: TaskKind, opts: TrackOptions, fn: () => T | Promise<T>): Promise<T> {
    const release = this.begin(kind, opts);
    let succeeded = false;
    try {
      const result = await fn();
      succeeded = true;
      return result;
    } finally {
      release();
      if (opts.pulseMs && opts.pulseMs > 0 && (!opts.pulseOnSuccessOnly || succeeded)) {
        this.pulse(kind, opts.pulseMs, opts);
      }
    }
  }

  snapshot(now = this.nowFn()): RoomActivitySnapshot {
    for (const [id, task] of this.pulses) {
      if (task.expiresAt !== undefined && task.expiresAt <= now) {
        this.pulses.delete(id);
      }
    }
    return {
      running: [...this.running.values()].map(t => ({ ...t })),
      pulses: [...this.pulses.values()].map(t => ({ ...t })),
    };
  }

  hasRunning(kind?: TaskKind): boolean {
    if (!kind) return this.running.size > 0;
    for (const task of this.running.values()) {
      if (task.kind === kind) return true;
    }
    return false;
  }
}

export function zoneOf(node?: Pick<FlowNode, "id" | "role"> | null, visualPose?: string): "desk" | "bed" {
  if (visualPose === "desk_neutral") return "desk";
  if (!node) return "bed";
  if (node.id.startsWith("desk_") || node.role === "work" || node.role === "study" || node.role === "alert") return "desk";
  return "bed";
}

export function kindOfNode(node?: Pick<FlowNode, "id" | "role"> | null, visualPose?: string): PoseKind {
  if (visualPose === "desk_neutral") return "neutral";
  if (!node) return "rest";
  if (node.role === "work" || node.role === "phone" || node.role === "study" || node.role === "alert" || node.role === "sleep") {
    return node.role;
  }
  return "rest";
}

export function isStudyToolLabel(tool: string | null | undefined): boolean {
  if (!tool) return false;
  if (/检索|查询|搜索|读取|查看|状态|recall|get|list|status|propose|tags|pending/i.test(tool)) return false;
  return /写记忆|写入记忆|记下|保存记忆|沉淀|写手账|记手账|整理手账|写日记|记日记|diary|remember|upsert/i.test(tool);
}

export function isPhoneReplyToolLabel(tool: string | null | undefined): boolean {
  if (!tool) return false;
  return /回复消息|回消息|send_message|reply/i.test(tool);
}

export function findAutoRule(config: Behaviors, trigger: Trigger, hhmm: string) {
  return config.auto_rules.find(r => {
    if (!r.enabled || r.trigger !== trigger) return false;
    if (trigger !== "time_range") return true;
    const start = r.start_hhmm!, end = r.end_hhmm!;
    return start < end ? hhmm >= start && hhmm < end : hhmm >= start || hhmm < end;
  });
}

export interface ArbitrationMemory {
  deskIdleSince: number | null;
  phoneDwellUntil: number;
  visualPose?: "desk_neutral";
  visualSince?: number;
  hadRunningPhone: boolean;
}

export interface ArbitrationInput {
  now: number;
  iso: string;
  flow: Flow;
  current: FlowNode;
  enteredAt: number;
  initialWait: boolean;
  manual: boolean;
  quiet: boolean;
  late: boolean;
  running: readonly ActiveTask[];
  pulses: readonly ActiveTask[];
  memory: Readonly<ArbitrationMemory>;
}

export interface ArbitrationDecision {
  targetNodeId: string;
  ruleId: string | null;
  ruleSay?: string;
  selectedTrigger: Trigger | null;
  visualPose?: "desk_neutral";
  visualSince?: number;
  priority: SwitchPriority;
  reason: string;
  shouldSwitch: boolean;
  nextMemory: ArbitrationMemory;
}

function requiredHoldMs(fromNode: FlowNode, fromVisual: "desk_neutral" | undefined, toNode: FlowNode, initialWait: boolean): number {
  if (initialWait) return 0;
  const fromZone = zoneOf(fromNode, fromVisual);
  const toZone = zoneOf(toNode);
  if (fromVisual === "desk_neutral") {
    // Resting at desk neutral: immediately resume desk work/study, or check normal cross-zone dwell before walking back to bed.
    if (toZone === "desk") return 0;
    return ROOM_TIMINGS.CROSS_ZONE_COOLDOWN_MS;
  }
  if (fromZone !== toZone) {
    // Urgent alerts (rate-limited to 8s/10m) and alert/welcome returns stay snappy (4s);
    // full work/study <-> bed transitions enforce 12s cross-zone anti-thrash protection.
    if (toNode.role === "alert" || (fromNode.role === "alert" && (toNode.role === "wait" || toNode.role === "sleep"))) {
      return ROOM_TIMINGS.SAME_ZONE_COOLDOWN_MS;
    }
    return ROOM_TIMINGS.CROSS_ZONE_COOLDOWN_MS;
  }
  if (fromZone === "desk" && ((fromNode.role === "work" && toNode.role === "study") || (fromNode.role === "study" && toNode.role === "work"))) {
    return ROOM_TIMINGS.DESK_MODE_COOLDOWN_MS;
  }
  return ROOM_TIMINGS.SAME_ZONE_COOLDOWN_MS;
}

interface MatchedCandidate {
  task: ActiveTask;
  rule: Flow["auto_rules"][number];
  target: FlowNode;
}

function matchCandidates(flow: Flow, tasks: readonly ActiveTask[], hhmm: string): MatchedCandidate[] {
  const byId = new Map(flow.nodes.map(n => [n.id, n]));
  const matched: MatchedCandidate[] = [];
  for (const task of tasks) {
    const rule = findAutoRule(flow, task.trigger, hhmm);
    if (!rule) continue;
    const target = byId.get(rule.node_id);
    if (!target) continue;
    matched.push({ task, rule, target });
  }
  return matched;
}

function pickBestCandidate(candidates: readonly MatchedCandidate[]): MatchedCandidate | undefined {
  if (!candidates.length) return undefined;
  return [...candidates].sort((a, b) => {
    const pDiff = TASK_PRIORITY[b.task.kind] - TASK_PRIORITY[a.task.kind];
    if (pDiff !== 0) return pDiff;
    if (a.task.foreground !== b.task.foreground) return a.task.foreground ? -1 : 1;
    return a.task.startedAt - b.task.startedAt;
  })[0];
}

export function arbitrateRoomPose(input: ArbitrationInput): ArbitrationDecision {
  const { now, iso, flow, current, enteredAt, initialWait, manual, quiet, late, running, pulses } = input;
  const hhmm = beijing(Date.parse(iso)).slice(11, 16);
  const byId = new Map(flow.nodes.map(n => [n.id, n]));
  const nextMemory: ArbitrationMemory = { ...input.memory };

  const hasRunningPhone = running.some(t => t.kind === "phone");
  if (nextMemory.hadRunningPhone && !hasRunningPhone) {
    nextMemory.phoneDwellUntil = Math.max(nextMemory.phoneDwellUntil, now + ROOM_TIMINGS.PHONE_DWELL_MS);
  }
  nextMemory.hadRunningPhone = hasRunningPhone;
  if (hasRunningPhone) {
    nextMemory.phoneDwellUntil = 0;
  }

  // Manual override or auto_sync disabled: hold current pose, clear desk_neutral dwell.
  if (manual || !flow.auto_sync) {
    nextMemory.deskIdleSince = null;
    nextMemory.visualPose = undefined;
    nextMemory.visualSince = undefined;
    return {
      targetNodeId: current.id,
      ruleId: null,
      selectedTrigger: null,
      priority: manual ? "manual" : "normal",
      reason: manual ? "manual_override" : "auto_sync_disabled",
      shouldSwitch: false,
      nextMemory,
    };
  }

  // One-shot Flow node currently playing: let existing ended/timeout mechanism finish it.
  if (once(current)) {
    nextMemory.deskIdleSince = null;
    nextMemory.visualPose = undefined;
    nextMemory.visualSince = undefined;
    return {
      targetNodeId: current.id,
      ruleId: null,
      selectedTrigger: null,
      priority: "normal",
      reason: "once_playing",
      shouldSwitch: false,
      nextMemory,
    };
  }

  const runningMatched = matchCandidates(flow, running, hhmm);
  const pulseMatched = matchCandidates(flow, pulses, hhmm);
  const currentKind = kindOfNode(current, nextMemory.visualPose);

  // Disabled work/phone rules must not push a busy Soul into idle/sleep.
  const hasDisabledBusyRule = running.some(t =>
    (t.trigger === "soul_busy" || t.trigger === "phone_activity") &&
    !findAutoRule(flow, t.trigger, hhmm),
  );

  // Tier 1: Foreground desktop work/study wins immediately and breaks normal protection cooldown.
  const foregroundCandidates = runningMatched.filter(c => c.task.foreground);
  if (foregroundCandidates.length) {
    // If foreground owner turn is actively writing memory/diary (study), prefer study; otherwise work.
    const chosen = foregroundCandidates.find(c => c.task.kind === "study") ?? pickBestCandidate(foregroundCandidates)!;
    nextMemory.deskIdleSince = null;
    nextMemory.visualPose = undefined;
    nextMemory.visualSince = undefined;
    return {
      targetNodeId: chosen.target.id,
      ruleId: chosen.rule.id,
      ruleSay: chosen.rule.say,
      selectedTrigger: chosen.rule.trigger,
      priority: "foreground",
      reason: "tier1_foreground:" + chosen.task.kind,
      shouldSwitch: chosen.target.id !== current.id,
      nextMemory,
    };
  }

  // Tier 2: Sticky hysteresis for currently running task kind (work | phone | study | alert; never rest/sleep/neutral).
  if (currentKind === "work" || currentKind === "phone" || currentKind === "study" || currentKind === "alert") {
    const sticky = runningMatched.filter(c => c.task.kind === currentKind);
    if (sticky.length) {
      const chosen = pickBestCandidate(sticky)!;
      nextMemory.deskIdleSince = null;
      nextMemory.visualPose = undefined;
      nextMemory.visualSince = undefined;
      return {
        targetNodeId: chosen.target.id,
        ruleId: chosen.rule.id,
        ruleSay: chosen.rule.say,
        selectedTrigger: chosen.rule.trigger,
        priority: "normal",
        reason: "tier2_sticky:" + currentKind,
        shouldSwitch: chosen.target.id !== current.id,
        nextMemory,
      };
    }
  }

  // Tier 3: Deterministic priority among remaining running tasks (work > phone > alert > study).
  const applyProtectedSwitch = (chosen: { target: FlowNode; rule: Flow["auto_rules"][number]; reason: string }): ArbitrationDecision => {
    if (chosen.target.id === current.id) {
      nextMemory.deskIdleSince = null;
      nextMemory.visualPose = undefined;
      nextMemory.visualSince = undefined;
      return {
        targetNodeId: current.id,
        ruleId: chosen.rule.id,
        ruleSay: chosen.rule.say,
        selectedTrigger: chosen.rule.trigger,
        priority: "normal",
        reason: chosen.reason,
        shouldSwitch: false,
        nextMemory,
      };
    }
    const hold = requiredHoldMs(current, nextMemory.visualPose, chosen.target, initialWait);
    if (now - enteredAt < hold) {
      // Preserve deskIdleSince & desk_neutral visual projection while a candidate is blocked by protection cooldown.
      return {
        targetNodeId: current.id,
        ruleId: chosen.rule.id,
        selectedTrigger: null,
        visualPose: nextMemory.visualPose,
        visualSince: nextMemory.visualSince,
        priority: "normal",
        reason: "protected:" + chosen.reason,
        shouldSwitch: false,
        nextMemory,
      };
    }
    nextMemory.deskIdleSince = null;
    nextMemory.visualPose = undefined;
    nextMemory.visualSince = undefined;
    return {
      targetNodeId: chosen.target.id,
      ruleId: chosen.rule.id,
      ruleSay: chosen.rule.say,
      selectedTrigger: chosen.rule.trigger,
      priority: "normal",
      reason: chosen.reason,
      shouldSwitch: true,
      nextMemory,
    };
  };

  const tier3Running = pickBestCandidate(runningMatched);
  if (tier3Running) {
    return applyProtectedSwitch({ target: tier3Running.target, rule: tier3Running.rule, reason: "tier3_running:" + tier3Running.task.kind });
  }

  if (hasDisabledBusyRule) {
    nextMemory.deskIdleSince = null;
    return {
      targetNodeId: current.id,
      ruleId: null,
      selectedTrigger: null,
      visualPose: nextMemory.visualPose,
      visualSince: nextMemory.visualSince,
      priority: "normal",
      reason: "disabled_busy_rule_hold",
      shouldSwitch: false,
      nextMemory,
    };
  }

  // Short completion pulses (when no running tasks exist).
  const pulseChoice = pickBestCandidate(pulseMatched);
  if (pulseChoice) {
    return applyProtectedSwitch({ target: pulseChoice.target, rule: pulseChoice.rule, reason: "pulse:" + pulseChoice.task.kind });
  }

  // No running tasks or pulses: check post-phone dwell first when on bed_phone.
  if (current.role === "phone" && now < nextMemory.phoneDwellUntil) {
    return {
      targetNodeId: current.id,
      ruleId: null,
      selectedTrigger: null,
      priority: "normal",
      reason: "phone_dwell",
      shouldSwitch: false,
      nextMemory,
    };
  }

  // Resolve idle / schedule / quiet / late_idle destination.
  const fallbackTriggers: { trigger: Trigger; active: boolean }[] = [
    { trigger: "time_range", active: true },
    { trigger: "quiet_hours", active: quiet },
    { trigger: "late_idle", active: late },
    { trigger: "idle", active: !quiet },
  ];
  let idleRule: Flow["auto_rules"][number] | undefined;
  let idleTarget: FlowNode | undefined;
  for (const item of fallbackTriggers) {
    if (!item.active) continue;
    const rule = findAutoRule(flow, item.trigger, hhmm);
    if (!rule) continue;
    const target = byId.get(rule.node_id);
    if (!target) continue;
    idleRule = rule;
    idleTarget = target;
    break;
  }

  // Staged desk dwell for built-in desk_work / desk_study when all tasks ended and destination is in bed zone.
  const supportsDeskNeutral =
    flow.theme_id === builtinId &&
    current.media_kind === "builtin" &&
    (current.id === "desk_work" || current.id === "desk_study");

  if (supportsDeskNeutral && idleTarget && zoneOf(idleTarget) === "bed") {
    if (nextMemory.deskIdleSince === null) nextMemory.deskIdleSince = now;
    const idleElapsed = now - nextMemory.deskIdleSince;
    if (idleElapsed < ROOM_TIMINGS.DESK_WORK_LINGER_MS) {
      nextMemory.visualPose = undefined;
      nextMemory.visualSince = undefined;
      return {
        targetNodeId: current.id,
        ruleId: null,
        selectedTrigger: null,
        priority: "normal",
        reason: "desk_linger",
        shouldSwitch: false,
        nextMemory,
      };
    }
    if (idleElapsed < ROOM_TIMINGS.DESK_NEUTRAL_DWELL_MS) {
      nextMemory.visualPose = "desk_neutral";
      nextMemory.visualSince ??= nextMemory.deskIdleSince + ROOM_TIMINGS.DESK_WORK_LINGER_MS;
      return {
        targetNodeId: current.id,
        ruleId: null,
        selectedTrigger: null,
        visualPose: "desk_neutral",
        visualSince: nextMemory.visualSince,
        priority: "normal",
        reason: "desk_neutral_dwell",
        shouldSwitch: false,
        nextMemory,
      };
    }
    // >= DESK_NEUTRAL_DWELL_MS (12s warm linger, no dark desk_neutral sit): return directly to bed_rest / bed_sleep!
    nextMemory.deskIdleSince = null;
    nextMemory.visualPose = undefined;
    nextMemory.visualSince = undefined;
    return {
      targetNodeId: idleTarget.id,
      ruleId: idleRule!.id,
      ruleSay: idleRule!.say,
      selectedTrigger: idleRule!.trigger,
      priority: "normal",
      reason: "desk_dwell_expired:" + idleRule!.trigger,
      shouldSwitch: idleTarget.id !== current.id,
      nextMemory,
    };
  }

  // Non-desk or custom theme fallback.
  nextMemory.deskIdleSince = null;
  if (!idleRule || !idleTarget) {
    nextMemory.visualPose = undefined;
    nextMemory.visualSince = undefined;
    return {
      targetNodeId: current.id,
      ruleId: null,
      selectedTrigger: null,
      priority: "normal",
      reason: "no_matching_rule",
      shouldSwitch: false,
      nextMemory,
    };
  }
  return applyProtectedSwitch({ target: idleTarget, rule: idleRule, reason: "fallback:" + idleRule.trigger });
}
