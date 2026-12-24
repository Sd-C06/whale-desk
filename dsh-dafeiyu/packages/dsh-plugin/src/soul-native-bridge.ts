import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { nowUtcIso, type Clock, type LedgerQueryService } from "@dafeiyu/contracts";
import { formatTurnUsageKey } from "@dafeiyu/memory";
import { message, plainText, type Agent, type Host, type HostApi, type PreStepDecision, type PreStepPayload, type SessionEvent } from "./host.js";
import type { OwnerSessions, SessionBridge } from "./session-bridge.js";
import { bindingInTx, lastOwnerActivityInTx, recordOwnerActivityInTx } from "./store.js";

export const DEFAULT_SOUL_PRESET_ID = "dafeiyu-soul";

export function loadSoulPresetPlugins(dataRoot?: string): unknown[] {
  if (!dataRoot) return [];
  const file = join(dataRoot, "soul-preset-plugins.json");
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item === "object" && !Array.isArray(item)) : [];
  } catch {
    return [];
  }
}

export async function registerSoulPreset(ctx: Host, dataRoot?: string, presetId = DEFAULT_SOUL_PRESET_ID): Promise<(() => unknown) | undefined> {
  const presets = ctx.get?.("agentPresets");
  if (!presets || typeof presets.register !== "function") return undefined;
  const plugins = loadSoulPresetPlugins(dataRoot);
  try {
    return await presets.register({
      id: presetId,
      name: "大肥鱼 Soul",
      description: "大肥鱼专属伴侣与台账中枢预设（支持在 soul-preset-plugins.json 挂载仅对 Soul 生效的独立插件/工具/技能）",
      order: 50,
      plugins,
    });
  } catch (error) {
    ctx.logger.warn(`注册大肥鱼专属 Preset (${presetId}) 失败，继续以默认配置运行：` + String(error));
    return undefined;
  }
}

export function registerSoulSystemPrompt(ctx: Host, sessions: OwnerSessions): (() => void) | undefined {
  const sp = ctx.get?.("systemPrompt");
  if (!sp || typeof sp.section !== "function") return undefined;
  const baseOrder = typeof sp.getSectionOrder === "function" ? (sp.getSectionOrder("DEPLOYMENT_PERSONA_PREFIX") ?? 0) + 50 : 50;
  return sp.section({
    name: "dafeiyu:soul-persona",
    order: baseOrder,
    interpolate: false,
    text: context => {
      const targetId = sessions.id();
      if (!targetId || context.session?.id !== targetId) return "";
      return sessions.persona.prompt;
    },
  });
}

interface NativeTurnRecord {
  requestId: string;
  injectedIds: string[];
  userText: string;
}

