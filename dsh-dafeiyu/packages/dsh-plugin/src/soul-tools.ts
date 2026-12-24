import { assertInteger, assertText, DafeiyuError, invalid, nowUtcIso, toBeijingDate,
  type ConversationPolicy, type OutboxService } from "@dafeiyu/contracts";
import { getPolicyInTx, patchPoliciesInTx } from "@dafeiyu/scheduler";
import type { SoulServices } from "./tools.js";
import type { SoulRuntimeSettings, SoulToolPermissions } from "./settings.js";
import type { ActivityManager } from "./activity-manager.js";
import type { PhoneClient } from "./phone-client.js";
import type { ServiceSupervisor } from "./service-supervisor.js";
import { gapReview, monitored, notificationPage, todoSources, usageToday, type SoulScheduler } from "./soul-data.js";
import { wechatWindowControl } from "./wechat-window.js";
import { OutboundDraftStore, type DraftPlatform, type DraftStatus } from "./drafts.js";

import type { FeiyuRoomService } from "./feiyu-room/feiyu-room-service.js";

export interface SoulToolOptions {
  room?: Pick<FeiyuRoomService, "control">;
  scheduler?: SoulScheduler;
  outbox?: OutboxService;
  supervisor?: Pick<ServiceSupervisor, "inspect">;
  wechatDir?: string;
  phoneClient?: Pick<PhoneClient, "notificationStatus">;
  activities?: Pick<ActivityManager, "listTasks">;
  syncReminders?: () => Promise<void>;
  syncWechatBlacklist?: () => Promise<void>;
  runTickNow?: () => void | Promise<void>;
  getSoulSettings?: () => SoulRuntimeSettings;
}
type Args = Record<string, unknown>;
type Register = (name: string, description: string, parameters: object, execute: (args: Args) => unknown) => void;
const permissionNames = { manage_todos: "管理待办", manage_conversations: "管理会话", ack_gaps: "标记断档已读",
  confirm_decisions: "确认决定", dispatch_activities: "派发活动" };
export function requirePermission(get: SoulToolOptions["getSoulSettings"], key: keyof SoulToolPermissions) {
  if (get?.().tool_permissions[key] === false)
    throw new DafeiyuError("FORBIDDEN_BINDING", "Soul 的「" + permissionNames[key] + "」权限已关闭，请在设置中开启。", false);
}
function optionalText(value: unknown, key: string) {
  if (value === undefined) return undefined;
  assertText(value, key);
  return value.trim();
}
function choice<const T extends string>(input: unknown, choices: readonly T[], key: string): T | undefined {
  if (input === undefined) return;
  if (typeof input !== "string" || !choices.includes(input as T)) invalid("无效参数 " + key);
  return input as T;
}
function limitOf(value: unknown, fallback: number, max: number) {
  if (value === undefined) return fallback;
  assertInteger(value, "limit", 1);
  return Math.min(value, max);
}
function inChat(p: ConversationPolicy, query?: string) {
  return !query || [p.display_name, p.conversation_id].some(v => v.toLowerCase().includes(query.toLowerCase()));
}
function backlog(rows: ConversationPolicy[]) {
  return rows.filter(p => monitored(p) && p.backlog_count > 0)
    .sort((a, b) => b.backlog_count - a.backlog_count).slice(0, 8)
    .map(({ scope_key, display_name, platform, backlog_count, scheduled_fire_at, status }) =>
      ({ scope_key, display_name, platform, backlog_count, scheduled_fire_at, status }));
}
export function summaryHints(s: SoulServices, opts: SoulToolOptions) {
  const rows = opts.scheduler?.listPolicies() ?? [];
  const unprocessed_chats = backlog(rows);
  return {
    open_conflicts_count: s.ledger.listConflicts?.("open").length ?? 0,
    unread_gaps_count: typeof s.archive?.listCaptureGaps === "function" ? gapReview(s).gaps().length : 0,
    unacked_discoveries_count: rows.filter(p => !p.trashed && !p.discovery_acknowledged).length,
    pending_memories_count: s.ledger.listPendingMemories?.().length ?? 0,
    living_pending_verify_count: s.living?.memory.stats().pending_verify ?? 0,
    running_activities_count: opts.activities?.listTasks(100).filter(task => task.status === "running").length ?? 0,
    unprocessed_chats,
    archive_hint: unprocessed_chats.length ? "有未整理的积压消息，查近期动态时可按会话用 dafeiyu_search_archive 核实。" : "已监控会话当前没有未整理的积压消息。",
  };
}
function timestamp(value: unknown, key: string) {
  const raw = optionalText(value, key);
  if (!raw) return;
  if (!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)$/u.test(raw)
    || !Number.isFinite(Date.parse(raw)) || new Date(raw.slice(0, 10)).toISOString().slice(0, 10) !== raw.slice(0, 10))
    invalid(key + " 请使用带时区的 ISO 日期时间");
  return new Date(raw).toISOString();
}

