import type { LlmChatMessage, LlmCaller, TokenUsage } from "@dafeiyu/contracts";
import { processingSystemPrompts } from "@dafeiyu/brain";
import { findCustomProvider, invokeCustomProvider, type SlotModelParams } from "./custom-providers.js";
import { message, plainText, type Host, type HostApi, type Route, type Usage } from "./host.js";
import type { ModelRouteSettings } from "./settings.js";

export interface MeteredUsage extends TokenUsage {
  cache_hit_tokens: number | null; cache_miss_tokens: number | null;
  prompt_cache_hit_tokens?: number; prompt_cache_miss_tokens?: number;
}
const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

export function tokenUsage(usage?: Usage): MeteredUsage | null {
  if (!usage) return null;
  const chat = "prompt_tokens" in usage;
  let prompt = chat ? usage.prompt_tokens : usage.inputTokens;
  const output = chat ? usage.completion_tokens : usage.outputTokens;
  const total = chat ? usage.total_tokens : usage.totalTokens;
  if (![prompt, output, total].every(isCount)) return null;
  const read = !chat && isCount(usage.cacheReadTokens) ? usage.cacheReadTokens : null;
  const write = !chat && isCount(usage.cacheWriteTokens) ? usage.cacheWriteTokens : null;
  const hit = isCount(usage.prompt_cache_hit_tokens) ? usage.prompt_cache_hit_tokens : read;
  let miss = isCount(usage.prompt_cache_miss_tokens) ? usage.prompt_cache_miss_tokens : null;
  // Messages and π exclude cache reads/writes from input. Some other hosts already include them.
  // A nonzero write is fresh input. A reported zero read is evidence of a measured miss-only request.
  const withRead = prompt + (read ?? 0) + output;
  const splitRead = read !== null && withRead === total;
  const splitWrite = write !== null && write > 0 && withRead + write === total;
  if (!chat && (splitRead || splitWrite)) {
    prompt = total - output;
    if ((hit ?? 0) <= prompt) miss ??= prompt - (hit ?? 0);
  }
  return { prompt_tokens: prompt, completion_tokens: output, total_tokens: total,
    cache_hit_tokens: hit, cache_miss_tokens: miss,
    ...(hit !== null && { prompt_cache_hit_tokens: hit }), ...(miss !== null && { prompt_cache_miss_tokens: miss }) };
}

type RouteSource =
  | Partial<ModelRouteSettings>
  | (() => Partial<ModelRouteSettings>);

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

function isHostProvider(ctx: Host, providerId: string): boolean {
  const target = providerId.trim().toLowerCase();
  if (!target) return false;
  try {
    const raw = ctx.llm?.listProviders?.();
    if (Array.isArray(raw)) {
      for (const item of raw) {
        const id = typeof item === "string" ? item
          : item && typeof item === "object" ? String((item as Record<string, unknown>).id ?? (item as Record<string, unknown>).provider ?? "") : "";
        if (id.trim().toLowerCase() === target) return true;
      }
    }
  } catch {}
  const soulProv = ctx.agentDefaultModel?.currentSelection?.()?.provider;
  if (soulProv && soulProv.trim().toLowerCase() === target) return true;
  return false;
}

