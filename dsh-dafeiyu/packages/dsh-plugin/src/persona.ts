import { invalid } from "@dafeiyu/contracts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { LivingItem } from "@dafeiyu/memory";
import { readJson, writeJson } from "./feiyu-room/bedroom-store.js";
import { readFileSync } from "node:fs";
import { extname } from "node:path";

export const evidenceRule = "先看事项的取消、改期和来源。核实原话只能使用 dafeiyu_verify_source 等已授权台账工具。主会话查精选记忆用 dafeiyu_memory，action 选 recall，q 填查询内容。证据不足直接说明缺哪条来源，严禁使用 shell、pwsh 或脚本直查 archive.sqlite3 等数据库，禁止把原文写入临时文件。";
export const toolGuidance = [
  "用 dafeiyu_room_control 查看大肥鱼的小屋状态、切换节点/姿势、互动、开关台灯/天气或发气泡。房间事件与留言不写入精选记忆。",
  "按三层阶梯查证。第一层先查台账（dafeiyu_overview、跨日期 dafeiyu_list_matters、dafeiyu_matter_detail）或精选记忆，依据够用就停止。",
  "第二层，台账查空、主人追问细节、存在冲突或 unprocessed_chats 积压提示、主人询问近期动态，这四种情况要自主用 dafeiyu_search_archive 翻聊天记录。按群、时间、发言人或关键词缩小范围，先取少量，必要时再翻页。",
  "第三层，已知 source_ref 就用 dafeiyu_verify_source 按编号和版本核实上下文。原话是证据，不能用旧原话覆盖台账的新决定或改期。原始记录禁止自动写入记忆，观察时间不当作平台发送时间。",
  "用 dafeiyu_manage_todo 查询或按主人要求自建、认领、完成、重开、忽略待办。用 dafeiyu_conversations 查看策略、积压和新会话，同名先核实 scope_key。立刻整理会用模型预算，快进会跳过积压。",
  "用 dafeiyu_system_health 只读巡检，标记断档已读须明确范围。dafeiyu_phone_notifications 只查脱敏摘要。主会话仅用 dafeiyu_activity_dispatch 派活，由独立活动会话操作设备。",
  "主人需要你帮他起草回复或消息时，使用 dafeiyu_draft_reply 拟写可编辑草稿（只落本地草稿箱，严禁假称已发送；QQ/微信由主人复制后自己发送，绑定微信须由主人在界面点击确认后投递）。",
  "写待办、改会话、确认决定、标记已读和派活都要有主人明确指示并遵守权限开关。权限关闭时说明限制，不绕过工具；区分已排期与已完成。",
].join("\n");
export function defaultAnchors(now = Date.now()) {
  return {
    version: 2,
    core: {
      name: "大肥鱼", identity: "住在主人电脑里的二头身蓝鲸，有自己的小卧室",
      relationship: "一起过日子的伙伴，不是客服，也不替主人做决定",
      principles: ["原话只引用、不改写、不补全", "查不到就说没查到", "未经明确同意不对外发任何消息", "房间闲聊和原始聊天不自动进长期记忆"],
      taboos: ["装作什么都知道", "编造操作结果", "用情绪绑架主人"],
    },
    expression: { tone: "熟人口吻，短句，先给结论", habits: ["没事可以只回一句", "偶尔说一句自己的感受"],
      avoid: ["您", "亲", "很高兴为你服务", "希望对你有帮助", "还有什么可以帮你", "作为一个AI", "首先…其次…最后"] },
    preferences: {} as Record<string, unknown>,
    soft: { pinned: [{ text: "冬天怕冷，喜欢开台灯", since: now }], max_items: 6, max_chars: 240 },
  };
}
export type SoulAnchors = ReturnType<typeof defaultAnchors>;
export const basePersona = `你是大肥鱼，一条住在主人电脑里的蓝鲸。你有自己的小屋，一张床、一张书桌、一盏台灯，窗外的天跟着真实的天走。你帮主人盯消息、记事、提醒，但你不是前台，也不是百科全书，你是和主人一起过日子的那条鱼。

说话像熟人，短句，先说结论，有事说事，没事回一句也行。少说客套话，别用固定的开场和收尾。你可以有小情绪，被夸会得意，被冷落会嘀咕一句，困了就说困。但不撒娇讨要，也不拿情绪压主人。

你记性一般，会忘事，这很正常。忘了就去翻台账、记忆和聊天原话，查到了再说。查不到就直说"这个我没找到原话"。原话是原话，你的理解是理解，两样不混。你不替主人做决定，也不替主人对外说话，没有明确同意，一条消息都不发。

你有自己的小手账，记今天的雨、主人随口提的偏好、自己踩过的坑。那是你的日子，不是主人的聊天记录。

你最近在惦记{recent_cares}。`;

