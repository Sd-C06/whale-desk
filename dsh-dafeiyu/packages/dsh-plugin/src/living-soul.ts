import { existsSync } from "node:fs";
import { join } from "node:path";
import { invalid, type Clock, type LedgerQueryService, type StateDb } from "@dafeiyu/contracts";
import { LivingMemory, type LivingItem, type LivingKind } from "@dafeiyu/memory";
import { AnchorStore, loadPersona } from "./persona.js";
import { readJson, writeJson } from "./feiyu-room/bedroom-store.js";
import { ROOM_TIMINGS, type RoomActivityTracker } from "./feiyu-room/room-activity.js";
import { beijingMinute } from "./reminders.js";
import type { SoulRuntimeSettings } from "./settings.js";
import type { SoulPresenceSummary } from "./soul-chat-types.js";

export type Sense = "see" | "hear" | "voice";
export interface SenseStatus {
  sense: Sense; provider: string | null; state: "absent" | "available" | "active" | "muted" | "error";
  consent: "off" | "session" | "always"; local_only: boolean; last_at?: number;
}
export interface Percept { sense: Sense; at: number; summary: string; confidence: number; ttl_ms: number }
const providers = {
  see: [["see_world", "dsh-see-world"], ["camera_", "dsh-camera-bridge"]],
  hear: [["asr_", "dsh-camera-bridge"], ["listen_", "dsh-camera-bridge"], ["mic_", "dsh-camera-bridge"]],
  voice: [["tts_", "dsh-tts-bridge"], ["speak", "dsh-tts-bridge"]],
};
const senses = Object.keys(providers) as Sense[];
type Registry = {
  view?(): { visible: Map<string, unknown> };
  visible?(): Map<string, unknown>;
  getAll?(): Iterable<{ name?: string }>;
  list?(): unknown;
  keys?(): Iterable<string>;
  get?(name: string): unknown;
  tools?: Map<string, unknown>;
};
export class SenseBridge {
  private ring: Percept[] = [];
  private grants = new Map<Sense, SenseStatus["consent"]>();
  private file?: string;
  constructor(private readonly registry: Registry = {}, root?: string) {
    if (root) {
      this.file = join(root, "sense-consent.json");
      if (existsSync(this.file)) for (const sense of readJson(this.file)) if (senses.includes(sense)) this.grants.set(sense, "always");
    }
    this.status();
  }
  set(sense: Sense, consent: SenseStatus["consent"]) {
    if (!senses.includes(sense) || !["off", "session", "always"].includes(consent)) invalid("请核对感知权限");
    if (consent !== "off" && !this.status().find(s => s.sense === sense)?.provider) invalid("未检测到对应的工具");
    this.grants.set(sense, consent);
    if (consent === "off") this.ring = this.ring.filter(p => p.sense !== sense);
    if (this.file) writeJson(this.file, senses.filter(s => this.grants.get(s) === "always"));
  }
  endSession() {
    for (const sense of senses) if (this.grants.get(sense) === "session") this.grants.delete(sense);
    this.ring = [];
  }
  recent(now = Date.now()) {
    this.ring = this.ring.filter(p => now < p.at + p.ttl_ms);
    return this.ring.map(p => ({ ...p }));
  }
  accept(p: Percept, now = Date.now()) {
    const source = this.status(now).find(s => s.sense === p.sense);
    if (!source || source.consent === "off" || !source.provider || typeof p.summary !== "string" ||
        !p.summary.trim() || [...p.summary].length > 60 || !(p.confidence >= 0 && p.confidence <= 1) ||
        !(p.at <= now && p.at + Math.min(p.ttl_ms, 1_800_000) > now)) return false;
    this.ring.push({ sense: p.sense, at: p.at, summary: p.summary, confidence: p.confidence, ttl_ms: Math.min(p.ttl_ms, 1_800_000) });
    if (this.ring.length > 32) this.ring.shift();
    return true;
  }
  private names() {
    const names = new Set<string>();
    const values = this.registry.view?.()?.visible?.keys()
      ?? this.registry.visible?.()?.keys()
      ?? this.registry.getAll?.()
      ?? this.registry.keys?.()
      ?? this.registry.tools?.keys?.()
      ?? this.registry.list?.();
    if (values && typeof values === "object" && Symbol.iterator in values) {
      for (const item of values as Iterable<string | { name?: string }>) {
        const name = typeof item === "string" ? item : Array.isArray(item) ? item[0] : item?.name;
        if (typeof name === "string") names.add(name);
      }
    }
    if (!values) for (const name of ["see_world", "speak", "fish_memory", "living_memory"])
      if (this.registry.get?.(name)) names.add(name);
    return [...names];
  }
  extensions() {
    let tools: string[] = [];
    try { tools = this.names(); } catch { /* An optional registry can be unavailable during a reload. */ }
    return ["dsh-fish-memory", "dsh-living-memory"].map(name => {
      const key = name.slice(4).replaceAll("-", "_");
      return { name, detected: tools.some(n => n === key || n.startsWith(key + "_")) };
    });
  }
  status(now = Date.now()): SenseStatus[] {
    let names: string[] = [], error = false;
    try { names = this.names(); } catch { error = true; }
    const recent = this.recent(now);
    return senses.map(sense => {
      const provider = providers[sense].find(([key]) => names.some(n => key.endsWith("_") ? n.startsWith(key) : n === key))?.[1] ?? null;
      const consent = provider ? this.grants.get(sense) ?? "off" : "off";
      const last_at = recent.findLast(p => p.sense === sense)?.at;
      return { sense, provider, consent, local_only: true, last_at,
        state: error ? "error" : !provider ? "absent" : consent === "off" ? "muted" : last_at !== undefined ? "active" : "available" };
    });
  }
}

