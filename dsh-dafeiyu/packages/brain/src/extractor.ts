import {
  assertText,
  assertInteger,
  invalid,
  type ArchivedRecord,
  type DueConversationPlan,
  type GroupNotes,
  type LlmCaller,
  type ProcessingBudget,
  type SourceRef,
  type SqliteTx,
  type StateDb,
  type TokenUsage,
  type SharedTodo,
  type WorkspaceGroup,
} from "@dafeiyu/contracts";
import { modelTimestamp } from "./timing.js";
import { lookupSpeaker, type Speaker } from "./roster.js";
import { estimatedInputTokens } from "./prompts.js";
import { id, refsUnique } from "./shared.js";
import { matters, type RankedField } from "./store.js";

export interface Observation {
  ref: SourceRef;
  speaker: Speaker;
  fact?: { fact_type: string; content: string };
}
export interface Project {
  evidence?: string[];
  title: string;
  aliases: string[];
  summary: string;
  refs: SourceRef[];
  fields: RankedField[];
  todos: SharedTodo[];
  observations: Observation[];
}
export type DomainHint = Pick<WorkspaceGroup, "group_id" | "name" | "topic_kind" | "board_enabled">;
export interface UrgentAlertProposal {
  urgency: "urgent" | "attention";
  title: string;
  reason: string;
  quote?: string;
  source_ref: SourceRef;
  sender_name: string | null;
  occurred_at: string;
}
export interface Notes extends GroupNotes {
  projects: Project[];
  urgent_alerts?: UrgentAlertProposal[];
  related_domains?: DomainHint[];
  group_name: string;
  display_name: string;
  allow_urgent: boolean;
  allow_memory: boolean;
}

