import { randomUUID } from "node:crypto";
import { assertSourceRef, DafeiyuError, invalid, type CuratedDocument, type CuratedHit, type SourceRef, type SqliteTx, type StateDb } from "@dafeiyu/contracts";

export const livingTags = ["#人格锚点", "#主人偏好", "#相处经历", "#重要约定", "#鱼的日记", "#踩坑教训", "#待核对"] as const;
const kinds = ["anchor", "preference", "episode", "promise", "diary", "lesson", "fact"] as const;
export type LivingKind = typeof kinds[number];
export type LivingOrigin = "owner_said" | "owner_confirmed" | "fish_inferred" | "fish_diary" | "import_hindsight";
export type LivingStatus = "active" | "pending_verify" | "superseded" | "retracted";
interface Row {
  id: string; kind: LivingKind; subject: string; text: string; origin: LivingOrigin; status: LivingStatus;
  salience: number; confidence: number; recall_count: number; created_at: number;
  last_recalled_at: number | null; valid_until: number | null; pinned: number; supersedes: string | null;
}
export interface RememberInput {
  kind: LivingKind; text: string; subject?: string; tags?: string[]; source_refs?: SourceRef[];
  origin?: LivingOrigin; status?: "active" | "pending_verify"; pinned?: boolean; salience?: number;
  confidence?: number; valid_until?: number | null; supersedes?: string;
}
export interface TurnUsageKey {
  session_id: string;
  channel: string;
  request_id: string;
}
export interface RelatedMemorySummary {
  id: string;
  kind: LivingKind;
  text: string;
  tags: string[];
  vivid: number;
  state: "awake" | "hazy" | "dormant";
  source_count: number;
  is_curated: boolean;
  is_diary: boolean;
  mergeable: boolean;
  exact_duplicate: boolean;
}
export interface PendingLivingItem extends LivingItem {
  is_legacy_tagged: boolean;
  is_curated: boolean;
  is_diary: boolean;
  duplicate_of: string | null;
  similar_items: RelatedMemorySummary[];
}
export interface MaintenancePromiseItem {
  id: string;
  text: string;
  valid_until: number;
  tags: string[];
  pinned: boolean;
  state: "awake" | "hazy" | "dormant";
}
export interface MaintenanceDuplicatePair {
  primary: RelatedMemorySummary;
  duplicate: RelatedMemorySummary;
  reason: "exact" | "similar";
  similarity: number;
}
export interface MemoryMaintenanceReport {
  expired_promises: MaintenancePromiseItem[];
  expiring_soon_promises: MaintenancePromiseItem[];
  duplicate_pairs: MaintenanceDuplicatePair[];
  summary: {
    total_active: number;
    awake: number;
    hazy: number;
    dormant: number;
    pending_verify: number;
    expired_promises: number;
    duplicate_pairs: number;
  };
}
export type ProposeNovelResult =
  | { created: true; item: LivingItem }
  | { created: false; reason: "duplicate" | "queue_full"; existing_id?: string };
interface Query {
  q?: string; tag?: string; subject?: string; kind?: LivingKind; status?: LivingStatus;
  deep?: boolean; limit?: number; now?: number; awakeOnly?: boolean;
  ownerContext?: boolean; logRecall?: boolean;
}
const day = 86_400_000;
const MIN_VALID_UNTIL = Date.UTC(1999, 11, 31, 16, 0, 0); // 2000-01-01 00:00:00 +08:00 inclusive
const MAX_VALID_UNTIL = Date.UTC(2099, 11, 31, 16, 0, 0); // 2100-01-01 00:00:00 +08:00 exclusive
const ACTIVE_EFFECTIVE_SQL = "status='active' AND id NOT IN (SELECT mem_id FROM mem_living_tags WHERE tag='#待核对')";

export function freshness(row: Pick<Row, "kind" | "status" | "salience" | "recall_count" | "last_recalled_at" | "created_at" | "valid_until"> & { pinned: boolean | number }, now: number) {
  const days = row.status === "pending_verify" ? 5 : row.pinned ? Infinity : {
    anchor: Infinity, preference: 60, lesson: 90, episode: 21, diary: 10, fact: 45,
    promise: row.valid_until === null || now <= row.valid_until ? Infinity : 7,
  }[row.kind];
  const half_life_ms = days * day * (1 + .6 * Math.log1p(row.recall_count)) * (1 + row.salience);
  const age = Math.max(0, now - Math.max(row.created_at, row.last_recalled_at ?? 0));
  const vivid = Number.isFinite(half_life_ms) ? (.5 + .5 * row.salience) * Math.pow(.5, age / half_life_ms) : 1;
  const state = vivid >= .35 ? "awake" : vivid >= .08 ? "hazy" : "dormant";
  return { vivid, state, half_life_ms } as const;
}

const schemaV1 = `
  CREATE TABLE mem_living_items (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL, text TEXT NOT NULL CHECK(length(text)<=160),
    origin TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', salience REAL NOT NULL DEFAULT 0.5,
    confidence REAL NOT NULL DEFAULT 0.6, recall_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
    last_recalled_at INTEGER, valid_until INTEGER, pinned INTEGER NOT NULL DEFAULT 0, supersedes TEXT
  );
  CREATE TABLE mem_living_documents (document_id TEXT PRIMARY KEY, mem_id TEXT NOT NULL, content_version INTEGER NOT NULL, category TEXT NOT NULL);
  CREATE TABLE mem_living_tags (mem_id TEXT, tag TEXT, PRIMARY KEY(mem_id,tag));
  CREATE INDEX mem_living_tag ON mem_living_tags(tag);
  CREATE TABLE mem_living_sources (mem_id TEXT, source_ref_json TEXT NOT NULL, source_version INTEGER, observed_at INTEGER);
  CREATE INDEX mem_living_source ON mem_living_sources(mem_id);
  CREATE TABLE mem_living_recall_log (id INTEGER PRIMARY KEY AUTOINCREMENT, mem_id TEXT NOT NULL,
    at INTEGER NOT NULL, ctx TEXT, used INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX mem_living_log ON mem_living_recall_log(mem_id,id);
`;

const schemaV2 = `
  CREATE TABLE IF NOT EXISTS mem_living_turn_usage (
    session_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    request_id TEXT NOT NULL,
    mem_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY(session_id, channel, request_id, mem_id)
  );
  CREATE TABLE IF NOT EXISTS mem_living_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mem_id TEXT NOT NULL,
    action TEXT NOT NULL,
    target_mem_id TEXT,
    result_mem_id TEXT,
    at INTEGER NOT NULL
  );
  ALTER TABLE mem_living_recall_log ADD COLUMN turn_key TEXT;
  CREATE INDEX IF NOT EXISTS idx_living_status_kind ON mem_living_items(status, kind, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_living_supersedes ON mem_living_items(supersedes);
  CREATE INDEX IF NOT EXISTS idx_living_reviews_mem ON mem_living_reviews(mem_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_living_recall_turn ON mem_living_recall_log(mem_id, turn_key, id DESC);
  UPDATE mem_living_items SET status='pending_verify', pinned=0 WHERE origin='fish_inferred' AND status='active';
  UPDATE mem_living_items SET pinned=0 WHERE status='pending_verify' OR id IN (SELECT mem_id FROM mem_living_tags WHERE tag='#待核对');
  INSERT OR IGNORE INTO mem_living_tags(mem_id, tag) SELECT id, '#待核对' FROM mem_living_items WHERE status='pending_verify';
`;