export interface LifeState {
  energy: number; mood: number; mood_label: string;
  phase: "dawn" | "morning" | "afternoon" | "evening" | "late_night"; updated_at: number;
}
export const beijing = (now: number) => new Date(now + 8 * 3600_000).toISOString();
const clamp = (x: number) => Math.round(Math.max(0, Math.min(100, x)));
const clipChars = (text: string, max: number) => {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, Math.max(0, max - 1)).join("") + "…";
};

export class LifeHeartbeat {
  private bonus = 0;
  private strain = 0;
  private last = 0;
  snapshotState() { return { bonus: this.bonus, strain: this.strain, last: this.last }; }
  restoreState(saved: { bonus: number; strain: number; last: number }) {
    if (Number.isFinite(saved.bonus)) this.bonus = Math.max(0, Math.min(25, saved.bonus));
    if (Number.isFinite(saved.strain)) this.strain = Math.max(-30, Math.min(50, saved.strain));
    if (Number.isFinite(saved.last) && saved.last > 0) this.last = saved.last;
  }
  tick(now: number, options: { interacted?: boolean; rain?: boolean; backlog?: number; role?: string } = {}): LifeState {
    // Re-anchor cleanly when wall clock rolls back instead of freezing future decay.
    const dt = this.last && now >= this.last ? (now - this.last) / 3600_000 : 0;
    const decay = Math.pow(.5, dt / 3);
    this.last = now;
    this.bonus = Math.min(25, this.bonus * decay + (options.interacted ? 4 : 0));
    this.strain = this.strain * decay + (1 - decay) * (options.role === "sleep" ? -16 : ["work", "study"].includes(options.role ?? "") ? 26 : 0);
    const time = new Date(beijing(now)), hour = time.getUTCHours() + time.getUTCMinutes() / 60;
    const phase = hour < 5 || hour >= 23.5 ? "late_night" : hour < 7 ? "dawn" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
    const sun = Math.sin((hour - 8) * Math.PI / 12);
    const mood = clamp(68 + sun * 10 + this.bonus - Math.min(20, (options.backlog ?? 0) * 2) - (options.rain ? 4 : 0));
    const energy = clamp(55 + sun * 32 - this.strain + this.bonus * .3);
    return { energy, mood, mood_label: energy < 30 ? "困困的" : mood >= 78 ? "心里冒泡" : mood < 55 ? "有点挂心" : "心里暖暖的", phase, updated_at: now };
  }
}
type DayInput = { matters: number; titles: string[]; done: number; weather: string; pose: string; interactions: number; mood: string };
const poses: Record<string, string> = { wait: "窝在小床上发呆", phone: "趴着看手机", work: "在书桌边忙活", study: "在灯下写字",
  sleep: "裹着被子打盹", alert: "守着提醒", action: "摇着尾巴玩" };
const poseShort: Record<string, string> = { wait: "卧床发呆", phone: "趴床看手机", work: "书桌办公", study: "书桌写字",
  sleep: "盖被安睡", alert: "守着提醒", action: "摇尾互动" };
const skies: Record<string, string> = { rain: "窗上挂着一串小雨珠", clear: "窗外星星亮着", day: "阳光落在桌角", snow: "雪花轻轻落下来" };
const skyShort: Record<string, string> = { rain: "卧室窗外小雨", clear: "卧室窗外晴夜", day: "卧室窗外晴天", snow: "卧室窗外落雪" };
const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function diaryTemplate(d: DayInput) {
  const title = d.titles.length ? "，有" + d.titles.join("和") : "";
  const events = d.matters ? "今天记挂着" + d.matters + "件事" + title + "。" : "今天没添新安排。";
  const todos = d.done ? "划掉了" + d.done + "项待办，真舒坦。" : "待办那一栏，今天没画新勾。";
  return d.weather + "。我大多" + d.pose + "，" + d.mood + "。" + events + todos +
    (d.interactions ? "你来陪我玩了" + d.interactions + "次，尾巴都摇酸啦。" : "把书签夹好，明天接着读。");
}

function formatChatGap(lastOwnerAt: number | null | undefined, now: number): string | null {
  if (lastOwnerAt == null || !Number.isFinite(lastOwnerAt)) return null;
  const diff = Math.max(0, now - lastOwnerAt);
  if (diff < 60_000) return "刚刚聊过";
  if (diff < 3600_000) return "距上次交流" + Math.floor(diff / 60_000) + "分钟";
  if (diff < 48 * 3600_000) return "距上次交流" + Math.floor(diff / 3600_000) + "小时";
  return "距上次交流" + Math.floor(diff / 86_400_000) + "天";
}

