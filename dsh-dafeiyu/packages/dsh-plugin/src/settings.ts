import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { assertInteger, invalid, nowUtcIso, type Clock, type SqliteTx, type StateDb } from "@dafeiyu/contracts";
import { cleanSlotParams, type SlotModelParams } from "./custom-providers.js";
import type { Host, Route } from "./host.js";

export interface ModelRouteSettings {
  group_notes: Route | null;
  coordination: Route | null;
  fallback_group_notes: Route | null;
  fallback_coordination: Route | null;
  slot_params: {
    group_notes: SlotModelParams;
    coordination: SlotModelParams;
  };
}

export interface OwnerProfileSettings {
  display_name: string;
  aliases: string[];
  qq_accounts: string[];
  wechat_accounts: string[];
  role_note: string;
}

export interface UrgentRuleSettings {
  enabled: boolean;
  notify_model_urgent: boolean;
  notify_at_me: boolean;
  notify_owner_name: boolean;
  notify_high_priority_todo: boolean;
  notify_schedule_change: boolean;
  notify_keywords: boolean;
  model_prompt_hint: string;
  keywords: string[];
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  channels: { desktop: boolean; soul: boolean; clawbot: boolean };
}

export interface DefaultLimitSettings {
  normal_token_limit: number;
  important_token_limit: number;
  coord_max_turns: number;
  coord_max_prompt_tokens: number;
  recent_context_count: number;
  default_group_daily_hhmm: string;
}

export interface SoulToolPermissions {
  manage_todos: boolean;
  manage_conversations: boolean;
  ack_gaps: boolean;
  confirm_decisions: boolean;
  dispatch_activities: boolean;
}
export interface ProactiveSettings {
  enabled: boolean;
  morning_enabled: boolean;
  morning_time: string;
  evening_enabled: boolean;
  evening_time: string;
  followup_enabled: boolean;
  backlog_enabled: boolean;
  polish_enabled: boolean;
  clawbot_enabled: boolean;
}
export interface SoulRuntimeSettings {
  wallpaper_bridge_enabled: boolean;
  memory_backend: "living" | "both" | "hindsight";
  auto_harvest_memory: boolean;
  life_rhythm_room_bubbles: boolean;
  life_daily_token_budget: number;
  fast_reply_enabled: boolean;
  show_tool_traces: boolean;
  auto_inject_ledger_on_renew: boolean;
  busy_ack_seconds: number;
  tts_auto_read: boolean;
  tts_rate: number;
  quick_prompts: string[];
  tool_permissions: SoulToolPermissions;
  proactive: ProactiveSettings;
}

export interface RuntimeSettings {
  soul: SoulRuntimeSettings;
  models: ModelRouteSettings;
  owner_profile: OwnerProfileSettings;
  urgent_rules: UrgentRuleSettings;
  defaults: DefaultLimitSettings;
}

export interface SettingsFallback {
  group_notes?: Route;
  coordination?: Route;
  normal_token_limit?: number;
  important_token_limit?: number;
  coord_max_turns?: number;
  coord_max_prompt_tokens?: number;
  recent_context_count?: number;
}

export interface ProviderCatalogEntry {
  provider: string;
  display_name: string;
  source?: "host" | "custom" | "missing";
  models: { id: string; name: string }[];
}

export interface WechatAdapterEditableSettings {
  available: boolean;
  ocr_engine: "auto" | "wxocr" | "rapidocr";
  foreground_idle_seconds: number;
  capture_mode: "blacklist" | "selected";
  taskbar_toggle_enabled: boolean;
}

export interface PhoneAdapterEditableSettings {
  available: boolean;
  notification_enabled: boolean;
  poll_ms: number;
  burst_poll_ms: number;
  burst_duration_ms: number;
}

export const DEFAULT_URGENT_KEYWORDS = [
  "紧急", "马上", "立刻", "十分钟", "今天截止", "抓紧", "务必", "速回", "临时取消", "临时改",
];

export const DEFAULT_URGENT_PROMPT_HINT =
  "满足以下任一情况即标为要紧提醒：1) 明确 @主人 或点名要求主人尽快行动/回复/提交；2) 当天或几小时内截止的明确任务、签到或填表；3) 已有会议、课程、实验或活动的临时改期、改地点或取消；4) 导师、班委或负责人的直接紧急要求。纯闲聊、表情、转发文章新闻、礼貌寒暄和玩笑严禁触发。";

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const stripBom = (raw: string) => raw.replace(/^\uFEFF/, "");

// Must match @dafeiyu/brain shared.ts id("ri_", ...) / id("ps_", ...) 32-hex length.
function identityHash(platform: string, accountId: string, externalId: string) {
  return "ri_" + createHash("sha256").update(JSON.stringify([platform, accountId, externalId])).digest("hex").slice(0, 32);
}

function cleanRoute(input: unknown, field: string, nullable = true): Route | null {
  if (input === null || input === undefined || input === "") {
    if (nullable) return null;
    invalid("Missing " + field);
  }
  if (typeof input !== "object" || Array.isArray(input)) invalid("Invalid " + field);
  const { provider, model } = input as Record<string, unknown>;
  if (typeof provider !== "string" || !provider.trim() || typeof model !== "string" || !model.trim()) {
    invalid("Expected provider and model for " + field);
  }
  return { provider: provider.trim(), model: model.trim() };
}

function cleanStrings(input: unknown, field: string, maxItems = 40): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) invalid("Expected string array for " + field);
  const unique = new Set<string>();
  for (const item of input) {
    if (typeof item !== "string") invalid("Expected string item in " + field);
    const trimmed = item.trim();
    if (trimmed) unique.add(trimmed);
    if (unique.size > maxItems) invalid("Too many items in " + field);
  }
  return [...unique];
}