function validateText(text: string) {
  if (typeof text !== "string" || !text.trim() || [...text].length > 160) invalid("请写 1 至 160 字的简短结论");
  if (/[\r\n\0]|房间闲聊|卧室闲聊|room[_ -]?(?:chat|chatter)|聊天记录|转发记录|(?:原话|原文|引用)\s*[:：].{21}|\b\d{1,2}:\d{2}(?::\d{2})?\s+[^:：]{1,30}[:：]|[“「『"].{21,}?[”」』"]/iu.test(text))
    invalid("只记结论，不能粘贴聊天记录、房间闲聊或超过 20 字的原话");
  return text.trim();
}
function unit(value: number) {
  if (!Number.isFinite(value) || value < 0 || value > 1) invalid("权重应在 0 至 1 之间");
  return value;
}
function hydrate(tx: SqliteTx, row: Row, now: number) {
  const tags = tx.prepare("SELECT tag FROM mem_living_tags WHERE mem_id=? ORDER BY rowid").all(row.id).map(r => String(r.tag));
  const source_refs = tx.prepare("SELECT source_ref_json FROM mem_living_sources WHERE mem_id=?").all(row.id)
    .map(r => JSON.parse(String(r.source_ref_json)) as SourceRef);
  return { ...row, pinned: !!row.pinned, tags, source_refs, ...freshness(row, now) };
}
export type LivingItem = ReturnType<typeof hydrate>;
const normalize = (text: string) => text.toLowerCase().trim();
const normalizeKey = (text: string) => text.toLowerCase().replace(/[\s，。！？、,.!?；;：:“”"'‘’（）()【】[\]]/gu, "");
function bigramSimilarity(a: string, b: string): number {
  const na = normalizeKey(a);
  const nb = normalizeKey(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const shorter = na.length <= nb.length ? na : nb;
  const longer = na.length <= nb.length ? nb : na;
  if (shorter.length >= 6 && longer.includes(shorter)) {
    return Math.min(0.95, 0.72 + 0.23 * (shorter.length / longer.length));
  }
  const grams = (s: string) => {
    const out = new Set<string>();
    const chars = [...s];
    if (chars.length < 2) { if (chars.length === 1) out.add(chars[0]); return out; }
    for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i] + chars[i + 1]);
    return out;
  };
  const ga = grams(na);
  const gb = grams(nb);
  if (!ga.size || !gb.size) return 0;
  let inter = 0;
  for (const g of ga) if (gb.has(g)) inter++;
  return inter / (ga.size + gb.size - inter);
}

// Keep head + tail when input exceeds 400 chars so trailing entities are never sliced off.
function preserveHeadTail(text: string, maxChars = 400): string {
  const chars = [...text];
  if (chars.length <= maxChars) return text;
  const headLen = Math.floor(maxChars * 0.55);
  const tailLen = maxChars - headLen - 1;
  return chars.slice(0, headLen).join("") + " " + chars.slice(-tailLen).join("");
}

const STOP_BIGRAMS = new Set([
  "我想", "什么", "怎么", "一下", "记得", "之前", "可以", "那个", "这个", "今天", "明天", "昨天", "后天",
  "主人", "喜欢", "知道", "有没", "没有", "帮我", "我的", "你的", "我们", "咱们", "最近", "时候", "事情",
  "上次", "以前", "那次", "这种", "那种", "适合", "这里", "那里", "东西", "问题", "方法", "时间", "地方",
  "大家", "关系", "安排", "消息", "内容", "一点", "一些", "出来", "起来", "下去", "过去", "回来", "过来",
  "现在", "刚才", "刚刚", "已经", "一直", "还是", "或者", "但是", "不过", "其实", "好像", "大概", "应该",
  "请问", "能不能", "是不是", "有没有", "好不好", "看看", "查查", "找找", "翻翻", "聊聊", "说说", "问问",
  "件事", "的事", "还有", "其他", "别的", "全部", "所有", "为什", "哪里", "的是", "不是", "也是", "都是",
  "就是", "还是", "吗的", "了吗", "的吗", "去了", "来了", "说了", "看了", "在了", "有个", "一个", "一样",
  "如何", "怎样", "哪些", "多少", "是否", "可以", "能够", "需要", "想要", "觉得", "认为", "告诉", "提醒",
  "记住", "忘记", "不知", "道吗", "翻出", "找出", "查出", "合带", "带的", "带出", "出门", "最后", "确认",
  "一下", "一段", "平时", "讨论", "变化", "琐碎", "想法", "顺手", "整理", "零散", "步骤", "铺垫", "背景",
  "说明", "讲的", "日常", "活动", "天气", "办公", "室里", "资料", "想确", "认一", "下今", "天带", "门是",
]);

const QUERY_FILLER_RE = /还记得|记不记得|你记得|记得吗|帮我看看|帮我查一下|帮我找一下|帮我翻一下|帮我找|帮我查|帮我看|帮我|请问|有没有|是不是|能不能|好不好|可以吗|适合带|那种|这种|那个|这个|事情|件事|的事|上次|以前|之前|最近|刚刚|刚才|今天|明天|昨天|后天|现在|时候|一下|怎么|什么|哪里|哪个|为什么|到底|还是|或者|但是|不过|其实|好像|大概|应该|已经|一直|总是|经常|一般|平时|喜欢|知道|没有|可以|我的|你的|我们|咱们|主人|大肥鱼|翻出来|找出来|查出来|说一下|讲一下|聊聊|问问/gu;
// Split ONLY on punctuation/whitespace and true grammatical particles that never form common city/noun entities (preserve 上/都/地/中/前/后/下/里/去/来/在!).
const SOFT_SPLIT_RE = /[把被让给和与及跟也就还又再却而呢吗嘛呀啊哇吧哦哈啦的得了着，。！？、；：,.!?;:()（）【】[\]「」『』“”"'\s]+/gu;

function sampleTerms(terms: string[], max = 48): string[] {
  if (terms.length <= max) return terms;
  const tailCount = Math.min(14, Math.floor(max / 3));
  const headCount = Math.min(18, Math.floor(max / 2));
  const midBudget = max - headCount - tailCount;
  const head = terms.slice(0, headCount);
  const tail = terms.slice(terms.length - tailCount);
  const mid = terms.slice(headCount, terms.length - tailCount);
  const picked: string[] = [];
  if (midBudget > 0 && mid.length > 0) {
    const step = mid.length / midBudget;
    for (let i = 0; i < midBudget; i++) {
      const idx = Math.min(mid.length - 1, Math.floor(i * step));
      picked.push(mid[idx]);
    }
  }
  return [...new Set([...head, ...picked, ...tail])].slice(0, max);
}

function fragments(q: string): string[] {
  const grams: string[] = [];
  const seen = new Set<string>();
  const add = (term: string) => {
    if (term.length < 2 || STOP_BIGRAMS.has(term) || seen.has(term)) return;
    seen.add(term);
    grams.push(term);
  };
  for (const token of preserveHeadTail(q, 400).match(/[\p{Script=Han}]+|[\p{L}\d]+/gu) ?? []) {
    if (token.length < 2) continue;
    if (!/\p{Script=Han}/u.test(token)) { add(token); continue; }
    for (let i = 0; i + 1 < token.length; i++) add(token.slice(i, i + 2));
  }
  return sampleTerms(grams, 48);
}

export function isFutureReminderQuery(raw: string): boolean {
  const q = raw.trim();
  if (!q) return false;
  if (/提醒我|提醒一下|设个提醒|定个提醒|建个提醒|加个提醒|别忘了|不要忘/u.test(q)) return true;
  if (/(?:明天|后天|大后天|下周|下星期|下个月|今晚|明早|明晚|待会|稍后).{0,16}(?:提醒|闹钟)/u.test(q)) return true;
  if (/(?:明天|后天|大后天|下周|下星期|下个月|今晚|明早|明晚|待会|稍后).{0,14}(?:集合|开会|提交|交作业|带伞|带|去|出发)/u.test(q)) {
    return !/上次|去年|前年|以前说|之前提过/u.test(q);
  }
  return false;
}

export function isPastRecallQuery(raw: string): boolean {
  const q = raw.trim();
  if (!q) return false;
  if (isFutureReminderQuery(q)) return false;
  const hasFutureMarker = /明天|后天|大后天|下周|下星期|下个月|今晚|明早|明晚|待会|稍后/u.test(q);
  const hasStrongPastAnchor = /上次|去年|前年|那次|那回|早先|从前|当初|以前说|之前提过|上次说的|以前喜欢|以前去|以前住/u.test(q);
  if (hasFutureMarker && !hasStrongPastAnchor) return false;
  if (hasStrongPastAnchor) return true;
  if (/还记得|记不记得/u.test(q)) return true;
  if (/(?:之前|以前)(?:说|聊|提|去|吃|喝|买|看|住|做|记|喜欢|答应|约)/u.test(q)) return true;
  if (/你记得.{1,24}(?:吗|么|\?|？)/u.test(q)) return true;
  return false;
}

const LEAD_VERB_RE = /^(?:一起|一块|顺便|我|你|他|她|去|来|在|是|有|到|给|回|离|从|往|买|吃|喝|看|听|问|找|带)+/u;
const HAZY_BOUNDARY_RE = /(?:一起|一块|顺便|我|你|他|她|去|来|在|是|有|到|给|回|离|从|往|买|吃|喝|看|听|问|找|带)+/gu;
const TRAIL_PARTICLE_RE = /[的了吗呢啊呀吧]+$/u;

interface OwnerQueryPlan {
  raw: string;
  exactRaw: string;
  explicitTags: string[];
  phrases: string[];
  tokens: string[];
  bigrams: string[];
  hazyEntities: string[];
  searchTerms: string[];
  pastRecall: boolean;
  futureReminder: boolean;
}

function planOwnerQuery(raw: string): OwnerQueryPlan {
  const normFull = normalize(raw);
  const norm = preserveHeadTail(normFull, 400);
  const explicitTags = [...new Set(norm.match(/[#@~][^\s|，。！？、,.;:]+/gu) ?? [])];
  const withoutTags = norm.replace(/[#@~][^\s|，。！？、,.;:]+/gu, " ");
  const stripped = withoutTags.replace(QUERY_FILLER_RE, " ");
  const phrases: string[] = [];
  const tokens: string[] = [];
  const bigrams: string[] = [];
  const hazyEntities: string[] = [];
  const seenP = new Set<string>(), seenT = new Set<string>(), seenB = new Set<string>(), seenH = new Set<string>();
  const addP = (s: string) => { if (s.length >= 3 && !seenP.has(s)) { seenP.add(s); phrases.push(s); } };
  const addT = (s: string) => { if (s.length >= 2 && !STOP_BIGRAMS.has(s) && !seenT.has(s)) { seenT.add(s); tokens.push(s); } };
  const addB = (s: string) => { if (s.length >= 2 && !STOP_BIGRAMS.has(s) && !seenB.has(s)) { seenB.add(s); bigrams.push(s); } };
  const addH = (s: string) => { if (s.length >= 2 && !STOP_BIGRAMS.has(s) && !seenH.has(s)) { seenH.add(s); hazyEntities.push(s); } };
  // Extract clean entity spans for hazy resurfacing by stripping subject/modifier/action boundaries (e.g. "我去西湖"/"一起去西湖" -> "西湖", never "我去"/"去西").
  const collectHazySpans = (hanRun: string) => {
    for (const piece of hanRun.split(HAZY_BOUNDARY_RE)) {
      const entity = piece.replace(TRAIL_PARTICLE_RE, "");
      if (entity.length === 2) addH(entity);
      else if (entity.length >= 3) {
        addH(entity);
        for (let i = 0; i + 1 < entity.length; i++) addH(entity.slice(i, i + 2));
      }
    }
  };
  // First extract unbroken Han runs BEFORE soft-splitting particles like "和" so city/proper nouns like "和田" stay intact.
  for (const rawRun of stripped.match(/[\p{Script=Han}]+/gu) ?? []) {
    const coreRun = rawRun.replace(LEAD_VERB_RE, "").replace(TRAIL_PARTICLE_RE, "");
    if (coreRun.length === 2) addT(coreRun);
    else if (coreRun.length >= 3) {
      addP(coreRun);
      for (let i = 0; i + 1 < coreRun.length; i++) addB(coreRun.slice(i, i + 2));
    }
    collectHazySpans(rawRun);
    for (let i = 0; i + 1 < rawRun.length; i++) addB(rawRun.slice(i, i + 2));
  }
  for (const part of stripped.split(SOFT_SPLIT_RE)) {
    const clean = part.trim();
    if (!clean) continue;
    for (const seg of clean.match(/[\p{Script=Han}]+|[\p{L}\d_-]+/gu) ?? []) {
      if (seg.length < 2) continue;
      if (!/\p{Script=Han}/u.test(seg)) {
        addT(seg);
        addH(seg);
        continue;
      }
      const core = seg.replace(LEAD_VERB_RE, "").replace(TRAIL_PARTICLE_RE, "");
      if (core.length >= 3) addP(core);
      else if (core.length === 2) addT(core);
      collectHazySpans(seg);
      if (seg.length >= 3 && seg !== core) addP(seg);
      if (seg.length === 2) addT(seg);
      for (let i = 0; i + 1 < seg.length; i++) addB(seg.slice(i, i + 2));
    }
  }
  const sampledPhrases = sampleTerms(phrases, 12);
  const sampledTokens = sampleTerms(tokens, 16);
  const sampledBigrams = sampleTerms(bigrams, 28);
  const sampledHazy = sampleTerms(hazyEntities, 24);
  const searchTerms = sampleTerms([...sampledPhrases, ...sampledTokens, ...sampledBigrams], 42);
  const exactRaw = normFull.length >= 2 && normFull.length <= 40 && !explicitTags.length ? normFull : "";
  return {
    raw: norm,
    exactRaw,
    explicitTags,
    phrases: sampledPhrases,
    tokens: sampledTokens,
    bigrams: sampledBigrams,
    hazyEntities: sampledHazy,
    searchTerms,
    pastRecall: isPastRecallQuery(normFull),
    futureReminder: isFutureReminderQuery(normFull),
  };
}

function sourceRefKey(ref: SourceRef) {
  return JSON.stringify([ref.namespace, ref.record_id, ref.revision, ref.scope_key ?? null]);
}
function isCuratedInTx(tx: SqliteTx, memId: string): boolean {
  return Boolean(tx.prepare("SELECT 1 FROM mem_living_documents WHERE mem_id=? LIMIT 1").get(memId));
}
function isDiaryRow(row: Pick<Row, "id" | "kind">): boolean {
  return row.kind === "diary" || row.id.startsWith("diary_");
}
function hasPendingTagInTx(tx: SqliteTx, memId: string): boolean {
  return Boolean(tx.prepare("SELECT 1 FROM mem_living_tags WHERE mem_id=? AND tag='#待核对' LIMIT 1").get(memId));
}
function tagMatchesExactOrChild(recordTag: string, queryTag: string): boolean {
  return recordTag === queryTag || recordTag.startsWith(queryTag + "/");
}
export function formatTurnUsageKey(key: TurnUsageKey): string {
  return JSON.stringify([key.session_id, key.channel, key.request_id]);
}

export class LivingMemory {
  readonly tokenizer: "trigram" | "unicode61" | "none";
  constructor(private readonly db: StateDb, private readonly clock = Date.now) {
    db.applyModuleMigrations("living_memory", [
      { version: 1, sql: schemaV1 },
      { version: 2, sql: schemaV2 },
    ]);
    this.tokenizer = db.runInTransaction(tx => {
      const existing = tx.prepare("SELECT sql FROM sqlite_schema WHERE name='mem_living_fts'").get();
      if (existing) return String(existing.sql).includes("trigram") ? "trigram" : "unicode61";
      for (const tokenizer of ["trigram", "unicode61"] as const) {
        try { tx.exec("CREATE VIRTUAL TABLE mem_living_fts USING fts5(text, tokenize='" + tokenizer + "')"); }
        catch (err) {
          if (!/tokenizer|no such module: fts5/i.test(String(err))) throw err;
          continue;
        }
        tx.exec("INSERT INTO mem_living_fts(rowid,text) SELECT rowid,text FROM mem_living_items");
        return tokenizer;
      }
      return "none";
    });
  }

  remember(input: RememberInput, now = this.clock()) {
    return this.write(input, now, "lm_" + randomUUID());
  }
  proposeIfNovel(
    input: Omit<RememberInput, "origin" | "status" | "pinned" | "supersedes">,
    now = this.clock(),
    opts: { maxPending?: number; similarityThreshold?: number } = {},
  ): ProposeNovelResult {
    const maxPending = opts.maxPending ?? 30;
    const threshold = opts.similarityThreshold ?? 0.65;
    const cleanText = validateText(input.text);
    const subject = input.subject ?? "owner";
    const normKey = normalizeKey(cleanText);
    return this.db.runInTransaction(tx => {
      const pendingCount = Number(tx.prepare(`SELECT count(DISTINCT i.id) AS n FROM mem_living_items i
        LEFT JOIN mem_living_tags t ON t.mem_id=i.id AND t.tag='#待核对'
        WHERE i.status='pending_verify' OR (i.status='active' AND t.tag IS NOT NULL)`).get()?.n ?? 0);
      if (pendingCount >= maxPending) return { created: false, reason: "queue_full" };
      const existing = tx.prepare(`SELECT id, kind, text FROM mem_living_items
        WHERE subject=? AND status IN ('active','pending_verify')
        ORDER BY created_at DESC, rowid DESC LIMIT 300`).all(subject) as { id: string; kind: LivingKind; text: string }[];
      for (const row of existing) {
        if (normalizeKey(row.text) === normKey) return { created: false, reason: "duplicate", existing_id: row.id };
        if (row.kind === input.kind && bigramSimilarity(row.text, cleanText) >= threshold) {
          return { created: false, reason: "duplicate", existing_id: row.id };
        }
      }
      const item = this.writeInTx(tx, {
        ...input,
        subject,
        text: cleanText,
        origin: "fish_inferred",
        status: "pending_verify",
        pinned: false,
      }, now, "lm_" + randomUUID());
      return { created: true, item };
    });
  }
  upsertDocument(doc: CuratedDocument) {
    const current = this.document(doc.document_id);
    if (current && current.content_version >= doc.content_version) {
      if (current.content_version !== doc.content_version || current.content !== doc.content) invalid("记忆版本冲突");
      return current;
    }
    const previous = this.db.runInTransaction(tx => tx.prepare("SELECT mem_id FROM mem_living_documents WHERE document_id=?").get(doc.document_id));
    this.write({ text: doc.content, kind: doc.category === "owner_preference" ? "preference" : "fact",
      origin: "owner_confirmed", source_refs: doc.source_refs, supersedes: current ? String(previous?.mem_id) : undefined },
      this.clock(), "lm_" + randomUUID(), doc);
    return this.document(doc.document_id)!;
  }
  document(id: string): CuratedHit | null {
    return this.db.runInTransaction(tx => {
      const row = tx.prepare("SELECT i.*,d.* FROM mem_living_documents d JOIN mem_living_items i ON i.id=d.mem_id WHERE d.document_id=? AND i.status='active'").get(id);
      if (!row) return null;
      return { document_id: id, content_version: Number(row.content_version), content: String(row.text),
        category: row.category as CuratedHit["category"], reason: "主人确认的本地结论", bank_id: "living", evidence_status: "active",
        source_refs: hydrate(tx, row as unknown as Row, this.clock()).source_refs };
    });
  }
  removeDocument(id: string) {
    const doc = this.document(id);
    this.db.runInTransaction(tx => tx.prepare("UPDATE mem_living_items SET status='retracted' WHERE id=(SELECT mem_id FROM mem_living_documents WHERE document_id=?)").run(id));
    return doc?.content_version ?? 0;
  }
  curated(q: string, limit: number) {
    const ids = this.db.runInTransaction(tx => tx.prepare("SELECT document_id FROM mem_living_documents JOIN mem_living_items ON mem_id=id WHERE status='active' AND instr(text,?)>0 LIMIT ?").all(q, limit));
    return ids.map(r => this.document(String(r.document_id))!);
  }
  writeDiary(date: string, text: string, now = this.clock()) {
    return this.write({ kind: "diary", subject: "self", text, origin: "fish_diary", tags: ["~" + date.slice(0, 7)] }, now, "diary_" + date);
  }
  private writeInTx(tx: SqliteTx, input: RememberInput, now: number, id: string, doc?: CuratedDocument) {
    const { kind, origin = "owner_said", subject = "owner", source_refs = [], valid_until = null } = input;
    let pinned = input.pinned ?? false;
    let status = input.status ?? (origin === "fish_inferred" ? "pending_verify" : "active");
    if (origin === "fish_inferred") {
      if (input.status === "active") invalid("推断记忆只能先进入待核对队列");
      status = "pending_verify";
    }
    if (status === "pending_verify") {
      if (pinned) invalid("待核对记忆不能直接钉住");
      if (input.supersedes) invalid("待核对记忆不能直接替代已有记忆");
      pinned = false;
    }
    const text = validateText(input.text);
    if (!kinds.includes(kind) || !["owner_said", "owner_confirmed", "fish_inferred", "fish_diary", "import_hindsight"].includes(origin)
      || !["active", "pending_verify"].includes(status) || typeof subject !== "string" || !/^(owner|self|contact:\S+)$/.test(subject)
      || typeof pinned !== "boolean"
      || (valid_until !== null && (!Number.isSafeInteger(valid_until) || valid_until < MIN_VALID_UNTIL || valid_until >= MAX_VALID_UNTIL))
      || !Array.isArray(source_refs))
      invalid("请核对记忆类型、对象、来源和有效期（年份限 2000–2099）");
    if (input.tags !== undefined && (!Array.isArray(input.tags) || input.tags.some(t => typeof t !== "string" || !/^[#@~][^\s|]{1,80}$/u.test(t))))
      invalid("标签须以 #、@ 或 ~ 开头");
    const tags = new Set((input.tags ?? []).filter(t => t !== "#待核对"));
    if (kind !== "fact") tags.add(livingTags[kinds.indexOf(kind)]);
    if (status === "pending_verify") tags.add("#待核对");
    const old = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(id) as unknown as Row | undefined;
    if (old?.status === "retracted") return hydrate(tx, old, now);
    if (input.supersedes) {
      if (!tx.prepare("UPDATE mem_living_items SET status='superseded' WHERE id=? AND status IN ('active','pending_verify')").run(input.supersedes).changes)
        invalid("找不到可替代的记忆");
    }
    const row = tx.prepare(`INSERT INTO mem_living_items
      (id,kind,subject,text,origin,status,salience,confidence,created_at,valid_until,pinned,supersedes)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text RETURNING rowid,*`)
      .get(id, kind, subject, text, origin, status, unit(input.salience ?? .5), unit(input.confidence ?? .6), now, valid_until, +pinned, input.supersedes ?? null)!;
    if (doc) tx.prepare("INSERT OR REPLACE INTO mem_living_documents VALUES(?,?,?,?)").run(doc.document_id, id, doc.content_version, doc.category);
    const { rowid, ...data } = row;
    if (this.tokenizer !== "none") tx.prepare("INSERT OR REPLACE INTO mem_living_fts(rowid,text) VALUES(?,?)").run(rowid, text);
    for (const tag of tags) tx.prepare("INSERT OR IGNORE INTO mem_living_tags VALUES(?,?)").run(id, tag);
    const seenSources = new Set<string>();
    for (const ref of source_refs) {
      assertSourceRef(ref);
      const { namespace, record_id, revision, scope_key, occurred_at, time_source } = ref;
      const pointer = { namespace, record_id, revision, scope_key, occurred_at, time_source };
      const key = sourceRefKey(pointer);
      if (seenSources.has(key)) continue;
      seenSources.add(key);
      tx.prepare("INSERT INTO mem_living_sources VALUES(?,?,?,?)").run(id, JSON.stringify(pointer), revision,
        time_source === "observed" && occurred_at ? Date.parse(occurred_at) : null);
    }
    return hydrate(tx, data as unknown as Row, now);
  }
  private write(input: RememberInput, now: number, id: string, doc?: CuratedDocument) {
    return this.db.runInTransaction(tx => this.writeInTx(tx, input, now, id, doc));
  }

  private loadActivePoolInTx(tx: SqliteTx, subjects: string[], now: number) {
    const bySubject = new Map<string, { row: Row; normKey: string; bodyNorm: string; tags: string[]; sourceCount: number; isCurated: boolean; isDiary: boolean; vivid: number; state: "awake" | "hazy" | "dormant" }[]>();
    if (!subjects.length) return bySubject;
    const curatedSet = new Set(tx.prepare("SELECT mem_id FROM mem_living_documents").all().map(r => String(r.mem_id)));
    const tagMap = new Map<string, string[]>();
    for (const r of tx.prepare("SELECT mem_id, tag FROM mem_living_tags ORDER BY rowid").all()) {
      const id = String(r.mem_id);
      let arr = tagMap.get(id);
      if (!arr) { arr = []; tagMap.set(id, arr); }
      arr.push(String(r.tag));
    }
    const sourceCountMap = new Map<string, number>();
    for (const r of tx.prepare("SELECT mem_id, count(*) AS n FROM mem_living_sources GROUP BY mem_id").all()) {
      sourceCountMap.set(String(r.mem_id), Number(r.n));
    }
    const placeholders = subjects.map(() => "?").join(",");
    const rows = tx.prepare(`SELECT * FROM mem_living_items
      WHERE ${ACTIVE_EFFECTIVE_SQL} AND subject IN (${placeholders})
      ORDER BY created_at DESC, rowid DESC`).all(...subjects) as unknown as Row[];
    for (const row of rows) {
      const { vivid, state } = freshness(row, now);
      const entry = {
        row,
        normKey: normalizeKey(row.text),
        bodyNorm: normalize(row.text),
        tags: tagMap.get(row.id) ?? [],
        sourceCount: sourceCountMap.get(row.id) ?? 0,
        isCurated: curatedSet.has(row.id),
        isDiary: isDiaryRow(row),
        vivid,
        state,
      };
      let list = bySubject.get(row.subject);
      if (!list) { list = []; bySubject.set(row.subject, list); }
      list.push(entry);
    }
    return bySubject;
  }

  private matchRelatedFromPool(
    pool: ReturnType<LivingMemory["loadActivePoolInTx"]> extends Map<string, infer V> ? V : never,
    target: { id?: string; kind: LivingKind; subject: string; text: string; tags: string[] },
  ) {
    const key = normalizeKey(target.text);
    const subTags = new Set(target.tags.filter(t => t.includes("/")));
    const targetGrams = fragments(normalize(target.text));
    const targetIsDiary = target.kind === "diary" || Boolean(target.id?.startsWith("diary_"));
    let duplicate_of: string | null = null;
    const scored: { item: RelatedMemorySummary; rank: number }[] = [];
    for (let idx = 0; idx < pool.length; idx++) {
      const entry = pool[idx];
      if (target.id && entry.row.id === target.id) continue;
      const exact_duplicate = entry.row.kind === target.kind && entry.normKey === key;
      if (exact_duplicate && !duplicate_of) duplicate_of = entry.row.id;
      // Full scan for exact duplicates; limit fuzzy scoring window to top 160 recent entries for speed.
      if (!exact_duplicate && idx >= 160) continue;
      const sharedSub = entry.tags.some(t => subTags.has(t));
      const sameKind = entry.row.kind === target.kind;
      const overlap = targetGrams.filter(g => entry.bodyNorm.includes(g)).length;
      if (!exact_duplicate && !sharedSub && !(sameKind && (overlap > 0 || targetGrams.length === 0))) continue;
      const mergeable = !entry.isCurated && !entry.isDiary && !targetIsDiary && sameKind && entry.row.subject === target.subject;
      const rank = (exact_duplicate ? 100 : 0) + (mergeable ? 15 : 0) + (sharedSub ? 30 : 0) + (sameKind ? 10 : 0) + overlap * 4 + entry.vivid;
      scored.push({
        rank,
        item: {
          id: entry.row.id,
          kind: entry.row.kind,
          text: entry.row.text,
          tags: entry.tags,
          vivid: entry.vivid,
          state: entry.state,
          source_count: entry.sourceCount,
          is_curated: entry.isCurated,
          is_diary: entry.isDiary,
          mergeable,
          exact_duplicate,
        },
      });
    }
    scored.sort((a, b) => b.rank - a.rank);
    return { duplicate_of, similar_items: scored.slice(0, 5).map(s => s.item) };
  }

  checkRelated(input: { kind: LivingKind; subject?: string; text: string; tags?: string[] }, now = this.clock()) {
    const subject = input.subject ?? "owner";
    return this.db.runInTransaction(tx => {
      const pools = this.loadActivePoolInTx(tx, [subject], now);
      return this.matchRelatedFromPool(pools.get(subject) ?? [], { kind: input.kind, subject, text: input.text, tags: input.tags ?? [] });
    });
  }

  listPending(now = this.clock()): PendingLivingItem[] {
    return this.db.runInTransaction(tx => {
      const rows = tx.prepare(`SELECT DISTINCT i.* FROM mem_living_items i
        LEFT JOIN mem_living_tags t ON t.mem_id=i.id AND t.tag='#待核对'
        WHERE i.status='pending_verify' OR (i.status='active' AND t.tag IS NOT NULL)
        ORDER BY i.created_at DESC, i.rowid DESC LIMIT 60`).all() as unknown as Row[];
      if (!rows.length) return [];
      const subjects = [...new Set(rows.map(r => r.subject))];
      const pools = this.loadActivePoolInTx(tx, subjects, now);
      const curatedSet = new Set(tx.prepare("SELECT mem_id FROM mem_living_documents").all().map(r => String(r.mem_id)));
      return rows.map(row => {
        const item = hydrate(tx, row, now);
        const { duplicate_of, similar_items } = this.matchRelatedFromPool(pools.get(row.subject) ?? [], item);
        return {
          ...item,
          is_legacy_tagged: row.status === "active",
          is_curated: curatedSet.has(row.id),
          is_diary: isDiaryRow(row),
          duplicate_of,
          similar_items,
        };
      });
    });
  }

  confirm(id: string, now = this.clock()): LivingItem {
    return this.db.runInTransaction(tx => {
      const row = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(id) as unknown as Row | undefined;
      if (!row) invalid("记忆不存在");
      const legacyPending = row.status === "active" && hasPendingTagInTx(tx, id);
      const lastReview = tx.prepare("SELECT action FROM mem_living_reviews WHERE mem_id=? ORDER BY id DESC LIMIT 1").get(id);
      if (row.status === "active" && !legacyPending) {
        if (lastReview?.action === "confirm") return hydrate(tx, row, now);
        throw new DafeiyuError("SESSION_BUSY", "该记忆已生效，请刷新列表", true, { reason: "memory_conflict" });
      }
      if (row.status !== "pending_verify" && !legacyPending) {
        throw new DafeiyuError("SESSION_BUSY", "该待核对记忆已被处理，请刷新列表", true, { reason: "memory_conflict" });
      }
      tx.prepare("UPDATE mem_living_items SET status='active', origin='owner_confirmed' WHERE id=?").run(id);
      tx.prepare("DELETE FROM mem_living_tags WHERE mem_id=? AND tag='#待核对'").run(id);
      tx.prepare("INSERT INTO mem_living_reviews(mem_id,action,target_mem_id,result_mem_id,at) VALUES(?,?,NULL,?,?)").run(id, "confirm", id, now);
      const updated = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(id) as unknown as Row;
      return hydrate(tx, updated, now);
    });
  }

  ignore(id: string, now = this.clock()): LivingItem {
    return this.db.runInTransaction(tx => {
      const row = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(id) as unknown as Row | undefined;
      if (!row) invalid("记忆不存在");
      const legacyPending = row.status === "active" && hasPendingTagInTx(tx, id);
      const lastReview = tx.prepare("SELECT action FROM mem_living_reviews WHERE mem_id=? ORDER BY id DESC LIMIT 1").get(id);
      if (row.status === "retracted") {
        if (lastReview?.action === "ignore") return hydrate(tx, row, now);
        throw new DafeiyuError("SESSION_BUSY", "该记忆已撤回，请刷新列表", true, { reason: "memory_conflict" });
      }
      if (row.status !== "pending_verify" && !legacyPending) {
        throw new DafeiyuError("SESSION_BUSY", "该待核对记忆已被处理，请刷新列表", true, { reason: "memory_conflict" });
      }
      tx.prepare("UPDATE mem_living_items SET status='retracted' WHERE id=?").run(id);
      tx.prepare("DELETE FROM mem_living_tags WHERE mem_id=? AND tag='#待核对'").run(id);
      tx.prepare("INSERT INTO mem_living_reviews(mem_id,action,target_mem_id,result_mem_id,at) VALUES(?,?,NULL,NULL,?)").run(id, "ignore", now);
      const updated = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(id) as unknown as Row;
      return hydrate(tx, updated, now);
    });
  }

  merge(candidateId: string, targetId: string, mergedText: string, now = this.clock()): LivingItem {
    if (!candidateId || !targetId || candidateId === targetId) invalid("请选择不同的待核对项与已有记忆进行合并");
    const cleanText = validateText(mergedText);
    return this.db.runInTransaction(tx => {
      if (isCuratedInTx(tx, candidateId) || isCuratedInTx(tx, targetId)) {
        invalid("精选文档请通过精选记忆更正流程处理，不能直接合并");
      }
      const candRow = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(candidateId) as unknown as Row | undefined;
      const targetRow = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(targetId) as unknown as Row | undefined;
      if (!candRow || !targetRow) invalid("找不到待合并的记忆");
      if (isDiaryRow(candRow) || isDiaryRow(targetRow)) {
        invalid("手账日记按日期维护，不能通过普通合并替换");
      }
      if (candRow.subject !== targetRow.subject || candRow.kind !== targetRow.kind) {
        invalid("只能合并相同对象且相同类型的记忆");
      }
      const lastReview = tx.prepare("SELECT action,target_mem_id,result_mem_id FROM mem_living_reviews WHERE mem_id=? ORDER BY id DESC LIMIT 1").get(candidateId);
      if (candRow.status === "superseded" && lastReview?.action === "merge" && lastReview.target_mem_id === targetId && lastReview.result_mem_id) {
        const existingResult = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(String(lastReview.result_mem_id)) as unknown as Row | undefined;
        if (existingResult && existingResult.status === "active" && existingResult.text === cleanText) {
          return hydrate(tx, existingResult, now);
        }
        throw new DafeiyuError("SESSION_BUSY", "该候选已按其他内容合并或结果已失效，请刷新列表", true, { reason: "memory_conflict" });
      }
      const candPending = candRow.status === "pending_verify" || (candRow.status === "active" && hasPendingTagInTx(tx, candidateId));
      const targetActive = targetRow.status === "active" && !hasPendingTagInTx(tx, targetId);
      if (!candPending || !targetActive) {
        throw new DafeiyuError("SESSION_BUSY", "待合并的记忆状态已变化，请刷新列表", true, { reason: "memory_conflict" });
      }
      const cand = hydrate(tx, candRow, now);
      const target = hydrate(tx, targetRow, now);
      const mergedTags = [...new Set([...target.tags, ...cand.tags].filter(t => t !== "#待核对"))];
      const mergedRefs = [...target.source_refs, ...cand.source_refs];
      const newId = "lm_" + randomUUID();
      this.writeInTx(tx, {
        kind: target.kind,
        subject: target.subject,
        text: cleanText,
        origin: "owner_confirmed",
        status: "active",
        pinned: target.pinned,
        salience: Math.max(target.salience, cand.salience),
        confidence: Math.max(target.confidence, cand.confidence),
        valid_until: cand.valid_until ?? target.valid_until,
        tags: mergedTags,
        source_refs: mergedRefs,
        supersedes: targetId,
      }, now, newId);
      if (target.recall_count > 0 || target.last_recalled_at !== null) {
        tx.prepare("UPDATE mem_living_items SET recall_count=?, last_recalled_at=? WHERE id=?")
          .run(target.recall_count, target.last_recalled_at, newId);
      }
      tx.prepare("UPDATE mem_living_items SET status='superseded' WHERE id=?").run(candidateId);
      tx.prepare("DELETE FROM mem_living_tags WHERE mem_id=? AND tag='#待核对'").run(candidateId);
      tx.prepare("INSERT INTO mem_living_reviews(mem_id,action,target_mem_id,result_mem_id,at) VALUES(?,?,?,?,?)")
        .run(candidateId, "merge", targetId, newId, now);
      const finalRow = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(newId) as unknown as Row;
      return hydrate(tx, finalRow, now);
    });
  }

  mergeActive(sourceId: string, targetId: string, mergedText: string, now = this.clock()): LivingItem {
    if (!sourceId || !targetId || sourceId === targetId) invalid("请选择两条不同的活跃记忆进行合并");
    const cleanText = validateText(mergedText);
    return this.db.runInTransaction(tx => {
      if (isCuratedInTx(tx, sourceId) || isCuratedInTx(tx, targetId)) {
        invalid("精选文档请通过精选记忆更正流程处理，不能直接合并");
      }
      const srcRow = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(sourceId) as unknown as Row | undefined;
      const dstRow = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(targetId) as unknown as Row | undefined;
      if (!srcRow || !dstRow) invalid("找不到待合并的活跃记忆");
      if (isDiaryRow(srcRow) || isDiaryRow(dstRow)) {
        invalid("手账日记按日期维护，不能通过普通合并替换");
      }
      if (srcRow.subject !== dstRow.subject || srcRow.kind !== dstRow.kind) {
        invalid("只能合并相同对象且相同类型的活跃记忆");
      }
      const lastReview = tx.prepare("SELECT action,target_mem_id,result_mem_id FROM mem_living_reviews WHERE mem_id=? ORDER BY id DESC LIMIT 1").get(sourceId);
      if (srcRow.status === "superseded" && lastReview?.action === "merge_active" && lastReview.target_mem_id === targetId && lastReview.result_mem_id) {
        const existingResult = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(String(lastReview.result_mem_id)) as unknown as Row | undefined;
        if (existingResult && existingResult.status === "active" && existingResult.text === cleanText) {
          return hydrate(tx, existingResult, now);
        }
        throw new DafeiyuError("SESSION_BUSY", "该记忆已按其他内容合并或结果已失效，请刷新列表", true, { reason: "memory_conflict" });
      }
      const srcActive = srcRow.status === "active" && !hasPendingTagInTx(tx, sourceId);
      const dstActive = dstRow.status === "active" && !hasPendingTagInTx(tx, targetId);
      if (!srcActive || !dstActive) {
        throw new DafeiyuError("SESSION_BUSY", "待合并的活跃记忆状态已变化，请刷新列表", true, { reason: "memory_conflict" });
      }
      const src = hydrate(tx, srcRow, now);
      const dst = hydrate(tx, dstRow, now);
      const mergedTags = [...new Set([...dst.tags, ...src.tags].filter(t => t !== "#待核对"))];
      const mergedRefs = [...dst.source_refs, ...src.source_refs];
      const newId = "lm_" + randomUUID();
      this.writeInTx(tx, {
        kind: dst.kind,
        subject: dst.subject,
        text: cleanText,
        origin: "owner_confirmed",
        status: "active",
        pinned: dst.pinned || src.pinned,
        salience: Math.max(dst.salience, src.salience),
        confidence: Math.max(dst.confidence, src.confidence),
        valid_until: dst.valid_until ?? src.valid_until,
        tags: mergedTags,
        source_refs: mergedRefs,
        supersedes: targetId,
      }, now, newId);
      const maxRecall = Math.max(dst.recall_count, src.recall_count);
      const latestRecalled = dst.last_recalled_at !== null && src.last_recalled_at !== null
        ? Math.max(dst.last_recalled_at, src.last_recalled_at)
        : (dst.last_recalled_at ?? src.last_recalled_at);
      if (maxRecall > 0 || latestRecalled !== null) {
        tx.prepare("UPDATE mem_living_items SET recall_count=?, last_recalled_at=? WHERE id=?")
          .run(maxRecall, latestRecalled, newId);
      }
      tx.prepare("UPDATE mem_living_items SET status='superseded', pinned=0 WHERE id=?").run(sourceId);
      tx.prepare("UPDATE mem_living_items SET pinned=0 WHERE id=?").run(targetId);
      tx.prepare("INSERT INTO mem_living_reviews(mem_id,action,target_mem_id,result_mem_id,at) VALUES(?,?,?,?,?)")
        .run(sourceId, "merge_active", targetId, newId, now);
      const finalRow = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(newId) as unknown as Row;
      return hydrate(tx, finalRow, now);
    });
  }

  maintenanceReport(
    now = this.clock(),
    opts: { maxExpired?: number; maxExpiringSoon?: number; maxDuplicates?: number; similarityThreshold?: number } = {},
  ): MemoryMaintenanceReport {
    const maxExpired = opts.maxExpired ?? 30;
    const maxExpiringSoon = opts.maxExpiringSoon ?? 10;
    const maxDuplicates = opts.maxDuplicates ?? 20;
    const simThreshold = opts.similarityThreshold ?? 0.62;
    return this.db.runInTransaction(tx => {
      const legacyPending = new Set(tx.prepare("SELECT mem_id FROM mem_living_tags WHERE tag='#待核对'").all().map(r => String(r.mem_id)));
      const curatedSet = new Set(tx.prepare("SELECT mem_id FROM mem_living_documents").all().map(r => String(r.mem_id)));
      const tagMap = new Map<string, string[]>();
      for (const r of tx.prepare("SELECT mem_id, tag FROM mem_living_tags ORDER BY rowid").all()) {
        const id = String(r.mem_id);
        let arr = tagMap.get(id);
        if (!arr) { arr = []; tagMap.set(id, arr); }
        arr.push(String(r.tag));
      }
      const sourceCountMap = new Map<string, number>();
      for (const r of tx.prepare("SELECT mem_id, count(*) AS n FROM mem_living_sources GROUP BY mem_id").all()) {
        sourceCountMap.set(String(r.mem_id), Number(r.n));
      }
      const rows = tx.prepare("SELECT * FROM mem_living_items WHERE status IN ('active','pending_verify') ORDER BY created_at DESC, rowid DESC").all() as unknown as Row[];
      const counts = { total_active: 0, awake: 0, hazy: 0, dormant: 0, pending_verify: 0 };
      const expired_promises: MaintenancePromiseItem[] = [];
      const expiring_soon_promises: MaintenancePromiseItem[] = [];
      type BucketEntry = {
        row: Row; normKey: string; tags: string[]; sourceCount: number; vivid: number; state: "awake" | "hazy" | "dormant";
      };
      const buckets = new Map<string, BucketEntry[]>();
      for (const row of rows) {
        if (row.status === "pending_verify" || legacyPending.has(row.id)) {
          counts.pending_verify++;
          continue;
        }
        const f = freshness(row, now);
        counts.total_active++;
        counts[f.state]++;
        const tags = tagMap.get(row.id) ?? [];
        if (row.kind === "promise" && row.valid_until !== null) {
          if (row.valid_until < now) {
            expired_promises.push({ id: row.id, text: row.text, valid_until: row.valid_until, tags, pinned: !!row.pinned, state: f.state });
          } else if (row.valid_until <= now + 2 * day) {
            expiring_soon_promises.push({ id: row.id, text: row.text, valid_until: row.valid_until, tags, pinned: !!row.pinned, state: f.state });
          }
        }
        if (!isDiaryRow(row) && !curatedSet.has(row.id)) {
          const bKey = row.subject + "|" + row.kind;
          let list = buckets.get(bKey);
          if (!list) { list = []; buckets.set(bKey, list); }
          if (list.length < 160) {
            list.push({ row, normKey: normalizeKey(row.text), tags, sourceCount: sourceCountMap.get(row.id) ?? 0, vivid: f.vivid, state: f.state });
          }
        }
      }
      expired_promises.sort((a, b) => a.valid_until - b.valid_until);
      expiring_soon_promises.sort((a, b) => a.valid_until - b.valid_until);

      const toSummary = (e: BucketEntry, exact: boolean): RelatedMemorySummary => ({
        id: e.row.id,
        kind: e.row.kind,
        text: e.row.text,
        tags: e.tags,
        vivid: e.vivid,
        state: e.state,
        source_count: e.sourceCount,
        is_curated: false,
        is_diary: false,
        mergeable: true,
        exact_duplicate: exact,
      });
      const rankPrimary = (e: BucketEntry) =>
        (e.row.pinned ? 1000 : 0) + e.row.recall_count * 10 + e.sourceCount * 3 + e.vivid;
      const rawPairs: MaintenanceDuplicatePair[] = [];
      const consumed = new Set<string>();
      for (const list of buckets.values()) {
        if (list.length < 2) continue;
        for (let i = 0; i < list.length; i++) {
          const a = list[i];
          if (consumed.has(a.row.id)) continue;
          let bestJ = -1;
          let bestSim = 0;
          let bestExact = false;
          for (let j = i + 1; j < list.length; j++) {
            const b = list[j];
            if (consumed.has(b.row.id)) continue;
            const exact = a.normKey.length > 0 && a.normKey === b.normKey;
            const sim = exact ? 1 : bigramSimilarity(a.row.text, b.row.text);
            if (sim >= simThreshold && sim > bestSim) {
              bestSim = sim;
              bestJ = j;
              bestExact = exact;
            }
          }
          if (bestJ >= 0) {
            const b = list[bestJ];
            const [primary, duplicate] = rankPrimary(a) >= rankPrimary(b) ? [a, b] : [b, a];
            consumed.add(duplicate.row.id);
            rawPairs.push({
              primary: toSummary(primary, bestExact),
              duplicate: toSummary(duplicate, bestExact),
              reason: bestExact ? "exact" : "similar",
              similarity: Number(bestSim.toFixed(2)),
            });
          }
        }
      }
      rawPairs.sort((a, b) => b.similarity - a.similarity);
      const expiredTrimmed = expired_promises.slice(0, maxExpired);
      const expiringTrimmed = expiring_soon_promises.slice(0, maxExpiringSoon);
      const dupTrimmed = rawPairs.slice(0, maxDuplicates);
      return {
        expired_promises: expiredTrimmed,
        expiring_soon_promises: expiringTrimmed,
        duplicate_pairs: dupTrimmed,
        summary: {
          ...counts,
          expired_promises: expired_promises.length,
          duplicate_pairs: rawPairs.length,
        },
      };
    });
  }

  get(id: string, now = this.clock()) {
    return this.db.runInTransaction(tx => {
      const row = tx.prepare("SELECT * FROM mem_living_items WHERE id=?").get(id);
      return row ? hydrate(tx, row as unknown as Row, now) : null;
    });
  }
  list(query: Query = {}) { return this.search(query, false); }
  recall(query: Query = {}) { return this.search(query, true); }
  ownerContextRecall(q: string, opts: { now?: number; limit?: number } = {}) {
    return this.search({ q, now: opts.now, limit: opts.limit ?? 5, ownerContext: true, logRecall: false }, true);
  }
  listUpcomingPromises(now = this.clock(), horizonMs = day, limit = 3): LivingItem[] {
    return this.db.runInTransaction(tx => {
      const rows = tx.prepare(`SELECT * FROM mem_living_items
        WHERE ${ACTIVE_EFFECTIVE_SQL} AND kind='promise' AND valid_until IS NOT NULL AND valid_until > ? AND valid_until <= ?
        ORDER BY valid_until ASC, rowid DESC LIMIT ?`).all(now, now + horizonMs, limit) as unknown as Row[];
      return rows.map(r => hydrate(tx, r, now));
    });
  }
  listActivePromises(now = this.clock(), limit = 5): LivingItem[] {
    return this.db.runInTransaction(tx => {
      const rows = tx.prepare(`SELECT * FROM mem_living_items
        WHERE ${ACTIVE_EFFECTIVE_SQL} AND kind='promise' AND (valid_until IS NULL OR valid_until >= ?)
        ORDER BY CASE WHEN valid_until IS NULL THEN 1 ELSE 0 END, valid_until ASC, created_at DESC LIMIT ?`).all(now, limit) as unknown as Row[];
      return rows.map(r => hydrate(tx, r, now));
    });
  }
  listPinnedActive(now = this.clock(), limit = 20): LivingItem[] {
    return this.db.runInTransaction(tx => {
      const rows = tx.prepare(`SELECT * FROM mem_living_items
        WHERE ${ACTIVE_EFFECTIVE_SQL} AND pinned=1 AND kind <> 'diary'
        ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(limit) as unknown as Row[];
      return rows.map(r => hydrate(tx, r, now));
    });
  }
  logInjected(ids: string[], now = this.clock(), ctx = "owner", turnKey?: string) {
    if (!ids.length) return;
    this.db.runInTransaction(tx => {
      for (const id of new Set(ids)) {
        tx.prepare("INSERT INTO mem_living_recall_log(mem_id,at,ctx,turn_key) VALUES(?,?,?,?)").run(id, now, ctx, turnKey ?? null);
      }
    });
  }
  injectedIdsForTurn(turnKey: TurnUsageKey): string[] {
    const key = formatTurnUsageKey(turnKey);
    return this.db.runInTransaction(tx => tx.prepare(
      "SELECT DISTINCT mem_id FROM mem_living_recall_log WHERE turn_key=? AND ctx='owner'"
    ).all(key).map(r => String(r.mem_id)));
  }

  private search(query: Query, recall: boolean) {
    const { now = this.clock(), kind, tag, subject, limit = 30, deep = false, awakeOnly = false, ownerContext = false, logRecall = recall } = query;
    if (!Number.isSafeInteger(limit) || limit < 1) invalid("请指定正整数条数");
    const q = preserveHeadTail(normalize(query.q ?? ""), 400);
    if (ownerContext) return this.searchOwnerContext(query.q ?? "", now, limit, logRecall);
    const grams = fragments(q);
    if (awakeOnly && (q.length < 2 || !grams.length)) return [];
    return this.db.runInTransaction(tx => {
      const targetStatus = query.status ?? (!recall && tag === "#待核对" ? "pending_verify" : "active");
      const where = [targetStatus === "active" ? ACTIVE_EFFECTIVE_SQL : "status=?"];
      const args: string[] = targetStatus === "active" ? [] : [targetStatus];
      if (kind) { where.push("kind=?"); args.push(kind); }
      if (subject) { where.push("subject=?"); args.push(subject); }
      if (tag) { where.push("id IN (SELECT mem_id FROM mem_living_tags WHERE tag=?)"); args.push(tag); }
      const isExplicitTagQ = q.startsWith("#") && !/\s/.test(q);
      if (q) {
        const clauses: string[] = [];
        if (isExplicitTagQ) {
          clauses.push("id IN (SELECT mem_id FROM mem_living_tags WHERE lower(tag)=? OR lower(tag) LIKE ? ESCAPE '\\')");
          args.push(q, q.replace(/[\\%_]/g, "\\$&") + "/%");
        } else {
          if (this.tokenizer !== "none" && q.length >= 3) {
            clauses.push("rowid IN (SELECT rowid FROM mem_living_fts WHERE mem_living_fts MATCH ?)");
            args.push('"' + q.replaceAll('"', '""') + '"');
          }
          const terms = [...new Set([q, ...grams])];
          if (this.tokenizer === "trigram" && q.length >= 3) terms.shift();
          for (const term of terms) { clauses.push("instr(lower(text),?)>0"); args.push(term); }
          clauses.push("id IN (SELECT mem_id FROM mem_living_tags WHERE instr(lower(tag),?)>0)"); args.push(q);
        }
        where.push("(" + clauses.join(" OR ") + ")");
      }
      const rows = tx.prepare("SELECT * FROM mem_living_items WHERE " + where.join(" AND ") + " ORDER BY created_at DESC,rowid DESC")
        .all(...args) as unknown as Row[];
      const matches = [];
      for (const row of rows) {
        const { state, vivid } = freshness(row, now);
        if (recall && ((awakeOnly && state !== "awake") || (!deep && state === "dormant"))) continue;
        const body = normalize(row.text);
        const tagMatch = isExplicitTagQ
          ? tx.prepare("SELECT lower(tag) AS tag FROM mem_living_tags WHERE mem_id=?").all(row.id).some(r => tagMatchesExactOrChild(String(r.tag), q))
          : Boolean(q && tx.prepare("SELECT 1 FROM mem_living_tags WHERE mem_id=? AND instr(lower(tag),?)>0").get(row.id, q));
        const exact = Boolean(q && (isExplicitTagQ ? tagMatch : (body.includes(q) || tagMatch)));
        if (recall && state === "hazy" && !tag && !exact) continue;
        const overlap = isExplicitTagQ ? 0 : grams.filter(g => body.includes(g)).length;
        if (q && !exact && !overlap) continue;
        if (awakeOnly && !exact && overlap / grams.length < .12) continue;
        matches.push({ row, score: recall ? (exact ? 10 : 0) + overlap + vivid : 0 });
      }
      const hits = matches.sort((a, b) => b.score - a.score).slice(0, limit).map(m => hydrate(tx, m.row, now));
      if (logRecall) for (const hit of hits)
        tx.prepare("INSERT INTO mem_living_recall_log(mem_id,at,ctx) VALUES(?,?,?)").run(hit.id, now, awakeOnly ? "owner" : "search");
      return hits;
    });
  }

  private searchOwnerContext(rawQuery: string, now: number, limit: number, logRecall: boolean) {
    const plan = planOwnerQuery(rawQuery);
    if (!plan.explicitTags.length && !plan.searchTerms.length && !plan.exactRaw) return [];
    return this.db.runInTransaction(tx => {
      const rowMap = new Map<string, Row>();
      // Phase 0: dedicated exact full-query pool so noisy sub-phrase records never evict exact matches.
      if (plan.exactRaw) {
        const exactRows = tx.prepare(`SELECT * FROM mem_living_items WHERE ${ACTIVE_EFFECTIVE_SQL}
          AND (lower(text)=? OR instr(lower(text),?)>0)
          ORDER BY CASE WHEN lower(text)=? THEN 0 ELSE 1 END, pinned DESC, created_at DESC LIMIT 60`)
          .all(plan.exactRaw, plan.exactRaw, plan.exactRaw) as unknown as Row[];
        for (const r of exactRows) rowMap.set(r.id, r);
      }

      // Phase 1: strong candidates (explicit tags & phrases).
      const strongClauses: string[] = [];
      const strongArgs: string[] = [];
      for (const t of plan.explicitTags) {
        strongClauses.push("id IN (SELECT mem_id FROM mem_living_tags WHERE lower(tag)=? OR lower(tag) LIKE ? ESCAPE '\\')");
        strongArgs.push(t, t.replace(/[\\%_]/g, "\\$&") + "/%");
      }
      if (this.tokenizer !== "none") {
        for (const p of plan.phrases.slice(0, 8)) {
          strongClauses.push("rowid IN (SELECT rowid FROM mem_living_fts WHERE mem_living_fts MATCH ?)");
          strongArgs.push('"' + p.replaceAll('"', '""') + '"');
        }
      }
      for (const p of plan.phrases) {
        strongClauses.push("instr(lower(text),?)>0");
        strongArgs.push(p);
      }
      if (strongClauses.length) {
        const strongRows = tx.prepare(`SELECT * FROM mem_living_items WHERE ${ACTIVE_EFFECTIVE_SQL} AND (${strongClauses.join(" OR ")}) ORDER BY pinned DESC, created_at DESC LIMIT 200`)
          .all(...strongArgs) as unknown as Row[];
        for (const r of strongRows) if (!rowMap.has(r.id)) rowMap.set(r.id, r);
      }

      // Phase 2: fuzzy token/bigram candidates with head+mid+tail sampling so tail entities survive long mixed inputs.
      const fuzzyTerms = sampleTerms([...new Set([...plan.tokens, ...plan.bigrams])], 36);
      if (fuzzyTerms.length) {
        const fuzzyClauses: string[] = [];
        const fuzzyArgs: string[] = [];
        for (const term of fuzzyTerms) {
          fuzzyClauses.push("instr(lower(text),?)>0");
          fuzzyArgs.push(term);
          fuzzyClauses.push("id IN (SELECT mem_id FROM mem_living_tags WHERE instr(lower(tag),?)>0)");
          fuzzyArgs.push(term);
        }
        const fuzzyRows = tx.prepare(`SELECT * FROM mem_living_items WHERE ${ACTIVE_EFFECTIVE_SQL} AND (${fuzzyClauses.join(" OR ")}) ORDER BY pinned DESC, created_at DESC LIMIT 300`)
          .all(...fuzzyArgs) as unknown as Row[];
        for (const r of fuzzyRows) if (!rowMap.has(r.id)) rowMap.set(r.id, r);
      }
      const rows = [...rowMap.values()];
      if (!rows.length) return [];

      // Exact global document frequency across text OR tags for single-entity distinctiveness.
      const totalActive = Number(tx.prepare(`SELECT count(*) AS n FROM mem_living_items WHERE ${ACTIVE_EFFECTIVE_SQL}`).get()?.n ?? rows.length);
      const distinctCap = Math.max(5, Math.ceil(totalActive * 0.35));
      const dfCache = new Map<string, number>();
      const docFreq = (term: string) => {
        let count = dfCache.get(term);
        if (count === undefined) {
          count = Number(tx.prepare(`SELECT count(*) AS n FROM mem_living_items
            WHERE ${ACTIVE_EFFECTIVE_SQL} AND (instr(lower(text),?)>0 OR id IN (SELECT mem_id FROM mem_living_tags WHERE instr(lower(tag),?)>0))`)
            .get(term, term)?.n ?? 0);
          dfCache.set(term, count);
        }
        return count;
      };

      const scored: { row: Row; state: "awake" | "hazy"; score: number }[] = [];
      for (const row of rows) {
        const { state, vivid } = freshness(row, now);
        if (state === "dormant") continue;
        const body = normalize(row.text);
        const tags = tx.prepare("SELECT lower(tag) AS tag FROM mem_living_tags WHERE mem_id=?").all(row.id).map(r => String(r.tag));
        const tagExact = plan.explicitTags.some(t => tags.some(rt => tagMatchesExactOrChild(rt, t)));
        if (state === "hazy") {
          if (plan.futureReminder) continue;
          if (!plan.pastRecall && !tagExact) continue;
        }
        const exactFull = Boolean(plan.exactRaw && body === plan.exactRaw);
        const exactRaw = Boolean(plan.exactRaw && (body.includes(plan.exactRaw) || tags.some(rt => rt.includes(plan.exactRaw))));
        const phraseHit = plan.phrases.some(p => body.includes(p) || tags.some(rt => rt.includes(p)));
        const distinctTokens = plan.tokens.filter(t => body.includes(t) || tags.some(rt => rt.includes(t)));
        const distinctBigrams = plan.bigrams.filter(g => body.includes(g) || tags.some(rt => rt.includes(g)));
        const substantiveHits = [...new Set([...distinctTokens, ...distinctBigrams])];
        const distinctiveHit = substantiveHits.some(term => !STOP_BIGRAMS.has(term) && docFreq(term) <= distinctCap);
        const hazyEntityHit = plan.hazyEntities.some(term => !STOP_BIGRAMS.has(term) && (body.includes(term) || tags.some(rt => rt.includes(term))) && docFreq(term) <= distinctCap);
        const strongMatch = exactRaw || tagExact || phraseHit;
        const multiMatch = substantiveHits.length >= 2;

        if (state === "hazy") {
          const hazyMatch = exactRaw || tagExact || phraseHit || hazyEntityHit;
          if (!hazyMatch) continue;
        } else if (!strongMatch && !multiMatch && !distinctiveHit) {
          continue;
        }

        const relScore = (exactFull ? 16 : strongMatch ? 12 : 0) + (multiMatch ? 6 + Math.min(6, substantiveHits.length * 1.5) : 0)
          + (!strongMatch && !multiMatch && distinctiveHit ? 4 : 0);
        const useBoost = Math.min(1.5, Math.log1p(row.recall_count) * 0.4);
        const recencyBoost = row.last_recalled_at !== null ? 0.25 * Math.pow(0.5, Math.max(0, now - row.last_recalled_at) / (14 * day)) : 0;
        const stateAdjust = state === "hazy" ? -2.5 : 0;
        scored.push({ row, state, score: relScore + vivid * 2 + useBoost + recencyBoost + stateAdjust });
      }
      scored.sort((a, b) => b.score - a.score);
      const selected: Row[] = [];
      let hazyCount = 0;
      for (const entry of scored) {
        if (selected.length >= limit) break;
        if (entry.state === "hazy") {
          if (hazyCount >= 1) continue;
          hazyCount++;
        }
        selected.push(entry.row);
      }
      const hits = selected.map(row => hydrate(tx, row, now));
      if (logRecall) for (const hit of hits)
        tx.prepare("INSERT INTO mem_living_recall_log(mem_id,at,ctx) VALUES(?,?,?)").run(hit.id, now, "owner");
      return hits;
    });
  }

  markUsed(ids: string[], now = this.clock(), turnKey?: TurnUsageKey) {
    if (!ids.length) return;
    const turnKeyStr = turnKey ? formatTurnUsageKey(turnKey) : null;
    this.db.runInTransaction(tx => {
      for (const id of new Set(ids)) {
        const row = tx.prepare(`SELECT * FROM mem_living_items WHERE id=? AND ${ACTIVE_EFFECTIVE_SQL}`).get(id) as unknown as Row | undefined;
        if (!row) continue;
        if (turnKey) {
          const inserted = tx.prepare(`INSERT OR IGNORE INTO mem_living_turn_usage(session_id,channel,request_id,mem_id,at)
            VALUES(?,?,?,?,?)`).run(turnKey.session_id, turnKey.channel, turnKey.request_id, id, now);
          if (!inserted.changes) continue;
        }
        const result = turnKeyStr
          ? tx.prepare(`UPDATE mem_living_recall_log SET used=1 WHERE id=(
              SELECT max(id) FROM mem_living_recall_log WHERE mem_id=? AND turn_key=?) AND used=0`).run(id, turnKeyStr)
          : tx.prepare(`UPDATE mem_living_recall_log SET used=1 WHERE id=(
              SELECT max(id) FROM mem_living_recall_log WHERE mem_id=?) AND used=0`).run(id);
        if (!result.changes) {
          tx.prepare("INSERT INTO mem_living_recall_log(mem_id,at,ctx,used,turn_key) VALUES(?,?,?,?,?)")
            .run(id, now, turnKeyStr ? "owner" : null, 1, turnKeyStr);
        }
        const { half_life_ms } = freshness(row, now);
        if (Number.isFinite(half_life_ms) && row.last_recalled_at !== null && now - row.last_recalled_at < half_life_ms * .5) continue;
        tx.prepare("UPDATE mem_living_items SET recall_count=recall_count+1,last_recalled_at=? WHERE id=?").run(now, id);
      }
    });
  }
  pin(id: string, pinned: boolean) {
    if (typeof pinned !== "boolean") invalid("请指定是否钉住");
    this.db.runInTransaction(tx => {
      const row = tx.prepare("SELECT status FROM mem_living_items WHERE id=?").get(id) as { status?: string } | undefined;
      if (!row) invalid("记忆不存在");
      if (pinned && (row.status === "pending_verify" || hasPendingTagInTx(tx, id))) invalid("待核对记忆确认后才可钉住");
      tx.prepare("UPDATE mem_living_items SET pinned=? WHERE id=?").run(+pinned, id);
    });
    return this.get(id) ?? invalid("记忆不存在");
  }
  retract(id: string) {
    this.db.runInTransaction(tx => {
      tx.prepare("UPDATE mem_living_items SET status='retracted' WHERE id=?").run(id);
      tx.prepare("DELETE FROM mem_living_tags WHERE mem_id=? AND tag='#待核对'").run(id);
    });
    return this.get(id) ?? invalid("记忆不存在");
  }
  delete(id: string) { return this.retract(id); }
  stats(now = this.clock()) {
    const counts = { awake: 0, hazy: 0, dormant: 0, diary: 0, pending_verify: 0 };
    return this.db.runInTransaction(tx => {
      const legacyPending = new Set(tx.prepare("SELECT mem_id FROM mem_living_tags WHERE tag='#待核对'").all().map(r => String(r.mem_id)));
      for (const row of tx.prepare("SELECT * FROM mem_living_items WHERE status IN ('active','pending_verify')").all() as unknown as Row[]) {
        if (row.status === "pending_verify" || legacyPending.has(row.id)) {
          counts.pending_verify++;
          continue;
        }
        counts[freshness(row, now).state]++;
        if (row.kind === "diary") counts.diary++;
      }
      return counts;
    });
  }
}
