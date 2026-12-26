import { gapReview, notificationPage, todoSources } from "./soul-data.js";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { wechatWindowControl, WindowControlUnavailable } from "./wechat-window.js";
import { PhoneAdapterUnavailable } from "./phone-client.js";
import type { ActivityManager } from "./activity-manager.js";
import { controllableId, type ServiceSupervisor } from "./service-supervisor.js";
import { assertInteger, assertPolicy, DafeiyuError, invalid, newId, nowUtcIso, toBeijingDate,
  type OutboxService, type PolicyInput, type PolicySchedulerService,
  type SchedulerServiceOptions, type SharedTodo, type WorkspaceGroupInput } from "@dafeiyu/contracts";
import type { Host, HostApi, Route } from "./host.js";
import { decision, memoryAction, object, text, type SoulServices } from "./tools.js";
import type { SessionBridge } from "./session-bridge.js";
import { cleanSlotParams, deleteCustomProvider, fetchProviderModels, listPublicCustomProviders, readCustomProviders, sameProviderOrigin, upsertCustomProvider } from "./custom-providers.js";
import { testModelRoute } from "./llm-bridge.js";
import { commitRuntimeSettings, DEFAULT_URGENT_PROMPT_HINT, hasSavedDefaultLimits, isInQuietHours, listHostModelCatalog,
  prepareRuntimeSettings, readPhoneAdapterSettings, readRuntimeSettings,
  readWechatAdapterSettings, restoreRawAdapterConfig, validatePhoneAdapterPatch, validateWechatAdapterPatch,
  writeValidatedAdapterConfig,
  type RuntimeSettings, type SettingsFallback } from "./settings.js";
import { notifyWindows as defaultNotifyWindows, type WindowsNotify } from "./windows-notify.js";
import type { ProactiveEngine } from "./proactive.js";
import { OutboundDraftStore, type DraftPlatform, type DraftStatus } from "./drafts.js";
import type { SoulChatAttachmentInput } from "./soul-chat-types.js";
import type { RoomActivityTracker } from "./feiyu-room/room-activity.js";
import { DEFAULT_SOUL_PRESET_ID } from "./soul-native-bridge.js";
import { patchPoliciesInTx, resolveHintPatch, getPolicyInTx, savePolicyInTx, type BatchPolicyPatch, type MeteredScheduler } from "@dafeiyu/scheduler";

export interface PanelRuntimeOptions {
  api?: HostApi;
  dataRoot?: string;
  phoneDirectory?: string;
  settingsFallback?: SettingsFallback;
  notifyWindows?: WindowsNotify;
  proactive?: ProactiveEngine;
  roomActivity?: RoomActivityTracker;
  soulPresetId?: string;
  onSettingsChanged?: (next: RuntimeSettings) => void;
  writeAdapterConfig?: (configPath: string, payload: Record<string, unknown>) => Promise<void>;
  restoreAdapterConfig?: (configPath: string, originalRaw: string) => Promise<void>;
}

