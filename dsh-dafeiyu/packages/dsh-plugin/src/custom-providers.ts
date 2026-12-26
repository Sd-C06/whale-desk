import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { invalid, type LlmChatMessage } from "@dafeiyu/contracts";
import type { MeteredUsage } from "./llm-bridge.js";

export type ThinkingMode = "default" | "off" | "on";

export interface SlotModelParams {
  temperature?: number | null;
  max_tokens?: number | null;
  timeout_s?: number | null;
  thinking_mode?: ThinkingMode;
}

export interface CustomProviderModel {
  id: string;
  name: string;
}

export interface CustomProviderRecord {
  id: string;
  display_name: string;
  base_url: string;
  api_key: string;
  api_format: "openai-completions";
  thinking_mode: ThinkingMode;
  models: CustomProviderModel[];
  enabled: boolean;
  updated_at: string;
}

export interface PublicCustomProvider extends Omit<CustomProviderRecord, "api_key"> {
  has_api_key: boolean;
  api_key_masked: string;
  host_conflict?: boolean;
}

export interface CustomProviderUpsertInput {
  id: string;
  display_name?: string;
  base_url: string;
  api_key?: string;
  clear_api_key?: boolean;
  create_only?: boolean;
  keep_api_key_on_url_change?: boolean;
  api_format?: "openai-completions";
  thinking_mode?: ThinkingMode;
  models?: (string | { id: string; name?: string })[];
  enabled?: boolean;
}

export function sameProviderOrigin(a: string, b: string): boolean {
  try {
    return new URL(normalizeBaseUrl(a)).origin === new URL(normalizeBaseUrl(b)).origin;
  } catch {
    return false;
  }
}

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{1,47}$/i;
const stripBom = (raw: string) => raw.replace(/^\uFEFF/, "");

export function customProvidersPath(dataRoot: string): string {
  return join(dataRoot, "llm-providers.json");
}

export function maskApiKey(key: string): string {
  const k = key.trim();
  if (!k) return "";
  if (k.length <= 8) return "****" + k.slice(-2);
  return k.slice(0, 4) + "****" + k.slice(-4);
}

export function sanitizeCustomProvider(p: CustomProviderRecord): PublicCustomProvider {
  const { api_key, ...rest } = p;
  return {
    ...rest,
    has_api_key: Boolean(api_key.trim()),
    api_key_masked: maskApiKey(api_key),
  };
}

export function cleanSlotParams(input: unknown, field: string): SlotModelParams {
  if (input === null || input === undefined) return {};
  if (typeof input !== "object" || Array.isArray(input)) invalid("Invalid " + field);
  const o = input as Record<string, unknown>;
  const out: SlotModelParams = {};
  if ("temperature" in o) {
    if (o.temperature === null || o.temperature === "") out.temperature = null;
    else if (typeof o.temperature === "number" && Number.isFinite(o.temperature) && o.temperature >= 0 && o.temperature <= 2) {
      out.temperature = Math.round(o.temperature * 100) / 100;
    } else invalid("temperature 须在 0 到 2 之间");
  }
  if ("max_tokens" in o) {
    if (o.max_tokens === null || o.max_tokens === "") out.max_tokens = null;
    else if (typeof o.max_tokens === "number" && Number.isSafeInteger(o.max_tokens) && o.max_tokens >= 64 && o.max_tokens <= 131072) {
      out.max_tokens = o.max_tokens;
    } else invalid("max_tokens 须为 64 到 131072 的整数");
  }
  if ("timeout_s" in o) {
    if (o.timeout_s === null || o.timeout_s === "") out.timeout_s = null;
    else if (typeof o.timeout_s === "number" && Number.isSafeInteger(o.timeout_s) && o.timeout_s >= 5 && o.timeout_s <= 600) {
      out.timeout_s = o.timeout_s;
    } else invalid("timeout_s 须为 5 到 600 秒的整数");
  }
  if ("thinking_mode" in o) {
    if (o.thinking_mode === "default" || o.thinking_mode === "off" || o.thinking_mode === "on") {
      out.thinking_mode = o.thinking_mode;
    } else invalid("thinking_mode 须为 default / off / on");
  }
  return out;
}

function normalizeBaseUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) invalid("请填写有效的接口地址（Base URL）");
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    invalid("接口地址格式无效，须以 http:// 或 https:// 开头");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    invalid("接口地址仅支持 http:// 或 https://");
  }
  return parsed.toString().replace(/\/+$/, "");
}

function cleanModels(input: unknown): CustomProviderModel[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) invalid("models 须为数组");
  const byId = new Map<string, string>();
  for (const item of input) {
    let id = "";
    let name = "";
    if (typeof item === "string") {
      id = item.trim();
      name = id;
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      const o = item as Record<string, unknown>;
      id = typeof o.id === "string" ? o.id.trim() : "";
      name = typeof o.name === "string" && o.name.trim() ? o.name.trim() : id;
    }
    if (!id) continue;
    if (!byId.has(id)) byId.set(id, name);
    if (byId.size > 300) break;
  }
  return [...byId.entries()].map(([id, name]) => ({ id, name }));
}

async function atomicWriteJson(filePath: string, payload: unknown) {
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = filePath + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, filePath);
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

export async function readCustomProviders(dataRoot?: string): Promise<CustomProviderRecord[]> {
  if (!dataRoot) return [];
  try {
    const raw = JSON.parse(stripBom(await readFile(customProvidersPath(dataRoot), "utf8")));
    const list = Array.isArray(raw?.providers) ? raw.providers : Array.isArray(raw) ? raw : [];
    const out: CustomProviderRecord[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const o = item as Record<string, unknown>;
      if (typeof o.id !== "string" || !PROVIDER_ID_RE.test(o.id.trim())) continue;
      if (typeof o.base_url !== "string" || !o.base_url.trim()) continue;
      const tm = o.thinking_mode === "off" || o.thinking_mode === "on" ? o.thinking_mode : "default";
      out.push({
        id: o.id.trim().toLowerCase(),
        display_name: typeof o.display_name === "string" && o.display_name.trim() ? o.display_name.trim() : o.id.trim(),
        base_url: o.base_url.trim().replace(/\/+$/, ""),
        api_key: typeof o.api_key === "string" ? o.api_key.trim() : "",
        api_format: "openai-completions",
        thinking_mode: tm,
        models: cleanModels(o.models),
        enabled: o.enabled !== false,
        updated_at: typeof o.updated_at === "string" ? o.updated_at : "",
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function listPublicCustomProviders(dataRoot?: string): Promise<PublicCustomProvider[]> {
  return (await readCustomProviders(dataRoot)).map(sanitizeCustomProvider);
}

export async function findCustomProvider(dataRoot: string | undefined, providerId: string): Promise<CustomProviderRecord | undefined> {
  if (!dataRoot || !providerId) return undefined;
  const target = providerId.trim().toLowerCase();
  const list = await readCustomProviders(dataRoot);
  return list.find(p => p.id === target && p.enabled);
}

export async function upsertCustomProvider(
  dataRoot: string | undefined,
  input: CustomProviderUpsertInput,
  nowIso: string,
): Promise<PublicCustomProvider[]> {
  if (!dataRoot) invalid("数据目录不可用，无法保存自定义供应商");
  if (typeof input.id !== "string" || !PROVIDER_ID_RE.test(input.id.trim())) {
    invalid("供应商标识须为 2~48 位字母、数字、点或横线（例如 custom-deepseek）");
  }
  const id = input.id.trim().toLowerCase();
  const base_url = normalizeBaseUrl(input.base_url);
  const display_name = typeof input.display_name === "string" && input.display_name.trim() ? input.display_name.trim() : id;
  const thinking_mode: ThinkingMode = input.thinking_mode === "off" || input.thinking_mode === "on" ? input.thinking_mode : "default";
  const models = cleanModels(input.models);
  const list = await readCustomProviders(dataRoot);
  const existing = list.find(p => p.id === id);
  if (input.create_only === true && existing) {
    invalid("供应商 ID 已存在，请更换标识或在列表中编辑现有供应商");
  }
  const hasNewKey = typeof input.api_key === "string" && Boolean(input.api_key.trim());
  if (
    existing &&
    existing.api_key.trim() &&
    !sameProviderOrigin(existing.base_url, base_url) &&
    input.clear_api_key !== true &&
    !hasNewKey &&
    input.keep_api_key_on_url_change !== true
  ) {
    invalid("接口地址来源已变更，请重新填写 API Key 或勾选「清除已存密钥」，避免旧密钥发往新地址");
  }
  let api_key = existing?.api_key ?? "";
  if (input.clear_api_key === true) api_key = "";
  else if (hasNewKey) api_key = input.api_key!.trim();

  const record: CustomProviderRecord = {
    id,
    display_name,
    base_url,
    api_key,
    api_format: "openai-completions",
    thinking_mode,
    models: models.length || !existing ? models : existing.models,
    enabled: input.enabled !== false,
    updated_at: nowIso,
  };
  const next = existing ? list.map(p => (p.id === id ? record : p)) : [...list, record];
  next.sort((a, b) => a.id.localeCompare(b.id));
  await atomicWriteJson(customProvidersPath(dataRoot), { version: 1, providers: next });
  return next.map(sanitizeCustomProvider);
}

export async function deleteCustomProvider(dataRoot: string | undefined, providerId: string): Promise<PublicCustomProvider[]> {
  if (!dataRoot) invalid("数据目录不可用");
  const target = providerId.trim().toLowerCase();
  const list = await readCustomProviders(dataRoot);
  const next = list.filter(p => p.id !== target);
  await atomicWriteJson(customProvidersPath(dataRoot), { version: 1, providers: next });
  return next.map(sanitizeCustomProvider);
}

function modelsEndpoint(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, "");
  if (clean.endsWith("/models")) return clean;
  if (clean.endsWith("/chat/completions")) return clean.slice(0, -"/chat/completions".length) + "/models";
  return clean + "/models";
}

function chatEndpoint(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, "");
  if (clean.endsWith("/chat/completions")) return clean;
  return clean + "/chat/completions";
}

export async function fetchProviderModels(opts: {
  base_url: string;
  api_key?: string;
  timeout_ms?: number;
}): Promise<CustomProviderModel[]> {
  const baseUrl = normalizeBaseUrl(opts.base_url);
  const url = modelsEndpoint(baseUrl);
  const headers: Record<string, string> = { Accept: "application/json" };
  if (opts.api_key?.trim()) headers.Authorization = "Bearer " + opts.api_key.trim();
  const res = await fetch(url, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(opts.timeout_ms ?? 15000),
  });
  if (!res.ok) {
    const snippet = (await res.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 180);
    throw new Error(`拉取模型列表失败（HTTP ${res.status}）${snippet ? "：" + snippet : ""}`);
  }
  const body = (await res.json()) as Record<string, unknown> | unknown[];
  const rawList = Array.isArray(body) ? body
    : Array.isArray((body as Record<string, unknown>)?.data) ? (body as Record<string, unknown>).data as unknown[]
    : Array.isArray((body as Record<string, unknown>)?.models) ? (body as Record<string, unknown>).models as unknown[]
    : [];
  const models = cleanModels(rawList.map(item => {
    if (typeof item === "string") return item;
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const o = item as Record<string, unknown>;
      const id = String(o.id ?? o.model ?? o.name ?? "").trim();
      const name = String(o.name ?? o.display_name ?? id).trim();
      return { id, name };
    }
    return "";
  }));
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

function parseOpenAiUsage(raw: unknown): MeteredUsage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const u = raw as Record<string, unknown>;
  const prompt = u.prompt_tokens;
  const completion = u.completion_tokens;
  const total = isCount(u.total_tokens) ? u.total_tokens : (isCount(prompt) && isCount(completion) ? prompt + completion : null);
  if (!isCount(prompt) || !isCount(completion) || !isCount(total)) return null;
  const details = u.prompt_tokens_details && typeof u.prompt_tokens_details === "object"
    ? u.prompt_tokens_details as Record<string, unknown>
    : null;
  const hit = isCount(u.prompt_cache_hit_tokens) ? u.prompt_cache_hit_tokens
    : isCount(details?.cached_tokens) ? details.cached_tokens
    : null;
  const miss = isCount(u.prompt_cache_miss_tokens) ? u.prompt_cache_miss_tokens
    : (hit !== null && hit <= prompt ? prompt - hit : null);
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: total,
    cache_hit_tokens: hit,
    cache_miss_tokens: miss,
    ...(hit !== null ? { prompt_cache_hit_tokens: hit } : {}),
    ...(miss !== null ? { prompt_cache_miss_tokens: miss } : {}),
  };
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map(part => (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string"
        ? (part as Record<string, unknown>).text as string : ""))
      .join("")
      .trim();
  }
  return "";
}

