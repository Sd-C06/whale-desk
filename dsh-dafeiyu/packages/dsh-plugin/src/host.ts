import { createRequire } from "node:module";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export interface Route { provider: string; model: string }
export interface ImageAttachmentRef {
  attachmentId: string; mediaType: string; bytes: number; width: number; height: number;
  name?: string; originalDimensions?: { width: number; height: number };
}
export interface AttachmentsService {
  saveImage(input: { data: Uint8Array; mediaType: string; name?: string }): Promise<ImageAttachmentRef>;
}
export interface Block {
  type: string; text?: string; attachment?: ImageAttachmentRef;
  id?: string; name?: string; arguments?: unknown; input?: unknown; reasoning?: string;
  toolCallId?: string; toolName?: string; args?: unknown;
}
export interface CompactionService {
  compactNow(agent: Agent, signal: AbortSignal): Promise<{ shadowedSeqs?: number[]; shadowedTokenCount?: number } | null>;
}
export interface SystemPromptService {
  section(entry: {
    name: string;
    order: number;
    interpolate?: boolean;
    text: string | ((context: { agent?: Agent; session?: Agent["session"]; scope?: unknown; signal?: AbortSignal }) => string);
  }): () => void;
  getSectionOrder?(name: string): number | undefined;
}
export interface AgentPresetDefinition {
  id: string;
  name: string;
  description: string;
  order: number;
  plugins: unknown[];
}
export interface AgentPresetsService {
  register(definition: AgentPresetDefinition): Promise<() => void | Promise<void>>;
}
export interface CommandDefinition {
  name: string;
  description: string;
  handler(invocation: { agent?: Agent; rawInput?: string; signal?: AbortSignal }): { kind: "success" | "error"; text?: string } | Promise<{ kind: "success" | "error"; text?: string }>;
}
export interface CommandsService {
  register(definition: CommandDefinition): () => void;
}
export interface PreStepPayload {
  agent: Agent;
  messages: Message[];
  turn: number;
  step: number;
  signal?: AbortSignal;
}
export interface PreStepDecision {
  kind: "enter" | "reject";
  messages: Message[];
}
interface CacheCounts {
  prompt_cache_hit_tokens?: number; prompt_cache_miss_tokens?: number;
}
interface HostUsage extends CacheCounts {
  inputTokens: number; outputTokens: number; totalTokens: number;
  cacheReadTokens?: number; cacheWriteTokens?: number;
}
interface ChatUsage extends CacheCounts { prompt_tokens: number; completion_tokens: number; total_tokens: number }
export type Usage = HostUsage | ChatUsage;
export interface Source { kind: string; eventId?: string; version?: number; requestId?: string; channel?: string; origin?: string }
export interface Message { id: string; content: Block[]; source: Source }
export interface SessionEvent {
  type: string;
  seq?: number; time?: number;
  data: { id?: string; turn?: number; content?: Block[]; source?: Source; inserted?: Message[];
    step?: number; toolCallId?: string; callId?: string; tool_use_id?: string; isError?: boolean; error?: unknown;
    message?: { content: Block[]; source?: Route | { kind: "tool"; callId: string };
      toolCallId?: string; tool_use_id?: string; isError?: boolean }; usage?: Usage; reason?: { kind: string }; interrupted?: boolean };
}
export interface Agent {
  id: string; status: string; session: { id: string; log: SessionEvent[] };
  cancel?(cause: { kind: "user" }): void | Promise<void>;
  followup(message: Message): void; inject(message: Message): void; whenIdle(): Promise<void>;
}
export interface ScheduleRecord {
  id: string;
  prompt: string;
  status?: string;
  target?: { kind?: string; sessionId?: string };
  involvedSessionIds?: string[];
}
export interface ScheduleListResult {
  items: ScheduleRecord[];
  shown?: number;
  total?: number;
}
export interface ScheduleCreateV3Request {
  title: string;
  prompt: string;
  timing: { kind: "at"; at: string };
  target: { kind: "session"; sessionId: string };
}
export interface WebServerRoute {
  kind: "prefix";
  path: string;
  handler(req: IncomingMessage, res: ServerResponse): void | Promise<void>;
}
export interface WebServerService {
  register(route: WebServerRoute): (() => void) | void;
}
export interface Host {
  effect(start: () => () => void | Promise<void>, label: string): unknown;
  webServer?: WebServerService;
  get?<K extends "attachments" | "compaction" | "systemPrompt" | "agentPresets" | "commands" | "webServer">(name: K):
    (K extends "attachments" ? AttachmentsService
      : K extends "compaction" ? CompactionService
      : K extends "systemPrompt" ? SystemPromptService
      : K extends "agentPresets" ? AgentPresetsService
      : K extends "commands" ? CommandsService
      : WebServerService) | undefined;
  interval(fn: () => void, ms: number): () => void;
  on(event: "session/event", fn: (session: { id: string }, event: SessionEvent) => void, options: { global: true }): () => void;
  on(event: "agent/pre-step", fn: (payload: PreStepPayload, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>, options?: { global?: boolean; prepend?: boolean }): () => void;
  logger: { warn(message: string): void };
  sessionController: {
    create(opts: { cwd: string; preset?: string; agentPreset?: string }): Promise<{ sessionId: string }>;
    resolveAgent(id: string): Promise<{ agent: Agent } | { error: Error }>;
  };
  sessions: { get(id: string): Agent["session"] | undefined; flush(session: Agent["session"]): Promise<unknown> };
  agentDefaultModel: {
    currentSelection(): Route | undefined;
    saveSelection?(next: Route): Promise<unknown>;
  };
  llm: {
    prepareCall(route: Route & { temperature?: number; maxTokens?: number }, signal?: AbortSignal): Promise<{ config: object; stream(input: object): AsyncIterable<{ type: string }> }>;
    listProviders?(): unknown;
    listModels?(provider: string): Promise<unknown>;
  };
  tools: { view?(): { visible: Map<string,unknown> }; visible?(): Map<string,unknown>; getAll?(): Iterable<{ name?: string }>; list?(): unknown; keys?(): Iterable<string>; get?(name: string): unknown; register(definition: unknown): () => void };
  connection: { fetch: { register(route: { path: string; methods: string[]; requestBody: "buffered";
    fetch(req: Request): Response | Promise<Response> }): unknown } };
  schedule: {
    create(sessionOrReq: string | ScheduleCreateV3Request, reqOrActor?: { title: string; prompt: string; at: string } | string): Promise<ScheduleRecord>;
    list(req?: { sessionId?: string; active?: boolean; limit?: number; offset?: number }): Promise<ScheduleRecord[] | ScheduleListResult>;
    catalog?(): Promise<ScheduleRecord[]>;
    delete?(req: { sessionId: string; id: string }): Promise<unknown>;
    edit?(req: { id: string; action: "delete" }, actorSessionId?: string): Promise<unknown>;
  };
}
export interface HostApi {
  createAssistantMessage(input: { content: Block[]; source: Route }): Message;
  createUserMessage(input: { content: Block[]; source: Source }): Message;
  BlockAssembler: new () => { push(chunk: { type: string }): void; blocks(): Block[]; usage?: Usage; finish: { kind: string } };
  defineTool(def: object): unknown;
}
export async function loadHostApi(): Promise<HostApi> {
  // Use the host's own block assembler and tool validator, including in linked desktop profiles.
  const runtime = createRequire(join(dirname(process.execPath), "resources", "app.asar", "dsh", "package.json"));
  const local = createRequire(import.meta.url);
  async function hostModule(name: string) {
    let path: string;
    try { path = local.resolve(name); } catch { path = runtime.resolve(name); }
    return import(pathToFileURL(path).href);
  }
  const [llm, tools] = await Promise.all([hostModule("@deepseek-ai/dsh-llm"), hostModule("@deepseek-ai/dsh-tools")]);
  return { createAssistantMessage: llm.createAssistantMessage, BlockAssembler: llm.BlockAssembler, createUserMessage: llm.createUserMessage, defineTool: tools.defineTool };
}
export const plainText = (blocks?: Block[]) => blocks?.filter(b => b.type === "text").map(b => b.text).join("").trim() ?? "";
export function message(api: HostApi, text: string, source: Source) {
  return api.createUserMessage({ content: [{ type: "text", text }], source });
}