function cleanHhmm(input: unknown, field: string): string | null {
  if (input === null || input === undefined || input === "") return null;
  if (typeof input !== "string" || !HHMM.test(input.trim())) invalid("Invalid HH:mm for " + field);
  return input.trim();
}

function mergeSoulSettings(base: SoulRuntimeSettings, input: unknown, strict = true): SoulRuntimeSettings {
  const next: SoulRuntimeSettings = {
    ...base,
    tool_permissions: { ...base.tool_permissions },
    proactive: { ...base.proactive },
  };
  function section(value: unknown, field: string) {
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    if (strict) invalid(field + " 必须是对象");
    return {};
  }
  const obj = section(input, "soul");
  if ("memory_backend" in obj) {
    const backend = obj.memory_backend;
    if (backend === "both" || backend === "living" || backend === "hindsight") next.memory_backend = backend;
    else if (strict) invalid("请选择记忆引擎");
  }
  if ("life_daily_token_budget" in obj) {
    const n = obj.life_daily_token_budget;
    if (typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 50000) next.life_daily_token_budget = n;
    else if (strict) invalid("生活日预算应为 0 到 50000 的整数");
  }
  for (const k of ["wallpaper_bridge_enabled", "auto_harvest_memory", "life_rhythm_room_bubbles", "fast_reply_enabled", "show_tool_traces", "auto_inject_ledger_on_renew", "tts_auto_read"] as const) {
    if (typeof obj[k] === "boolean") next[k] = obj[k];
    else if (strict && k in obj) invalid(k + " 必须是布尔值");
  }
  if ("tts_rate" in obj) {
    const r = obj.tts_rate;
    if (typeof r === "number" && Number.isFinite(r) && r >= 0.7 && r <= 1.6) next.tts_rate = Math.round(r * 10) / 10;
    else if (strict) invalid("语音朗读语速须在 0.7 到 1.6 之间");
  }
  if ("busy_ack_seconds" in obj) {
    const n = obj.busy_ack_seconds;
    if (typeof n === "number" && Number.isInteger(n) && n >= 2 && n <= 30) next.busy_ack_seconds = n;
    else if (strict) invalid("排队提示时间必须是 2 到 30 秒之间的整数");
  }
  if ("quick_prompts" in obj) {
    const list = obj.quick_prompts;
    if (Array.isArray(list) && list.length <= 12 && list.every(item =>
      typeof item === "string" && item.trim() && [...item.trim()].length <= 80))
      next.quick_prompts = list.map(item => item.trim());
    else if (strict) invalid("快捷提示最多 12 条，每条须为 1 到 80 字");
  }
  if ("tool_permissions" in obj) {
    const values = section(obj.tool_permissions, "tool_permissions");
    for (const key of Object.keys(next.tool_permissions) as (keyof SoulToolPermissions)[]) {
      const value = values[key];
      if (typeof value === "boolean") next.tool_permissions[key] = value;
      else if (strict && key in values) invalid(key + " 必须是布尔值");
    }
  }
  if ("proactive" in obj) {
    const values = section(obj.proactive, "proactive");
    for (const key of ["enabled", "morning_enabled", "evening_enabled", "followup_enabled", "backlog_enabled", "polish_enabled", "clawbot_enabled"] as const) {
      if (typeof values[key] === "boolean") next.proactive[key] = values[key];
      else if (strict && key in values) invalid("proactive." + key + " 必须是布尔值");
    }
    for (const key of ["morning_time", "evening_time"] as const) {
      if (key in values) {
        const raw = values[key];
        if (typeof raw === "string" && HHMM.test(raw.trim())) next.proactive[key] = raw.trim();
        else if (strict) invalid("proactive." + key + " 必须是 HH:mm 格式的北京时间");
      }
    }
  }
  return next;
}

export function defaultRuntimeSettings(fallback: SettingsFallback = {}): RuntimeSettings {
  return {
    soul: {
      wallpaper_bridge_enabled: true, memory_backend: "both", auto_harvest_memory: true, life_rhythm_room_bubbles: true, life_daily_token_budget: 6000,
      fast_reply_enabled: true, show_tool_traces: true, auto_inject_ledger_on_renew: true, busy_ack_seconds: 5,
      tts_auto_read: false, tts_rate: 1.0,
      quick_prompts: ["今天的安排", "我的待办", "查近期群聊重点", "系统健康体检", "有哪些未决冲突？", "待审批复盘记忆"],
      tool_permissions: { manage_todos: true, manage_conversations: true, ack_gaps: true, confirm_decisions: true, dispatch_activities: true },
      proactive: {
        enabled: false,
        morning_enabled: true,
        morning_time: "08:30",
        evening_enabled: true,
        evening_time: "21:30",
        followup_enabled: true,
        backlog_enabled: true,
        polish_enabled: true,
        clawbot_enabled: false,
      },
    },
    models: {
      group_notes: fallback.group_notes ?? null,
      coordination: fallback.coordination ?? null,
      fallback_group_notes: null,
      fallback_coordination: null,
      slot_params: {
        group_notes: {},
        coordination: {},
      },
    },
    owner_profile: {
      display_name: "",
      aliases: [],
      qq_accounts: [],
      wechat_accounts: [],
      role_note: "",
    },
    urgent_rules: {
      enabled: true,
      notify_model_urgent: true,
      notify_at_me: true,
      notify_owner_name: true,
      notify_high_priority_todo: true,
      notify_schedule_change: true,
      notify_keywords: false,
      model_prompt_hint: "",
      keywords: [...DEFAULT_URGENT_KEYWORDS],
      quiet_hours_start: null,
      quiet_hours_end: null,
      channels: { desktop: true, soul: true, clawbot: true },
    },
    defaults: {
      normal_token_limit: fallback.normal_token_limit ?? 60000,
      important_token_limit: fallback.important_token_limit ?? 150000,
      coord_max_turns: fallback.coord_max_turns ?? 24,
      coord_max_prompt_tokens: fallback.coord_max_prompt_tokens ?? 28000,
      recent_context_count: fallback.recent_context_count ?? 6,
      default_group_daily_hhmm: "21:30",
    },
  };
}