export function createNativeSoulTurnTracker(
  ctx: Host,
  sessions: OwnerSessions,
  api: HostApi,
  ledger: LedgerQueryService,
  clock: Clock,
) {
  const turns = new Map<string, NativeTurnRecord>();
  const isNativeHuman = (kind?: string) => kind === "user" || kind === "user-rpc";
  let disposePreStep: (() => void) | undefined;

  const registerPreStep = ctx.on as ((event: "agent/pre-step", fn: (payload: PreStepPayload, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>, opts?: { global?: boolean }) => () => void) | undefined;
  if (typeof registerPreStep === "function") {
    disposePreStep = registerPreStep.call(ctx, "agent/pre-step", async (payload, next) => {
      const decision = await next();
      if (decision.kind === "reject" || payload.signal?.aborted) return decision;
      const targetId = sessions.id();
      if (!targetId || payload.agent?.session?.id !== targetId || payload.step !== 1) return decision;
      const humanMsgs = payload.messages.filter(m => isNativeHuman(m.source?.kind));
      if (!humanMsgs.length) return decision;
      const userText = humanMsgs.map(m => plainText(m.content)).filter(Boolean).join("\n").trim();
      if (!userText) return decision;

      const requestId = humanMsgs.at(-1)?.source?.requestId ?? `native-t${payload.turn}-${payload.agent.session.log.length}`;
      const nowIso = nowUtcIso(clock);
      const nowMs = Date.parse(nowIso);
      const { prevAt, unreadUrgent } = sessions.db.runInTransaction(tx => {
        const bVer = bindingInTx(tx)?.binding_version ?? 0;
        const prev = lastOwnerActivityInTx(tx, bVer)?.last_owner_at ?? null;
        recordOwnerActivityInTx(tx, bVer, nowMs, "native", requestId);
        const hasDesktop = Boolean(tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='notify_desktop_items'").get());
        const unread = hasDesktop ? Number(tx.prepare("SELECT count(*) AS n FROM notify_desktop_items WHERE urgency='urgent' AND read_at IS NULL").get()?.n ?? 0) : 0;
        return { prevAt: prev, unreadUrgent: unread };
      });

      const injections = [];
      let injectedIds: string[] = [];
      if (sessions.living) {
        const openMineTodos = ledger.listTodos({ ownership: "mine", status: "open" }).length;
        const presence = sessions.living.presence({ lastOwnerAt: prevAt, openMineTodos, unreadUrgent, now: nowMs });
        if (presence.line) {
          injections.push(message(api, presence.line, { kind: "dafeiyu-presence", requestId, channel: "user-rpc" }));
        }
        const turnKeyStr = formatTurnUsageKey({ session_id: targetId, channel: "user-rpc", request_id: requestId });
        const context = sessions.living.context(userText, nowMs, turnKeyStr);
        injectedIds = context.ids;
        if (context.text) {
          injections.push(message(api, context.text, { kind: "dafeiyu-living-memory", requestId, channel: "user-rpc" }));
        }
      }

      const key = `${targetId}:${payload.turn}`;
      turns.set(key, { requestId, injectedIds, userText });
      if (turns.size > 64) {
        const oldest = turns.keys().next().value;
        if (oldest) turns.delete(oldest);
      }
      if (!injections.length) return decision;
      return { ...decision, messages: [...decision.messages, ...injections] };
    }, { global: true });
  }

  function extractTurnReply(session: Agent["session"], turn?: number): string {
    let text = "";
    let inTurn = turn === undefined;
    for (const e of session.log) {
      if (e.type === "turn/start") inTurn = turn === undefined || e.data.turn === turn;
      if (inTurn && e.type === "assistant/message" && !e.data.interrupted) {
        const t = plainText(e.data.message?.content ?? e.data.content);
        if (t) text = t;
      }
    }
    return text;
  }

  function onTurnEnd(session: { id: string }, event: SessionEvent) {
    if (event.type !== "turn/end") return;
    const targetId = sessions.id();
    if (!targetId || session.id !== targetId) return;
    const turn = event.data.turn;
    const key = `${targetId}:${turn}`;
    const record = turns.get(key);
    if (!record) return;
    turns.delete(key);
    if (event.data.reason?.kind !== "completed") return;
    const live = ctx.sessions.get(targetId);
    if (!live) return;
    const replyText = extractTurnReply(live, turn);
    if (!replyText) return;
    sessions.settleNativeTurn(targetId, live, record.requestId, replyText, record.injectedIds, record.userText);
  }

  return {
    onTurnEnd,
    dispose() {
      disposePreStep?.();
      turns.clear();
    },
  };
}

export function registerSoulCommands(ctx: Host, bridge: SessionBridge): (() => void)[] {
  const cmds = ctx.get?.("commands");
  if (!cmds || typeof cmds.register !== "function") return [];
  const defs: [string, string, string][] = [
    ["today", "0 Token 速查大肥鱼今日安排、待办与冲突", "今天的安排"],
    ["todo", "0 Token 速查大肥鱼我的开放待办", "我的待办"],
    ["health", "0 Token 速查大肥鱼系统健康与采集断档", "系统健康体检"],
  ];
  const disposers: (() => void)[] = [];
  for (const [cmdName, description, query] of defs) {
    try {
      disposers.push(cmds.register({
        name: cmdName,
        description,
        handler: () => ({ kind: "success", text: bridge.quickReplyText(query) }),
      }));
    } catch (error) {
      ctx.logger.warn(`注册大肥鱼斜杠命令 /${cmdName} 跳过：` + String(error));
    }
  }
  return disposers;
}