export async function callJson(
  llm: LlmCaller,
  budget: ProcessingBudget,
  scope: string,
  slot: "group_notes" | "coordination",
  prompt: string,
) {
  const r = budget.reserveTokens({
    scope_key: scope,
    slot_role: slot,
    model_id: slot,
    estimated_tokens: estimatedInputTokens(slot, prompt) + 256,
  });
  let usage: (TokenUsage & { model_id: string }) | undefined;
  try {
    const reply = await llm.invoke(slot, prompt);
    if (reply.usage) usage = { ...reply.usage, model_id: reply.model_id };
    if (reply.finish_reason === "length") throw Error("Incomplete model response");
    return parseModelJson(reply.text);
  } finally {
    budget.settleTokens(r.usage_id, usage);
  }
}
export function parseModelJson(text: string) {
  const clean = text.trim();
  try {
    return JSON.parse(clean);
  } catch {
    // Some models wrap a complete JSON response in Markdown or commentary.
  }
  const fenced = /```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/i.exec(clean);
  if (fenced) return JSON.parse(fenced[1]);

  const start = clean.startsWith("{") ? 0 : clean.search(/\{\s*["}]/);
  if (start < 0) invalid("Missing model JSON object");
  if (/\[\s*$/.test(clean.slice(0, start))) invalid("Expected model JSON object");
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let pos = start; pos < clean.length; pos++) {
    const char = clean[pos];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) {
      return JSON.parse(clean.slice(start, pos + 1));
    }
  }
  invalid("Incomplete model JSON object");
}
function list(input: unknown, name: string): unknown[] {
  if (!Array.isArray(input)) invalid("Expected array: " + name);
  return input;
}
function obj(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) invalid("Expected JSON object");
  return v as Record<string, unknown>;
}
function source(record: ArchivedRecord): SourceRef {
  const { namespace, record_id, revision, scope_key, occurred_at, time_source } = record;
  return {
    namespace,
    record_id,
    revision,
    scope_key,
    occurred_at,
    time_source,
    ...(record.observed_at ? { observed_at: record.observed_at } : {}),
    ...(record.needs_review ? { needs_review: true } : {}),
  };
}
const instructions = `即使只有一条消息，每个有依据的独立活动或任务也输出一个 project，单条通知、明确改期和真实待办也保留。忽略纯闲聊、表情、文章/新闻转发、寒暄、单纯“收到/好的/谢谢”和无说明链接。链接有明确项目或行动说明时一并引用说明和链接。按原话中的活动名称命名，仅明确续接同一事项时沿用 existing_titles，不同活动不可套用旧标题。如提供 recent_context，仅用于理解本批简短回复（如“改到8点”“我来做”）所指代的活动与人物，严禁仅凭 recent_context 建项目。格式 {title,summary,sources:[序号],fields:[{source,quote,field_name,value,confidence,intent}],todos:[{source,quote,title,assignee,assignee_name,due_at,priority}],profiles:[{source,fact_type,content}]}，省略空数组。summary 一句话概括核心事实。records 行为 [零基序号,北京时间,发信人,原话,可选人员ID,可选待核对true]，省略年月日或时间沿用前文及 year。roster 为 [ID,姓名,可选主人true]，如提供 owner 与 mentions 请优先据此辨认主人本人和被@对象。
逐条将变更写入 fields，引用变更原话的 source，quote 取含值的连续短原文。fields 仅使用核心字段：日期 date，开场 start_time、进场 entry_time 用 HH:mm，地点 location，截止 deadline，状态 status=active/completed/cancelled，清单 checklist，要求 requirements；不要发明英文自定义字段名，其余说明直接写进一句话 summary。明确改期 intent=reschedule，取消事项用 cancelled，异议用 objection，转述旧安排作废用 old_notice，勿当作取消。并列清单逐项保留 intent=list。confidence 取 tentative 或 group_confirmed。保留相互矛盾的来源。
被指派或自领的动作写入 todos，priority=normal/high（明确今天截止、紧急/马上/务必、临时改动或直接@主人催办标 high）。严格区分发信人与责任人：仅发信人用第一人称明确自领时用 assignee=sender；群通知/转发或点名、@他人时绝不可用 sender，点名他人用唯一名册ID或null（提及主人时填 owner.person_id），assignee_name 保留责任人原称。截止按消息日期换算，未定填null。profiles 只记发信人本人的 factual_role、communication_pref、subjective_note，勿给转述者记他人分工。
如本批存在真正需要立刻提醒主人的要紧消息（直接@主人或点名催办、当天/几小时内截止、已有活动临时改期改地点或取消、导师/负责人紧急要求；若提供 urgent_criteria 则优先遵循；严禁把闲聊、玩笑、文章转发或主人自己发的话标为要紧），在顶层额外输出 urgent_alerts:[{source,urgency:"urgent"|"attention",title,reason,quote}]；无要紧消息时省略该字段。`;

interface OwnerProfileHint {
  display_name: string;
  aliases: string[];
  qq_accounts: string[];
  wechat_accounts: string[];
  role_note: string;
}

interface UrgentPromptSettings {
  enabled: boolean;
  notify_model_urgent: boolean;
  model_prompt_hint: string;
}

function readUrgentPromptSettings(tx: SqliteTx): UrgentPromptSettings {
  const defaults: UrgentPromptSettings = { enabled: true, notify_model_urgent: true, model_prompt_hint: "" };
  const has = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_settings'").get();
  if (!has) return defaults;
  const row = tx.prepare("SELECT value_json FROM plugin_settings WHERE key='urgent_rules'").get();
  if (!row) return defaults;
  try {
    const o = JSON.parse(String(row.value_json)) as Record<string, unknown>;
    return {
      enabled: typeof o.enabled === "boolean" ? o.enabled : true,
      notify_model_urgent: typeof o.notify_model_urgent === "boolean" ? o.notify_model_urgent : true,
      model_prompt_hint: typeof o.model_prompt_hint === "string" ? o.model_prompt_hint.trim().slice(0, 800) : "",
    };
  } catch {
    return defaults;
  }
}

function readOwnerProfileHint(tx: SqliteTx): OwnerProfileHint {
  const empty: OwnerProfileHint = { display_name: "", aliases: [], qq_accounts: [], wechat_accounts: [], role_note: "" };
  const has = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_settings'").get();
  if (!has) return empty;
  const row = tx.prepare("SELECT value_json FROM plugin_settings WHERE key='owner_profile'").get();
  if (!row) return empty;
  try {
    const o = JSON.parse(String(row.value_json)) as Record<string, unknown>;
    const arr = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map(x => x.trim()) : [];
    return {
      display_name: typeof o.display_name === "string" ? o.display_name.trim() : "",
      aliases: arr(o.aliases),
      qq_accounts: arr(o.qq_accounts),
      wechat_accounts: arr(o.wechat_accounts),
      role_note: typeof o.role_note === "string" ? o.role_note.trim() : "",
    };
  } catch {
    return empty;
  }
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractMentions(text: string): { qq_ids: string[]; names: string[] } {
  const qq_ids: string[] = [];
  const names: string[] = [];
  for (const m of text.matchAll(/\[CQ:at,qq=(\d+)\]/g)) qq_ids.push(m[1]);
  for (const m of text.matchAll(/(?<![A-Za-z0-9._%+-])[@＠]\s*([\u4e00-\u9fffA-Za-z0-9_·-]{1,24})/g)) {
    const token = m[1].trim();
    if (token && token !== "全体成员") names.push(token);
  }
  return { qq_ids: [...new Set(qq_ids)], names: [...new Set(names)] };
}

function recordMentionsOwner(text: string, ownerNames: string[], ownerProfile: OwnerProfileHint): boolean {
  const { qq_ids, names } = extractMentions(text);
  if (qq_ids.some(q => ownerProfile.qq_accounts.includes(q))) return true;
  const lowerOwnerNames = new Set(ownerNames.map(s => s.toLowerCase()));
  if (names.some(n => lowerOwnerNames.has(n.toLowerCase()))) return true;
  for (const name of ownerNames) {
    if (new RegExp(`[@＠]\\s*${escapeRegExp(name)}`, "i").test(text)) return true;
  }
  return false;
}

const compact = (text: string) => text.normalize("NFKC").replace(/\s/g, "").toLowerCase();
// Only the cited text can support a project name. Never match a title inside a URL.
function evidenceText(text: string) {
  return compact(text
    .replace(/(?:https?:\/\/|www\.)[^\s，。！？、；<>"）)]+/giu, " ")
    .replace(/\[(?:表情(?:[:：][^\]]*)?|捂脸|笑哭|呲牙|微笑|强|赞|爱心|抱拳|玫瑰|偷笑|流泪|狗头|旺柴|图片|动画表情|链接)\]/gu, " ")
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]/gu, ""));
}
export function supportsName(p: Project, name: string) {
  return !p.evidence || p.evidence.some(text => evidenceText(text).includes(compact(name)));
}
export function hasProjectEvidence(p: Project) {
  if (!p.evidence) return true; // Legacy GroupNotes do not carry raw excerpts.
  return p.evidence.some(raw => {
    const text = evidenceText(raw);
    const words = text.replace(/[\p{P}\p{S}]/gu, "");
    if (!/[\p{L}\p{N}]/u.test(words) ||
        /^(?:哈+|嘿+|呵+|嗯+|好[的哒嘞]?|收到|知道了|谢谢|辛苦了?|早安?|晚安|周末愉快|今天天气真好|吃饭了吗|ok|链接|分享链接|看一下|看看)[呀啊啦呢哦~]*$/iu.test(words)) return false;
    return text.includes(compact(p.title)) ||
      moveText.test(text) ||
      p.fields.some(f => text.includes(compact(String(f.value)))) ||
      p.todos.some(t => text.includes(compact(t.title))) ||
      /通知|会议|活动|项目|报名|作业|截止|负责|安排|提交|取消|开场|分工|筹备|待办|报告|实习|时间|地点|进场|调整|延期|我来|请|记得|需要|帮忙|完成|交付|提醒|转发|确认|\d{1,2}:\d{2}/.test(text);
  });
}
const moveText = /改到|改至|改为|改期|调整为|推迟到|提前到|换到|更正为/;
const disputeText = /仍称|有异议|待确认|尚未确认|存疑/;
function intentOf(field: Record<string, unknown>, text: string): RankedField["intent"] {
  // A notice can invalidate the old slot and give its replacement in one message.
  const quote = typeof field.quote === "string" ? field.quote : "";
  if (field.intent !== "old_notice" && moveText.test(quote) && !disputeText.test(quote)) return "reschedule";
  if (field.field_name === "status" && field.value === "cancelled" && /取消/.test(quote) &&
      !/旧|原通知|作废/.test(quote) && field.intent !== "old_notice") return;
  if (field.intent === "old_notice" || /旧(?:通知|海报|安排)|(?:日|原)(?:通知|安排)[\s\S]*作废/.test(text)) return "old_notice";
  if ((field.intent === "list" && field.field_name !== "status") ||
      /^(?:exhibits?|items?|展品|清单项)$/.test(String(field.field_name))) return "list";
  if (field.intent === "objection" || disputeText.test(text)) return "objection";
  if (field.intent === "reschedule" || moveText.test(text)) return "reschedule";
}

export async function extract(
  db: StateDb,
  llm: LlmCaller,
  plan: DueConversationPlan,
  records: ArchivedRecord[],
  budget: ProcessingBudget,
  options?: { recent_context?: ArchivedRecord[] },
): Promise<Notes | null> {
  if (!records.length || !plan.policy.allow_extract) return null;
  const recentContext = (options?.recent_context ?? []).slice(-12);
  const hints = plan.group_ids ?? plan.policy.group_ids ?? (plan.group_id ? [plan.group_id] : []);
  const primary = plan.workspace_group ? [plan.workspace_group] : [];
  const catalog = plan.workspace_groups ?? (hints.length > primary.length ? budget.listGroups?.() ?? primary : primary);
  const groups = hints.flatMap(id => catalog.filter(g => g.group_id === id));
  const domains = groups.map(({ group_id, name, topic_kind, board_enabled }) => ({ group_id, name, topic_kind, board_enabled }));
  const known = db.runInTransaction((tx) => {
    const speakers = records.map((r) => lookupSpeaker(tx, r));
    const ctxSpeakers = recentContext.map((r) => lookupSpeaker(tx, r));
    const speakerPersonIds = [...new Set([...speakers, ...ctxSpeakers].map(s => s?.person_id ? String(s.person_id) : "").filter(Boolean))];
    const roster = tx.prepare(`SELECT person_id,display_name,is_owner FROM brain_roster_people
      WHERE is_owner=1
         OR org_name IN (SELECT value FROM json_each(?))
         OR person_id IN (SELECT value FROM json_each(?))
      ORDER BY person_id`).all(
        JSON.stringify(groups.map(g => g.name)),
        JSON.stringify(speakerPersonIds),
      );
    const ownerProfile = readOwnerProfileHint(tx);
    const urgentSettings = readUrgentPromptSettings(tx);
    const enabled = new Set(groups.filter(g => g.board_enabled).map(g => g.group_id));
    const titles = matters(tx).filter(m => enabled.has(m.group_id) && m.status === "active").map(m => m.title);
    return {
      titles: [...new Set(titles)].sort(),
      roster,
      speakers,
      ownerProfile,
      urgentSettings,
    };
  });
  const ownerRow = (known.ownerProfile.display_name
    ? known.roster.find(p => p.is_owner && String(p.display_name) === known.ownerProfile.display_name)
    : undefined) ?? known.roster.find(p => p.is_owner);
  const ownerNames = [...new Set([
    ownerRow ? String(ownerRow.display_name) : "",
    known.ownerProfile.display_name,
    ...known.ownerProfile.aliases,
  ].map(s => s.trim()).filter(s => s.length >= 2))];
  const isConfirmedOwnerRecord = (r: ArchivedRecord, speaker?: { is_owner?: unknown; confirmed?: unknown }) => {
    if (speaker?.is_owner && speaker?.confirmed) return true;
    if (r.platform === "qq" && r.sender_id && known.ownerProfile.qq_accounts.includes(r.sender_id)) return true;
    if (r.platform === "wechat" && r.sender_id && known.ownerProfile.wechat_accounts.includes(r.sender_id)) return true;
    return false;
  };
  const toBjMinute = (iso: string) =>
    new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
  const minutes = records.map(r => toBjMinute(r.occurred_at));
  const year = minutes[0].slice(0, 4);
  const singleYear = minutes.every(minute => minute.startsWith(year));
  const mentionHints: Record<number, { is_owner_msg?: true; mentions_owner?: true; mentioned?: string[] }> = {};
  records.forEach((r, i) => {
    const isOwnerMsg = isConfirmedOwnerRecord(r, known.speakers[i]);
    const mentionsOwner = !isOwnerMsg && ownerNames.length > 0 && recordMentionsOwner(r.text, ownerNames, known.ownerProfile);
    const { names } = extractMentions(r.text);
    if (isOwnerMsg || mentionsOwner || names.length) {
      mentionHints[i] = {
        ...(isOwnerMsg ? { is_owner_msg: true } : {}),
        ...(mentionsOwner ? { mentions_owner: true } : {}),
        ...(names.length ? { mentioned: names } : {}),
      };
    }
  });
  const hasOwnerProfile = Boolean(known.ownerProfile.display_name || known.ownerProfile.aliases.length || known.ownerProfile.role_note);
  const ownerSummary = hasOwnerProfile
    ? {
      ...(ownerRow ? { person_id: String(ownerRow.person_id) } : {}),
      display_name: known.ownerProfile.display_name || (ownerRow ? String(ownerRow.display_name) : ""),
      ...(known.ownerProfile.aliases.length ? { aliases: known.ownerProfile.aliases } : {}),
      ...(known.ownerProfile.role_note ? { role_note: known.ownerProfile.role_note } : {}),
    }
    : undefined;
  const urgentCriteria =
    plan.policy.allow_urgent_check &&
    known.urgentSettings.enabled &&
    known.urgentSettings.notify_model_urgent &&
    known.urgentSettings.model_prompt_hint
      ? known.urgentSettings.model_prompt_hint
      : undefined;
  // Keep shared domain prefix (instructions -> group_id -> [related_domains] -> [owner] -> [urgent_criteria] -> roster -> existing_titles)
  // identical across groups in the same domain to maximize LLM prompt-cache hit rates.
  const prompt = JSON.stringify({
    instructions,
    group_id: plan.group_id,
    ...((plan.workspace_groups || plan.group_ids) && { related_domains: domains }),
    ...(ownerSummary && { owner: ownerSummary }),
    ...(urgentCriteria && { urgent_criteria: urgentCriteria }),
    roster: known.roster.map(p => p.is_owner ? [p.person_id, p.display_name, true] : [p.person_id, p.display_name]),
    existing_titles: known.titles,
    group: plan.policy.display_name,
    ...(plan.policy.conversation_type === "private" && { chat_type: "private" }),
    ...(singleYear && { year: Number(year) }),
    ...(recentContext.length > 0 && {
      recent_context: recentContext.map(r => [
        singleYear && toBjMinute(r.occurred_at).startsWith(year) ? toBjMinute(r.occurred_at).slice(5) : toBjMinute(r.occurred_at),
        r.sender_name ?? "",
        r.text.length > 260 ? r.text.slice(0, 260) + "…" : r.text,
      ]),
    }),
    ...(Object.keys(mentionHints).length > 0 && { mentions: mentionHints }),
    records: records.map((r, i) => {
      const minute = minutes[i], previous = minutes[i - 1];
      let time = singleYear ? minute.slice(5) : minute;
      if (previous === minute) time = "";
      else if (previous?.slice(0, 10) === minute.slice(0, 10)) time = minute.slice(11);
      const person = known.speakers[i]?.person_id;
      return [i, time, r.sender_name ?? "", r.text, ...(person ? [person] : []), ...(r.needs_review ? [true] : [])];
    }),
  });
  const answer = await callJson(llm, budget, plan.scope_key, "group_notes", prompt);
  const parsedAnswer = obj(answer);
  const items = list(parsedAnswer.projects, "projects");
  const rawUrgentAlerts = Array.isArray(parsedAnswer.urgent_alerts) ? parsedAnswer.urgent_alerts : [];
  if (!items.length && !rawUrgentAlerts.length) return null;

  function byId(value: unknown, candidates = records) {
    const ref = obj(value);
    const matches = candidates.filter((r) =>
      r.record_id === ref.record_id &&
      (ref.namespace === undefined || r.namespace === ref.namespace) &&
      (ref.revision === undefined || r.revision === ref.revision)
    );
    const record = matches[0];
    if (!record || matches.some((r) => r.namespace !== record.namespace || r.revision !== record.revision)) {
      invalid("Unknown or ambiguous source in input batch");
    }
    return record;
  }
  function at(index: unknown) {
    if (typeof index === "object" && index !== null) return byId(index);
    assertInteger(index, "source");
    if (index >= records.length) invalid("Source outside the input batch");
    return records[index];
  }
  const projects = db.runInTransaction((tx) =>
    items.map((raw) => {
      const p = obj(raw);
      assertText(p.title, "title");
      assertText(p.summary, "summary");
      const aliases = list(p.aliases ?? [], "aliases").map((x) => {
        assertText(x, "alias");
        return x;
      });
      const cited = new Set([
        ...list(p.sources ?? [], "sources").map(at),
        ...list(p.source_refs ?? [], "source_refs").map((ref) => byId(ref)),
      ]);
      if (!cited.size) invalid("Activity has no evidence");
      const evidence = (item: Record<string, unknown>, cite = true) => {
        const indexed = item.source == null ? undefined : at(item.source);
        const record = item.source_ref == null ? indexed : byId(item.source_ref, indexed ? [indexed] : records);
        if (!record) invalid("Missing evidence source");
        if (cite) cited.add(record);
        return record;
      };
      // Resolve exact excerpts only inside this project. Never guess between two candidate messages.
      const supported = (item: Record<string, unknown>, field?: string) => {
        const original = evidence(item);
        const quote = typeof item.quote === "string" ? compact(item.quote) : "";
        const value = compact(String(item.value));
        const anchors = field && /location|venue|time|count|quantity|deadline|数量|地点|时间/i.test(field)
          ? value.match(/\d{1,2}:\d\d|\d+/g) ?? [] : [];
        const matches = (r: ArchivedRecord) => {
          const text = compact(r.text);
          return (!quote || text.includes(quote)) && anchors.every(a => new RegExp(`(?<!\\d)${a}(?!\\d)`).test(text));
        };
        const repeatedTime = (field === "start_time" || field === "entry_time") &&
          item.intent !== "objection" && anchors.length && disputeText.test(original.text);
        if ((item.intent === "reschedule" || repeatedTime) && !moveText.test(original.text)) {
          const moves = [...cited].filter(r => matches(r) && moveText.test(r.text) && !disputeText.test(r.text));
          if (moves.length === 1) return moves[0];
        }
        if (matches(original)) return original;
        const candidates = [...cited].filter(matches);
        if (candidates.length === 1) return candidates[0];
        // Legacy single-message replies may paraphrase the value and have no excerpt.
        if (!quote && records.length === 1) return original;
        return undefined;
      };
      const fields: RankedField[] = [];
      for (const rawField of list(p.fields ?? [], "fields")) {
        const f = obj(rawField);
        assertText(f.field_name, "field_name");
        if (f.value === undefined) invalid("Missing field value");
        const r = supported(f, f.field_name);
        if (!r) continue;
        const intent = intentOf(f, r.text);
        if (f.field_name === "status" && /^(?:canceled|已?取消)$/i.test(String(f.value))) f.value = "cancelled";
        const level = authority(tx, plan, r, f.field_name, f.confidence === "group_confirmed");
        const existing = fields.find(x => x.field_name === f.field_name && x.source_ref.record_id === r.record_id &&
          x.source_ref.namespace === r.namespace);
        if (existing && intent === "list") {
          existing.value = [existing.value, f.value as RankedField["value"]].flat();
          continue;
        }
        if (existing && intent === "reschedule") {
          // A single source may state both “from” and “to”. Keep the destination in that source's slot.
          const next = String(f.value);
          if (r.text.lastIndexOf(next) > r.text.lastIndexOf(String(existing.value))) existing.value = f.value as RankedField["value"];
          continue;
        }
        fields.push({
          intent, field_name: f.field_name,
          value: f.value as RankedField["value"],
          source_ref: source(r),
          evidence_status: "active",
          confidence_level: level === "ocr_unverified" ? "tentative" : level,
          authority: level,
        });
      }
      const todos: SharedTodo[] = [];
      for (const rawTodo of list(p.todos ?? [], "todos")) {
        const t = obj(rawTodo), r = supported(t);
        if (!r) continue;
        const citedRef = source(r);
        assertText(t.title, "todo title");
        const speaker = lookupSpeaker(tx, r);
        const mentionedNames = extractMentions(r.text).names;
        const label = typeof t.assignee_name === "string" ? t.assignee_name.trim()
          : typeof t.assignee === "string" && t.assignee !== "sender" && r.text.includes(t.assignee) ? t.assignee
          : /(?:由|请|麻烦)([\u4e00-\u9fff]{2,4})(?:负责|承担|提交|处理|准备|跟进|确认)/.exec(r.text)?.[1]
            ?? /(?:^|[，。；：\s])([\u4e00-\u9fff]{2,4})(?:负责|承担)/.exec(r.text)?.[1]
            ?? (mentionedNames.length === 1 ? mentionedNames[0] : "");
        const namedAs = label && !/我/.test(label) && (r.text.includes(label) || mentionedNames.includes(label)) ? label : undefined;
        const mentionsOwner = !isConfirmedOwnerRecord(r, speaker) && ownerNames.length > 0 &&
          (recordMentionsOwner(r.text, ownerNames, known.ownerProfile) ||
            Boolean(namedAs && ownerNames.some(n => n.toLowerCase() === namedAs.toLowerCase())));
        const selfAssigned = (!namedAs || namedAs === r.sender_name) && !mentionsOwner &&
          (t.assignee === "sender" || (!!speaker && t.assignee === speaker.person_id));
        let target = speaker;
        if (!selfAssigned) {
          const named = known.roster.find((person) => person.person_id === t.assignee)
            ?? (namedAs ? (() => {
              const byName = known.roster.filter((person) => person.display_name === namedAs);
              return byName.length === 1 ? byName[0] : undefined;
            })() : undefined);
          const unique =
            named && known.roster.filter((person) => person.display_name === named.display_name).length === 1;
          const ownerTargeted = Boolean(ownerRow) && (mentionsOwner ||
            (named?.is_owner && (ownerNames.some(n => r.text.includes(n)) || recordMentionsOwner(r.text, ownerNames, known.ownerProfile))));
          // A model-selected ID cannot equate an unknown namesake with a roster member.
          target = ownerTargeted
            ? ownerRow
            : named && (!namedAs || namedAs === named.display_name) &&
              unique && r.sender_name !== named.display_name && r.text.includes(String(named.display_name))
              ? named
              : undefined;
        }
        const person = target
          ? String(target.person_id)
          : selfAssigned && r.sender_id
            ? id("ps_", id("ri_", r.platform, r.account_id, r.sender_id))
            : null;
        todos.push({
          ...(namedAs && { assignee_name: namedAs }),
          todo_id: id("td_", citedRef.namespace, citedRef.record_id, p.title, t.title),
          matter_id: null,
          ownership: target?.is_owner && (!selfAssigned || speaker?.confirmed) ? "mine" : "organization",
          assignee_person_id: person,
          title: t.title,
          due_at: modelTimestamp(t.due_at),
          status: "open",
          priority: t.priority === "high" ? "high" : "normal",
          source_ref: citedRef,
          evidence_status: "active",
        });
      }
      const observe = (r: ArchivedRecord): Observation => ({
        ref: source(r),
        speaker: {
          platform: r.platform,
          account_id: r.account_id,
          sender_id: r.sender_id,
          sender_name: r.sender_name,
        },
      });
      const facts = list(p.profiles ?? [], "profiles").map((rawFact) => {
        const f = obj(rawFact);
        const knownType = typeof f.fact_type === "string" &&
          ["factual_role", "communication_pref", "subjective_note"].includes(f.fact_type);
        // Validate even a discarded observation's reference, but never turn it
        // into project evidence or retry unrelated dates and tasks for its type.
        const r = evidence(f, knownType);
        if (!knownType) return;
        assertText(f.content, "profile content");
        if (f.fact_type === "factual_role" && !/由我|我来|我负责|我是|我担任/.test(r.text) &&
          !(r.sender_name && r.text.includes(r.sender_name))) return;
        return { ...observe(r), fact: { fact_type: String(f.fact_type), content: f.content } };
      }).filter(f => f !== undefined);
      return {
        title: p.title.trim(), evidence: [...cited].map(r => r.text),
        summary: p.summary.trim(),
        aliases,
        fields,
        todos,
        refs: refsUnique([...cited].map(source)),
        observations: [...cited].map(observe).concat(facts),
      };
    }).filter(hasProjectEvidence),
  );
  const urgentAlerts: UrgentAlertProposal[] = [];
  if (plan.policy.allow_urgent_check && known.urgentSettings.enabled && known.urgentSettings.notify_model_urgent) {
    const seenAlertRecords = new Set<string>();
    for (const rawAlert of rawUrgentAlerts) {
      if (!rawAlert || typeof rawAlert !== "object" || Array.isArray(rawAlert)) continue;
      const a = rawAlert as Record<string, unknown>;
      let r: ArchivedRecord;
      try {
        r = a.source_ref != null ? byId(a.source_ref) : at(a.source);
      } catch {
        continue;
      }
      const idx = records.indexOf(r);
      if (idx >= 0 && isConfirmedOwnerRecord(r, known.speakers[idx])) continue;
      const title = typeof a.title === "string" ? a.title.trim().slice(0, 80) : "";
      const reason = typeof a.reason === "string" ? a.reason.trim().slice(0, 160) : "";
      if (!title || !reason) continue;
      const quote = typeof a.quote === "string" ? a.quote.trim() : "";
      if (quote && !compact(r.text).includes(compact(quote))) continue;
      const cleanedText = evidenceText(r.text).replace(/[\p{P}\p{S}]/gu, "");
      if (!/[\p{L}\p{N}]/u.test(cleanedText)) continue;
      const dedupKey = r.namespace + "\0" + r.record_id;
      if (seenAlertRecords.has(dedupKey)) continue;
      seenAlertRecords.add(dedupKey);
      urgentAlerts.push({
        urgency: a.urgency === "attention" ? "attention" : "urgent",
        title,
        reason,
        ...(quote ? { quote: quote.slice(0, 120) } : {}),
        source_ref: source(r),
        sender_name: r.sender_name ?? r.sender_id ?? null,
        occurred_at: r.occurred_at,
      });
    }
  }
  if (!projects.length && !urgentAlerts.length) return null;
  return {
    scope_key: plan.scope_key,
    group_id: plan.group_id,
    group_ids: hints, related_domains: domains,
    board_enabled: !!plan.workspace_group?.board_enabled,
    through_seq: plan.through_seq,
    group_name: plan.workspace_group?.name ?? "",
    display_name: plan.policy.display_name,
    allow_urgent: plan.policy.allow_urgent_check,
    allow_memory: plan.policy.allow_memory_write,
    summary: projects.map((p) => p.summary).join("\n") || urgentAlerts.map(a => a.title).join("\n"),
    source_refs: refsUnique([...projects.flatMap((p) => p.refs), ...urgentAlerts.map(a => a.source_ref)]),
    proposed_fields: projects.flatMap((p) => p.fields),
    proposed_todos: projects.flatMap((p) => p.todos),
    projects,
    ...(urgentAlerts.length ? { urgent_alerts: urgentAlerts } : {}),
  };
}
function authority(tx: SqliteTx, plan: DueConversationPlan, r: ArchivedRecord, field: string, confirmed: boolean) {
  if (r.needs_review || r.time_source === "observed") return "ocr_unverified";
  const s = lookupSpeaker(tx, r);
  if (confirmed && s?.confirmed && s.org_name === plan.workspace_group?.name) {
    const role = tx
      .prepare(
        `SELECT 1 FROM brain_roster_roles WHERE person_id=? AND authority_scope IN (?,?,?,?)
      AND valid_from<=? AND (valid_to IS NULL OR valid_to>=? OR (length(valid_to)=10 AND valid_to=?))`,
      )
      .get(
        s.person_id,
        field,
        plan.group_id,
        plan.scope_key,
        "*",
        r.occurred_at,
        r.occurred_at,
        r.occurred_at.slice(0, 10),
      );
    if (role) return "authorized_role";
  }
  return confirmed ? "group_confirmed" : "tentative";
}