function hasSettingsTable(tx: SqliteTx) {
  return Boolean(tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_settings'").get());
}

export function hasSavedDefaultLimits(db: StateDb): boolean {
  return db.runInTransaction(tx => {
    if (!hasSettingsTable(tx)) return false;
    const row = tx.prepare("SELECT value_json FROM plugin_settings WHERE key='defaults'").get();
    if (!row) return false;
    try {
      const parsed = JSON.parse(String(row.value_json)) as Record<string, unknown>;
      return typeof parsed.normal_token_limit === "number" || typeof parsed.important_token_limit === "number";
    } catch { return false; }
  });
}

export function readRuntimeSettings(db: StateDb, fallback: SettingsFallback = {}): RuntimeSettings {
  const base = defaultRuntimeSettings(fallback);
  return db.runInTransaction(tx => {
    if (!hasSettingsTable(tx)) return base;
    const rows = tx.prepare("SELECT key, value_json FROM plugin_settings").all();
    const map = new Map<string, unknown>();
    for (const row of rows) {
      try { map.set(String(row.key), JSON.parse(String(row.value_json))); } catch {}
    }
    if (map.has("soul")) base.soul = mergeSoulSettings(base.soul, map.get("soul"), false);
    const m = map.get("models");
    if (m && typeof m === "object" && !Array.isArray(m)) {
      const obj = m as Record<string, unknown>;
      for (const k of ["group_notes", "coordination", "fallback_group_notes", "fallback_coordination"] as const) {
        if (k in obj) {
          try { base.models[k] = cleanRoute(obj[k], k, true); } catch {}
        }
      }
      if (obj.slot_params && typeof obj.slot_params === "object" && !Array.isArray(obj.slot_params)) {
        const sp = obj.slot_params as Record<string, unknown>;
        for (const slot of ["group_notes", "coordination"] as const) {
          if (slot in sp) {
            try { base.models.slot_params[slot] = cleanSlotParams(sp[slot], "models.slot_params." + slot); } catch {}
          }
        }
      }
    }
    const o = map.get("owner_profile");
    if (o && typeof o === "object" && !Array.isArray(o)) {
      const obj = o as Record<string, unknown>;
      if (typeof obj.display_name === "string") base.owner_profile.display_name = obj.display_name.trim();
      if (Array.isArray(obj.aliases)) base.owner_profile.aliases = cleanStrings(obj.aliases, "aliases");
      if (Array.isArray(obj.qq_accounts)) base.owner_profile.qq_accounts = cleanStrings(obj.qq_accounts, "qq_accounts");
      if (Array.isArray(obj.wechat_accounts)) base.owner_profile.wechat_accounts = cleanStrings(obj.wechat_accounts, "wechat_accounts");
      if (typeof obj.role_note === "string") base.owner_profile.role_note = obj.role_note.trim();
    }
    const u = map.get("urgent_rules");
    if (u && typeof u === "object" && !Array.isArray(u)) {
      const obj = u as Record<string, unknown>;
      for (const k of [
        "enabled", "notify_model_urgent", "notify_at_me", "notify_owner_name",
        "notify_high_priority_todo", "notify_schedule_change", "notify_keywords",
      ] as const) {
        if (typeof obj[k] === "boolean") base.urgent_rules[k] = obj[k] as boolean;
      }
      if (typeof obj.model_prompt_hint === "string") base.urgent_rules.model_prompt_hint = obj.model_prompt_hint.trim().slice(0, 800);
      if (Array.isArray(obj.keywords)) base.urgent_rules.keywords = cleanStrings(obj.keywords, "keywords");
      if ("quiet_hours_start" in obj) { try { base.urgent_rules.quiet_hours_start = cleanHhmm(obj.quiet_hours_start, "quiet_hours_start"); } catch {} }
      if ("quiet_hours_end" in obj) { try { base.urgent_rules.quiet_hours_end = cleanHhmm(obj.quiet_hours_end, "quiet_hours_end"); } catch {} }
      if (obj.channels && typeof obj.channels === "object" && !Array.isArray(obj.channels)) {
        const ch = obj.channels as Record<string, unknown>;
        for (const k of ["desktop", "soul", "clawbot"] as const) {
          if (typeof ch[k] === "boolean") base.urgent_rules.channels[k] = ch[k] as boolean;
        }
      }
    }
    const d = map.get("defaults");
    if (d && typeof d === "object" && !Array.isArray(d)) {
      const obj = d as Record<string, unknown>;
      for (const k of ["normal_token_limit", "important_token_limit", "coord_max_turns", "coord_max_prompt_tokens"] as const) {
        const n = obj[k];
        if (typeof n === "number" && Number.isSafeInteger(n) && n >= 1) base.defaults[k] = n;
      }
      if (typeof obj.recent_context_count === "number" && Number.isSafeInteger(obj.recent_context_count) &&
          obj.recent_context_count >= 0 && obj.recent_context_count <= 12) {
        base.defaults.recent_context_count = obj.recent_context_count;
      }
      if (typeof obj.default_group_daily_hhmm === "string" && HHMM.test(obj.default_group_daily_hhmm.trim())) {
        base.defaults.default_group_daily_hhmm = obj.default_group_daily_hhmm.trim();
      }
    }
    return base;
  });
}

function hasRosterTables(tx: SqliteTx) {
  return Number(tx.prepare(
    "SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('brain_roster_people','brain_roster_identities')",
  ).get()?.n) === 2;
}

function syncOwnerToRosterInTx(tx: SqliteTx, owner: OwnerProfileSettings) {
  if (!owner.display_name || !hasRosterTables(tx)) return;
  const existingOwner = tx.prepare("SELECT person_id FROM brain_roster_people WHERE is_owner=1 ORDER BY person_id LIMIT 1").get();
  const personId = existingOwner ? String(existingOwner.person_id) : "ps_owner";
  const orgName = owner.role_note || "主人";
  tx.prepare(`INSERT INTO brain_roster_people(person_id, display_name, org_name, is_owner)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(person_id) DO UPDATE SET display_name=excluded.display_name, org_name=excluded.org_name, is_owner=1`)
    .run(personId, owner.display_name, orgName);

  const pairs: [string, string, string][] = [];
  for (const qq of owner.qq_accounts) pairs.push(["qq", qq, qq]);
  for (const wx of owner.wechat_accounts) pairs.push(["wechat", wx, wx]);
  // Also link owner's QQ sender ID under every known QQ account_id (main + receiver)
  const knownQqAccounts = new Set<string>(owner.qq_accounts);
  if (tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sched_conversation_policies'").get()) {
    for (const r of tx.prepare("SELECT DISTINCT account_id FROM sched_conversation_policies WHERE platform='qq'").all()) {
      if (r.account_id) knownQqAccounts.add(String(r.account_id));
    }
  }
  for (const qq of owner.qq_accounts) {
    for (const acc of knownQqAccounts) pairs.push(["qq", acc, qq]);
  }
  const seen = new Set<string>();
  const findByTriple = tx.prepare(
    "SELECT identity_id, person_id, confirmed FROM brain_roster_identities WHERE platform=? AND account_id=? AND external_sender_id=?",
  );
  for (const [platform, accountId, externalId] of pairs) {
    const tripleKey = JSON.stringify([platform, accountId, externalId]);
    if (seen.has(tripleKey)) continue;
    seen.add(tripleKey);

    const old = findByTriple.get(platform, accountId, externalId);
    if (old) {
      const existingIdentityId = String(old.identity_id);
      const oldPersonId = String(old.person_id);
      tx.prepare("UPDATE brain_roster_identities SET person_id=?, display_name=?, confirmed=1 WHERE identity_id=?")
        .run(personId, owner.display_name, existingIdentityId);
      tx.prepare("DELETE FROM brain_identity_suggestions WHERE candidate_identity_id=?").run(existingIdentityId);

      if (oldPersonId !== personId) {
        const stillUsed = tx.prepare("SELECT 1 FROM brain_roster_identities WHERE person_id=? LIMIT 1").get(oldPersonId);
        if (!stillUsed) {
          tx.prepare("UPDATE OR IGNORE brain_member_profiles SET person_id=? WHERE person_id=?").run(personId, oldPersonId);
          tx.prepare("DELETE FROM brain_member_profiles WHERE person_id=?").run(oldPersonId);
          tx.prepare("UPDATE OR IGNORE brain_roster_roles SET person_id=? WHERE person_id=?").run(personId, oldPersonId);
          tx.prepare("DELETE FROM brain_roster_roles WHERE person_id=?").run(oldPersonId);
          // Avoid UNIQUE(ownership,title,source_namespace,source_record_id) clash when upgrading ownership to 'mine'.
          tx.prepare("UPDATE OR IGNORE brain_shared_todos SET assignee_person_id=?, ownership='mine' WHERE assignee_person_id=?")
            .run(personId, oldPersonId);
          tx.prepare("UPDATE brain_shared_todos SET assignee_person_id=? WHERE assignee_person_id=?")
            .run(personId, oldPersonId);
          tx.prepare("DELETE FROM brain_identity_suggestions WHERE target_person_id=?").run(oldPersonId);
          tx.prepare("DELETE FROM brain_roster_people WHERE person_id=?").run(oldPersonId);
        }
      }
      continue;
    }

    const idKey = identityHash(platform, accountId, externalId);
    tx.prepare(`INSERT INTO brain_roster_identities(identity_id, person_id, platform, account_id, external_sender_id, display_name, confirmed)
      VALUES (?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(platform, account_id, external_sender_id) DO UPDATE SET
        person_id=excluded.person_id, display_name=excluded.display_name, confirmed=1`)
      .run(idKey, personId, platform, accountId, externalId, owner.display_name);
  }
  tx.prepare("UPDATE OR IGNORE brain_shared_todos SET ownership='mine' WHERE assignee_person_id=?").run(personId);
}

export function prepareRuntimeSettings(
  db: StateDb,
  patch: Record<string, unknown>,
  fallback: SettingsFallback,
): { next: RuntimeSettings; updatedKeys: (keyof RuntimeSettings)[] } {
  const current = readRuntimeSettings(db, fallback);
  const next: RuntimeSettings = {
    soul: current.soul,
    models: {
      ...current.models,
      slot_params: {
        group_notes: { ...current.models.slot_params.group_notes },
        coordination: { ...current.models.slot_params.coordination },
      },
    },
    owner_profile: {
      ...current.owner_profile,
      aliases: [...current.owner_profile.aliases],
      qq_accounts: [...current.owner_profile.qq_accounts],
      wechat_accounts: [...current.owner_profile.wechat_accounts],
    },
    urgent_rules: {
      ...current.urgent_rules,
      keywords: [...current.urgent_rules.keywords],
      channels: { ...current.urgent_rules.channels },
    },
    defaults: { ...current.defaults },
  };
  const updatedKeys: (keyof RuntimeSettings)[] = [];

  if (patch.soul !== undefined) {
    next.soul = mergeSoulSettings(current.soul, patch.soul);
    updatedKeys.push("soul");
  }

  if (patch.models !== undefined) {
    if (!patch.models || typeof patch.models !== "object" || Array.isArray(patch.models)) invalid("Invalid models settings");
    const m = patch.models as Record<string, unknown>;
    if ("group_notes" in m) next.models.group_notes = cleanRoute(m.group_notes, "models.group_notes", false);
    if ("coordination" in m) next.models.coordination = cleanRoute(m.coordination, "models.coordination", false);
    if ("fallback_group_notes" in m) next.models.fallback_group_notes = cleanRoute(m.fallback_group_notes, "models.fallback_group_notes", true);
    if ("fallback_coordination" in m) next.models.fallback_coordination = cleanRoute(m.fallback_coordination, "models.fallback_coordination", true);
    if ("slot_params" in m) {
      if (!m.slot_params || typeof m.slot_params !== "object" || Array.isArray(m.slot_params)) invalid("Invalid models.slot_params");
      const sp = m.slot_params as Record<string, unknown>;
      if ("group_notes" in sp) next.models.slot_params.group_notes = cleanSlotParams(sp.group_notes, "models.slot_params.group_notes");
      if ("coordination" in sp) next.models.slot_params.coordination = cleanSlotParams(sp.coordination, "models.slot_params.coordination");
    }
    updatedKeys.push("models");
  }

  if (patch.owner_profile !== undefined) {
    if (!patch.owner_profile || typeof patch.owner_profile !== "object" || Array.isArray(patch.owner_profile)) invalid("Invalid owner_profile");
    const o = patch.owner_profile as Record<string, unknown>;
    if ("display_name" in o) {
      if (typeof o.display_name !== "string") invalid("Invalid owner_profile.display_name");
      next.owner_profile.display_name = o.display_name.trim();
    }
    if ("aliases" in o) next.owner_profile.aliases = cleanStrings(o.aliases, "owner_profile.aliases");
    if ("qq_accounts" in o) next.owner_profile.qq_accounts = cleanStrings(o.qq_accounts, "owner_profile.qq_accounts");
    if ("wechat_accounts" in o) next.owner_profile.wechat_accounts = cleanStrings(o.wechat_accounts, "owner_profile.wechat_accounts");
    if ("role_note" in o) {
      if (typeof o.role_note !== "string") invalid("Invalid owner_profile.role_note");
      next.owner_profile.role_note = o.role_note.trim();
    }
    updatedKeys.push("owner_profile");
  }

  if (patch.urgent_rules !== undefined) {
    if (!patch.urgent_rules || typeof patch.urgent_rules !== "object" || Array.isArray(patch.urgent_rules)) invalid("Invalid urgent_rules");
    const u = patch.urgent_rules as Record<string, unknown>;
    for (const k of [
      "enabled", "notify_model_urgent", "notify_at_me", "notify_owner_name",
      "notify_high_priority_todo", "notify_schedule_change", "notify_keywords",
    ] as const) {
      if (k in u) {
        if (typeof u[k] !== "boolean") invalid("Invalid urgent_rules." + k);
        next.urgent_rules[k] = u[k] as boolean;
      }
    }
    if ("model_prompt_hint" in u) {
      if (typeof u.model_prompt_hint !== "string") invalid("Invalid urgent_rules.model_prompt_hint");
      next.urgent_rules.model_prompt_hint = u.model_prompt_hint.trim().slice(0, 800);
    }
    if ("keywords" in u) next.urgent_rules.keywords = cleanStrings(u.keywords, "urgent_rules.keywords", 60);
    if ("quiet_hours_start" in u) next.urgent_rules.quiet_hours_start = cleanHhmm(u.quiet_hours_start, "urgent_rules.quiet_hours_start");
    if ("quiet_hours_end" in u) next.urgent_rules.quiet_hours_end = cleanHhmm(u.quiet_hours_end, "urgent_rules.quiet_hours_end");
    if (Boolean(next.urgent_rules.quiet_hours_start) !== Boolean(next.urgent_rules.quiet_hours_end)) {
      invalid("免打扰开始时间与结束时间需同时填写或同时清空");
    }
    if ("channels" in u) {
      if (!u.channels || typeof u.channels !== "object" || Array.isArray(u.channels)) invalid("Invalid urgent_rules.channels");
      const ch = u.channels as Record<string, unknown>;
      for (const k of ["desktop", "soul", "clawbot"] as const) {
        if (k in ch) {
          if (typeof ch[k] !== "boolean") invalid("Invalid urgent_rules.channels." + k);
          next.urgent_rules.channels[k] = ch[k] as boolean;
        }
      }
    }
    updatedKeys.push("urgent_rules");
  }

  if (patch.defaults !== undefined) {
    if (!patch.defaults || typeof patch.defaults !== "object" || Array.isArray(patch.defaults)) invalid("Invalid defaults");
    const d = patch.defaults as Record<string, unknown>;
    if ("normal_token_limit" in d) { assertInteger(d.normal_token_limit, "normal_token_limit", 1000); next.defaults.normal_token_limit = Number(d.normal_token_limit); }
    if ("important_token_limit" in d) { assertInteger(d.important_token_limit, "important_token_limit", 1000); next.defaults.important_token_limit = Number(d.important_token_limit); }
    if ("coord_max_turns" in d) { assertInteger(d.coord_max_turns, "coord_max_turns", 1); next.defaults.coord_max_turns = Number(d.coord_max_turns); }
    if ("coord_max_prompt_tokens" in d) { assertInteger(d.coord_max_prompt_tokens, "coord_max_prompt_tokens", 2000); next.defaults.coord_max_prompt_tokens = Number(d.coord_max_prompt_tokens); }
    if ("recent_context_count" in d) {
      assertInteger(d.recent_context_count, "recent_context_count", 0);
      if (Number(d.recent_context_count) > 12) invalid("recent_context_count must be <= 12");
      next.defaults.recent_context_count = Number(d.recent_context_count);
    }
    if ("default_group_daily_hhmm" in d) {
      const hhmm = cleanHhmm(d.default_group_daily_hhmm, "default_group_daily_hhmm");
      if (!hhmm) invalid("Invalid default_group_daily_hhmm");
      next.defaults.default_group_daily_hhmm = hhmm;
    }
    updatedKeys.push("defaults");
  }

  return { next, updatedKeys };
}

export function commitRuntimeSettings(
  db: StateDb,
  next: RuntimeSettings,
  updatedKeys: (keyof RuntimeSettings)[],
  clock: Clock,
): RuntimeSettings {
  if (!updatedKeys.length) return next;
  const at = nowUtcIso(clock);
  db.runInTransaction(tx => {
    if (!hasSettingsTable(tx)) {
      tx.exec("CREATE TABLE IF NOT EXISTS plugin_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)");
    }
    const stmt = tx.prepare(`INSERT INTO plugin_settings(key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`);
    for (const key of updatedKeys) stmt.run(key, JSON.stringify(next[key]), at);
    if (updatedKeys.includes("owner_profile")) syncOwnerToRosterInTx(tx, next.owner_profile);
    if (updatedKeys.includes("soul")) {
      const allowProactiveClawbot = next.soul.proactive.enabled && next.soul.proactive.clawbot_enabled;
      if (!allowProactiveClawbot && tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='notify_clawbot_outbox'").get()) {
        tx.prepare(`UPDATE notify_clawbot_outbox SET status='expired', lease_token=NULL, lease_until=NULL, updated_at=?
          WHERE event_id LIKE 'proactive:%' AND status IN ('pending','waiting_context')`).run(at);
        tx.prepare(`UPDATE notify_clawbot_outbox SET unknown_retry_count=MAX(unknown_retry_count,1),
          last_error_code='clawbot_disabled',
          last_error_msg='已关闭主动脉搏微信推送，停止自动补发',
          updated_at=?
          WHERE event_id LIKE 'proactive:%'
            AND (status='sending' OR (status='unknown' AND ((unknown_retry_count<1 AND COALESCE(last_error_code,'')<>'unknown_retry_exhausted') OR (last_lease IS NOT NULL AND instr(reported_leases,last_lease)=0))))`).run(at);
      }
    }
    if (updatedKeys.includes("urgent_rules")) {
      const master = next.urgent_rules.enabled !== false;
      const allowClawbot = master && next.urgent_rules.channels.clawbot;
      const allowDesktop = master && next.urgent_rules.channels.desktop;
      const allowSoul = master && next.urgent_rules.channels.soul;
      if (!allowClawbot && tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='notify_clawbot_outbox'").get()) {
        // Cancel unattempted queued notifications immediately; tag BOTH in-flight 'sending' and retryable/unreported
        // 'unknown' leases with 'clawbot_disabled' + exhaust retry eligibility so re-enabling before lease expiry
        // never re-claims nor resurrects via late 'waiting_context', while late deterministic receipts still work.
        tx.prepare(`UPDATE notify_clawbot_outbox SET status='expired', lease_token=NULL, lease_until=NULL, updated_at=?
          WHERE event_id NOT LIKE 'owner-reply:%' AND event_id NOT LIKE 'draft:%' AND status IN ('pending','waiting_context')`).run(at);
        tx.prepare(`UPDATE notify_clawbot_outbox SET unknown_retry_count=MAX(unknown_retry_count,1),
          last_error_code='clawbot_disabled',
          last_error_msg='已关闭 ClawBot 推送，停止自动补发',
          updated_at=?
          WHERE event_id NOT LIKE 'owner-reply:%' AND event_id NOT LIKE 'draft:%'
            AND (status='sending' OR (status='unknown' AND ((unknown_retry_count<1 AND COALESCE(last_error_code,'')<>'unknown_retry_exhausted') OR (last_lease IS NOT NULL AND instr(reported_leases,last_lease)=0))))`).run(at);
      }
      if (tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_notice_delivery'").get()) {
        if (!allowClawbot) tx.prepare("UPDATE plugin_notice_delivery SET needs_binding=0 WHERE needs_binding=1").run();
        if (!allowDesktop) tx.prepare("UPDATE plugin_notice_delivery SET windows_pending=0 WHERE windows_pending=1").run();
        if (!allowSoul) tx.prepare("UPDATE plugin_notice_delivery SET needs_context=0 WHERE needs_context=1").run();
      }
    }
  });
  return next;
}

export function saveRuntimeSettings(
  db: StateDb,
  patch: Record<string, unknown>,
  fallback: SettingsFallback,
  clock: Clock,
): RuntimeSettings {
  const { next, updatedKeys } = prepareRuntimeSettings(db, patch, fallback);
  return commitRuntimeSettings(db, next, updatedKeys, clock);
}

export function isInQuietHours(rules: UrgentRuleSettings, nowIso: string): boolean {
  if (!rules.quiet_hours_start || !rules.quiet_hours_end) return false;
  const bj = new Date(Date.parse(nowIso) + 8 * 3_600_000).toISOString().slice(11, 16);
  const start = rules.quiet_hours_start, end = rules.quiet_hours_end;
  if (start === end) return false;
  return start < end ? (bj >= start && bj < end) : (bj >= start || bj < end);
}

export async function listHostModelCatalog(
  ctx: Host,
  extraRoutes: (Route | null | undefined)[] = [],
  customEntries: ProviderCatalogEntry[] = [],
  hostSelectionRoutes: (Route | null | undefined)[] = [],
  fallbackHintRoutes: (Route | null | undefined)[] = [],
  knownCustomIds: Iterable<string> = [],
): Promise<ProviderCatalogEntry[]> {
  const knownCustomSet = new Set<string>();
  for (const c of customEntries) knownCustomSet.add(c.provider.toLowerCase());
  for (const id of knownCustomIds) {
    if (typeof id === "string" && id.trim()) knownCustomSet.add(id.trim().toLowerCase());
  }
  const byProvider = new Map<string, { display_name: string; source: "host" | "custom" | "missing"; models: Map<string, string> }>();
  const ensure = (provider: string, displayName?: string, source: "host" | "custom" | "missing" = "host") => {
    let entry = byProvider.get(provider);
    if (!entry) {
      entry = { display_name: displayName || provider, source, models: new Map() };
      byProvider.set(provider, entry);
    } else {
      if (displayName && entry.display_name === provider) entry.display_name = displayName;
      if ((source === "host" || source === "custom") && entry.source === "missing") entry.source = source;
    }
    return entry;
  };
  let hasHostRegistry = false;
  try {
    if (typeof ctx.llm?.listProviders === "function") {
      const rawProviders = ctx.llm.listProviders();
      if (Array.isArray(rawProviders)) {
        // Explicit host registry (even if empty []) is authoritative; never promote fallback hints to "host".
        hasHostRegistry = true;
        for (const item of rawProviders) {
          const id = typeof item === "string" ? item
            : item && typeof item === "object" ? String((item as Record<string, unknown>).id ?? (item as Record<string, unknown>).provider ?? "") : "";
          if (!id) continue;
          const displayName = item && typeof item === "object"
            ? String((item as Record<string, unknown>).displayName ?? (item as Record<string, unknown>).name ?? id) : id;
          const entry = ensure(id, displayName, "host");
          try {
            const models = await ctx.llm?.listModels?.(id);
            if (Array.isArray(models)) {
              for (const m of models) {
                const mid = typeof m === "string" ? m
                  : m && typeof m === "object" ? String((m as Record<string, unknown>).id ?? (m as Record<string, unknown>).model ?? "") : "";
                if (!mid) continue;
                const mname = m && typeof m === "object" ? String((m as Record<string, unknown>).name ?? mid) : mid;
                entry.models.set(mid, mname);
              }
            }
          } catch {}
        }
      }
    }
  } catch {}
  for (const r of hostSelectionRoutes) {
    if (r?.provider && r?.model) {
      ensure(r.provider, r.provider, "host").models.set(r.model, r.model);
    }
  }
  if (!hasHostRegistry) {
    for (const r of fallbackHintRoutes) {
      if (r?.provider && r?.model && !knownCustomSet.has(r.provider.toLowerCase())) {
        ensure(r.provider, r.provider, "host").models.set(r.model, r.model);
      }
    }
  }
  const hostLowerIds = new Set<string>();
  for (const [prov, info] of byProvider.entries()) {
    if (info.source === "host") hostLowerIds.add(prov.toLowerCase());
  }
  for (const c of customEntries) {
    // Never merge legacy host-colliding custom provider models into a host catalog entry!
    if (hostLowerIds.has(c.provider.toLowerCase())) continue;
    const entry = ensure(c.provider, c.display_name, "custom");
    for (const m of c.models) entry.models.set(m.id, m.name);
  }
  for (const r of extraRoutes) {
    if (r?.provider && r?.model && !byProvider.has(r.provider)) {
      ensure(r.provider, r.provider, "missing").models.set(r.model, r.model);
    }
  }
  return [...byProvider.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([provider, info]) => ({
      provider,
      display_name: info.display_name,
      source: info.source,
      models: [...info.models.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([id, name]) => ({ id, name })),
    }));
}

async function atomicWriteText(configPath: string, rawText: string) {
  const tmp = configPath + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, rawText, "utf8");
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, configPath);
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if ((code !== "EPERM" && code !== "EBUSY") || attempt >= 5) throw err;
        await delay(25 * (attempt + 1));
      }
    }
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

