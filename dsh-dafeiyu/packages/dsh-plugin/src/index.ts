import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createArchiveService } from "@dafeiyu/archive";
import { createBrainService, createProcessingRunner } from "@dafeiyu/brain";
import { openStateDb, nowUtcIso, systemClock, type Clock, type ModuleFactories, type SchedulerServiceOptions, type StateDb } from "@dafeiyu/contracts";
import { createGatewayServer, createOutboxService } from "@dafeiyu/gateway";
import { createMemoryService } from "@dafeiyu/memory";
import { createSchedulerService, DEFAULT_TOKEN_LIMITS } from "@dafeiyu/scheduler";
import { loadHostApi, type Host, type HostApi, type Route } from "./host.js";
import { LivingSoul } from "./living-soul.js";
import { createLlmCaller, runRouteCall } from "./llm-bridge.js";
import { Dispatcher } from "./dispatcher.js";
import { FeiyuRoomService } from "./feiyu-room/feiyu-room-service.js";
import { registerRoomRoutes } from "./feiyu-room/feiyu-room-routes.js";
import { ROOM_TIMINGS, RoomActivityTracker } from "./feiyu-room/room-activity.js";
import { registerPanel } from "./panel-api.js";
import { ProactiveEngine } from "./proactive.js";
import { Reminders } from "./reminders.js";
import { readRuntimeSettings, type SettingsFallback } from "./settings.js";
import { OwnerSessions, SessionBridge, recordOwnerStep } from "./session-bridge.js";
import { createNativeSoulTurnTracker, DEFAULT_SOUL_PRESET_ID, registerSoulCommands, registerSoulPreset, registerSoulSystemPrompt } from "./soul-native-bridge.js";
import { registerVizorRoutes } from "./vizor-routes.js";
import { migrate } from "./store.js";
import { registerTools, routeMemory } from "./tools.js";
import { scanFastUrgentMessages } from "./urgent-watch.js";
import { ActivityManager } from "./activity-manager.js";
import { registerActivityTools } from "./activity-tools.js";
import { createPhoneClient, type PhoneClient } from "./phone-client.js";
import { createServiceSupervisor, type ServicesSnapshot, type ServiceSupervisor } from "./service-supervisor.js";
import { DEFAULT_GATEWAY_PORT } from "./service-windows.js";
import { notifyWindows, type WindowsNotify } from "./windows-notify.js";

export interface PluginConfig {
  soul_preset?: string; soul_persona_file?: string;
  wechat_work_dir?: string; phone_work_dir?: string; data_root?: string; gateway_port?: number; owner_bearer_token?: string; clawbot_bearer_token?: string;
  phone_adapter_url?: string; phone_adapter_token?: string;
  hindsight_url?: string; active_bank?: string; legacy_banks?: string[]; extraction_mode?: "chunks" | "default";
  group_notes?: Route; coordination?: Route; runner_interval_ms?: number;
}
export const name = "dafeiyu";
export const inject = ["timer", "tools", "llm", "sessionController", "agentDefaultModel", "sessions", "schedule", "connection"];
export const Config = { "~standard": { version: 1 as const, vendor: "dafeiyu", validate(input: unknown) {
  const config = input ?? {};
  const issues: { message: string }[] = [];
  if (typeof config !== "object" || Array.isArray(config)) issues.push({ message: "Expected plugin configuration object" });
  const c = config as PluginConfig;
  if (c.extraction_mode !== undefined && c.extraction_mode !== "chunks" && c.extraction_mode !== "default")
    issues.push({ message: "Invalid extraction_mode" });
  for (const key of ["wechat_work_dir", "phone_work_dir", "data_root", "owner_bearer_token", "clawbot_bearer_token", "phone_adapter_url", "phone_adapter_token", "hindsight_url", "active_bank", "soul_preset", "soul_persona_file"] as const)
    if (c[key] !== undefined && (typeof c[key] !== "string" || !c[key]?.trim())) issues.push({ message: "Invalid " + key });
  if (c.legacy_banks !== undefined && (!Array.isArray(c.legacy_banks) || !c.legacy_banks.every(v => typeof v === "string")))
    issues.push({ message: "Invalid legacy_banks" });
  if (c.gateway_port !== undefined && (!Number.isInteger(c.gateway_port) || c.gateway_port < 0 || c.gateway_port > 65535))
    issues.push({ message: "Invalid gateway_port" });
  if (c.runner_interval_ms !== undefined && (!Number.isInteger(c.runner_interval_ms) || c.runner_interval_ms < 1))
    issues.push({ message: "Invalid runner_interval_ms" });
  for (const route of [c.group_notes, c.coordination])
    if (route !== undefined && (!route || typeof route.provider !== "string" || !route.provider.trim() ||
      typeof route.model !== "string" || !route.model.trim())) issues.push({ message: "Expected provider and model for route" });
  return issues.length ? { issues } : { value: c };
} } };