function searchArchive(s: SoulServices, scheduler: SoulScheduler, a: Args) {
  const platform = choice(a.platform, ["qq", "wechat"], "platform");
  const scope = optionalText(a.scope_key, "scope_key"), chat = optionalText(a.chat_name, "chat_name");
  const q = typeof a.q === "string" ? a.q.trim() || undefined : optionalText(a.q, "q");
  let since_iso = timestamp(a.since_iso, "since_iso");
  const until_iso = timestamp(a.until_iso, "until_iso");
  if (a.hours !== undefined) {
    assertInteger(a.hours, "hours", 1);
    if (a.hours > 720) invalid("hours 必须在 1 到 720 之间");
    const lower = new Date(s.clock.now().getTime() - a.hours * 3600000).toISOString();
    if (!since_iso || lower > since_iso) since_iso = lower;
  }
  if (!scope && !chat && !q && !since_iso) invalid("跨会话检索请指定关键词、最近小时数或起始时间");
  if (since_iso && until_iso && since_iso >= until_iso) invalid("起始时间须早于结束时间");
  const rows = scheduler.listPolicies().filter(p => !p.trashed && (!platform || p.platform === platform)
    && (!scope || p.scope_key === scope) && inChat(p, chat));
  const names = new Map(rows.map(p => [p.scope_key, p.display_name]));
  const sender = optionalText(a.sender, "sender");
  // Confirmed roster identities are scoped to one platform and receiving account.
  const identities = sender ? (s.ledger.searchRoster?.(sender) ?? []).flatMap(person =>
    (person.identities ?? []).filter(i => i.confirmed).map(i => ({ ...i, display_name: person.display_name }))) : [];
  const page = s.archive.searchRecords({ scope_keys: [...names.keys()], q, since_iso, until_iso,
    sender, sender_identities: identities.map(({ platform, account_id, external_sender_id }) => ({ platform, account_id, external_sender_id })),
    order: "desc", cursor: optionalText(a.cursor, "cursor"), limit: limitOf(a.limit, 12, 30) });
  s.db.runInTransaction(tx => tx.prepare(`INSERT INTO plugin_counters VALUES('search_archive',1)
    ON CONFLICT(name) DO UPDATE SET value=value+1`).run());
  // Cursor remains anchored at the oldest row even when displaying a page in reading order.
  const items = (q ? page.items : page.items.reverse()).map(r => {
    const { namespace, record_id, revision, scope_key, occurred_at, time_source, platform } = r;
    const chars = [...r.text.slice(0, 1002)];
    const person = identities.find(i => i.platform === platform && i.account_id === r.account_id && i.external_sender_id === r.sender_id);
    return { platform, scope_key, chat_name: names.get(scope_key) || r.conversation_title || r.conversation_id,
      sender_name: r.sender_name?.trim() || person?.display_name || r.sender_id || null, sender_id: r.sender_id ?? null,
      occurred_at_bj: new Date(Date.parse(occurred_at) + 8 * 3600000).toISOString().slice(0, 19).replace("T", " "),
      time_source, needs_review: r.needs_review ?? false, text: chars.slice(0, 500).join(""), truncated: chars.length > 500,
      source_ref: { namespace, record_id, revision, scope_key, occurred_at, time_source } };
  });
  return { ...page, items, policy_note: "只读查证，原始聊天记录不得自动写入记忆，旧原话不得覆盖台账的新决定或改期。observed 是观察时间。" };
}