export async function writeValidatedAdapterConfig(configPath: string, payload: Record<string, unknown>) {
  await atomicWriteText(configPath, JSON.stringify(payload, null, 2));
}

export async function restoreRawAdapterConfig(configPath: string, originalRaw: string) {
  await atomicWriteText(configPath, originalRaw);
}

export async function readWechatAdapterSettings(directory?: string): Promise<WechatAdapterEditableSettings> {
  const defaults: WechatAdapterEditableSettings = {
    available: false,
    ocr_engine: "auto",
    foreground_idle_seconds: 15,
    capture_mode: "blacklist",
    taskbar_toggle_enabled: true,
  };
  if (!directory) return defaults;
  try {
    const raw = JSON.parse(stripBom(await readFile(join(directory, "config.json"), "utf8")));
    const engine = raw?.ocr_engine;
    const idle = raw?.foreground_idle_seconds;
    const mode = raw?.capture_mode;
    return {
      available: true,
      ocr_engine: engine === "wxocr" || engine === "rapidocr" ? engine : "auto",
      foreground_idle_seconds: typeof idle === "number" && Number.isSafeInteger(idle) && idle >= 0 && idle <= 3600 ? idle : 15,
      capture_mode: mode === "selected" ? "selected" : "blacklist",
      taskbar_toggle_enabled: raw?.taskbar_toggle_enabled !== false,
    };
  } catch {
    return defaults;
  }
}