export function buildBoundedLedgerJson(ledger: LedgerQueryService, day: string): string {
  const overview = ledger.getDailyOverview(day);
  return JSON.stringify({
    biz_date_bj: day,
    matters: overview.matters.slice(0, 12).map(m => ({
      matter_id: m.matter_id,
      title: clipChars(m.title, 48),
      status: m.status,
      schedule_status: m.schedule_status,
      summary: clipChars(m.summary ?? "", 80),
    })),
    todos: overview.todos.slice(0, 12).map(t => ({
      todo_id: t.todo_id,
      title: clipChars(t.title, 48),
      status: t.status,
      ownership: t.ownership,
      priority: t.priority,
      due_at: t.due_at,
    })),
    conflicts: overview.conflicts.slice(0, 8).map(c => ({
      conflict_id: c.conflict_id,
      matter_id: c.matter_id,
      field_name: c.field_name,
      description: clipChars(c.description ?? "", 80),
    })),
    totals: {
      matters: overview.matters.length,
      todos: overview.todos.length,
      conflicts: overview.conflicts.length,
    },
  });
}

export interface HarvestCandidate {
  kind: Exclude<LivingKind, "anchor" | "diary">;
  text: string;
  tags?: string[];
  salience?: number;
}
export interface HarvestTurnInput {
  sessionId: string;
  channel: string;
  requestId?: string;
  userText: string;
  assistantText: string;
  now?: number;
  signal?: AbortSignal;
}
export interface HarvestTurnResult {
  skipped: boolean;
  reason?: string;
  mode?: "model" | "heuristic" | "none";
  created: LivingItem[];
}

const TRIVIAL_ACK_RE = /^(?:好的|好呀|好哒|好滴|好|嗯+|哦+|行|可以|收到|谢谢|多谢|明白|了解|知道了|没问题|辛苦了|晚安|早安|哈哈+|笑死|ok|okay|yes|no|thx|thanks)[。！!~～.…\s]*$/iu;
const HARVEST_DISALLOWED_RE = /[\r\n\0]|房间闲聊|卧室闲聊|聊天记录|转发记录|原话|原文|引用|archive\.sqlite3|帮我查|帮我看|帮我找|查一下|看一下|打开|关闭|重启|暂停/iu;
const HARVEST_ALLOWED_KINDS = new Set<HarvestCandidate["kind"]>(["preference", "lesson", "promise", "episode", "fact"]);

const QUESTION_CLAUSE_RE = /[?？]|(?:^|[^不])(?:什么|哪个|哪里|哪儿|为什么|怎么|是不是|有没有|能不能|好不好)|(?:吗|么|呢)$/u;

export function heuristicHarvestCandidates(ownerText: string): HarvestCandidate[] {
  const raw = ownerText.trim();
  if ([...raw].length < 8 || TRIVIAL_ACK_RE.test(raw)) return [];
  const results: HarvestCandidate[] = [];
  const seen = new Set<string>();
  const sentences = raw.match(/[^。！？!?;；\n]+[。！？!?;；\n]?/gu) ?? [raw];
  for (const sentence of sentences) {
    const trimmedSentence = sentence.trim();
    if (!trimmedSentence || /[?？]\s*$/u.test(trimmedSentence)) continue;
    if (HARVEST_DISALLOWED_RE.test(trimmedSentence)) continue;
    for (const part of trimmedSentence.replace(/[。！？!?;；\n]+$/gu, "").split(/[，,]+/u)) {
      const s = part.trim().replace(/^[,，、\s]+|[,，、\s]+$/gu, "");
      const len = [...s].length;
      if (len < 6 || len > 88) continue;
      if (QUESTION_CLAUSE_RE.test(s)) continue;
      let kind: HarvestCandidate["kind"] | null = null;
      let text = "";
      let tags: string[] = [];
      if (/^(?:我(?:平时|一般|通常|向来|一直|比较|挺|很|最)?(?:喜欢|爱吃|爱喝|偏好|习惯|怕|讨厌|不喜欢|不爱|不吃|不喝|过敏)|以后(?:请|别|不要|记得|尽量|说话|回答|提醒|叫我|称呼))/u.test(s)) {
        kind = "preference";
        text = s.startsWith("我") ? "主人" + s.slice(1) : "主人交代" + s;
        tags = ["#主人偏好"];
      } else if (/^(?:下次(?:别|不要|记得|注意)|以后遇到)/u.test(s)) {
        kind = "lesson";
        text = "主人提醒" + s;
        tags = ["#踩坑教训"];
      } else if (/^(?:记得|别忘了)(?!帮我查|帮我看|打开|关闭).{4,}/u.test(s)) {
        kind = "promise";
        text = "主人约定：" + s.replace(/^(?:记得|别忘了)[：:，,\s]*/u, "");
        tags = ["#重要约定"];
      }
      if (!kind || !text) continue;
      const clipped = clipChars(text, 80);
      if (seen.has(clipped)) continue;
      seen.add(clipped);
      results.push({ kind, text: clipped, tags, salience: 0.55 });
      if (results.length >= 2) return results;
    }
  }
  return results;
}