export function registerPanel(ctx: Host, s: SoulServices, scheduler: PolicySchedulerService & Partial<Pick<MeteredScheduler, "listSoulChatSummary" | "listUsageWarnings">>, outbox: OutboxService,
  bridge: SessionBridge, defaultTokenLimits?: SchedulerServiceOptions["default_token_limits"], wechatDirectory?: string, activities?: ActivityManager, supervisor?: ServiceSupervisor,
  syncReminders?: () => Promise<void>, panelOpts?: PanelRuntimeOptions) {
  const windowControl = wechatWindowControl(wechatDirectory);
  const syncWechatBlacklist = async () => {
    if (!wechatDirectory || typeof scheduler?.listPolicies !== "function") return;
    await windowControl.syncBlacklist(scheduler.listPolicies()).catch(() => {});
  };
  void syncWechatBlacklist();
  type Args = Record<string, unknown>;
  const date = () => toBeijingDate(nowUtcIso(s.clock));
  const tokens = (day: string) => {
    const rows = scheduler.listBudgetSummary(day);
    return { group_notes: rows.filter(r => r.slot_role === "group_notes"), coordination: rows.filter(r => r.slot_role === "coordination"),
      soul_wakeup: rows.filter(r => r.slot_role === "soul_wakeup"), soul_chat: scheduler.listSoulChatSummary?.(day) ?? [] };
  };
  // Slots can change providers during the day. Group complete receipts by the recorded model.
  const modelCache = (day: string) => s.db.runInTransaction(tx => tx.prepare(`WITH measured AS (
      SELECT model_id,cache_hit_tokens,prompt_tokens FROM sched_token_ledger WHERE biz_date_bj=? AND coverage_rate=1
      UNION ALL
      SELECT model_id,cache_hit_tokens,prompt_tokens FROM sched_soul_chat_usage WHERE biz_date_bj=? AND coverage_rate=1
    ) SELECT CASE WHEN lower(model_id) LIKE '%glm%' THEN '智谱'
             WHEN lower(model_id) LIKE '%deepseek%' THEN 'DeepSeek' ELSE '其他或未知' END AS model,
      SUM(cache_hit_tokens) AS hits, SUM(prompt_tokens) AS inputs FROM measured GROUP BY 1`).all(day, day));
  const reviewedMemories = (bank: string) => s.db.runInTransaction(tx => {
    // The reference ledger and offline profiles may have no local delivery log.
    if (tx.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('brain_pending_memories','mem_hindsight_documents')").get()?.n !== 2) return [];
    return tx.prepare(`SELECT m.candidate_id,m.status,m.decided_at,b.title,d.remote_status
      FROM brain_pending_memories m JOIN brain_shared_matters b ON b.matter_id=m.matter_id
      LEFT JOIN mem_hindsight_documents d ON d.document_id=m.candidate_id AND d.bank_id=COALESCE(m.delivered_bank,?)
      WHERE m.status IN ('confirmed','rejected') ORDER BY m.decided_at DESC,m.candidate_id LIMIT 20`).all(bank);
  });
  const { gaps, acknowledge } = gapReview(s);
  const desktops = () => s.db.runInTransaction(tx => tx.prepare("SELECT * FROM notify_desktop_items ORDER BY created_at DESC").all());
  type Method = "GET" | "POST";
  function register(path: string, methods: Method | Method[], handler: (input: Args, method: string) => unknown, allowEmptyBody = false) {
    ctx.connection.fetch.register({ path: "/api/dafeiyu/" + path, methods: Array.isArray(methods) ? methods : [methods], requestBody: "buffered", async fetch(req) {
      try {
        let args: Args;
        if (req.method === "GET") args = Object.fromEntries(new URL(req.url).searchParams);
        else if (allowEmptyBody) {
          const raw = await req.text();
          args = raw === "" ? {} : object(JSON.parse(raw));
        } else args = object(await req.json());
        const result = await handler(args, req.method);
        return result instanceof Response ? result : Response.json(result, { headers: { "cache-control": "no-store" } });
      } catch (error) {
        const code = error instanceof WindowControlUnavailable ? "WINDOW_CONTROL_UNAVAILABLE" : error instanceof PhoneAdapterUnavailable ? error.code : error instanceof DafeiyuError ? error.code : error instanceof SyntaxError ? "INVALID_ARGUMENT" : "INTERNAL_ERROR";
        const status = code === "WINDOW_CONTROL_UNAVAILABLE" || code === "PHONE_ADAPTER_UNAVAILABLE" || code === "DEVICE_OFFLINE" || code === "UPSTREAM_UNAVAILABLE" ? 503 : code === "INVALID_ARGUMENT" ? 400 : code === "FORBIDDEN_BINDING" ? 403 : code === "AMBIGUOUS_TARGET" || code === "SESSION_BUSY" || code === "CONFLICT" ? 409 : 500;
        return Response.json({ error: { code, message: error instanceof Error ? error.message : String(error) } }, { status });
      }
    } });
  }
  const checkedNames = new Set<string>();
  function policies() {
    const rows = scheduler.listPolicies();
    const keys = rows.filter(p => !p.display_name_custom && (!p.display_name.trim() || p.display_name === p.conversation_id)
      && !checkedNames.has(p.scope_key)).map(p => p.scope_key);
    if (!keys.length || !s.archive.listConversationNames) return rows;
    const names = s.archive.listConversationNames(keys).filter(p => p.display_name !== p.conversation_id);
    scheduler.syncConversationMetadata(names, undefined, true);
    keys.forEach(k => checkedNames.add(k));
    return names.length ? scheduler.listPolicies() : rows;
  }
  register("wechat-window", ["GET", "POST"], (a, method) => method === "GET"
    ? windowControl.read()
    : (panelOpts?.roomActivity
      ? panelOpts.roomActivity.track("work", { trigger: "device_operating", foreground: true, label: "操作微信窗口" }, () => windowControl.command(a))
      : windowControl.command(a)));
  // Reuse the owned-process port probe. A missing or old observation is unknown.
  let qqPorts: { at: number; main: boolean; receiver: boolean } | undefined;
  async function mainAccount() {
    if (!supervisor || !process.env.LOCALAPPDATA) return null;
    const path = join(process.env.LOCALAPPDATA, "Dafeiyu", "qq-astrbot", "data", "plugin_data",
      "astrbot_plugin_dafeiyu_qq", "main-connection.json");
    try {
      const { account_id } = JSON.parse(await readFile(path, "utf8"));
      return typeof account_id === "string" && /^\d+$/.test(account_id) ? account_id : null;
    } catch { return null; }
  }

  function policySummary() {
    // Reference schedulers have no SQL tables.
    if (!scheduler.listSoulChatSummary) {
      const rows = scheduler.listPolicies();
      const waiting = rows.filter(p => !p.trashed && !p.alias_of_scope_key && p.allow_extract && p.tier !== "archive_only" && p.backlog_count);
      return { total: rows.length, active: rows.filter(p => p.allow_extract && p.tier !== "archive_only").length,
        discoveries: rows.filter(p => !p.trashed && p.discovery_acknowledged === 0).length,
        scheduled: rows.filter(p => p.scheduled_fire_at).length,
        pending: waiting.reduce((n,p) => n + p.backlog_count, 0), pending_scope: waiting[0]?.scope_key ?? null, accounts: [] };
    }
    return s.db.runInTransaction(tx => {
      const monitored = "trashed=0 AND alias_of_scope_key IS NULL AND allow_extract=1 AND tier<>'archive_only'";
      const counts = tx.prepare(`SELECT COUNT(*) AS total,
          COUNT(*) FILTER(WHERE allow_extract=1 AND tier<>'archive_only') AS active,
          COUNT(*) FILTER(WHERE trashed=0 AND discovery_acknowledged=0) AS discoveries,
          COUNT(scheduled_fire_at) AS scheduled, COALESCE(SUM(backlog_count) FILTER(WHERE ${monitored}),0) AS pending
        FROM sched_conversation_policies`).get()!;
      const waiting = counts.pending && tx.prepare(`SELECT scope_key FROM sched_conversation_policies
        WHERE ${monitored} AND backlog_count>0 ORDER BY backlog_count DESC,scope_key LIMIT 1`).get();
      const accounts = tx.prepare(`SELECT account_id, MAX(last_received_at) AS last_received_at
        FROM sched_conversation_policies WHERE platform='qq' GROUP BY account_id`).all();
      return { total: Number(counts.total), active: Number(counts.active), discoveries: Number(counts.discoveries),
        scheduled: Number(counts.scheduled), pending: Number(counts.pending),
        pending_scope: waiting ? String(waiting.scope_key) : null, accounts };
    });
  }

  const enrichTodos = (list: SharedTodo[]) => list.length ? todoSources(s, scheduler, list) : list;

  register("overview", "GET", async a => {
    if (a.scope === "room") return { scope: "room" };
    const day = date();
    const scope = typeof a.scope === "string" && ["chat","board","policies","roster","usage","activities","settings"].includes(a.scope)
      ? a.scope : "all";
    const full = scope === "all", board = full || scope === "board", capture = full || scope === "policies";
    const [wx, main] = await Promise.all([windowControl.overview(), mainAccount()]);
    const { accounts, pending_scope, pending, ...stats } = policySummary();
    // A collector can still know a chat which was trashed or never registered in the panel.
    const review_scope = !wx.review_scopes.length ? null : scheduler.listSoulChatSummary
      ? s.db.runInTransaction(tx => tx.prepare(`SELECT p.scope_key FROM json_each(?) j
          JOIN sched_conversation_policies p ON p.scope_key=j.value WHERE p.trashed=0 ORDER BY j.key LIMIT 1`)
          .get(JSON.stringify(wx.review_scopes))?.scope_key ?? null)
      : wx.review_scopes.find(key => scheduler.getPolicy(key)?.trashed === false) ?? null;
    const receivers = accounts.filter(row => row.account_id !== main && /^\d+$/.test(String(row.account_id)));
    const ports = qqPorts && Date.now() - qqPorts.at < 45000 ? qqPorts : undefined;
    const allGaps = s.archive.listCaptureGaps({});
    const unread = gaps(allGaps);
    const today = allGaps.filter(g => toBeijingDate(g.created_at) === day);
    const inbox_health = {
      main: { online: ports?.main ?? null, last_received_at: accounts.find(r => r.account_id === main)?.last_received_at ?? null },
      receiver: { online: ports?.receiver ?? null, last_received_at: main && receivers.length === 1 ? receivers[0].last_received_at : null },
      last_wechat_observed_at: wx.account ? s.archive.lastWechatObservation?.(wx.account) ?? null : null,
      last_notification_at: s.archive.lastPhoneNotificationAt?.() ?? null, engine: wx.diagnostics?.engine ?? null,
      heartbeat_at: wx.heartbeat_at, review_count: wx.review_count, review_scope,
      pending_count: wx.state.pending_count, mode: wx.state.mode,
      new_gaps: today.length, unread_gaps: unread.length, wechat_new_gaps: today.filter(g => g.platform === "wechat").length,
      model_pending: pending, pending_scope,
    };
    const common = { scope, inbox_health, policy_stats: stats, wechat_window: capture ? { ...wx.state, diagnostics: wx.diagnostics } : wx.state, binding: bridge.getBinding(),
      session_id: bridge.sessions.id() ?? null, outbox: outbox.listOutboxStatus({}) };
    if (scope === "chat" || scope === "settings") return common;

    const overview = s.ledger.getDailyOverview(day);
    const open_conflicts = s.ledger.listConflicts("open");
    const rawTodos = s.ledger.listTodos({});
    const board_todos = board ? enrichTodos(rawTodos) : rawTodos;
    const pending_memories = s.ledger.listPendingMemories();
    const groups = scheduler.listGroups();
    const desktop_items = board ? desktops() : [];
    const board_stats = { matters: overview.matters.length, conflicts: open_conflicts.length,
      todos: rawTodos.filter(t => t.status === "open").length, memories: pending_memories.length,
      desktop: board ? desktop_items.length : s.db.runInTransaction(tx =>
        Number(tx.prepare("SELECT count(*) AS n FROM notify_desktop_items").get()?.n)) };
    const usage = tokens(day);
    const policy_names = scope === "usage" && scheduler.listSoulChatSummary ? s.db.runInTransaction(tx => tx.prepare(
      "SELECT scope_key,display_name FROM sched_conversation_policies WHERE scope_key IN (SELECT value FROM json_each(?))"
    ).all(JSON.stringify(Object.values(usage).flat().map(r => r.scope_key)))) : undefined;
    // listMatters returns summaries. Read current fields in one batch, including older events.
    const agendaPool = new Map(overview.matters.map(m => [m.matter_id, m]));
    if (scope === "board") {
      for (const m of s.ledger.listMatters({})) if (!agendaPool.has(m.matter_id)) agendaPool.set(m.matter_id, m);
    }
    const candidates = [...agendaPool.values()];
    const baseEvidence = !board ? undefined : s.ledger.listBoardEvidence?.({
      ...overview, matters: candidates, conflicts: open_conflicts,
    }) ?? candidates.map(m => {
      const detail = s.ledger.getMatterDetail(m.matter_id);
      const refs = open_conflicts.filter(c => c.matter_id === m.matter_id).flatMap(c => c.source_refs);
      const history = detail?.field_history?.filter(f => f.intent === "reschedule" || refs.some(r =>
        r.namespace === f.source_ref.namespace && r.record_id === f.source_ref.record_id && r.revision === f.source_ref.revision));
      return { matter_id: m.matter_id, fields: detail?.fields ?? [], history: history ?? [] };
    });
    const conflict_titles: Record<string, string> = {};
    const updated = new Set(overview.matters.map(m => m.matter_id));
    const todayEvents = new Set(baseEvidence?.filter(e => e.fields.some(f => f.field_name === "date" && f.value === day))
      .map(e => e.matter_id));
    const agenda_matters = scope === "board" ? candidates
      .filter(m => updated.has(m.matter_id) || todayEvents.has(m.matter_id))
      .map(m => ({
        ...m,
        agenda_tag: todayEvents.has(m.matter_id)
          ? (m.status === "cancelled" ? "today_cancelled" : "today_event")
          : "updated_today",
      })) : undefined;
    const needed = new Set([...updated, ...todayEvents, ...open_conflicts.map(c => c.matter_id)]);
    const evidence = baseEvidence?.filter(e => needed.has(e.matter_id));
    if (board && evidence) {
      const seenEvidence = new Set(evidence.map(e => e.matter_id));
      for (const m of agenda_matters ?? overview.matters) conflict_titles[m.matter_id] = m.title;
      for (const c of open_conflicts) {
        if (!conflict_titles[c.matter_id] || !seenEvidence.has(c.matter_id)) {
          const detail = s.ledger.getMatterDetail(c.matter_id);
          if (detail) {
            conflict_titles[c.matter_id] = detail.title;
            if (!seenEvidence.has(c.matter_id)) {
              seenEvidence.add(c.matter_id);
              const refs = open_conflicts.filter(item => item.matter_id === c.matter_id).flatMap(item => item.source_refs);
              const history = detail.field_history?.filter(f => f.intent === "reschedule" || refs.some(r =>
                r.namespace === f.source_ref.namespace && r.record_id === f.source_ref.record_id && r.revision === f.source_ref.revision));
              evidence.push({ matter_id: c.matter_id, fields: detail.fields ?? [], history: history ?? [] });
            }
          }
        }
      }
    }
    return {
      ...common, board_stats, groups, tokens: usage, policy_names,
      ...(agenda_matters && { agenda_matters }),
      ...(board && { overview, open_conflicts, conflict_titles, board_todos, evidence, pending_memories, desktop_items,
        reviewed_memories: reviewedMemories(s.memory.getBankStatus().active_bank) }),
      model_cache: scheduler.listSoulChatSummary ? modelCache(day) : [],
      coord_thread: s.ledger.getCoordThreadStatus?.() ?? null,
      ...(capture && {
        policies: policies(),
        default_token_limits: hasSavedDefaultLimits(s.db)
          ? (() => {
              const d = readRuntimeSettings(s.db, settingsFallback).defaults;
              return { ...defaultTokenLimits, normal: d.normal_token_limit, important: d.important_token_limit };
            })()
          : defaultTokenLimits,
        backlog: scheduler.listBacklogAlerts(),
        gaps: unread,
      }),
      verify_source_calls: Number(s.db.runInTransaction(tx => tx.prepare("SELECT value FROM plugin_counters WHERE name='verify_source'").get()?.value ?? 0))
    };
  });
  register("coord-reset", "POST", () => s.ledger.resetCoordThread?.() ?? invalid("Coordinator unavailable"));
  register("matters", "GET", a => a.matter_id ? s.ledger.getMatterDetail(text(a, "matter_id")) :
    s.ledger.listMatters({ group_id: a.group_id as string | undefined, q: a.q as string | undefined }));
  register("conflicts", "GET", () => s.ledger.listConflicts("open"));
  register("todos", "GET", a => {
    const ownership = a.ownership;
    if (ownership !== undefined && ownership !== "mine" && ownership !== "organization") invalid("Invalid ownership");
    return enrichTodos(s.ledger.listTodos({ ownership }));
  });
  register("todo-action", "POST", async a => {
    const action = a.action;
    if (action !== "claim" && action !== "complete" && action !== "reopen" && action !== "dismiss") invalid("Invalid todo action");
    if (!s.ledger.updateTodo || !syncReminders) invalid("Todo actions unavailable");
    const todo = s.ledger.updateTodo(text(a, "todo_id"), action);
    await syncReminders();
    return enrichTodos([todo])[0];
  });
  register("decisions", "POST", a => s.ledger.applyOwnerDecision(decision(a)));
  register("groups", "GET", () => scheduler.listGroups());
  register("group", "POST", a => {
    for (const field of ["group_id", "name", "topic_kind"]) text(a, field);
    if (typeof a.board_enabled !== "boolean" || !(a.description === null || typeof a.description === "string")) invalid("Invalid group");
    return scheduler.upsertGroup(a as unknown as WorkspaceGroupInput);
  });
  register("policies", "GET", policies);
  register("policy-trash", "POST", async a => {
    const trashed = a.trashed;
    if (typeof trashed !== "boolean") invalid("Expected trashed switch");
    const keys = a.scope_keys === undefined ? [text(a, "scope_key")] : a.scope_keys;
    const { updated_count } = s.db.runInTransaction(tx =>
      patchPoliciesInTx(tx, keys, { monitoring: trashed ? "trash" : "restore" }, nowUtcIso(s.clock)));
    await syncWechatBlacklist();
    return { updated_count, trashed };
  });
  register("policies-batch", "POST", async a => {
    const result = s.db.runInTransaction(tx =>
      patchPoliciesInTx(tx, a.scope_keys, object(a.patch), nowUtcIso(s.clock)));
    await syncWechatBlacklist();
    return result;
  });
  register("policy-ack", "POST", a => {
    const key = text(a, "scope_key");
    if (a.blacklist === true) {
      const p = scheduler.getPolicy(key) ?? invalid("Unknown scope");
      return scheduler.upsertPolicy({ ...p, tier: "archive_only", delay_s: 0, daily_run_hhmm: null,
        allow_extract: false }, { acknowledge: true });
    }
    return scheduler.acknowledgeConversation(key);
  });
  register("policy-monitor", "POST", a => {
    if (typeof a.enabled !== "boolean") invalid("Expected monitoring switch");
    const key = text(a, "scope_key");
    const patch = a.enabled
      ? { monitoring: "enable", tier: a.tier, delay_s: a.delay_s, daily_run_hhmm: a.daily_run_hhmm }
      : { monitoring: "blacklist" };
    return s.db.runInTransaction(tx => {
      patchPoliciesInTx(tx, [key], patch, nowUtcIso(s.clock));
      return getPolicyInTx(tx, key);
    });
  });
  register("policy", "POST", async a => {
    const p = a as unknown as PolicyInput & BatchPolicyPatch;
    const saved = s.db.runInTransaction(tx => {
      const existing = getPolicyInTx(tx, p.scope_key);
      const at = nowUtcIso(s.clock);
      // Older editors round-trip the full GET response and change only the primary selector.
      const legacyEdit = existing && "policy_version" in p && p.group_hint_mode === undefined &&
        p.group_id !== existing.group_id && JSON.stringify(p.group_ids) === JSON.stringify(existing.group_ids);
      let hints: BatchPolicyPatch = p;
      if (p.group_hint_mode === "clear") hints = { group_hint_mode: "clear", ...(p.new_group && { new_group: p.new_group }) };
      else if (legacyEdit) hints = { group_id: p.group_id };
      else if (Array.isArray(p.group_ids)) hints = { ...p, group_id: p.group_ids[0] ?? null };
      const requested = resolveHintPatch(tx, hints, at) ?? [];
      const group_ids = p.group_hint_mode === "add" ? [...new Set([...(existing?.group_ids ?? []), ...requested])] : requested;
      // Full-form saves can come from a tab opened before a trash/restore action.
      const next = { ...p, trashed: existing?.trashed ?? false, group_id: group_ids[0] ?? null, group_ids, display_name: existing?.display_name ?? p.display_name };
      assertPolicy(next);
      const starting = existing?.tier === "archive_only" && next.tier !== "archive_only" && next.allow_extract;
      return savePolicyInTx(tx, next, at, { acknowledge: starting });
    });
    if (saved.platform === "wechat" && saved.trashed) await syncWechatBlacklist();
    return saved;
  });
  register("alias", "POST", async a => {
    const p = scheduler.getPolicy(text(a, "scope_key"));
    if (!p) invalid("Unknown scope");
    const target = a.alias_of_scope_key === null ? null : text(a, "alias_of_scope_key");
    if (target && !scheduler.getPolicy(target)) invalid("Unknown alias target");
    const name = text(a, "display_name").trim();
    const updated = scheduler.upsertPolicy({ ...p, display_name: name, alias_of_scope_key: target }, { manual_name: name !== p.display_name });
    if (updated.platform === "wechat" && updated.trashed) await syncWechatBlacklist();
    return updated;
  });
  register("backlog", "GET", () => scheduler.listBacklogAlerts());
  register("backlog-action", "POST", a => {
    if (a.action !== "boost_budget" && a.action !== "fast_forward" && a.action !== "archive_only") invalid("Unknown backlog action");
    if (a.extra_tokens !== undefined) assertInteger(a.extra_tokens, "extra_tokens", 1);
    return scheduler.applyBacklogAction(text(a, "scope_key"), a.action, a.extra_tokens);
  });
  register("gaps", "GET", () => gaps());
  register("gaps-ack", "POST", a => acknowledge(a.all === true, a.gap_ids ?? (a.all === true ? [] : [text(a, "gap_id")])));
  register("roster", "GET", a => s.ledger.searchRoster(String(a.q ?? "")));
  register("roster-import", "POST", a => {
    if (a.format !== "csv" && a.format !== "json") invalid("Expected csv or json");
    return s.ledger.importRoster(a.format, text(a, "content"));
  });
  register("roster-action", "POST", a => {
    const action = text(a, "action");
    if (!["confirm_identity", "set_owner", "merge_person"].includes(action)) invalid("Unknown roster action");
    return s.db.runInTransaction(tx => {
      if (action === "confirm_identity") {
        const platform = text(a, "platform"), accountId = text(a, "account_id"), externalId = text(a, "external_sender_id");
        const nextName = typeof a.display_name === "string" && a.display_name.trim() ? a.display_name.trim() : null;
        const row = tx.prepare(`SELECT identity_id, person_id, display_name FROM brain_roster_identities
          WHERE platform=? AND account_id=? AND external_sender_id=?`).get(platform, accountId, externalId);
        if (!row) invalid("未找到对应渠道身份");
        tx.prepare("UPDATE brain_roster_identities SET confirmed=1, display_name=COALESCE(?, display_name) WHERE identity_id=?")
          .run(nextName, row.identity_id);
        if (nextName) tx.prepare("UPDATE brain_roster_people SET display_name=? WHERE person_id=?").run(nextName, row.person_id);
        return { ok: true, action, person_id: String(row.person_id) };
      }
      if (action === "set_owner") {
        const personId = text(a, "person_id");
        const isOwner = a.is_owner !== false;
        const person = tx.prepare("SELECT person_id, display_name FROM brain_roster_people WHERE person_id=?").get(personId);
        if (!person) invalid("未找到对应人员");
        tx.prepare("UPDATE brain_roster_people SET is_owner=? WHERE person_id=?").run(Number(isOwner), personId);
        if (isOwner) {
          tx.prepare("UPDATE brain_roster_identities SET confirmed=1 WHERE person_id=?").run(personId);
          tx.prepare("UPDATE brain_shared_todos SET ownership='mine' WHERE assignee_person_id=?").run(personId);
        }
        return { ok: true, action, person_id: personId, is_owner: isOwner };
      }
      const sourceId = text(a, "source_person_id"), targetId = text(a, "target_person_id");
      if (sourceId === targetId) invalid("不能合并到同一人员");
      const src = tx.prepare("SELECT person_id, is_owner FROM brain_roster_people WHERE person_id=?").get(sourceId);
      const dst = tx.prepare("SELECT person_id, is_owner FROM brain_roster_people WHERE person_id=?").get(targetId);
      if (!src || !dst) invalid("待合并人员不存在");
      tx.prepare("UPDATE brain_roster_identities SET person_id=?, confirmed=1 WHERE person_id=?").run(targetId, sourceId);
      tx.prepare("UPDATE OR IGNORE brain_member_profiles SET person_id=? WHERE person_id=?").run(targetId, sourceId);
      tx.prepare("DELETE FROM brain_member_profiles WHERE person_id=?").run(sourceId);
      tx.prepare("UPDATE OR IGNORE brain_roster_roles SET person_id=? WHERE person_id=?").run(targetId, sourceId);
      tx.prepare("DELETE FROM brain_roster_roles WHERE person_id=?").run(sourceId);
      tx.prepare("UPDATE brain_shared_todos SET assignee_person_id=?, ownership=CASE WHEN ? THEN 'mine' ELSE ownership END WHERE assignee_person_id=?")
        .run(targetId, Number(Boolean(dst.is_owner)), sourceId);
      tx.prepare("DELETE FROM brain_identity_suggestions WHERE target_person_id=?").run(sourceId);
      if (src.is_owner && !dst.is_owner) tx.prepare("UPDATE brain_roster_people SET is_owner=1 WHERE person_id=?").run(targetId);
      tx.prepare("DELETE FROM brain_roster_people WHERE person_id=?").run(sourceId);
      return { ok: true, action, source_person_id: sourceId, target_person_id: targetId };
    });
  });
  const settingsFallback: SettingsFallback = {
    ...panelOpts?.settingsFallback,
  };
  function hostProviderIds(): Set<string> {
    const ids = new Set<string>();
    try {
      const rawProviders = ctx.llm?.listProviders?.();
      if (Array.isArray(rawProviders)) {
        for (const item of rawProviders) {
          const id = typeof item === "string" ? item
            : item && typeof item === "object" ? String((item as Record<string, unknown>).id ?? (item as Record<string, unknown>).provider ?? "") : "";
          if (id.trim()) ids.add(id.trim().toLowerCase());
        }
      }
    } catch {}
    const soulProv = ctx.agentDefaultModel?.currentSelection?.()?.provider;
    if (soulProv && soulProv.trim()) ids.add(soulProv.trim().toLowerCase());
    return ids;
  }
  async function settingsSnapshot() {
    const settings = readRuntimeSettings(s.db, settingsFallback);
    const soulDefault = ctx.agentDefaultModel?.currentSelection?.() ?? null;
    const hostIds = hostProviderIds();
    const rawCustomProviders = await listPublicCustomProviders(panelOpts?.dataRoot);
    const customProviders = rawCustomProviders.map(p => ({
      ...p,
      ...(hostIds.has(p.id.toLowerCase()) ? { host_conflict: true } : {}),
    }));
    const customCatalog = customProviders
      .filter(p => p.enabled && !p.host_conflict)
      .map(p => ({ provider: p.id, display_name: p.display_name, source: "custom" as const, models: p.models }));
    const [catalog, wechatAdapter, phoneAdapter, wx] = await Promise.all([
      listHostModelCatalog(
        ctx,
        [
          settings.models.group_notes, settings.models.coordination,
          settings.models.fallback_group_notes, settings.models.fallback_coordination, soulDefault,
        ],
        customCatalog,
        [soulDefault],
        [settingsFallback.group_notes, settingsFallback.coordination],
        customProviders.map(p => p.id),
      ),
      readWechatAdapterSettings(wechatDirectory),
      readPhoneAdapterSettings(panelOpts?.phoneDirectory),
      windowControl.overview(),
    ]);
    const qqAccounts = new Set<string>();
    const wechatAccounts = new Set<string>();
    if (typeof scheduler?.listPolicies === "function") {
      for (const p of scheduler.listPolicies()) {
        if (p.platform === "qq" && p.account_id) qqAccounts.add(p.account_id);
        if (p.platform === "wechat" && p.account_id) wechatAccounts.add(p.account_id);
      }
    }
    if (wx.account) wechatAccounts.add(wx.account);
    const mainQq = await mainAccount();
    if (mainQq) qqAccounts.add(mainQq);
    const bank = typeof s.memory?.getBankStatus === "function" ? s.memory.getBankStatus() : null;
    return {
      settings,
      catalog,
      custom_providers: customProviders,
      default_urgent_prompt_hint: DEFAULT_URGENT_PROMPT_HINT,
      soul_default_model: soulDefault,
      discovered_accounts: { qq: [...qqAccounts].sort(), wechat: [...wechatAccounts].sort() },
      wechat_adapter: wechatAdapter,
      phone_adapter: phoneAdapter,
      memory_bank: bank,
      binding: bridge?.getBinding?.() ?? null,
    };
  }
  let settingsWriteTail: Promise<void> = Promise.resolve();
  function serializeSettingsWrite<T>(fn: () => Promise<T>): Promise<T> {
    const next = settingsWriteTail.then(fn, fn);
    settingsWriteTail = next.then(() => {}, () => {});
    return next;
  }
  register("settings", ["GET", "POST"], async (a, method) => {
    if (method === "GET") return serializeSettingsWrite(() => settingsSnapshot());
    return serializeSettingsWrite(async () => {
      const wechatPatch = a.wechat_adapter !== undefined && a.wechat_adapter !== null
        ? (() => {
            const w = object(a.wechat_adapter);
            return {
              ...(w.ocr_engine !== undefined ? { ocr_engine: w.ocr_engine as "auto" | "wxocr" | "rapidocr" } : {}),
              ...(w.foreground_idle_seconds !== undefined ? { foreground_idle_seconds: Number(w.foreground_idle_seconds) } : {}),
              ...(w.capture_mode !== undefined ? { capture_mode: w.capture_mode as "blacklist" | "selected" } : {}),
              ...(w.taskbar_toggle_enabled !== undefined ? { taskbar_toggle_enabled: Boolean(w.taskbar_toggle_enabled) } : {}),
            };
          })()
        : null;
      const phonePatch = a.phone_adapter !== undefined && a.phone_adapter !== null
        ? (() => {
            const ph = object(a.phone_adapter);
            return {
              ...(ph.notification_enabled !== undefined ? { notification_enabled: Boolean(ph.notification_enabled) } : {}),
              ...(ph.poll_ms !== undefined ? { poll_ms: Number(ph.poll_ms) } : {}),
              ...(ph.burst_poll_ms !== undefined ? { burst_poll_ms: Number(ph.burst_poll_ms) } : {}),
              ...(ph.burst_duration_ms !== undefined ? { burst_duration_ms: Number(ph.burst_duration_ms) } : {}),
            };
          })()
        : null;
      const preparedSettings = prepareRuntimeSettings(s.db, a, settingsFallback);
      let soulNextRoute: Route | null = null;
      let soulModelChanged = false;
      if (a.soul_default_model !== undefined && a.soul_default_model !== null) {
        const m = object(a.soul_default_model);
        soulNextRoute = { provider: text(m, "provider").trim(), model: text(m, "model").trim() };
        const curRoute = ctx.agentDefaultModel?.currentSelection?.();
        soulModelChanged = !curRoute || curRoute.provider !== soulNextRoute.provider || curRoute.model !== soulNextRoute.model;
      }
      const preparedWechat = wechatPatch ? await validateWechatAdapterPatch(wechatDirectory, wechatPatch) : null;
      const preparedPhone = phonePatch ? await validatePhoneAdapterPatch(panelOpts?.phoneDirectory, phonePatch) : null;

      const writeCfg = panelOpts?.writeAdapterConfig ?? writeValidatedAdapterConfig;
      const restoreCfg = panelOpts?.restoreAdapterConfig ?? restoreRawAdapterConfig;
      const writtenFiles: { label: string; configPath: string; originalRaw: string }[] = [];
      let saved: RuntimeSettings;
      try {
        if (preparedWechat) {
          await writeCfg(preparedWechat.configPath, preparedWechat.current);
          writtenFiles.push({ label: "微信采集器配置", configPath: preparedWechat.configPath, originalRaw: preparedWechat.originalRaw });
        }
        if (preparedPhone) {
          await writeCfg(preparedPhone.configPath, preparedPhone.current);
          writtenFiles.push({ label: "备用机配置", configPath: preparedPhone.configPath, originalRaw: preparedPhone.originalRaw });
        }
        saved = commitRuntimeSettings(s.db, preparedSettings.next, preparedSettings.updatedKeys, s.clock);
      } catch (err) {
        const rollbackErrors: string[] = [];
        for (const f of [...writtenFiles].reverse()) {
          try {
            await restoreCfg(f.configPath, f.originalRaw);
          } catch (rbErr) {
            rollbackErrors.push(`${f.label}（${rbErr instanceof Error ? rbErr.message : String(rbErr)}）`);
          }
        }
        if (rollbackErrors.length > 0) {
          const origMsg = err instanceof Error ? err.message : String(err);
          throw new Error(`${origMsg}；回滚恢复失败，以下配置可能未恢复原值：${rollbackErrors.join("；")}`);
        }
        throw err;
      }
      if (soulModelChanged && soulNextRoute && typeof ctx.agentDefaultModel?.saveSelection === "function") {
        await ctx.agentDefaultModel.saveSelection(soulNextRoute);
      }
      panelOpts?.onSettingsChanged?.(saved);
      return settingsSnapshot();
    });
  });
  register("settings/provider", "POST", async a => {
    const reqId = text(a, "id").trim().toLowerCase();
    if (hostProviderIds().has(reqId)) {
      invalid(`供应商 ID「${reqId}」与 DSH 宿主内置供应商重名，请更换其他标识（例如加 custom- 前缀）`);
    }
    await upsertCustomProvider(panelOpts?.dataRoot, {
      id: text(a, "id"),
      display_name: typeof a.display_name === "string" ? a.display_name : undefined,
      base_url: text(a, "base_url"),
      api_key: typeof a.api_key === "string" ? a.api_key : undefined,
      clear_api_key: a.clear_api_key === true,
      create_only: a.create_only === true,
      keep_api_key_on_url_change: a.keep_api_key_on_url_change === true,
      thinking_mode: a.thinking_mode === "off" || a.thinking_mode === "on" ? a.thinking_mode : "default",
      models: Array.isArray(a.models) ? a.models as (string | { id: string; name?: string })[] : undefined,
      enabled: a.enabled !== false,
    }, nowUtcIso(s.clock));
    return settingsSnapshot();
  });
  register("settings/provider-delete", "POST", async a => {
    await deleteCustomProvider(panelOpts?.dataRoot, text(a, "id"));
    return settingsSnapshot();
  });
  register("settings/fetch-models", "POST", async a => {
    let base_url = typeof a.base_url === "string" ? a.base_url.trim() : "";
    let api_key = typeof a.api_key === "string" ? a.api_key.trim() : "";
    if (typeof a.provider_id === "string" && a.provider_id.trim()) {
      const targetId = a.provider_id.trim().toLowerCase();
      const existing = (await readCustomProviders(panelOpts?.dataRoot)).find(p => p.id === targetId);
      if (existing) {
        if (!base_url) base_url = existing.base_url;
        const originMatches = sameProviderOrigin(existing.base_url, base_url);
        if (!api_key && a.clear_api_key !== true) {
          if (originMatches) api_key = existing.api_key;
          else if (existing.api_key.trim()) {
            invalid("接口地址来源已变更，请重新填写 API Key 或勾选「清除已存密钥」后再拉取模型");
          }
        }
      }
    }
    if (!base_url) invalid("请先填写供应商的 Base URL");
    const models = await fetchProviderModels({ base_url, api_key });
    return { ok: true, models };
  });
  register("settings/apply-budget", "POST", a => {
    const scope = a.scope === "monitored_limited" ? "monitored_limited" : "monitored_all";
    let limit: number | null;
    if (a.daily_token_limit === null || a.daily_token_limit === "") limit = null;
    else {
      assertInteger(a.daily_token_limit, "daily_token_limit", 1000);
      limit = Number(a.daily_token_limit);
    }
    const allPolicies = scheduler.listPolicies();
    const targetKeys = allPolicies
      .filter(p => !p.trashed && !p.alias_of_scope_key && p.allow_extract && p.tier !== "archive_only")
      .filter(p => scope === "monitored_all" || p.daily_token_limit !== null)
      .map(p => p.scope_key);
    if (!targetKeys.length) return { updated_count: 0, daily_token_limit: limit };
    const result = s.db.runInTransaction(tx =>
      patchPoliciesInTx(tx, targetKeys, { daily_token_limit: limit }, nowUtcIso(s.clock)));
    return { updated_count: result.updated_count, daily_token_limit: limit };
  });
  register("settings/test-model", "POST", async a => {
    const provider = text(a, "provider").trim();
    const model = text(a, "model").trim();
    const slot = a.slot === "coordination" ? "coordination" : "group_notes";
    const settings = readRuntimeSettings(s.db, settingsFallback);
    const params = a.params !== undefined
      ? cleanSlotParams(a.params, "params")
      : settings.models.slot_params[slot];
    if (!panelOpts?.api) invalid("当前运行环境不支持模型连通性测试");
    return testModelRoute(ctx, panelOpts.api, { provider, model }, slot, { params, dataRoot: panelOpts?.dataRoot });
  });
  register("settings/test-urgent", "POST", async a => {
    const settings = readRuntimeSettings(s.db, settingsFallback);
    const now = nowUtcIso(s.clock);
    const bjTime = new Date(Date.parse(now) + 8 * 3_600_000).toISOString().slice(11, 19);
    const eventId = "test_urgent_" + randomUUID().slice(0, 12);
    const title = "大肥鱼要紧提醒测试";
    const body = `【测试要紧提醒】通道联调校验（北京时间 ${bjTime}）。若看到此通知，说明桌面弹窗与大黑板通道工作正常。`;
    const quiet = isInQuietHours(settings.urgent_rules, now);
    const channels = settings.urgent_rules.channels;
    const report: Record<string, unknown> = { event_id: eventId, at: now, quiet_hours_active: quiet };
    s.db.runInTransaction(tx => {
      tx.prepare(`INSERT INTO notify_desktop_items(item_id,event_id,version,title,body,urgency,created_at)
        VALUES(?,?,1,?,?,'urgent',?)`).run(newId("notification"), eventId, title, body, now);
    });
    report.board = { ok: true };
    if (!channels.desktop) {
      report.desktop = { ok: false, skipped: true, reason: "桌面弹窗通道已关闭" };
    } else if (quiet && a.force !== true) {
      report.desktop = { ok: false, skipped: true, reason: "当前处于免打扰时段" };
    } else {
      const started = performance.now();
      try {
        await (panelOpts?.notifyWindows ?? defaultNotifyWindows)({ event_id: eventId, version: 1, title, body });
        report.desktop = { ok: true, elapsed_ms: Math.round(performance.now() - started) };
      } catch (error) {
        report.desktop = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    const sessionId = bridge?.sessions?.id?.() ?? null;
    report.soul = !channels.soul
      ? { ok: false, skipped: true, reason: "主会话通道已关闭" }
      : { ok: true, session_ready: Boolean(sessionId), note: sessionId ? "主会话已就绪，真实要紧消息将自动写入对话时间线" : "主会话尚未打开，真实要紧消息到来时会自动创建" };
    const binding = bridge?.getBinding?.() ?? null;
    if (!channels.clawbot) {
      report.clawbot = { ok: false, skipped: true, reason: "微信 ClawBot 通道已关闭" };
    } else if (!binding) {
      report.clawbot = { ok: false, skipped: true, reason: "尚未绑定微信 ClawBot" };
    } else if (a.include_clawbot === true) {
      const expiresAt = new Date(Date.parse(now) + 3_600_000).toISOString();
      s.db.runInTransaction(tx => {
        outbox.enqueueInTx(tx, {
          event_id: eventId, version: 1, binding_version: binding.binding_version,
          account_id: binding.account_id, owner_id: binding.owner_id, route: "clawbot",
          body, available_at: now, expires_at: expiresAt,
        });
      });
      report.clawbot = { ok: true, enqueued: true, note: "已加入 ClawBot 外发队列，请前往「用量与投递」查看送达回执" };
    } else {
      report.clawbot = { ok: true, skipped: true, bound: true, note: "ClawBot 已绑定（默认测试不外发真实微信，可勾选同步外发复测）" };
    }
    return report;
  });
  if (s.living) {
    const soul = s.living;
    register("living-soul", ["GET","POST"], async (a,method)=>{
      if (method==="POST") {
        if (a.action==="diary") await soul.diary();
        else if (a.action==="anchors") soul.anchors.save(a.anchors as typeof soul.anchors.current);
        else if (a.action==="consent") soul.senses.set(a.sense as Parameters<typeof soul.senses.set>[0],a.consent as Parameters<typeof soul.senses.set>[1]);
        else invalid("请选择手账、人格或感知操作");
      }
      if (a.view==="diary") return { day:toBeijingDate(nowUtcIso(s.clock)),life:soul.life,diaries:soul.pages() };
      return soul.snapshot();
    });
    register("living-memory", ["GET", "POST"], async (a, method) => {
      if (method === "POST") {
        const action = String(a.action ?? "");
        if (action === "confirm") {
          const item = soul.memory.confirm(text(a, "id"));
          soul.notify("memory_write");
          return { item, stats: soul.memory.stats(), pending: soul.memory.listPending(), maintenance: soul.memory.maintenanceReport() };
        }
        if (action === "ignore") {
          const item = soul.memory.ignore(text(a, "id"));
          return { item, stats: soul.memory.stats(), pending: soul.memory.listPending(), maintenance: soul.memory.maintenanceReport() };
        }
        if (action === "merge") {
          const item = soul.memory.merge(text(a, "id"), text(a, "target_id"), text(a, "text"));
          soul.notify("memory_write");
          return { item, stats: soul.memory.stats(), pending: soul.memory.listPending(), maintenance: soul.memory.maintenanceReport() };
        }
        if (action === "merge_active") {
          const item = soul.memory.mergeActive(text(a, "id"), text(a, "target_id"), text(a, "text"));
          soul.notify("memory_write");
          return { item, stats: soul.memory.stats(), pending: soul.memory.listPending(), maintenance: soul.memory.maintenanceReport() };
        }
        if (!["remember", "pin", "retract"].includes(action)) invalid("请选择记住、钉住、撤回、确认、忽略或合并");
        let payload = a;
        let related: ReturnType<typeof soul.memory.checkRelated> | undefined;
        if (action === "remember") {
          let valid_until = a.valid_until;
          const hasBjField = "valid_until_bj" in a && a.valid_until_bj !== undefined && a.valid_until_bj !== null && a.valid_until_bj !== "";
          if (hasBjField && typeof a.valid_until_bj !== "string") invalid("约定期限必须为北京时间字符串，如 2026-12-25 15:00");
          const bjStr = typeof a.valid_until_bj === "string" ? a.valid_until_bj.trim() : "";
          if (bjStr) {
            if (valid_until !== undefined && valid_until !== null) invalid("请只填写 valid_until 或 valid_until_bj 其中之一");
            const raw = bjStr.replace(" ", "T");
            const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d))?$/.exec(raw);
            if (!m) invalid("约定期限请填写有效的北京时间，如 2026-12-25 15:00");
            const [Y, M, D, hh, mm, ss] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? "0")];
            if (Y < 2000 || Y > 2099 || M < 1 || M > 12 || D < 1 || D > 31 || hh > 23 || mm > 59 || ss > 59)
              invalid("约定期限日期或时间超出范围（年份限 2000–2099）");
            const parsed = Date.UTC(Y, M - 1, D, hh - 8, mm, ss);
            const roundTrip = new Date(parsed + 8 * 3_600_000);
            if (!Number.isFinite(parsed) || roundTrip.getUTCFullYear() !== Y || roundTrip.getUTCMonth() + 1 !== M ||
                roundTrip.getUTCDate() !== D || roundTrip.getUTCHours() !== hh || roundTrip.getUTCMinutes() !== mm) {
              invalid("约定期限日期无效，请核对月份与日期");
            }
            valid_until = parsed;
          }
          payload = { ...a, ...(valid_until !== undefined ? { valid_until } : {}) };
          if (typeof a.kind === "string" && typeof a.text === "string" && a.text.trim()) {
            related = soul.memory.checkRelated({
              kind: a.kind as Parameters<typeof soul.memory.checkRelated>[0]["kind"],
              subject: typeof a.subject === "string" ? a.subject : "owner",
              text: a.text.trim(),
              tags: Array.isArray(a.tags) ? a.tags.filter((t): t is string => typeof t === "string") : [],
            });
          }
        }
        const item = await memoryAction(s, payload);
        return { item, stats: soul.memory.stats(), pending: soul.memory.listPending(), maintenance: soul.memory.maintenanceReport(), ...(related ? { related } : {}) };
      }
      if (typeof a.id === "string" && a.id.trim()) {
        return { item: soul.memory.get(a.id.trim()) };
      }
      const filter = { q: String(a.q ?? ""), tag: String(a.tag ?? ""), deep: a.deep === "true", limit: Number(a.limit ?? 40) };
      return { stats: soul.memory.stats(), items: filter.q || filter.tag ? soul.memory.recall(filter) : soul.memory.list(filter), pending: soul.memory.listPending(), maintenance: soul.memory.maintenanceReport() };
    });
  }
  register("pending-memories", "GET", () => s.ledger.listPendingMemories());
  register("recall", "GET", a => {
    const limit = Number(a.limit ?? 10);
    assertInteger(limit, "limit", 1);
    return s.memory.recallReadOnlyForExternalBot({ q: text(a, "q"), limit });
  });
  register("memory-review", "POST", a => {
    if (a.action !== "confirm" && a.action !== "reject") invalid("Expected confirm or reject");
    return memoryAction(s, a);
  });
  register("usage-warnings", "GET", () => scheduler.listUsageWarnings?.() ?? []);
  register("tokens", "GET", a => tokens(String(a.biz_date_bj ?? date())));
  register("outbox", "GET", a => outbox.listOutboxStatus({ event_id: a.event_id as string | undefined }));
  register("desktop", "GET", desktops);
  register("desktop/read", "POST", a => {
    const event_id = text(a, "event_id");
    assertInteger(a.version, "version", 1);
    const version = a.version;
    const existing = s.db.runInTransaction(tx => tx.prepare("SELECT read_at FROM notify_desktop_items WHERE event_id=? AND version=?").get(event_id, version));
    if (!existing) invalid("找不到对应的桌面通知");
    outbox.markOwnerRead(event_id, version, "desktop");
    const row = s.db.runInTransaction(tx => tx.prepare("SELECT read_at FROM notify_desktop_items WHERE event_id=? AND version=?").get(event_id, version));
    return { ok: true, event_id, version, read_at: row?.read_at ?? null };
  });
  register("main-session", "POST", a => bridge.openMainSession(a.renew === true));
  register("soul-chat", ["GET", "POST"], (a, method) => {
    if (method === "GET") return a.request_id === undefined
      ? bridge.getSoulChatSnapshot() : bridge.getPanelReceipt(text(a, "request_id"));
    const rawText = typeof a.text === "string" ? a.text : "";
    const attachments = a.attachments as SoulChatAttachmentInput[] | undefined;
    if (!rawText.trim() && (!Array.isArray(attachments) || !attachments.length)) {
      invalid("请输入消息内容或至少附带一个图片/文本附件");
    }
    return bridge.sendPanelMessage({
      text: rawText,
      request_id: a.request_id === undefined ? undefined : text(a, "request_id"),
      ...(attachments !== undefined ? { attachments } : {}),
    }, {
      origin: a.source === "room" ? "room" : "panel",
      expected_session_id: a.expected_session_id === undefined ? undefined : text(a, "expected_session_id"),
    });
  });
  const draftStore = new OutboundDraftStore(s.db, s.clock, outbox);
  register("drafts", ["GET", "POST"], (a, method) => {
    if (method === "GET") {
      const status = typeof a.status === "string" && a.status ? a.status as DraftStatus | "active" : "active";
      return { drafts: draftStore.list({ status, limit: a.limit ? Number(a.limit) : 30 }) };
    }
    const action = text(a, "action");
    if (action === "create") {
      const draft = draftStore.create({
        platform: text(a, "platform") as DraftPlatform,
        conversation_title: typeof a.conversation_title === "string" ? a.conversation_title : undefined,
        scope_key: typeof a.scope_key === "string" ? a.scope_key : undefined,
        account_id: typeof a.account_id === "string" ? a.account_id : undefined,
        conversation_type: a.conversation_type === "group" || a.conversation_type === "private" ? a.conversation_type : undefined,
        conversation_id: typeof a.conversation_id === "string" ? a.conversation_id : undefined,
        body: text(a, "body"),
        reason: typeof a.reason === "string" ? a.reason : undefined,
      });
      return { draft, drafts: draftStore.list({ status: "active" }) };
    }
    if (action === "update") {
      const draft = draftStore.update(text(a, "draft_id"), { body: text(a, "body") });
      return { draft, drafts: draftStore.list({ status: "active" }) };
    }
    if (action === "copy") {
      const draft = draftStore.markCopied(text(a, "draft_id"), {
        body: a.body === undefined ? undefined : text(a, "body"),
        expected_updated_at: a.expected_updated_at === undefined ? undefined : text(a, "expected_updated_at"),
      });
      return { draft, drafts: draftStore.list({ status: "active" }) };
    }
    if (action === "send_clawbot") {
      const draft = draftStore.sendViaClawbot(text(a, "draft_id"), {
        body: a.body === undefined ? undefined : text(a, "body"),
        expected_updated_at: a.expected_updated_at === undefined ? undefined : text(a, "expected_updated_at"),
      });
      return { draft, drafts: draftStore.list({ status: "active" }) };
    }
    if (action === "discard") {
      const draft = draftStore.discard(text(a, "draft_id"));
      return { draft, drafts: draftStore.list({ status: "active" }) };
    }
    invalid("仅支持 create、update、copy、send_clawbot 或 discard");
  });
  register("soul-chat/cancel", "POST", a => {
    if (a.clear_queue !== undefined && typeof a.clear_queue !== "boolean") invalid("clear_queue 必须为布尔值");
    return bridge.cancelChat({ request_id: a.request_id === undefined ? undefined : text(a, "request_id"), clear_queue: a.clear_queue });
  }, true);
  register("soul-chat/compact", "POST", () => bridge.compactMainSession(), true);
  register("soul-meta", "GET", () => {
    const allGaps = s.archive.listCaptureGaps({});
    const unreadGaps = gaps(allGaps).length;
    const unreadUrgent = s.db.runInTransaction(tx => {
      const hasDesktop = Boolean(tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='notify_desktop_items'").get());
      return hasDesktop ? Number(tx.prepare("SELECT count(*) AS n FROM notify_desktop_items WHERE urgency='urgent' AND read_at IS NULL").get()?.n ?? 0) : 0;
    });
    const activeProactive = panelOpts?.proactive?.listCards().active.length ?? 0;
    const pendingDrafts = draftStore.list({ status: "active" }).length;
    const life = s.living?.life;
    return {
      session_id: bridge.sessions.id() ?? null,
      preset_id: panelOpts?.soulPresetId ?? DEFAULT_SOUL_PRESET_ID,
      // Legacy sessions may have been created without a preset.
      internal_session_ids: s.db.runInTransaction(tx => tx.prepare(
        "SELECT session_id FROM plugin_previous_main UNION SELECT session_id FROM plugin_session " +
        "UNION SELECT session_id FROM notify_clawbot_bindings UNION SELECT session_id FROM plugin_reminder_sessions " +
        "UNION SELECT session_id FROM plugin_activity_tasks WHERE session_id IS NOT NULL"
      ).all().map(r => String(r.session_id))),
      persona_name: bridge.sessions.persona.name,
      active_proactive_count: activeProactive,
      pending_draft_count: pendingDrafts,
      mood_label: life?.mood_label ?? null,
      energy: life?.energy ?? null,
      unread_gaps: unreadGaps,
      unread_urgent: unreadUrgent,
    };
  });
  if (panelOpts?.proactive) {
    const proactive = panelOpts.proactive;
    register("proactive/preview", "GET", a => {
      const kind = text(a, "kind");
      if (kind !== "morning" && kind !== "evening") invalid("预览类型仅支持 morning 或 evening");
      let backlogEnabled: boolean | undefined;
      if (a.backlog !== undefined && a.backlog !== "") {
        if (a.backlog === "1" || a.backlog === "true") backlogEnabled = true;
        else if (a.backlog === "0" || a.backlog === "false") backlogEnabled = false;
        else invalid("backlog 参数仅支持 0 或 1");
      }
      return proactive.preview(kind, undefined, { backlogEnabled });
    });
    register("proactive/cards", "GET", () => proactive.listCards());
    register("proactive/action", "POST", a => {
      const allowedKeys = new Set(["card_id", "action", "snooze_minutes"]);
      for (const k of Object.keys(a)) {
        if (!allowedKeys.has(k)) invalid("包含不支持的字段：" + k);
      }
      const cardId = text(a, "card_id");
      if (cardId.length > 128) invalid("card_id 长度不能超过 128 字符");
      const action = text(a, "action");
      if (action !== "dismiss" && action !== "snooze" && action !== "reopen") invalid("仅支持 dismiss、snooze 或 reopen");
      const snoozeMinutes = a.snooze_minutes === undefined ? undefined : a.snooze_minutes;
      if (action !== "snooze" && snoozeMinutes !== undefined) invalid("仅稍后再看操作支持 snooze_minutes 参数");
      if (snoozeMinutes !== undefined) {
        assertInteger(snoozeMinutes, "snooze_minutes", 15);
        if ((snoozeMinutes as number) > 720) invalid("稍后再看时长须在 15 到 720 分钟之间");
      }
      const card = proactive.act(cardId, action, { snooze_minutes: snoozeMinutes as number | undefined });
      return { card, ...proactive.listCards() };
    });
  }
  register("phone/notifications/status", "GET", async () => ({
    monitor: await activities?.phone.notificationStatus?.() ?? null,
  }));
  register("phone/notifications", "GET", a => notificationPage(s.archive, windowControl, a));
  register("activities", "GET", async a => {
    if (!activities) return { phone: { ok: false, service: "dafeiyu-phone-adapter", online: false, error: "ActivityManager unavailable" }, leases: [], tasks: [], diaries: [] };
    const day = a.biz_date_bj === undefined ? undefined : text(a, "biz_date_bj");
    return {
      phone: await activities.phone.health(),
      leases: activities.listLeases(),
      tasks: activities.listTasks(25),
      diaries: activities.listDiaries(day, 30),
    };
  });
  register("activities/dispatch", "POST", a => {
    if (!activities) invalid("ActivityManager unavailable");
    if (a.max_steps !== undefined) assertInteger(a.max_steps, "max_steps", 1);
    return activities.dispatch({
      activity_type: text(a, "activity_type"),
      goal: text(a, "goal"),
      instructions: a.instructions === undefined ? undefined : String(a.instructions),
      max_steps: a.max_steps === undefined ? undefined : Number(a.max_steps),
    });
  });
  register("activities/cancel", "POST", a => {
    if (!activities) invalid("ActivityManager unavailable");
    return activities.cancelTask(text(a, "task_id"), a.reason === undefined ? undefined : String(a.reason));
  });
  const serviceControl = () => supervisor ?? invalid("Service supervisor unavailable");
  function serviceInput(args: Args, allowId: boolean) {
    if (Object.keys(args).some(key => !allowId || key !== "service_id")) invalid("未知服务控制参数");
    return "service_id" in args ? controllableId(args.service_id) : undefined;
  }
  register("services/status", "GET", async a => {
    serviceInput(a, false);
    const result = await serviceControl().inspect();
    const qq = result.services.find(row => row.id === "qq_onebot");
    const ports = qq?.qq_ports ?? (qq?.status === "stopped" ? { main: false, receiver: false } : undefined);
    qqPorts = ports && { ...ports, at: Date.now() };
    return result;
  });
  register("services/ensure-started", "POST", a => serviceControl().ensure(serviceInput(a, true)), true);
  register("services/stop", "POST", a => {
    const id = serviceInput(a, true) ?? invalid("缺少 service_id");
    return serviceControl().stop(id);
  });
  register("phone/wake", "POST", async () => {
    if (!activities) invalid("ActivityManager unavailable");
    return activities.phone.wake();
  });
  ctx.connection.fetch.register({
    path: "/api/dafeiyu/phone/preview",
    methods: ["GET"],
    requestBody: "buffered",
    async fetch(req) {
      if (!activities) {
        return Response.json({ error: { code: "PHONE_ADAPTER_UNAVAILABLE", message: "ActivityManager unavailable" } }, { status: 503 });
      }
      try {
        const fresh = new URL(req.url).searchParams.get("fresh") === "1";
        const { jpg, captured_at } = await activities.phone.previewJpeg(fresh);
        const headers = new Headers({ "content-type": "image/jpeg", "cache-control": "no-store" });
        if (captured_at) headers.set("X-Captured-At", captured_at);
        return new Response(new Uint8Array(jpg), { status: 200, headers });
      } catch (error) {
        return Response.json({ error: { code: "PHONE_ADAPTER_UNAVAILABLE", message: error instanceof Error ? error.message : String(error) } }, { status: 503 });
      }
    },
  });
  return { syncWechatBlacklist };
}