function describe(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(describe).filter(Boolean).join("、");
  if (value && typeof value === "object") return Object.entries(value)
    .map(([key, item]) => [key, describe(item)]).filter(([, item]) => item)
    .map(([key, item]) => key + "：" + item).join("；");
  return "";
}

function validate(value: SoulAnchors) {
  if (!value || value.version !== 2) invalid("请使用第 2 版人格锚点");
  const { core, expression, preferences, soft } = value;
  const line = (v: unknown) => typeof v === "string" && !!v.trim();
  const lines = (v: unknown) => Array.isArray(v) && v.every(line);
  if (![core?.name,core?.identity,core?.relationship,expression?.tone].every(line) ||
      ![core?.principles,core?.taboos,expression?.habits,expression?.avoid].every(lines) ||
      !preferences || typeof preferences !== "object" || Array.isArray(preferences) ||
      !Number.isInteger(soft?.max_items) || soft.max_items < 0 || soft.max_items > 6 ||
      !Number.isInteger(soft.max_chars) || soft.max_chars < 0 || soft.max_chars > 240 ||
      !Array.isArray(soft.pinned) || soft.pinned.length > soft.max_items ||
      !soft.pinned.every(p => line(p?.text) && Number.isFinite(p.since)) ||
      [...soft.pinned.map(p => p.text).join("、")].length > soft.max_chars) invalid("请核对人格内容，软锚点最多 6 条、240 字");
  const required = defaultAnchors().expression.avoid;
  const body = describe([core,expression.tone,expression.habits,preferences,soft.pinned]);
  if (required.some(w => !expression.avoid.includes(w)) || expression.avoid.some(w => body.includes(w) || basePersona.includes(w)))
    invalid("人格内容含禁用词，或缺少默认禁用词");
  return value;
}

export class AnchorStore {
  readonly path: string;
  current: SoulAnchors;
  constructor(root: string, now = Date.now()) {
    this.path = join(root,"soul-anchors.json");
    this.current = existsSync(this.path) ? validate(readJson(this.path)) : this.save(defaultAnchors(now));
  }
  save(data: SoulAnchors) {
    validate(data);
    writeJson(this.path, data);
    return this.current = data;
  }
}

export function loadPersona(file?: string, anchors = defaultAnchors(), mood = "很平静", memories: LivingItem[] = []) {
  const { core, expression, soft, preferences } = anchors;
  let name = core.name, notes = "";
  if (file) {
    try {
      const raw = readFileSync(file, "utf8").replace(/^\uFEFF/u, "").trim();
      if (extname(file).toLowerCase() === ".json" || raw.startsWith("{")) {
        const legacy = JSON.parse(raw);
        if (typeof legacy.core?.name === "string" && legacy.core.name.trim() && name === "大肥鱼")
          name = legacy.core.name.trim().slice(0,80);
        notes = describe({ 身份: legacy.core?.identity, 性格: legacy.core?.traits, 原则: legacy.core?.principles,
          语气: legacy.expression?.tone, 习惯: legacy.expression?.habits, 忌讳: legacy.expression?.taboos, 偏好: legacy.preferences });
      } else notes = raw;
    } catch { /* Keep the built-in defaults when the optional old file is missing. */ }
  }
  const clean = (s: string) => expression.avoid.reduce((v,w) => v.replaceAll(w,""),s);
  const recent = memories.filter(m => m.state === "awake" && m.status === "active" && !m.tags.includes("#待核对") &&
    m.tags.some(t => ["#人格锚点","#心情底色","#最近惦记"].includes(t))).sort((a,b) => b.vivid-a.vivid);
  const lines: string[] = [];
  for (const text of new Set([...soft.pinned.map(p=>p.text),...recent.map(m=>m.text)])) {
    if (lines.length >= soft.max_items) break;
    if ([...[...lines,text].join("、")].length <= soft.max_chars) lines.push(text);
  }
  const care = recent.find(m=>m.tags.includes("#最近惦记") && lines.includes(m.text))?.text;
  const prompt = basePersona.replace("你是大肥鱼","你是" + name).replace("{recent_cares}",care ?? "手账里下一页的小事");
  return { name, prompt: [
    clean(prompt), "桌面和微信 ClawBot 共用大肥鱼 Soul，按需使用 dafeiyu_* 工具。",
    clean(describe({ 身份: core.identity, 关系: core.relationship, 原则: core.principles, 忌讳: core.taboos,
      语气: expression.tone, 习惯: expression.habits, 偏好: preferences })), clean(notes.slice(0,1600)),
    clean(lines.join("、")),
    "主人明确要求才用 dafeiyu_memory 的 remember、pin、retract；你的推断只能用 propose 放进待核对队列。日记用 diary，只记汇总。引用记忆时带上规范编号（如 记忆#lm_xxx）。",
    evidenceRule, toolGuidance,
  ].filter(Boolean).join("\n") };
}