export interface PluginDependencies extends ModuleFactories {
  hostApi?: HostApi; openStateDb?: typeof openStateDb; clock?: Clock; notifyWindows?: WindowsNotify;
  phoneClient?: PhoneClient; serviceSupervisor?: ServiceSupervisor;
  latestArchiveSeq?: () => number;
  busyMs?: number; deadlineMs?: number;
}
export type DependenciesFactory = (ctx: Host, config: PluginConfig) => Partial<PluginDependencies> | Promise<Partial<PluginDependencies>>;
const installedModules: ModuleFactories & { defaultTokenLimits: NonNullable<SchedulerServiceOptions["default_token_limits"]> } = {
  createArchiveService, createSchedulerService, defaultTokenLimits: DEFAULT_TOKEN_LIMITS, createMemoryService,
  createBrainService, createProcessingRunner, createOutboxService, createGatewayServer,
};
export function createDafeiyuPlugin(depsFactory?: DependenciesFactory) {
  return { name, inject, Config, async apply(ctx: Host, config: PluginConfig = {}) {
    const deps = { ...installedModules, ...await depsFactory?.(ctx, config) };
    const api = deps.hostApi ?? await loadHostApi();
    const clock = deps.clock ?? systemClock;
    const ownerToken = config.owner_bearer_token ?? process.env.DAFEIYU_OWNER_BEARER_TOKEN;
    const clawbotToken = config.clawbot_bearer_token ?? process.env.DAFEIYU_CLAWBOT_BEARER_TOKEN;
    if (!ownerToken || !clawbotToken) throw new Error("Configure owner_bearer_token and clawbot_bearer_token for the gateway");
    const root = resolve(config.data_root ?? join(process.env.DSH_HOME ?? join(homedir(), ".dsh"),
      "profiles", process.env.DSH_PROFILE ?? "desktop", "dafeiyu"));
    mkdirSync(root, { recursive: true });
    const db: StateDb = (deps.openStateDb ?? openStateDb)(join(root, "state.sqlite3"));
    const cleanup: (() => unknown)[] = [() => db.close()];
    let closing: Promise<void> | undefined;
    let stopped = false;
    function close() {
      stopped = true;
      return closing ??= (async () => {
        const errors: unknown[] = [];
        for (const dispose of cleanup.reverse()) {
          try { await dispose(); } catch (error) { errors.push(error); }
        }
        if (errors.length) throw new AggregateError(errors, "DSH plugin cleanup");
      })();
    }
    ctx.effect(() => close, "Dafeiyu gateway, workers and SQLite");
    try {
      const archive = deps.createArchiveService({ archive_db_path: join(root, "archive.sqlite3"),
        search_index_db_path: join(root, "search_index.sqlite3"), attachments_root: join(root, "attachments"), fts5_enabled: true, clock });
      cleanup.push(() => archive.close());
      const scheduler = deps.createSchedulerService({ state_db: db, clock, default_token_limits: deps.defaultTokenLimits });
      const memoryOptions = { state_db: db, hindsight_url: config.hindsight_url ?? "http://127.0.0.1:18965",
        active_bank: config.active_bank ?? "dafeiyu-curated-v1", legacy_banks: config.legacy_banks,
        extraction_mode: config.extraction_mode, clock };
      const remote = deps.createMemoryService(memoryOptions);
      const settingsFallback: SettingsFallback = {
        group_notes: config.group_notes,
        coordination: config.coordination,
      };
      const getSettings = () => readRuntimeSettings(db, settingsFallback);
      const { ledger, processor } = deps.createBrainService({ state_db: db, markdown_root: join(root, "markdown"),
        llm: createLlmCaller(ctx, api, () => getSettings().models, root), clock });
      const roomActivity = new RoomActivityTracker(() => clock.now().getTime());
      const living = new LivingSoul({ root,db,clock,tools:ctx.tools,legacy:config.soul_persona_file,
        settings:()=>getSettings().soul, backlog:()=>scheduler.listBacklogAlerts().length, activity: roomActivity,
        writer: async input=>{
          const route=getSettings().models.coordination;
          if (!route) return null;
          return runRouteCall(ctx,api,route,"coordination",[{role:"user",content:JSON.stringify(input)}],{
            system:"你是大肥鱼。只依据给出的统计写一段温暖的中文第一人称手账，最多120字。不要标题，不写人名、对话或推测。只输出正文。",
            params:{max_tokens:200,timeout_s:8},dataRoot:root,
          });
        },
        harvester: async input=>{
          const m = getSettings().models;
          const route = m.coordination ?? m.group_notes;
          const slot = m.coordination ? "coordination" : "group_notes";
          if (!route) return null;
          return runRouteCall(ctx,api,route,slot,[{role:"user",content:JSON.stringify(input)}],{
            system:"你是大肥鱼的记忆提炼器。只从主人发言中提取真正长期有价值的偏好、习惯、约定、教训或人物关系，最多2条，没有则输出[]。严禁提取一次性查询指令、闲聊寒暄、原话粘贴或推测。只输出JSON数组：[{\"kind\":\"preference|lesson|promise|episode|fact\",\"text\":\"简短第三人称结论(<=80字)\",\"tags\":[\"#主人偏好\"]}]。",
            params:{max_tokens:260,timeout_s:8},dataRoot:root,
          });
        } });
      const memory = routeMemory(remote,living);
      const outbox = deps.createOutboxService({ state_db: db, clock });
      const trackedProcessor: typeof processor = Object.assign(Object.create(processor), {
        extractGroupNotes: (...args: Parameters<typeof processor.extractGroupNotes>) =>
          roomActivity.track("phone", { trigger: "phone_activity", label: "整理群聊速记", pulseMs: ROOM_TIMINGS.PHONE_PULSE_MS },
            () => processor.extractGroupNotes(...args)),
        mergeGroupNotes: (...args: Parameters<typeof processor.mergeGroupNotes>) =>
          roomActivity.track("phone", { trigger: "phone_activity", label: "合并群聊速记", pulseMs: ROOM_TIMINGS.PHONE_PULSE_MS },
            () => processor.mergeGroupNotes(...args)),
      });
      const runnerOptions = { state_db: db, archive, scheduler, processor: trackedProcessor, ledger, memory, clock };
      const runner = deps.createProcessingRunner(runnerOptions);
      migrate(db);
      const sessions = new OwnerSessions(ctx, api, db, root, config, living);
      const soulPresetId = config.soul_preset ?? DEFAULT_SOUL_PRESET_ID;
      const disposeSoulPreset = await registerSoulPreset(ctx, root, soulPresetId);
      if (disposeSoulPreset) cleanup.push(disposeSoulPreset);
      const disposeSoulPrompt = registerSoulSystemPrompt(ctx, sessions);
      if (disposeSoulPrompt) cleanup.push(disposeSoulPrompt);
      const nativeSoulTurns = createNativeSoulTurnTracker(ctx, sessions, api, ledger, clock);
      cleanup.push(() => nativeSoulTurns.dispose());
      const getSoulSettings = () => getSettings().soul;
      let lastServices: ServicesSnapshot | undefined;
      const bridge = new SessionBridge(sessions, ledger, outbox, clock, deps.busyMs,
        { getSoulSettings, scheduler, archive, getServiceSnapshot: () => lastServices });
      cleanup.push(() => bridge.close());
      for (const disposeCmd of registerSoulCommands(ctx, bridge)) cleanup.push(disposeCmd);
      const services = { archive, ledger, memory, db, clock, living };
      const phone = deps.phoneClient ?? createPhoneClient({
        baseUrl: config.phone_adapter_url ?? "http://127.0.0.1:47325",
        token: config.phone_adapter_token ?? ownerToken,
      });
      const dispatcher = new Dispatcher(sessions, scheduler, outbox, deps.notifyWindows ?? notifyWindows, clock, deps.deadlineMs,
        () => getSettings().urgent_rules, root);
      const proactive = new ProactiveEngine({
        db,
        ledger,
        scheduler,
        clock,
        getProactiveSettings: () => getSettings().soul.proactive,
        getUrgentRules: () => getSettings().urgent_rules,
        personaName: () => sessions.persona.name,
        outbox,
        getBudgetLimit: () => getSettings().soul.life_daily_token_budget,
        getAvoidWords: () => living.anchors.current.expression.avoid,
        getMoodLabel: () => living.life.mood_label,
        polisher: async input => {
          const m = getSettings().models;
          const route = m.coordination ?? m.group_notes;
          const slot = m.coordination ? "coordination" : "group_notes";
          if (!route) return null;
          return runRouteCall(ctx, api, route, slot, [{ role: "user", content: JSON.stringify(input) }], {
            system: "你是大肥鱼，住在主人电脑里的蓝鲸伙伴。请为主人的主动小报写一句简短温暖的熟人开场白（8到36字，单行，不要出现任何阿拉伯数字、时间、日期或待办数量，不要用客服腔，不要加引号或标点前缀）。只输出这一句话。",
            params: { max_tokens: 90, timeout_s: 8 },
            dataRoot: root,
          });
        },
      });
      const reminders = new Reminders(sessions, ledger, clock);
      const report = (error: unknown) => { if (!stopped) ctx.logger.warn(String(error)); };
      const wake = () => { if (!stopped) void dispatcher.drainPendingNotifications(nowUtcIso(clock)).catch(report); };
      const activities = new ActivityManager(ctx, api, db, sessions, phone, clock, wake, root, config.soul_preset);
      cleanup.push(() => activities.close());
      const wechatDir = config.wechat_work_dir ?? (process.platform === "win32" && process.env.LOCALAPPDATA
        ? process.env.DAFEIYU_WECHAT_DIR || join(process.env.LOCALAPPDATA, "Dafeiyu", "wechat") : undefined);
      const phoneDir = config.phone_work_dir ?? (process.platform === "win32" && process.env.LOCALAPPDATA
        ? process.env.DAFEIYU_PHONE_DIR || join(process.env.LOCALAPPDATA, "Dafeiyu", "phone") : undefined);
      let gatewayPort = config.gateway_port ?? DEFAULT_GATEWAY_PORT;
      const serviceControl = deps.serviceSupervisor ?? createServiceSupervisor({
        gatewayPort: () => gatewayPort,
        hindsightUrl: config.hindsight_url ?? "http://127.0.0.1:18965",
        phoneAdapterUrl: config.phone_adapter_url ?? "http://127.0.0.1:47325",
        wechatWorkDir: wechatDir,
        clock,
      });
      // A local quick reply can use the last observed status without starting a probe.
      const remember = <T extends ServicesSnapshot>(snapshot: T) => { lastServices = snapshot; return snapshot; };
      const supervisor: ServiceSupervisor = {
        inspect: () => serviceControl.inspect().then(remember),
        ensure: id => serviceControl.ensure(id).then(remember),
        stop: id => serviceControl.stop(id).then(remember),
      };
      const syncReminders = async () => { await reminders.sync(); wake(); };
      let latestArchiveSeq = deps.latestArchiveSeq;
      const archiveFile = join(root,"archive.sqlite3");
      if (!latestArchiveSeq && existsSync(archiveFile)) {
        const reader = new DatabaseSync(archiveFile,{readOnly:true});
        cleanup.push(()=>reader.close());
        const seq = reader.prepare("SELECT max(rowid) AS n FROM records");
        latestArchiveSeq = ()=>Number(seq.get()?.n ?? 0);
      }
      const room = new FeiyuRoomService(root, { ...services, latestArchiveSeq, scheduler, bridge, activities, settings: getSettings, activity: roomActivity });
      registerRoomRoutes(ctx, room);
      cleanup.push(registerVizorRoutes(ctx));
      const { syncWechatBlacklist } = registerPanel(ctx, services, scheduler, outbox, bridge, deps.defaultTokenLimits, wechatDir, activities, supervisor,
        syncReminders,
        { api, dataRoot: root, phoneDirectory: phoneDir, settingsFallback, notifyWindows: deps.notifyWindows ?? notifyWindows, proactive, roomActivity, soulPresetId });
      let stopPoll: (() => void) | undefined, stopTick: (() => void) | undefined;
      let tick: Promise<void> | undefined, roomTick: Promise<void> | undefined, proactiveTick: Promise<void> | undefined;
      cleanup.push(async () => {
        stopTick?.(); stopPoll?.();
        await Promise.all([dispatcher.close(), reminders.close(), tick, roomTick, proactiveTick]);
      });
      reminders.listen(wake);
      ctx.on("session/event", (session, event) => {
        if (event.type === "assistant/message" && session.id === sessions.id()) {
          const owner = ctx.sessions.get(session.id);
          if (owner) recordOwnerStep(scheduler, owner, event);
        }
        if (event.type === "turn/end") {
          nativeSoulTurns.onTurnEnd(session, event);
          setImmediate(() => { if (!stopped) void bridge.pump().catch(report); });
        }
      }, { global: true });
      await dispatcher.drainPendingNotifications(nowUtcIso(clock));
      stopPoll = ctx.interval(() => {
        if (stopped) return;
        roomTick ??= room.background().then(()=>living.tick()).catch(report).finally(() => { roomTick = undefined; });
        proactiveTick ??= proactive.tick().then(() => undefined).catch(report).finally(() => { proactiveTick = undefined; });
        wake(); void bridge.pump().catch(report); void reminders.sync().catch(report);
      }, 5000);
      let lastPurgeDay: string | undefined;
      const runTick = () => {
        if (tick || stopped) return;
        tick = Promise.resolve().then(() => {
          const at = nowUtcIso(clock);
          const day = at.slice(0, 10);
          if (day !== lastPurgeDay) {
            archive.runRetentionPurge({ older_than_months: 6, dry_run: false });
            lastPurgeDay = day;
          }
          return runner.tickOnce(at);
        }).then(async result => {
          for (const failure of result.extraction_failures ?? [])
            report(`${failure.reason}，水位 ${failure.through_seq}，重新排期起点 ${failure.failed_at}`);
          const fastUrgent = stopped ? [] : scanFastUrgentMessages(db, archive, scheduler, settingsFallback, clock);
          if (!stopped && (result.processed_count || result.pending_event_ids.length || fastUrgent.length)) {
            await reminders.sync();
            wake();
          }
        }).catch(report).finally(() => { tick = undefined; });
      };
      registerTools(ctx, api, services, () => sessions.id(), {
        room, scheduler, outbox, supervisor, wechatDir, phoneClient: phone, activities, syncReminders, syncWechatBlacklist, getSoulSettings,
        runTickNow: () => {
          // A running tick may already have selected its batch. Recheck after it drains.
          if (tick) void tick.then(runTick);
          else runTick();
        },
      });
      registerActivityTools(ctx, api, services, activities, () => sessions.id(), getSoulSettings);
      stopTick = ctx.interval(runTick, config.runner_interval_ms ?? 5000);
      void reminders.sync().catch(report);
      const gateway = deps.createGatewayServer({ host: "127.0.0.1", port: gatewayPort,
        wallpaper_state: () => getSoulSettings().wallpaper_bridge_enabled ? room.wallpaperSnapshot() : null,
        wallpaper_media: ({file,theme}) => getSoulSettings().wallpaper_bridge_enabled ? room.wallpaperMedia(file,theme) : null,
        onConversationMetadata: items => scheduler.syncConversationMetadata(items),
        owner_bearer_token: ownerToken, clawbot_bearer_token: clawbotToken, archive, outbox, owner_chat_bridge: bridge, clock });
      cleanup.push(async () => {
        const drained = gateway.close();
        await bridge.close();
        await drained;
      });
      await gateway.start();
      gatewayPort = gateway.address()?.port ?? gatewayPort;
    } catch (error) { await close(); throw error; }
  } };
}
export const { apply } = createDafeiyuPlugin();
export { ActivityManager, createLlmCaller, createPhoneClient, createServiceSupervisor, Dispatcher, OwnerSessions, ProactiveEngine, registerActivityTools, Reminders, SessionBridge, migrate, registerPanel, registerTools };
export { composeProactiveCard, followupTodoKey, sanitizePolishedOpener } from "./proactive.js";
export type { ProactiveCard, ProactivePolisher, ProactivePreview, ProactiveSnapshot, ProactiveTodoRef } from "./proactive.js";
export { allowedTonesForEvent, composeFixedFactNotification, parseModelToneKey, selectLocalToneKey, SOUL_NOTICE_TONES } from "./dispatcher.js";
export type { SoulNoticeToneKey } from "./dispatcher.js";
export { DEFAULT_URGENT_PROMPT_HINT, defaultRuntimeSettings, hasSavedDefaultLimits, isInQuietHours, listHostModelCatalog, patchPhoneAdapterSettings, patchWechatAdapterSettings, readPhoneAdapterSettings, readRuntimeSettings, readWechatAdapterSettings, saveRuntimeSettings } from "./settings.js";
export { deleteCustomProvider, fetchProviderModels, findCustomProvider, invokeCustomProvider, listPublicCustomProviders, maskApiKey, readCustomProviders, upsertCustomProvider } from "./custom-providers.js";
export type { ProactiveSettings, SoulRuntimeSettings, SoulToolPermissions } from "./settings.js";
export { OutboundDraftStore } from "./drafts.js";
export type { CreateDraftInput, DraftPlatform, DraftStatus, OutboundDraft, OutboundDraftDelivery } from "./drafts.js";
export type { SoulChatAttachmentInput, SoulChatAttachmentSummary, SoulChatMessage, SoulChatSnapshot, SoulQueuedItem, SoulToolTrace } from "./soul-chat-types.js";
export { soulTimeline, soulTimelineDetails } from "./soul-timeline.js";
export { testModelRoute } from "./llm-bridge.js";
export { detectUrgentMessage, scanFastUrgentMessages } from "./urgent-watch.js";
export { createNativeSoulTurnTracker, DEFAULT_SOUL_PRESET_ID, loadSoulPresetPlugins, registerSoulCommands, registerSoulPreset, registerSoulSystemPrompt } from "./soul-native-bridge.js";