export async function validateWechatAdapterPatch(
  directory: string | undefined,
  patch: Partial<Pick<WechatAdapterEditableSettings, "ocr_engine" | "foreground_idle_seconds" | "capture_mode" | "taskbar_toggle_enabled">>,
): Promise<{ configPath: string; current: Record<string, unknown>; originalRaw: string }> {
  if (!directory) invalid("微信配置目录不可用");
  const configPath = join(directory, "config.json");
  let originalRaw: string;
  let current: Record<string, unknown>;
  try {
    originalRaw = await readFile(configPath, "utf8");
    current = JSON.parse(stripBom(originalRaw));
  } catch {
    invalid("无法读取微信配置文件");
  }
  if (patch.ocr_engine !== undefined) {
    if (!["auto", "wxocr", "rapidocr"].includes(patch.ocr_engine)) invalid("Invalid wechat.ocr_engine");
    current.ocr_engine = patch.ocr_engine;
  }
  if (patch.foreground_idle_seconds !== undefined) {
    assertInteger(patch.foreground_idle_seconds, "wechat.foreground_idle_seconds", 0);
    if (patch.foreground_idle_seconds > 3600) invalid("wechat.foreground_idle_seconds must be <= 3600");
    current.foreground_idle_seconds = patch.foreground_idle_seconds;
  }
  if (patch.capture_mode !== undefined) {
    if (patch.capture_mode !== "blacklist" && patch.capture_mode !== "selected") invalid("Invalid wechat.capture_mode");
    current.capture_mode = patch.capture_mode;
  }
  if (patch.taskbar_toggle_enabled !== undefined) {
    if (typeof patch.taskbar_toggle_enabled !== "boolean") invalid("Invalid wechat.taskbar_toggle_enabled");
    current.taskbar_toggle_enabled = patch.taskbar_toggle_enabled;
  }
  return { configPath, current, originalRaw };
}