async function conversations(s: SoulServices, opts: SoulToolOptions, a: Args) {
  const scheduler = opts.scheduler ?? invalid("会话调度服务不可用");
  const platform = choice(a.platform, ["qq", "wechat"], "platform");
  const key = optionalText(a.scope_key, "scope_key"), chat = optionalText(a.chat_name, "chat_name");
  const rows = scheduler.listPolicies().filter(p => (!key || p.scope_key === key) && (!platform || p.platform === platform) && inChat(p, chat));
  if (a.action === "list") {
    const q = optionalText(a.q, "q");
    const filter = choice(a.filter, ["all", "monitored", "archive_only", "discoveries", "backlog", "trashed"], "filter") ?? "all";
    const matching = rows.filter(p => {
      if (!inChat(p, q)) return false;
      if (filter === "trashed") return p.trashed;
      if (p.trashed) return false;
      switch (filter) {
        case "monitored": return monitored(p);
        case "archive_only": return p.tier === "archive_only" || !p.allow_extract;
        case "discoveries": return !p.discovery_acknowledged;
        case "backlog": return monitored(p) && p.backlog_count > 0;
        case "all": return true;
      }
    });
    return { total: matching.length, items: matching.slice(0, limitOf(a.limit, 30, 100)) };
  }
  requirePermission(opts.getSoulSettings, "manage_conversations");
  if (!key && !chat) invalid("请指定 scope_key 或会话名称");
  const candidates = rows.filter(p => a.action === "restore" ? p.trashed : !p.trashed);
  if (candidates.length > 1) return { status: "ambiguous", candidates };
  const target = candidates[0] ?? invalid("未找到符合条件的会话");
  const scope = target.scope_key;
  switch (a.action) {
    case "ack_discovery": return scheduler.acknowledgeConversation(scope);
    case "backlog_action": {
      const action = choice(a.backlog_action_type, ["boost_budget", "fast_forward", "archive_only"], "backlog_action_type")
        ?? invalid("缺少积压处理方式");
      if (a.extra_tokens !== undefined) assertInteger(a.extra_tokens, "extra_tokens", 1);
      return scheduler.applyBacklogAction(scope, action, a.extra_tokens);
    }
    case "run_now": {
      const at = nowUtcIso(s.clock);
      const result = s.db.runInTransaction(tx => {
        const policy = getPolicyInTx(tx, scope);
        if (!policy || !monitored(policy)) invalid("只能立即整理已监控的会话");
        if (!policy.backlog_count) return { ok: true, triggered: false, reason: "该会话当前没有未处理的积压消息", policy };
        if (policy.status === "budget_paused") return { ok: false, triggered: false, reason: "该会话预算已暂停，请先扩容预算", policy };
        if (policy.status === "processing") return { ok: true, triggered: false, reason: "该会话正在整理中", policy };
        tx.prepare("UPDATE sched_conversation_policies SET scheduled_fire_at=?,status='scheduled',updated_at=? WHERE scope_key=?")
          .run(at, at, scope);
        return { ok: true, triggered: true, policy: getPolicyInTx(tx, scope) };
      });
      if (result.triggered) await opts.runTickNow?.();
      return result;
    }
    case "trash":
    case "restore":
    case "set_monitor": {
      if (a.action === "set_monitor" && typeof a.enabled !== "boolean") invalid("请明确是否开启监控");
      const patch = a.action !== "set_monitor" ? { monitoring: a.action } : a.enabled
        ? { monitoring: "enable", tier: a.tier, delay_s: a.delay_s, daily_run_hhmm: a.daily_run_hhmm }
        : { monitoring: "blacklist" };
      const saved = s.db.runInTransaction(tx => {
        patchPoliciesInTx(tx, [scope], patch, nowUtcIso(s.clock));
        return getPolicyInTx(tx, scope);
      });
      if (a.action !== "set_monitor") await opts.syncWechatBlacklist?.();
      return saved;
    }
    default: invalid("未知的会话操作");
  }
}