export async function runRouteCall(
  ctx: Host,
  api: HostApi,
  route: Route,
  slot: "group_notes" | "coordination" | "soul_wakeup",
  messages: LlmChatMessage[],
  opts?: { system?: string; params?: SlotModelParams; dataRoot?: string; signal?: AbortSignal; hostOnly?: boolean },
) {
  const sys = opts?.system ?? (slot === "soul_wakeup" ? "" : processingSystemPrompts[slot]);
  let timeoutCtrl: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (opts?.params?.timeout_s) {
    timeoutCtrl = new AbortController();
    const timeoutSec = opts.params.timeout_s;
    timer = setTimeout(() => timeoutCtrl!.abort(new Error(`模型调用超时（${timeoutSec} 秒）`)), timeoutSec * 1000);
  }
  const effectiveSignal = opts?.signal && timeoutCtrl
    ? AbortSignal.any([opts.signal, timeoutCtrl.signal])
    : opts?.signal ?? timeoutCtrl?.signal;
  try {
    effectiveSignal?.throwIfAborted();
    const useHost = opts?.hostOnly || isHostProvider(ctx, route.provider);
    const custom = useHost ? undefined : await raceWithAbort(findCustomProvider(opts?.dataRoot, route.provider), effectiveSignal);
    if (custom) {
      return await raceWithAbort(invokeCustomProvider(custom, route.model, sys, messages, opts?.params, effectiveSignal), effectiveSignal);
    }
    effectiveSignal?.throwIfAborted();
    const callRoute: Route & { temperature?: number; maxTokens?: number } = { ...route };
    if (opts?.params?.temperature != null) callRoute.temperature = opts.params.temperature;
    if (opts?.params?.max_tokens != null) callRoute.maxTokens = opts.params.max_tokens;
    const prepared = await raceWithAbort(ctx.llm.prepareCall(callRoute, effectiveSignal), effectiveSignal);
    effectiveSignal?.throwIfAborted();
    const assembler = new api.BlockAssembler();
    let finished = false;
    const runStream = async () => {
      for await (const chunk of prepared.stream({
        ...prepared.config,
        system: sys,
        messages: messages.map(m => m.role === "user"
          ? message(api, m.content, { kind: "dafeiyu-" + slot })
          : api.createAssistantMessage({ content: [{ type: "text", text: m.content }], source: route })),
        ...(effectiveSignal ? { signal: effectiveSignal } : {}),
      })) {
        effectiveSignal?.throwIfAborted();
        assembler.push(chunk);
        if (chunk.type === "finish") finished = true;
      }
    };
    await raceWithAbort(runStream(), effectiveSignal);
    if (!finished) throw new Error("Incomplete DSH stream for " + slot);
    return {
      text: plainText(assembler.blocks()),
      model_id: route.provider + "/" + route.model,
      usage: tokenUsage(assembler.usage),
      finish_reason: assembler.finish.kind === "max-tokens" ? "length" : assembler.finish.kind,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createLlmCaller(ctx: Host, api: HostApi, routes: RouteSource, dataRoot?: string): LlmCaller {
  const readRoutes = typeof routes === "function" ? routes : () => routes;
  async function invokeConversation(slot: "group_notes" | "coordination", messages: LlmChatMessage[]) {
    const current = readRoutes();
    const primary = current[slot];
    if (!primary?.provider || !primary.model) throw new Error("Missing model route for " + slot);
    const fallback = slot === "group_notes" ? current.fallback_group_notes : current.fallback_coordination;
    const params = current.slot_params?.[slot];
    try {
      return await runRouteCall(ctx, api, primary, slot, messages, { params, dataRoot });
    } catch (error) {
      const same = fallback && fallback.provider === primary.provider && fallback.model === primary.model;
      if (!fallback?.provider || !fallback.model || same) throw error;
      ctx.logger.warn(`模型槽位 ${slot} 主路由 ${primary.provider}/${primary.model} 失败，尝试回退 ${fallback.provider}/${fallback.model}：${String(error)}`);
      return await runRouteCall(ctx, api, fallback, slot, messages, { params, dataRoot });
    }
  }
  return { invokeConversation, invoke: (slot, prompt) => invokeConversation(slot, [{ role: "user", content: prompt }]) };
}

export async function testModelRoute(
  ctx: Host,
  api: HostApi,
  route: Route,
  slot: "group_notes" | "coordination" = "group_notes",
  opts?: { params?: SlotModelParams; dataRoot?: string },
) {
  const started = performance.now();
  const timeoutMs = Math.min(60000, Math.max(5000, (opts?.params?.timeout_s ?? 20) * 1000));
  try {
    const reply = await Promise.race([
      runRouteCall(
        ctx,
        api,
        route,
        slot,
        [{ role: "user", content: '连通性校验：请只输出 JSON 对象 {"ok":true}' }],
        {
          system: '只输出严格 JSON 对象 {"ok":true}，不要输出任何额外解释或代码块。',
          params: opts?.params,
          dataRoot: opts?.dataRoot,
        },
      ),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`模型测试超时（${Math.round(timeoutMs / 1000)} 秒）`)), timeoutMs)),
    ]);
    const elapsed_ms = Math.round(performance.now() - started);
    let json_ok = false;
    try {
      const cleaned = reply.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
      const parsed = JSON.parse(cleaned);
      json_ok = Boolean(parsed && typeof parsed === "object" && (parsed as Record<string, unknown>).ok === true);
    } catch {}
    return {
      ok: true,
      elapsed_ms,
      model_id: reply.model_id,
      finish_reason: reply.finish_reason,
      json_ok,
      usage: reply.usage,
      error: null as string | null,
    };
  } catch (error) {
    return {
      ok: false,
      elapsed_ms: Math.round(performance.now() - started),
      model_id: route.provider + "/" + route.model,
      finish_reason: null as string | null,
      json_ok: false,
      usage: null as MeteredUsage | null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
