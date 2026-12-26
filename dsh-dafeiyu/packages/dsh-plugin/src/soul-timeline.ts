import { tokenUsage } from "./llm-bridge.js";
import { plainText, type Agent, type Block, type Source } from "./host.js";
import type { ChatSource, SoulChatAttachmentSummary, SoulChatMessage, SoulToolTrace, SoulTriggerOrigin } from "./soul-chat-types.js";
import type { storedChatMessages } from "./store.js";

// DSH Desktop injects these internal context user/message blocks on every turn.
// They must neither render as user chat bubbles nor overwrite the active channel origin.
export const INTERNAL_USER_KINDS = new Set([
  "dafeiyu-soul-persona", "dafeiyu-living-memory",
  "dafeiyu-presence", "dafeiyu-continuity",
  "dafeiyu-activity-persona",
  "agent-instructions",
  "runtime-context",
  "skill-catalog",
  "time-context",
  "model-selection",
]);

function classifySource(src?: Source): { source: ChatSource; label?: string } | null {
  const kind = src?.kind;
  if (kind && INTERNAL_USER_KINDS.has(kind)) return null;
  switch (kind) {
    case "dafeiyu-panel": return { source: "panel" };
    case "dafeiyu-owner": return { source: "clawbot" };
    case "dafeiyu-urgent": return { source: "urgent" };
    case "dafeiyu-ledger": return { source: "ledger" };
    case "dafeiyu-activity-report": return { source: "activity", label: "活动回报" };
    case "user":
    case "user-rpc": return { source: "other", label: "DSH 桌面会话" };
    case undefined:
    case "":
      return { source: "other", label: "外部渠道" };
    default:
      return { source: "other", label: kind };
  }
}

const labels: Record<string, string> = {
  room_control: "查看或照料房间", overview: "查看今日概览", matter_detail: "查看事项详情", list_matters: "查找事项", verify_source: "核实原话",
  search_archive: "翻查聊天记录", roster_profile: "查询名册", memory: "查阅或管理精选记忆", manage_todo: "管理待办",
  conversations: "查看或管理会话", confirm_decision: "登记主人决定", system_health: "系统体检", phone_notifications: "查看备用机通知",
  draft_reply: "拟写外发草稿",
  activity_dispatch: "派发活动", activity_status: "查询活动状态", activity_cancel: "取消活动", activity_diary: "阅读活动日记",
};
function trace(block: Block, fallback: string, at: string): SoulToolTrace {
  const name = block.name ?? block.toolName ?? "";
  const label = labels[name.replace(/^dafeiyu_/, "")] ?? "调用工具";
  // Do not render arguments, reasoning or result text. Only show known, non-content operations.
  let args = block.arguments ?? block.input ?? block.args;
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { args = null; }
  }
  const action = args && typeof args === "object" && "action" in args ? args.action : undefined;
  const actions: Record<string, string> = { list: "查询", create: "新建", update: "修改", discard: "作废", claim: "认领", complete: "完成", dismiss: "忽略",
    reopen: "重开", status: "查询状态", ack_gaps: "标记已读", recall: "检索", run_now: "立即整理", trash: "移入垃圾桶",
    restore: "移出垃圾桶", set_monitor: "调整监控", ack_discovery: "确认新会话", backlog_action: "处理积压" };
  const summary = typeof action === "string" && Object.hasOwn(actions, action) ? label + " · " + actions[action] : label;
  return { id: block.id ?? block.toolCallId ?? fallback, name, label, status: "running", summary, started_at: at };
}

export function soulTimeline(session: Agent["session"], rows: ReturnType<typeof storedChatMessages>): SoulChatMessage[] {
  return soulTimelineDetails(session, rows).messages;
}

function extractImageAttachments(blocks?: Block[]): SoulChatAttachmentSummary[] {
  if (!Array.isArray(blocks)) return [];
  const out: SoulChatAttachmentSummary[] = [];
  for (const b of blocks) {
    if (b?.type === "image" && b.attachment) {
      out.push({
        kind: "image",
        name: b.attachment.name || "图片附件",
        media_type: b.attachment.mediaType,
        bytes: b.attachment.bytes,
        width: b.attachment.width,
        height: b.attachment.height,
        attachment_id: b.attachment.attachmentId,
      });
    }
  }
  return out;
}

function parseStoredAttachments(raw: unknown): SoulChatAttachmentSummary[] | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length ? parsed as SoulChatAttachmentSummary[] : undefined;
  } catch {
    return undefined;
  }
}

function triggerTextSig(raw: string): string {
  const norm = raw.replace(/\s+/g, " ").trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0") + ":" + norm.length;
}

export function classifyTriggerRole(src?: Source): "human" | "system" | "event" | null {
  const kind = src?.kind;
  if (kind === "user" || kind === "user-rpc") return null;
  if (kind && INTERNAL_USER_KINDS.has(kind)) return "system";
  if (kind === "dafeiyu-panel" || kind === "dafeiyu-owner") return "human";
  return "event";
}