export async function invokeCustomProvider(
  provider: CustomProviderRecord,
  model: string,
  system: string,
  messages: LlmChatMessage[],
  params?: SlotModelParams,
  signal?: AbortSignal,
): Promise<{ text: string; model_id: string; usage: MeteredUsage | null; finish_reason: string }> {
  const url = chatEndpoint(provider.base_url);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (provider.api_key.trim()) headers.Authorization = "Bearer " + provider.api_key.trim();

  const body: Record<string, unknown> = {
    model,
    stream: false,
    messages: [
      { role: "system", content: system },
      ...messages.map(m => ({ role: m.role, content: m.content })),
    ],
  };
  if (params?.temperature != null) body.temperature = params.temperature;
  if (params?.max_tokens != null) body.max_tokens = params.max_tokens;

  const effectiveThinking: ThinkingMode =
    params?.thinking_mode && params.thinking_mode !== "default" ? params.thinking_mode : provider.thinking_mode;
  if (effectiveThinking === "off" || effectiveThinking === "on") {
    const sig = provider.base_url + " " + model;
    if (/(?:bigmodel\.cn|zhipu|glm)/i.test(sig)) {
      body.thinking = { type: effectiveThinking === "off" ? "disabled" : "enabled" };
    } else if (/(?:dashscope|qwen)/i.test(sig)) {
      body.enable_thinking = effectiveThinking === "on";
    } else if (/(?:openai\.com|\/o[134]\b|gpt-5|codex)/i.test(sig)) {
      body.reasoning_effort = effectiveThinking === "off" ? "low" : "high";
    } else {
      body.thinking = { type: effectiveThinking === "off" ? "disabled" : "enabled" };
    }
  }

  const timeoutMs = (params?.timeout_s ?? 120) * 1000;
  const fetchSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: fetchSignal,
  });
  if (!res.ok) {
    const snippet = (await res.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 220);
    throw new Error(`自定义供应商 ${provider.id} 调用失败（HTTP ${res.status}）${snippet ? "：" + snippet : ""}`);
  }
  const payload = (await res.json()) as Record<string, unknown>;
  const choices = Array.isArray(payload.choices) ? payload.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  const msg = first?.message as Record<string, unknown> | undefined;
  const text = extractMessageText(msg?.content);
  const rawFinish = typeof first?.finish_reason === "string" ? first.finish_reason : "stop";
  const finish_reason = rawFinish === "length" || rawFinish === "max_tokens" ? "length" : rawFinish;
  return {
    text,
    model_id: provider.id + "/" + model,
    usage: parseOpenAiUsage(payload.usage),
    finish_reason,
  };
}
