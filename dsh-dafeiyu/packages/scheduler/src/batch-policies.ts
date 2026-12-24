import { assertId, assertInteger, assertPolicy, assertText, invalid, newId,
  type ConversationPolicy, type PolicyInput, type SqliteTx } from "@dafeiyu/contracts";
import { refreshBudget } from "./budget.js";
import { findGroup, requirePolicy, reschedule, setPolicyTrashed, upsertGroup, writeSettings } from "./policies.js";

export type BatchPolicyPatch = Partial<Pick<PolicyInput, "tier" | "delay_s" | "daily_run_hhmm" | "group_id" | "group_ids" |
  "daily_token_limit" | "allow_extract" | "allow_urgent_check" | "allow_memory_write">> & {
  group_hint_mode?: "replace" | "add" | "clear";
  monitoring?: "enable" | "blacklist" | "trash" | "restore";
  new_group?: { name: string; topic_kind: string };
  discovery_acknowledged?: boolean;
};
const switches = ["allow_extract", "allow_urgent_check", "allow_memory_write", "discovery_acknowledged"] as const;
const fields = new Set(["monitoring", "tier", "delay_s", "daily_run_hhmm", "group_id", "group_ids", "group_hint_mode", "new_group", "daily_token_limit", ...switches]);
const delays = { "5m": 300, "10m": 600, "30m": 1800, "3h": 10800 };

function assertPatch(p: Record<string, unknown>): asserts p is BatchPolicyPatch {
  const keys = Object.keys(p);
  if (!keys.length || keys.some(key => !fields.has(key))) invalid("Expected editable policy fields");
  if (p.monitoring !== undefined && (typeof p.monitoring !== "string" || !["enable", "blacklist", "trash", "restore"].includes(p.monitoring)))
    invalid("Invalid monitoring");
  if (p.tier !== undefined && !(typeof p.tier === "string" &&
      (Object.hasOwn(delays, p.tier) || ["daily", "custom", "archive_only"].includes(p.tier)))) invalid("Invalid policy tier");
  if (p.delay_s !== undefined || p.tier === "custom") assertInteger(p.delay_s, "delay_s", p.tier === "custom" ? 60 : 0);
  if (p.daily_run_hhmm != null && (typeof p.daily_run_hhmm !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(p.daily_run_hhmm)))
    invalid("Invalid daily_run_hhmm");
  if (p.daily_token_limit != null) assertInteger(p.daily_token_limit, "daily_token_limit", 1);
  for (const key of switches) if (p[key] !== undefined && typeof p[key] !== "boolean") invalid("Invalid " + key);
  if (p.group_id != null) assertId("group", p.group_id);
  if (p.group_ids !== undefined) {
    if (!Array.isArray(p.group_ids)) invalid("Expected group_ids array");
    for (const id of p.group_ids) assertId("group", id);
    if (p.group_id !== undefined && p.group_id !== (p.group_ids[0] ?? null)) invalid("Inconsistent group_id");
  }
  if (p.group_hint_mode !== undefined && !["add","replace","clear"].includes(String(p.group_hint_mode))) invalid("Invalid group_hint_mode");
  if (p.group_hint_mode === "clear" && (p.new_group || p.group_id || (p.group_ids as string[] | undefined)?.length))
    invalid("Cannot attach groups while clearing hints");
  if (p.new_group !== undefined) {
    const group = p.new_group;
    if (!group || typeof group !== "object" || !("name" in group) || !("topic_kind" in group)) invalid("Invalid new_group");
    assertText(group.name, "name");
    assertText(group.topic_kind, "topic_kind");
  }
}