export function registerSoulTools(tool: Register, s: SoulServices, opts: SoulToolOptions) {
  const str = { type: "string" }, integer = { type: "integer" }, bool = { type: "boolean" };
  const platform = { ...str, enum: ["qq", "wechat"] };
  const windowControl = wechatWindowControl(opts.wechatDir);
  if (opts.room) tool("room_control",
    "查看小屋状态和可用节点。goto 或 move 用 node_id 或 spot 指定节点。desk_study 是书桌写手账姿势，实际写日记用 dafeiyu_memory diary。act 的 talk 留言上墙，bubble 仅显示短气泡。", {
      action: { ...str, required: true, enum: ["status", "goto", "move", "act", "bubble"] }, node_id: str, spot: str,
      home_action: { ...str, enum: ["pet", "poke", "feed", "play", "sleep", "wake", "lamp", "weather", "talk"] },
      weather: { ...str, enum: ["auto", "rain", "clear", "snow", "day"] }, on: bool, text: str,
      ttl_seconds: { ...integer, description: "气泡显示时间，2 至 30 秒" },
    }, a => opts.room!.control(a));
  tool("search_archive", "按群名、发言人、关键词或时段只读查聊天记录，含仅归档会话。无关键词按页正序阅读，有关键词最近优先。用原条件与 next_cursor 向前翻页。", {
    q: str, chat_name: str, scope_key: str, platform, sender: str, since_iso: str, until_iso: str,
    hours: { ...integer, description: "最近 1–720 小时" }, limit: integer, cursor: str,
  }, a => searchArchive(s, opts.scheduler ?? invalid("会话调度服务不可用"), a));

  tool("list_matters", "跨日期查询历史事项、开放冲突与未整理会话，按需再查详情或翻聊天记录。", {
    group_id: str, status: { ...str, enum: ["active", "completed", "cancelled"] }, q: str, include_conflicts: bool, limit: integer,
  }, a => {
    const results = s.ledger.listMatters({ group_id: optionalText(a.group_id, "group_id"),
      status: choice(a.status, ["active", "completed", "cancelled"], "status"), q: optionalText(a.q, "q") });
    const matters = results.slice(0, limitOf(a.limit, 30, 100));
    const ids = new Set(matters.map(m => m.matter_id));
    const conflicts = a.include_conflicts === false ? [] : s.ledger.listConflicts("open").filter(c => ids.has(c.matter_id));
    return { total: results.length, matters, conflicts, unprocessed_chats: backlog(opts.scheduler?.listPolicies() ?? []) };
  });

  tool("manage_todo", "查看含出处的待办。按主人要求自建、认领、完成、重开或忽略，更新已有待办须指定 todo_id。", {
    action: { ...str, required: true, enum: ["list", "create", "claim", "complete", "reopen", "dismiss"] },
    ownership: { ...str, enum: ["mine", "organization"] }, status: { ...str, enum: ["open", "done", "dismissed"] },
    matter_id: str, q: str, chat_name: str, todo_id: str, title: str,
    due_at: { ...str, description: "带时区 ISO 或北京时间 YYYY-MM-DD HH:mm[:ss]" },
    priority: { ...str, enum: ["normal", "high"] }, note: { ...str, description: "本次展示的备注，不写入台账" },
  }, async a => {
    if (a.action !== "list") requirePermission(opts.getSoulSettings, "manage_todos");
    const ownership = choice(a.ownership, ["mine", "organization"], "ownership");
    const matter_id = optionalText(a.matter_id, "matter_id");
    if (a.action === "list") {
      const chat = optionalText(a.chat_name, "chat_name")?.toLowerCase(), q = optionalText(a.q, "q")?.toLowerCase();
      const todos = s.ledger.listTodos({ ownership, matter_id, status: choice(a.status, ["open", "done", "dismissed"], "status") });
      return todoSources(s, opts.scheduler, todos).filter(({ title, source_context: c }) =>
        (!chat || c.conversation_name?.toLowerCase().includes(chat)) &&
        (!q || [title, c.excerpt, c.sender_name, c.conversation_name].some(v => v?.toLowerCase().includes(q))));
    }
    let todo;
    if (a.action === "create") {
      if (!s.ledger.createTodo) invalid("当前台账不支持自建待办");
      assertText(a.title, "title");
      const note = optionalText(a.note, "note");
      todo = s.ledger.createTodo({ title: a.title, ownership, matter_id, priority: choice(a.priority, ["normal", "high"], "priority"),
        due_at: optionalText(a.due_at, "due_at"), note });
      if (note) todo = { ...todo, note };
    } else {
      const action = choice(a.action, ["claim", "complete", "reopen", "dismiss"], "action") ?? invalid("缺少待办操作");
      if (!s.ledger.updateTodo) invalid("当前台账不支持更新待办");
      assertText(a.todo_id, "todo_id");
      todo = s.ledger.updateTodo(a.todo_id, action);
    }
    await opts.syncReminders?.();
    return todo;
  });

  tool("conversations", "查看会话和积压，按主人指示调整监控、确认发现、移入或移出垃圾桶、处理积压或立刻整理。重名时向主人核对后按 scope_key 操作。", {
    action: { ...str, required: true, enum: ["list", "set_monitor", "ack_discovery", "trash", "restore", "backlog_action", "run_now"] },
    scope_key: str, chat_name: str, platform, filter: { ...str, enum: ["all", "monitored", "archive_only", "discoveries", "backlog", "trashed"] },
    q: str, limit: integer, enabled: bool, tier: { ...str, enum: ["5m", "10m", "30m", "3h", "daily", "custom", "archive_only"] },
    delay_s: integer, daily_run_hhmm: str, backlog_action_type: { ...str, enum: ["boost_budget", "fast_forward", "archive_only"] }, extra_tokens: integer,
  }, a => conversations(s, opts, a));

  tool("system_health", "只读查看服务、收件、微信诊断、断档、Token 和异常投递。主人明确要求时才用 ack_gaps 标记已读。", {
    action: { ...str, enum: ["status", "ack_gaps"] }, include_services: bool, gap_ids: { type: "array", items: str }, ack_all_gaps: bool,
  }, async a => {
    const review = gapReview(s);
    if (a.action === "ack_gaps") {
      requirePermission(opts.getSoulSettings, "ack_gaps");
      return review.acknowledge(a.ack_all_gaps === true, a.gap_ids);
    }
    if (a.action !== undefined && a.action !== "status") invalid("未知的健康检查操作");
    const [services, wx] = await Promise.all([a.include_services === false ? null : opts.supervisor?.inspect() ?? null, windowControl.overview()]);
    const all = s.archive.listCaptureGaps({}), gaps = review.gaps(all);
    const day = toBeijingDate(nowUtcIso(s.clock));
    const rows = opts.scheduler?.listPolicies() ?? [];
    const qq = services?.services.find(row => row.id === "qq_onebot");
    const inbox_health = {
      qq_ports: qq?.qq_ports ?? null,
      last_qq_received_at: rows.flatMap(p => p.platform === "qq" && p.last_received_at ? [p.last_received_at] : []).sort().at(-1) ?? null,
      last_wechat_observed_at: wx.account ? s.archive.lastWechatObservation?.(wx.account) ?? null : null,
      last_notification_at: s.archive.lastPhoneNotificationAt?.() ?? null, heartbeat_at: wx.heartbeat_at, review_count: wx.review_count,
      pending_count: wx.state.pending_count, mode: wx.state.mode, engine: wx.diagnostics?.engine ?? null,
      new_gaps: all.filter(g => toBeijingDate(g.created_at) === day).length, unread_gaps: gaps.length,
      model_pending: rows.filter(monitored).reduce((n, p) => n + p.backlog_count, 0),
    };
    const outbox_issues = (opts.outbox?.listOutboxStatus({}) ?? [])
      .filter(item => ["failed", "unknown", "waiting_context", "expired"].includes(item.status))
      .map(({ delivery_id, status, attempt, last_error_code, last_error_msg }) =>
        ({ delivery_id, status, attempt, last_error_code, last_error_msg }));
    return { services, inbox_health, wechat_window: { ...wx.state, diagnostics: wx.diagnostics },
      unread_gaps_count: gaps.length, gaps: gaps.slice(0, 20), today_tokens: usageToday(opts.scheduler, day), outbox_issues };
  });

  tool("phone_notifications", "只读查看备用机通知的脱敏关联摘要和监听状态，不含账号与通知原文。", {
    status: { ...str, enum: ["linked", "truncated_pending", "unmatched"] }, limit: integer, offset: integer,
  }, async a => {
    if (a.offset !== undefined) assertInteger(a.offset, "offset", 0);
    const page = await notificationPage(s.archive, windowControl, { status: a.status, limit: limitOf(a.limit, 10, 30), offset: a.offset });
    return { ...page, monitor: await opts.phoneClient?.notificationStatus?.() ?? null };
  });

  const drafts = new OutboundDraftStore(s.db, s.clock, opts.outbox);
  tool("draft_reply", "为主人拟写、查询、修改或作废受控外发草稿（绝不自动发送）。QQ 与微信草稿由主人在界面核对后一键复制亲发；绑定主人微信草稿须由主人在界面点击确认发送。", {
    action: { ...str, required: true, enum: ["list", "create", "update", "discard"] },
    draft_id: str,
    platform: { ...str, enum: ["qq", "wechat", "clawbot"] },
    conversation_title: str,
    scope_key: str,
    account_id: str,
    conversation_type: { ...str, enum: ["group", "private"] },
    conversation_id: str,
    body: str,
    reason: str,
    status: { ...str, enum: ["active", "draft", "copied", "queued", "discarded"] },
    limit: integer,
  }, a => {
    const action = choice(a.action, ["list", "create", "update", "discard"], "action") ?? invalid("缺少 action");
    if (action === "list") {
      const status = choice(a.status, ["active", "draft", "copied", "queued", "discarded"], "status") as DraftStatus | "active" | undefined;
      return { drafts: drafts.list({ status: status ?? "active", limit: limitOf(a.limit, 20, 50) }), note: "草稿仅保存在本地草稿箱，不会自动发送。" };
    }
    requirePermission(opts.getSoulSettings, "confirm_decisions");
    if (action === "create") {
      const plat = choice(a.platform, ["qq", "wechat", "clawbot"], "platform") as DraftPlatform | undefined;
      if (!plat) invalid("请指定目标平台 qq、wechat 或 clawbot");
      assertText(a.body, "body");
      const draft = drafts.create({
        platform: plat,
        conversation_title: optionalText(a.conversation_title, "conversation_title"),
        scope_key: optionalText(a.scope_key, "scope_key"),
        account_id: optionalText(a.account_id, "account_id"),
        conversation_type: choice(a.conversation_type, ["group", "private"], "conversation_type"),
        conversation_id: optionalText(a.conversation_id, "conversation_id"),
        body: a.body,
        reason: optionalText(a.reason, "reason"),
      });
      return {
        draft,
        note: plat === "clawbot"
          ? "已落入绑定微信草稿箱，等待主人在对话页点击「确认发到绑定微信」后才会投递。"
          : "已落入本地草稿箱（未发送），等待主人在对话页核对并复制亲发。",
      };
    }
    if (action === "update") {
      assertText(a.draft_id, "draft_id");
      assertText(a.body, "body");
      return { draft: drafts.update(a.draft_id, { body: a.body }) };
    }
    assertText(a.draft_id, "draft_id");
    return { draft: drafts.discard(a.draft_id) };
  });
}