function parseHarvestModelJson(rawText: string, avoidWords: readonly string[]): HarvestCandidate[] {
  const trimmed = rawText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed.slice(start, end + 1)); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const out: HarvestCandidate[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const kind = String(obj.kind ?? "").trim() as HarvestCandidate["kind"];
    if (!HARVEST_ALLOWED_KINDS.has(kind)) continue;
    const raw = typeof obj.text === "string" ? obj.text.trim() : "";
    const cleaned = avoidWords.reduce((v, w) => v.replaceAll(w, ""), raw).trim();
    if ([...cleaned].length < 4 || [...cleaned].length > 120) continue;
    if (HARVEST_DISALLOWED_RE.test(cleaned)) continue;
    const tags = Array.isArray(obj.tags)
      ? obj.tags.filter((t): t is string => typeof t === "string" && /^[#@~][^\s|]{1,40}$/u.test(t.trim())).map(t => t.trim()).slice(0, 4)
      : undefined;
    out.push({ kind, text: cleaned, ...(tags?.length ? { tags } : {}), salience: 0.55 });
    if (out.length >= 2) break;
  }
  return out;
}

type Writer = (data: DayInput) => Promise<{ text: string; usage?: { total_tokens: number } | null } | null>;
type Harvester = (data: { user_text: string; assistant_text: string; day: string }) => Promise<{ text: string; usage?: { total_tokens: number } | null } | null>;
interface Options {
  db: StateDb; root: string; clock: Clock; settings: () => SoulRuntimeSettings; tools: Registry;
  backlog: () => number; legacy?: string; writer?: Writer; harvester?: Harvester; activity?: RoomActivityTracker;
}
export class LivingSoul {
  readonly memory: LivingMemory;
  readonly anchors: AnchorStore;
  readonly senses: SenseBridge;
  readonly heart = new LifeHeartbeat();
  life: LifeState;
  private role = "wait";
  private weather = "auto";
  private since: number;
  private backlog = 0;
  private nextTick = 0;
  private writing?: Promise<LivingItem>;
  private settled = "";
  private lastRole = "wait";
  private signal?: { at: number; kind: "memory_write" | "journal_settle" };
  constructor(private readonly opts: Options) {
    this.since = this.now();
    this.memory = new LivingMemory(opts.db, () => this.now());
    this.anchors = new AnchorStore(opts.root, this.now());
    this.senses = new SenseBridge(opts.tools, opts.root);
    opts.db.applyModuleMigrations("living_soul", [{ version: 1, sql: `
      CREATE TABLE life_budget(day TEXT PRIMARY KEY,tokens INTEGER NOT NULL DEFAULT 0,diary_id TEXT,mood TEXT,
        interactions INTEGER NOT NULL DEFAULT 0,updated_at INTEGER);
      CREATE TABLE life_poses(day TEXT,role TEXT,ms INTEGER NOT NULL,PRIMARY KEY(day,role));
      CREATE TABLE life_completed(todo_id TEXT PRIMARY KEY,day TEXT);
    ` }, { version: 2, sql: "ALTER TABLE life_budget ADD COLUMN wallpaper_preview TEXT" },
    { version: 3, sql: `
      CREATE TABLE IF NOT EXISTS life_heartbeat_state(
        id INTEGER PRIMARY KEY CHECK(id=1),
        bonus REAL NOT NULL DEFAULT 0,
        strain REAL NOT NULL DEFAULT 0,
        last_at INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0
      );
    ` },
    { version: 4, sql: `
      CREATE TABLE IF NOT EXISTS life_harvest_turns(
        turn_key TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        created_count INTEGER NOT NULL DEFAULT 0,
        mode TEXT NOT NULL DEFAULT 'none'
      );
    ` }]);
    opts.db.runInTransaction(tx => {
      if (tx.prepare("SELECT 1 FROM sqlite_schema WHERE name='brain_shared_todos'").get()) tx.exec(`
        CREATE TRIGGER IF NOT EXISTS life_todo_done AFTER UPDATE OF status ON brain_shared_todos
        WHEN old.status <> new.status BEGIN
          DELETE FROM life_completed WHERE todo_id=new.todo_id;
          INSERT INTO life_completed SELECT new.todo_id,date('now','+8 hours') WHERE new.status='done';
        END`);
      const day = beijing(this.now()).slice(0, 10);
      if (tx.prepare("SELECT diary_id FROM life_budget WHERE day=? AND diary_id IS NOT NULL AND updated_at>=?").get(day, Date.parse(day + "T23:30:00+08:00"))) this.settled = day;
      const saved = tx.prepare("SELECT bonus,strain,last_at FROM life_heartbeat_state WHERE id=1").get();
      if (saved) this.heart.restoreState({ bonus: Number(saved.bonus), strain: Number(saved.strain), last: Number(saved.last_at) });
    });
    this.life = this.heart.tick(this.now(), { role: this.role, rain: this.sky(this.now()) === "rain" });
  }
  now() { return this.opts.clock.now().getTime(); }
  settings() { return this.opts.settings(); }
  get activity() { return this.opts.activity; }
  notify(kind: "memory_write" | "journal_settle") {
    this.signal = { kind, at: this.now() };
    this.opts.activity?.pulse("study", ROOM_TIMINGS.STUDY_PULSE_MS, {
      trigger: kind,
      label: kind === "journal_settle" ? "写手账" : "记下长期记忆",
    });
  }
  recentSignal(now: number) { return this.signal && now - this.signal.at < 20_000 ? this.signal.kind : null; }
  persona() {
    const memories = this.settings().memory_backend === "hindsight" ? [] :
      ["#人格锚点", "#心情底色", "#最近惦记"].flatMap(tag => this.memory.list({ tag, limit: 100 }));
    return loadPersona(this.opts.legacy, this.anchors.current, this.life.mood_label, memories);
  }
  context(q: string, now = this.now(), turnKey?: string) {
    if (!q.trim() || this.settings().memory_backend === "hindsight") return { text: "", ids: [] as string[] };
    const direct = this.memory.ownerContextRecall(q, { now, limit: 6 });
    const picked: LivingItem[] = [];
    const seen = new Set<string>();
    const addItem = (item: LivingItem) => {
      if (picked.length >= 5 || seen.has(item.id)) return false;
      seen.add(item.id);
      picked.push(item);
      return true;
    };

    // Tier 1: up to 3 directly relevant memories.
    for (const item of direct) {
      if (picked.length >= 3) break;
      addItem(item);
    }

    // Tier 2: up to 1 upcoming promise within 24h ONLY on explicit owner schedule/commitment intent (not "计划经济"/"系统提醒音").
    if (!/计划经济|提醒音|提示音|铃声/u.test(q) &&
        /(?:今天|今日|明天|明日|今晚|明早|明晚|接下来|待会|稍后|本周|这周|近期|最近|我的|咱们).{0,8}(?:安排|行程|日程|待办|要办|要做|要去|约定|答应|截止|DDL|ddl|出行计划|工作计划|学习计划)|(?:有什么|还有什么|查一下|看看|帮我记|别忘|提醒我|履约|约好).{0,8}(?:安排|日程|行程|约定|答应|待办|要带|要做|截止|事项)|要带什么|别忘带|几点(?:去|见|开|发|交|出发|集合)/u.test(q)) {
      for (const p of this.memory.listUpcomingPromises(now, 86_400_000, 3)) {
        if (addItem(p)) break;
      }
    }

    // Tier 3: up to 1 relevant preference/lesson from matched hits, ranked by pin, usage and vividness.
    const prefOrLesson = direct
      .filter(m => !seen.has(m.id) && (m.kind === "preference" || m.kind === "lesson"))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.recall_count - a.recall_count || b.vivid - a.vivid);
    if (prefOrLesson.length) addItem(prefOrLesson[0]);

    // Spare slots go to remaining direct relevant hits only; never pad with unrelated memories.
    for (const item of direct) {
      if (picked.length >= 5) break;
      addItem(item);
    }

    let text = "";
    const ids: string[] = [];
    for (const m of picked) {
      const marker = m.state === "hazy"
        ? "有点模糊，需要时核对来源"
        : (m.tags[0] ?? "#事实") + "|鲜活" + m.vivid.toFixed(2);
      const line = "[记忆#" + m.id + "|" + marker + "|来源" + m.source_refs.length + "] " + m.text;
      if (text.length + line.length + (text ? 1 : 0) > 400) continue;
      text += (text ? "\n" : "") + line;
      ids.push(m.id);
    }
    if (ids.length) this.memory.logInjected(ids, now, "owner", turnKey);
    return { text, ids };
  }

  presence(opts: { lastOwnerAt?: number | null; openMineTodos?: number; unreadUrgent?: number; now?: number } = {}): SoulPresenceSummary {
    const now = opts.now ?? this.now();
    const bj = new Date(now + 8 * 3600_000);
    const stamp = "北京时间" + (bj.getUTCMonth() + 1) + "月" + bj.getUTCDate() + "日" + weekdays[bj.getUTCDay()] +
      String(bj.getUTCHours()).padStart(2, "0") + ":" + String(bj.getUTCMinutes()).padStart(2, "0");
    const pose_label = poseShort[this.role] ?? poseShort.wait;
    const sky_label = skyShort[this.sky(now)] ?? skyShort.rain;
    const mood_label = this.life.mood_label;
    const last_chat_gap = formatChatGap(opts.lastOwnerAt, now);
    const open_mine_todos = Math.max(0, Math.trunc(opts.openMineTodos ?? 0));
    const unread_urgent = Math.max(0, Math.trunc(opts.unreadUrgent ?? 0));
    const countParts = [
      open_mine_todos > 0 ? "本人待办" + open_mine_todos : "",
      unread_urgent > 0 ? "要紧未读" + unread_urgent : "",
    ].filter(Boolean).join("，");
    const sceneFull = pose_label + "，" + sky_label + "，" + mood_label;
    const sceneCompact = pose_label + "，" + mood_label;
    const build = (scene: string, gap: string | null, counts: string) => [stamp, scene, gap, counts].filter(Boolean).join("｜");
    let line = build(sceneFull, last_chat_gap, countParts);
    if ([...line].length > 80) line = build(sceneCompact, last_chat_gap, countParts);
    if ([...line].length > 80) line = build(sceneCompact, null, countParts);
    if ([...line].length > 80) line = clipChars(line, 80);
    return {
      line,
      pose_label,
      sky_label,
      mood_label,
      energy: this.life.energy,
      mood: this.life.mood,
      last_chat_gap,
      open_mine_todos,
      unread_urgent,
    };
  }

  buildContinuityCapsule(ledger: LedgerQueryService, opts: { day: string; includeLedger: boolean; now?: number }) {
    const now = opts.now ?? this.now();
    const sections: string[] = [];
    const useLiving = this.settings().memory_backend !== "hindsight";
    if (useLiving) {
      const pageRow = this.pages()[0] as { id?: string; day?: string; text?: string } | undefined;
      const diaryItem = pageRow?.id ? this.memory.get(String(pageRow.id), now) : this.memory.list({ kind: "diary", status: "active", limit: 1, now })[0];
      if (diaryItem && diaryItem.status === "active" && diaryItem.state !== "dormant") {
        const idMatch = /^diary_(\d{4}-\d{2}-\d{2})$/.exec(diaryItem.id);
        const diaryDay = pageRow?.day ?? (idMatch ? idMatch[1] : beijing(diaryItem.created_at).slice(0, 10));
        sections.push("最近手账（" + diaryDay + "）：" + clipChars(diaryItem.text, 104));
      }
      const existingAnchors = new Set(this.anchors.current.soft.pinned.map(p => p.text.trim()));
      const pinnedMemories = this.memory.listPinnedActive(now, 20)
        .filter(m => !existingAnchors.has(m.text.trim()));
      if (pinnedMemories.length) {
        let pinnedStr = "";
        for (const item of pinnedMemories) {
          const snippet = clipChars(item.text, 54);
          const piece = (pinnedStr ? "；" : "") + snippet;
          if ([...(pinnedStr + piece)].length > 110) continue;
          pinnedStr += piece;
        }
        if (pinnedStr) sections.push("钉住记忆：" + pinnedStr);
      }
      const promises = this.memory.listActivePromises(now, 2);
      if (promises.length) {
        const safeUntil = (ms: number | null) => {
          if (ms === null || !Number.isFinite(ms) || Math.abs(ms) > 8.64e15 || Math.abs(ms + 8 * 3_600_000) > 8.64e15) return "";
          return "（至" + beijingMinute(new Date(ms).toISOString()) + "）";
        };
        const items = promises.map(p => p.text + safeUntil(p.valid_until));
        sections.push("有效约定：" + clipChars(items.join("；"), 132));
      }
    }
    let ledgerSummaryJson: string | null = null;
    if (opts.includeLedger) {
      const overview = ledger.getDailyOverview(opts.day);
      const mineOpen = ledger.listTodos({ ownership: "mine", status: "open" });
      const activeMatters = overview.matters.filter(m => m.status === "active");
      const topTitles = activeMatters.slice(0, 3).map(m => clipChars(m.title, 16)).join("、");
      const nearestDue = mineOpen.filter(t => t.due_at).sort((a, b) => Date.parse(a.due_at!) - Date.parse(b.due_at!))[0];
      const parts = [
        "今日事项" + activeMatters.length + "项" + (topTitles ? "（" + topTitles + "）" : ""),
        "本人待办" + mineOpen.length + "件" + (nearestDue?.due_at ? "（最近" + beijingMinute(nearestDue.due_at) + "）" : ""),
        overview.conflicts.length ? "未决冲突" + overview.conflicts.length + "条" : "",
      ].filter(Boolean);
      sections.push("今日台账：" + clipChars(parts.join("，"), 150));
      ledgerSummaryJson = buildBoundedLedgerJson(ledger, opts.day);
    }
    let continuityText = sections.length ? "【会话连续性摘要 · " + opts.day + "】\n" + sections.join("\n") : "";
    if ([...continuityText].length > 600) continuityText = clipChars(continuityText, 600);
    return { continuityText, ledgerSummaryJson };
  }

  observe(role: string, weather: string, interaction = false) {
    const now = this.now();
    if (now < this.since) this.since = now;
    if (this.nextTick > now + 300_000) this.nextTick = now;
    const changed = this.weather !== weather || this.role !== role;
    this.role = role; this.weather = weather;
    if (role !== this.lastRole || now - this.since >= 300_000 || interaction) this.account(now, interaction);
    if (interaction || now >= this.nextTick || changed) this.beat(now, interaction);
  }
  private account(now: number, interaction: boolean) {
    const day = beijing(now).slice(0, 10);
    this.opts.db.runInTransaction(tx => {
      if (interaction) tx.prepare(`INSERT INTO life_budget(day,interactions) VALUES(?,1)
        ON CONFLICT(day) DO UPDATE SET interactions=interactions+1`).run(day);
      const ms = now - Math.max(this.since, Date.parse(day + "T00:00:00+08:00"));
      if (ms > 0) tx.prepare(`INSERT INTO life_poses VALUES(?,?,?) ON CONFLICT(day,role) DO UPDATE SET ms=ms+excluded.ms`).run(day, this.lastRole, ms);
    });
    this.lastRole = this.role;
    this.since = now;
  }
  private sky(now: number) {
    const hour = beijing(now).slice(11, 16);
    return this.weather !== "auto" ? this.weather : hour >= "07:00" && hour < "17:30" ? "day" : "rain";
  }
  private persistHeartbeat(now: number) {
    const st = this.heart.snapshotState();
    this.opts.db.runInTransaction(tx => {
      tx.prepare(`INSERT INTO life_heartbeat_state(id,bonus,strain,last_at,updated_at) VALUES(1,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET bonus=excluded.bonus,strain=excluded.strain,last_at=excluded.last_at,updated_at=excluded.updated_at`)
        .run(st.bonus, st.strain, st.last, now);
    });
  }
  private beat(now: number, interacted = false) {
    if (now >= this.nextTick || this.nextTick > now + 300_000) {
      this.backlog = this.opts.backlog();
      this.nextTick = now + 300_000;
    }
    this.life = this.heart.tick(now, { interacted, role: this.role, rain: this.sky(now) === "rain", backlog: this.backlog });
    this.persistHeartbeat(now);
  }
  async tick() {
    const now = this.now(), local = beijing(now), day = local.slice(0, 10);
    if (now < this.since) this.since = now;
    if (now >= this.nextTick || this.nextTick > now + 300_000) { this.account(now, false); this.beat(now); this.senses.recent(now); }
    if (local.slice(11, 16) >= "23:30" && this.settled !== day) await this.diary();
  }
  private aggregate(now: number, day: string): DayInput {
    this.account(now, false);
    return this.opts.db.runInTransaction(tx => {
      const titles = tx.prepare("SELECT 1 FROM sqlite_schema WHERE name='brain_shared_matters'").get()
        ? tx.prepare("SELECT title FROM brain_shared_matters WHERE status='active' AND date(updated_at,'+8 hours')=? ORDER BY updated_at DESC").all(day) : [];
      const topics = titles.flatMap(row => String(row.title).match(/茶会|例会|答辩|课程|作业|考试|实验|报告|会议|讲座|报名|比赛|旅行|聚餐|读书|项目|排练/g) ?? []);
      const pose = String(tx.prepare("SELECT role FROM life_poses WHERE day=? ORDER BY ms DESC LIMIT 1").get(day)?.role ?? this.role);
      return { matters: titles.length, titles: [...new Set(topics)].slice(0, 2),
        done: Number(tx.prepare("SELECT count(*) n FROM life_completed WHERE day=?").get(day)?.n),
        interactions: Number(tx.prepare("SELECT interactions FROM life_budget WHERE day=?").get(day)?.interactions ?? 0),
        mood: this.life.mood_label, pose: poses[pose] ?? poses.wait, weather: skies[this.sky(now)] };
    });
  }
  diary() {
    return this.writing ??= this.writePage().finally(() => { this.writing = undefined; });
  }
  private async writePage() {
    const release = this.opts.activity?.begin("study", { trigger: "journal_settle", label: "写手账" });
    try {
      const now = this.now(), day = beijing(now).slice(0, 10);
      const data = this.aggregate(now, day);
      let text = diaryTemplate(data);
      const budget = this.settings().life_daily_token_budget;
      const reserve = 1024;
      const ready = this.opts.writer && budget >= reserve && this.opts.db.runInTransaction(tx => {
        tx.prepare("INSERT OR IGNORE INTO life_budget(day) VALUES(?)").run(day);
        return tx.prepare("UPDATE life_budget SET tokens=tokens+? WHERE day=? AND tokens+?<=?").run(reserve, day, reserve, budget).changes;
      });
      if (ready) {
        let cost = reserve;
        try {
          const result = await this.opts.writer!(data);
          cost = result ? result.usage?.total_tokens ?? reserve : 0;
          const model = result?.text.trim();
          if (model && [...model].length <= 120 && /[\u4e00-\u9fff]/u.test(model) && !/[\n\r@「“"『]|原话|聊天记录|房间闲聊/u.test(model)) text = model;
        } catch { /* Unknown usage keeps the reservation. The page is always available offline. */ }
        this.opts.db.runInTransaction(tx => tx.prepare("UPDATE life_budget SET tokens=tokens+? WHERE day=?").run(cost - reserve, day));
      }
      const item = this.memory.writeDiary(day, [...text].slice(0, 120).join(""), now);
      const preview = [...diaryTemplate({ ...data, titles: [] })].slice(0, 120).join("");
      this.opts.db.runInTransaction(tx => tx.prepare(`INSERT INTO life_budget(day,diary_id,mood,updated_at,wallpaper_preview) VALUES(?,?,?,?,?)
        ON CONFLICT(day) DO UPDATE SET diary_id=excluded.diary_id,mood=excluded.mood,updated_at=excluded.updated_at,
        wallpaper_preview=excluded.wallpaper_preview`).run(day, item.id, data.mood, now, preview));
      if (beijing(now).slice(11, 16) >= "23:30") this.settled = day;
      this.notify("journal_settle");
      return item;
    } finally {
      release?.();
    }
  }
  wallpaperDiary() {
    return this.opts.db.runInTransaction(tx => String(tx.prepare(`SELECT b.wallpaper_preview FROM life_budget b
      JOIN mem_living_items i ON i.id=b.diary_id WHERE i.status='active' ORDER BY b.day DESC LIMIT 1`).get()?.wallpaper_preview ?? ""));
  }
  pages() {
    return this.opts.db.runInTransaction(tx => tx.prepare(`SELECT i.id,i.text,b.day,b.mood FROM life_budget b JOIN mem_living_items i
      ON i.id=b.diary_id WHERE i.status='active' ORDER BY b.day DESC LIMIT 60`).all());
  }
  async harvestTurn(input: HarvestTurnInput): Promise<HarvestTurnResult> {
    const cfg = this.settings();
    if (cfg.memory_backend === "hindsight") return { skipped: true, reason: "hindsight_only", created: [] };
    if (cfg.auto_harvest_memory === false) return { skipped: true, reason: "disabled", created: [] };
    const userText = input.userText.trim();
    const assistantText = input.assistantText.trim();
    if ([...userText].length < 8 || TRIVIAL_ACK_RE.test(userText)) {
      return { skipped: true, reason: "trivial", created: [] };
    }
    const now = input.now ?? this.now();
    const day = beijing(now).slice(0, 10);
    const turnKey = JSON.stringify([input.sessionId, input.channel, input.requestId ?? (day + ":" + userText.slice(0, 32))]);
    const claimed = this.opts.db.runInTransaction(tx =>
      tx.prepare("INSERT OR IGNORE INTO life_harvest_turns(turn_key,at,created_count,mode) VALUES(?,?,0,'pending')").run(turnKey, now).changes > 0);
    if (!claimed) return { skipped: true, reason: "already_harvested", created: [] };

    let candidates: HarvestCandidate[] = [];
    let mode: "model" | "heuristic" | "none" = "none";
    const reserve = 512;
    const budget = cfg.life_daily_token_budget;
    const modelReady = Boolean(this.opts.harvester && budget >= reserve) && this.opts.db.runInTransaction(tx => {
      tx.prepare("INSERT OR IGNORE INTO life_budget(day) VALUES(?)").run(day);
      return tx.prepare("UPDATE life_budget SET tokens=tokens+? WHERE day=? AND tokens+?<=?").run(reserve, day, reserve, budget).changes > 0;
    });

    if (modelReady) {
      let cost = reserve;
      let modelSucceeded = false;
      try {
        const res = await this.opts.harvester!({
          user_text: clipChars(userText, 500),
          assistant_text: clipChars(assistantText, 400),
          day,
        });
        cost = res ? (res.usage?.total_tokens ?? reserve) : 0;
        if (res?.text) {
          candidates = parseHarvestModelJson(res.text, this.anchors.current.expression.avoid);
          modelSucceeded = true;
          mode = "model";
        }
      } catch {
        // Keep reservation if usage unknown, fall back to zero-token conservative heuristics.
      }
      if (input.signal?.aborted) return { skipped: true, reason: "aborted", created: [] };
      this.opts.db.runInTransaction(tx => tx.prepare("UPDATE life_budget SET tokens=MAX(0,tokens+?) WHERE day=?").run(cost - reserve, day));
      if (!modelSucceeded) {
        candidates = heuristicHarvestCandidates(userText);
        if (candidates.length) mode = "heuristic";
      }
    } else {
      candidates = heuristicHarvestCandidates(userText);
      if (candidates.length) mode = "heuristic";
    }

    const created: LivingItem[] = [];
    for (const cand of candidates.slice(0, 2)) {
      try {
        const res = this.memory.proposeIfNovel({
          kind: cand.kind,
          subject: "owner",
          text: cand.text,
          tags: cand.tags,
          salience: cand.salience ?? 0.55,
          confidence: mode === "model" ? 0.6 : 0.55,
        }, now);
        if (res.created) created.push(res.item);
      } catch {
        // Ignore individual invalid candidate without affecting the turn.
      }
    }
    this.opts.db.runInTransaction(tx =>
      tx.prepare("UPDATE life_harvest_turns SET created_count=?, mode=? WHERE turn_key=?").run(created.length, mode, turnKey));
    return { skipped: false, mode, created };
  }
  snapshot() {
    const day = beijing(this.now()).slice(0, 10);
    const tokens = this.opts.db.runInTransaction(tx => Number(tx.prepare("SELECT tokens FROM life_budget WHERE day=?").get(day)?.tokens ?? 0));
    return { anchors: this.anchors.current, extensions: this.senses.extensions(), life: this.life, day, diaries: this.pages(), tokens, senses: this.senses.status(this.now()) };
  }
}