function patchedPolicy(old: ConversationPolicy, patch: BatchPolicyPatch, hints: string[] | undefined) {
  const next = { ...old };
  if (patch.tier !== undefined) {
    next.tier = patch.tier;
    next.daily_run_hhmm = patch.tier === "daily"
      ? (patch.daily_run_hhmm === undefined ? old.daily_run_hhmm : patch.daily_run_hhmm) ?? null : null;
    switch (patch.tier) {
      case "daily": next.delay_s = next.daily_run_hhmm ? 0 : 86400; break;
      case "archive_only": next.delay_s = 0; break;
      case "custom": next.delay_s = patch.delay_s!; break;
      default: next.delay_s = delays[patch.tier];
    }
    next.allow_extract = patch.tier !== "archive_only" && patch.allow_extract !== false;
  } else {
    if (patch.monitoring === "blacklist") {
      Object.assign(next, { tier: "archive_only", delay_s: 0, daily_run_hhmm: null, allow_extract: false, discovery_acknowledged: 1 });
    } else if (patch.monitoring === "enable") {
      if (old.tier === "archive_only") {
        const group = old.conversation_type === "group";
        Object.assign(next, { tier: group ? "daily" : "30m", delay_s: group ? 86400 : 1800,
          daily_run_hhmm: group ? "21:30" : null });
      }
      next.allow_extract = true;
    }
    if (patch.monitoring !== "blacklist") {
      if (patch.allow_extract !== undefined) next.allow_extract = patch.allow_extract;
      if (patch.delay_s !== undefined) next.delay_s = patch.delay_s;
      if (patch.daily_run_hhmm !== undefined) next.daily_run_hhmm = patch.daily_run_hhmm;
    }
  }
  if (patch.monitoring === "enable" || (patch.tier && next.allow_extract && old.tier === "archive_only"))
    next.discovery_acknowledged = 1;
  if (hints !== undefined) {
    next.group_ids = [...new Set(patch.group_hint_mode === "add" ? [...old.group_ids, ...hints] : hints)];
    next.group_id = next.group_ids[0] ?? null;
  }
  if (patch.daily_token_limit !== undefined) next.daily_token_limit = patch.daily_token_limit;
  if (patch.allow_urgent_check !== undefined) next.allow_urgent_check = patch.allow_urgent_check;
  if (patch.allow_memory_write !== undefined) next.allow_memory_write = patch.allow_memory_write;
  if (patch.discovery_acknowledged !== undefined) next.discovery_acknowledged = Number(patch.discovery_acknowledged);
  return next;
}

export function resolveHintPatch(tx: SqliteTx, patch: BatchPolicyPatch, now: string) {
  const hintFields = Object.fromEntries(Object.entries(patch).filter(([key]) =>
    ["group_id", "group_ids", "group_hint_mode", "new_group"].includes(key)));
  if (!Object.keys(hintFields).length) return undefined;
  assertPatch(hintFields);
  const hints = [...new Set(patch.group_ids ?? (patch.group_id ? [patch.group_id] : []))];
  if (hints.some(id => !findGroup(tx, id))) invalid("Unknown workspace group");
  if (patch.new_group) {
    const id = newId("group");
    upsertGroup(tx, { group_id: id, name: patch.new_group.name.trim(), topic_kind: patch.new_group.topic_kind.trim(),
      description: null, board_enabled: true }, now);
    hints.push(id);
  }
  return hints;
}

export function patchPoliciesInTx(tx: SqliteTx, scopeKeys: unknown, patch: Record<string, unknown>, now: string) {
  if (!Array.isArray(scopeKeys) || !scopeKeys.length) invalid("Expected nonempty scope_keys");
  assertPatch(patch);
  const keys = new Set<string>();
  for (const key of scopeKeys) {
    assertText(key, "scope_key");
    keys.add(key);
  }
  const hints = resolveHintPatch(tx, patch, now);

  for (const key of keys) {
    const old = requirePolicy(tx, key);
    // A retried restore must not apply monitoring settings to an already restored conversation.
    if (patch.monitoring === "restore" && !old.trashed) continue;
    const trashAction = patch.monitoring === "trash" || patch.monitoring === "restore";
    if (trashAction && Object.keys(patch).length === 1) {
      setPolicyTrashed(tx, key, patch.monitoring === "trash", now);
      continue;
    }
    const next = patchedPolicy(old, patch, hints);
    assertPolicy(next);
    // Batch edits address the selected rows, including aliases, without merging their history.
    writeSettings(tx, next, now);
    if (next.discovery_acknowledged !== old.discovery_acknowledged)
      tx.prepare("UPDATE sched_conversation_policies SET discovery_acknowledged=? WHERE scope_key=?").run(next.discovery_acknowledged, key);
    if (patch.monitoring === "trash" || old.trashed) {
      setPolicyTrashed(tx, key, patch.monitoring !== "restore", now, 0);
      continue;
    }
    const scheduleChanged = next.tier !== old.tier || next.delay_s !== old.delay_s ||
      next.daily_run_hhmm !== old.daily_run_hhmm || next.allow_extract !== old.allow_extract;
    if (scheduleChanged) reschedule(tx, next, now);
    if (scheduleChanged || next.daily_token_limit !== old.daily_token_limit) refreshBudget(tx, key, now);
  }
  return { updated_count: keys.size, group_id: (patch.new_group ? hints?.at(-1) : hints?.[0]) ?? null };
}