export async function patchWechatAdapterSettings(
  directory: string | undefined,
  patch: Partial<Pick<WechatAdapterEditableSettings, "ocr_engine" | "foreground_idle_seconds" | "capture_mode" | "taskbar_toggle_enabled">>,
): Promise<WechatAdapterEditableSettings> {
  const { configPath, current } = await validateWechatAdapterPatch(directory, patch);
  await writeValidatedAdapterConfig(configPath, current);
  return readWechatAdapterSettings(directory);
}

export async function readPhoneAdapterSettings(directory?: string): Promise<PhoneAdapterEditableSettings> {
  const defaults: PhoneAdapterEditableSettings = {
    available: false,
    notification_enabled: false,
    poll_ms: 250,
    burst_poll_ms: 65,
    burst_duration_ms: 4000,
  };
  if (!directory) return defaults;
  try {
    const raw = JSON.parse(stripBom(await readFile(join(directory, "config.json"), "utf8")));
    const nm = raw?.notification_monitor && typeof raw.notification_monitor === "object"
      ? raw.notification_monitor as Record<string, unknown> : {};
    const poll = typeof nm.poll_ms === "number" && Number.isSafeInteger(nm.poll_ms) ? nm.poll_ms : 250;
    const burst = typeof nm.burst_poll_ms === "number" && Number.isSafeInteger(nm.burst_poll_ms) ? nm.burst_poll_ms : 65;
    const dur = typeof nm.burst_duration_ms === "number" && Number.isSafeInteger(nm.burst_duration_ms) ? nm.burst_duration_ms : 4000;
    return {
      available: true,
      notification_enabled: nm.enabled === true,
      poll_ms: poll,
      burst_poll_ms: burst,
      burst_duration_ms: dur,
    };
  } catch {
    return defaults;
  }
}