export function soulTimelineDetails(session: Agent["session"], rows: ReturnType<typeof storedChatMessages>) {
  const messages: SoulChatMessage[] = [];
  const trigger_origins: SoulTriggerOrigin[] = [];
  const seen = new Map<string, SoulChatMessage>();
  function add(id: string, role: SoulChatMessage["role"], source: ChatSource, text: string, at: string, fast = false, label?: string, attachments?: SoulChatAttachmentSummary[]) {
    if ((!text && !attachments?.length) || seen.has(id)) return;
    const entry: SoulChatMessage = {
      id, role, source, text, at,
      ...(fast && { fast_path: true }),
      ...(label && { source_label: label }),
      ...(attachments?.length && { attachments }),
    };
    seen.set(id, entry);
    messages.push(entry);
    return entry;
  }
  let origin: { source: ChatSource; label?: string; requestId?: string; eventId?: string } | undefined;
  let tools: SoulToolTrace[] = [];
  let usage: SoulChatMessage["usage"], model: string | undefined, answer: SoulChatMessage | undefined;
  function finishTurn(at?: string) {
    if (at) for (const item of tools) {
      if (item.status === "running") { item.status = "cancelled"; item.finished_at = at; }
    }
    if (answer) {
      if (tools.length) answer.tools = tools;
      if (model) answer.model_id = model;
      if (usage) answer.usage = usage;
    }
  }
  const loggedAnswers = new Map<string, string>();
  for (const [i, event] of session.log.entries()) {
    const { type, data } = event;
    const at = new Date(event.time ?? 0).toISOString();
    const eventId = String(event.seq ?? i);
    if (type === "turn/start" || type === "turn/end") {
      finishTurn(at);
      origin = undefined; tools = []; answer = undefined; model = undefined; usage = undefined;
    }
    if (type === "tool/result") {
      const result = data.message;
      const id = result?.toolCallId ?? result?.tool_use_id ?? data.toolCallId ?? data.callId ?? data.tool_use_id ??
        (result?.source && "callId" in result.source ? result.source.callId : undefined);
      const item = tools.find(t => t.status === "running" && t.id === id);
      if (item) {
        item.status = data.error || data.isError || result?.isError ? "failed" : "completed";
        item.finished_at = at;
      }
    }
    if (type === "agent/inbox/spliced") {
      // Silent injections (urgent, ledger, activity reports) and queued channel turns are visible before the next turn consumes them.
      for (const item of data.inserted ?? []) {
        const mapped = classifySource(item.source);
        if (!mapped) continue;
        if (mapped.source === "urgent" || mapped.source === "ledger" || mapped.source === "activity" || mapped.source === "clawbot" || mapped.source === "other") {
          const itemKey = "user:" + mapped.source + ":" + (item.source?.requestId ?? item.source?.eventId ?? item.id ?? eventId);
          add(itemKey, "user", mapped.source, plainText(item.content), at, false, mapped.label);
        }
      }
    }
    if (type === "user/message") {
      const triggerRole = classifyTriggerRole(data.source);
      if (triggerRole) {
        trigger_origins.push({ at, role: triggerRole, text_sig: triggerTextSig(plainText(data.content)) });
      }
      const mapped = classifySource(data.source);
      if (!mapped) continue;
      origin = { ...mapped, requestId: data.source?.requestId, eventId: data.source?.eventId };
      const msgKey = "user:" + mapped.source + ":" + (data.source?.requestId ?? data.source?.eventId ?? data.id ?? eventId);
      const imgs = extractImageAttachments(data.content);
      add(msgKey, "user", mapped.source, plainText(data.content), at, false, mapped.label, imgs.length ? imgs : undefined);
    }
    if (type === "assistant/message" && origin && !data.interrupted) {
      const blocks = data.message?.content ?? data.content ?? [];
      for (const [i, block] of blocks.entries()) {
        if (block.type === "tool-call" || block.type === "tool_use") tools.push(trace(block, eventId + ":" + i, at));
      }
      const route = data.message?.source;
      if (route && "provider" in route) model = route.provider + "/" + route.model;
      const step = tokenUsage(data.usage);
      if (step) {
        usage ??= { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
        usage.prompt_tokens += step.prompt_tokens;
        usage.completion_tokens += step.completion_tokens;
        usage.total_tokens += step.total_tokens;
      }
      const text = plainText(blocks);
      if (!text) continue;
      answer = add("reply:" + eventId, "assistant", origin.source, text, at, false, origin.label);
      if (origin.requestId) loggedAnswers.set(origin.source + ":" + origin.requestId, text);
    }
  }
  finishTurn();
  for (const row of rows) {
    const source = row.source as "panel" | "clawbot";
    const key = source + ":" + row.request_id;
    const storedAtts = parseStoredAttachments((row as Record<string, unknown>).attachments_json);
    // A queued question keeps its submission time and clean display text + attachment metadata when the host later admits it.
    const logged = seen.get("user:" + key);
    if (logged) {
      logged.at = String(row.created_at);
      if (storedAtts?.length) {
        logged.attachments = storedAtts;
        logged.text = String(row.user_text);
      }
    } else add("user:" + key, "user", source, String(row.user_text), String(row.created_at), false, undefined, storedAtts);
    if (row.reply_text && loggedAnswers.get(key) !== row.reply_text)
      add("stored:" + key, "assistant", source, String(row.reply_text), String(row.replied_at ?? row.created_at), !!row.fast_path);
  }
  return {
    messages: messages.sort((a, b) => a.at.localeCompare(b.at)),
    active_tools: tools.filter(t => t.status === "running"),
    trigger_origins,
  };
}