export async function validatePhoneAdapterPatch(
  directory: string | undefined,
  patch: Partial<Pick<PhoneAdapterEditableSettings, "notification_enabled" | "poll_ms" | "burst_poll_ms" | "burst_duration_ms">>,
): Promise<{ configPath: string; current: Record<string, unknown>; originalRaw: string }> {
  if (!directory) invalid("备用机配置目录不可用");
  const configPath = join(directory, "config.json");
  let originalRaw: string;
  let current: Record<string, unknown>;
  try {
    originalRaw = await readFile(configPath, "utf8");
    current = JSON.parse(stripBom(originalRaw));
  } catch {
    invalid("无法读取备用机配置文件");
  }
  const nm = (current.notification_monitor && typeof current.notification_monitor === "object" && !Array.isArray(current.notification_monitor))
    ? { ...(current.notification_monitor as Record<string, unknown>) }
    : {};
  const nextPoll = patch.poll_ms !== undefined ? patch.poll_ms : (typeof nm.poll_ms === "number" ? nm.poll_ms : 250);
  const nextBurst = patch.burst_poll_ms !== undefined ? patch.burst_poll_ms : (typeof nm.burst_poll_ms === "number" ? nm.burst_poll_ms : 65);
  const nextDur = patch.burst_duration_ms !== undefined ? patch.burst_duration_ms : (typeof nm.burst_duration_ms === "number" ? nm.burst_duration_ms : 4000);
  assertInteger(nextPoll, "phone.poll_ms", 50);
  if (nextPoll > 5000) invalid("phone.poll_ms 须在 50 到 5000 ms 之间");
  assertInteger(nextBurst, "phone.burst_poll_ms", 50);
  if (nextBurst > nextPoll) invalid("提频轮询间隔（burst_poll_ms）不能大于常态轮询间隔（poll_ms）");
  assertInteger(nextDur, "phone.burst_duration_ms", 1000);
  if (nextDur > 30000) invalid("phone.burst_duration_ms 须在 1000 到 30000 ms 之间");

  if (patch.notification_enabled !== undefined) {
    if (typeof patch.notification_enabled !== "boolean") invalid("Invalid phone.notification_enabled");
    nm.enabled = patch.notification_enabled;
  }
  nm.poll_ms = nextPoll;
  nm.burst_poll_ms = nextBurst;
  nm.burst_duration_ms = nextDur;
  current.notification_monitor = nm;
  return { configPath, current, originalRaw };
}

export async function patchPhoneAdapterSettings(
  directory: string | undefined,
  patch: Partial<Pick<PhoneAdapterEditableSettings, "notification_enabled" | "poll_ms" | "burst_poll_ms" | "burst_duration_ms">>,
): Promise<PhoneAdapterEditableSettings> {
  const { configPath, current } = await validatePhoneAdapterPatch(directory, patch);
  await writeValidatedAdapterConfig(configPath, current);
  return readPhoneAdapterSettings(directory);
}
