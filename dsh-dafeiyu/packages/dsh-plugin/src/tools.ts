import type { LivingSoul } from "./living-soul.js";
import type { LivingKind, RememberInput } from "@dafeiyu/memory";
import { assertCuratedDocument, assertInteger, assertSourceRef, assertText, DafeiyuError, invalid, nowUtcIso, toBeijingDate,
  type ArchiveService, type Clock, type JsonValue, type LedgerQueryService, type MemoryService,
  type OwnerDecision, type StateDb } from "@dafeiyu/contracts";
import { registerSoulTools, requirePermission, summaryHints, type SoulToolOptions } from "./soul-tools.js";
import type { Host, HostApi } from "./host.js";

export interface SoulServices {
  living?: LivingSoul;
  db: StateDb; archive: ArchiveService; ledger: LedgerQueryService; memory: MemoryService; clock: Clock;
}
type Args = Record<string, unknown>;
export function object(input: unknown): Args {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid("Expected an object");
  return input as Args;
}
export function text(a: Args, key: string) { const value = a[key]; assertText(value, key); return value; }
export function decision(a: Args): OwnerDecision {
  if (!("matter_id" in a || "title" in a) || !("value" in a)) invalid("Supply a matter_id or title, and the new value");
  assertSourceRef(a.source_ref);
  return { ...(a.matter_id !== undefined && { matter_id: text(a, "matter_id") }),
    ...(a.title !== undefined && { title: text(a, "title") }), ...(a.group_id !== undefined && { group_id: text(a, "group_id") }),
    field_name: text(a, "field_name"), value: a.value as JsonValue, source_ref: a.source_ref };
}
export function routeMemory(remote: MemoryService, soul: LivingSoul): MemoryService {
  const local = () => soul.settings().memory_backend === "living";
  return {
    getBankStatus: () => remote.getBankStatus(),
    markSourcesExpiredInTx: (tx,refs) => remote.markSourcesExpiredInTx(tx,refs),
    async upsertCuratedDocument(doc) {
      const release = soul.activity?.begin("study", { trigger: "memory_write", label: "沉淀精选记忆" });
      try {
        if (!local()) {
          const result = await remote.upsertCuratedDocument(doc);
          soul.notify("memory_write");
          return result;
        }
        assertCuratedDocument(doc);
        const { bank_id,document_id,content_version } = soul.memory.upsertDocument(doc);
        soul.notify("memory_write");
        return { bank_id,document_id,content_version,status:"upserted" };
      } finally {
        release?.();
      }
    },
    async deleteCuratedDocument(id) {
      if (!local()) return remote.deleteCuratedDocument(id);
      return { bank_id:"living",document_id:id,content_version:soul.memory.removeDocument(id),status:"deleted" };
    },
    async getCuratedDocumentById(id) { return local() ? soul.memory.document(id) : remote.getCuratedDocumentById(id); },
    async recallCurated(query) { return local() ? soul.memory.curated(query.q,query.limit) : remote.recallCurated(query); },
    async recallReadOnlyForExternalBot(query) {
      // Activity sessions keep the narrower curated-only view.
      return local() ? soul.memory.curated(query.q,query.limit) : remote.recallReadOnlyForExternalBot(query);
    },
  };
}

async function recallMemory(s:SoulServices,a:Args,limit:number) {
  const backend = s.living?.settings().memory_backend ?? "hindsight";
  if (!s.living || backend==="hindsight") return s.memory.recallCurated({q:text(a,"q"),limit});
  const q = typeof a.q==="string" ? a.q.trim() : "";
  const tag = typeof a.tag==="string" ? a.tag.trim() : undefined;
  const hits = s.living.memory.recall({q,tag,subject:a.subject as string | undefined,deep:a.deep===true,limit});
  if (backend==="living" || !(q || tag)) return { backend,hits };
  let timer: NodeJS.Timeout | undefined;
  try {
    const remote = await Promise.race([s.memory.recallCurated({q:q || tag!,limit}),new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(new Error("Hindsight timeout")),2500);
    })]);
    const seen = new Set(hits.map(h=>h.text.trim()));
    const unique = remote.filter(h=>{
      const key=h.content.trim();
      if (seen.has(key)) return false;
      seen.add(key); return true;
    });
    return {backend,hits:[...hits,...unique].slice(0,limit)};
  } catch { return {backend,hits,hindsight_unavailable:true}; }
  finally { clearTimeout(timer); }
}

export function memoryAction(s: SoulServices, a: Args) {
  const living = () => s.living ?? invalid("尚未初始化活体记忆");
  switch (a.action) {
    case "pending": return s.ledger.listPendingMemories();
    case "confirm": return s.ledger.confirmMemoryCandidate(text(a, "candidate_id"));
    case "reject": return s.ledger.rejectMemoryCandidate(text(a, "candidate_id"));
    case "upsert": assertCuratedDocument(a.document); return s.memory.upsertCuratedDocument(a.document);
    case "delete": return s.memory.deleteCuratedDocument(text(a, "document_id"));
    case "get": return s.memory.getCuratedDocumentById(text(a, "document_id"));
    case "recall": {
      const limit = a.limit ?? 10; assertInteger(limit, "limit", 1);
      return recallMemory(s,a,limit);
    }
    case "status": return { ...s.memory.getBankStatus(),backend:s.living?.settings().memory_backend ?? "hindsight",living:s.living?.memory.stats() };
    case "tags": return living().memory.list({tag:a.tag as string,kind:a.kind as LivingKind,limit:Number(a.limit ?? 30),
      status:a.status as "active" | "pending_verify" | undefined});
    case "remember": {
      const origin = a.origin === "fish_inferred" ? "fish_inferred" : "owner_said";
      const item = living().memory.remember({ kind:a.kind as LivingKind, text:text(a,"text"), subject:a.subject, pinned:a.pinned,
        salience:a.salience, tags:a.tags, source_refs:a.source_refs, valid_until:a.valid_until, status:a.status, origin } as RememberInput);
      living().notify("memory_write");
      return item;
    }
    case "propose": {
      const item = living().memory.remember({ kind:a.kind as LivingKind, text:text(a,"text"), subject:a.subject,
        salience:a.salience, tags:a.tags, source_refs:a.source_refs, valid_until:a.valid_until,
        origin:"fish_inferred", status:"pending_verify", pinned:false } as RememberInput);
      return item;
    }
    case "diary": return living().diary();
    case "pin": return living().memory.pin(text(a,"id"),a.pinned as boolean);
    case "retract": return living().memory.retract(text(a,"id"));
    case "maintenance": return living().memory.maintenanceReport();
    default: return invalid("Unknown memory action");
  }
}
export function registerTools(ctx: Host, api: HostApi, s: SoulServices, mainSession: () => string | undefined, opts: SoulToolOptions = {}) {
  const str = { type: "string" }, req = { type: "string", required: true }, integer = { type: "integer" };
  const source = { type: "object", required: true, additionalProperties: false, properties: { namespace: req, record_id: req,
    revision: { ...integer, required: true }, scope_key: str, occurred_at: str, time_source: str } };
  function tool(name: string, description: string, parameters: object, execute: (args: Args) => unknown) {
    ctx.tools.register(api.defineTool({ name: "dafeiyu_" + name, description, parameters,
      output: { schema: { type: "json" }, render: (_args: unknown, value: unknown) => [{ type: "text", text: JSON.stringify(value) }] },
      execute: (args: Args, exec: { agent: { id: string } }) => {
        if (exec.agent.id !== mainSession()) throw new DafeiyuError("FORBIDDEN_BINDING", "请在大肥鱼主会话中使用台账工具", false);
        return execute(args);
      } }));
  }
  const withTodoSource = <T extends { source_ref: { namespace: string; record_id: string; scope_key?: string } }>(items: T[]) => {
    if (typeof s.archive?.getRecord !== "function") return items;
    const chatName = (scopeKey?: string) => {
      if (!scopeKey) return null;
      try {
        return s.db.runInTransaction(tx => {
          const has = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sched_conversation_policies'").get();
          if (!has) return null;
          const row = tx.prepare("SELECT display_name FROM sched_conversation_policies WHERE scope_key=? LIMIT 1").get(scopeKey);
          return typeof row?.display_name === "string" && row.display_name.trim() ? row.display_name.trim() : null;
        });
      } catch { return null; }
    };
    return items.map(t => {
      const rec = s.archive.getRecord(t.source_ref.namespace, t.source_ref.record_id);
      const scopeKey = t.source_ref.scope_key ?? rec?.scope_key;
      const source_chat = chatName(scopeKey);
      const sender_name = rec?.sender_name?.trim() || rec?.sender_id || null;
      return {
        ...t,
        ...(rec?.platform ? { source_platform: rec.platform } : {}),
        ...(source_chat ? { source_chat } : {}),
        ...(sender_name ? { source_sender: sender_name } : {}),
      };
    });
  };
  tool("overview", "读取当天台账及所有未定日期的开放待办，已取消事项的旧安排不再有效。", { biz_date_bj: str }, a => {
    const day = s.ledger.getDailyOverview(a.biz_date_bj === undefined ? toBeijingDate(nowUtcIso(s.clock)) : text(a, "biz_date_bj"));
    return { cancelled_matters: day.matters.filter(m => m.status === "cancelled"),
      undated_todos: withTodoSource(s.ledger.listTodos({ status: "open" }).filter(t => !t.due_at)),
      ...day, todos: withTodoSource(day.todos), summary_hints: summaryHints(s, opts) };
  });
  tool("matter_detail", "先看取消与改期，再看字段历史、候选来源和待办。仅用 verify_source 核实原文，缺证据时指出缺项。", { matter_id: req }, a => {
    const detail = s.ledger.getMatterDetail(text(a, "matter_id"));
    if (!detail) return null;
    const todos = withTodoSource(detail.todos ?? s.ledger.listTodos({ matter_id: detail.matter_id }));
    return { schedule_status: detail.schedule_status ?? detail.status,
      notice: detail.status === "cancelled" ? "已取消，原安排仅供回查" :
        detail.schedule_status === "rescheduled" ? "已改期，按当前字段执行" : undefined,
      ...detail, ...(detail.status === "cancelled" && { summary: "已取消，原安排仅供回查" }),
      todos, undated_todos: todos.filter(t => t.status === "open" && !t.due_at) };
  });
  tool("confirm_decision", "登记主人明确确认的决定。同名时向主人展示所有候选并询问。", {
    matter_id: str, title: str, group_id: str, field_name: req, value: { type: "json", required: true }, source_ref: source
  }, a => {
    requirePermission(opts.getSoulSettings, "confirm_decisions");
    return s.ledger.applyOwnerDecision(decision(a));
  });
  tool("roster_profile", "检索名册，返回所有匹配人的身份与来源。", { q: req }, a => s.ledger.searchRoster(text(a, "q")));
  tool("verify_source", "仅在主人追问原话或需要核实证据时按编号查证。查证结果禁止自动写入记忆。", {
    namespace: req, record_id: req, expected_revision: integer, context_window: integer
  }, a => {
    const namespace = text(a, "namespace"), record_id = text(a, "record_id");
    if (a.expected_revision !== undefined) assertInteger(a.expected_revision, "expected_revision", 1);
    if (a.context_window !== undefined) assertInteger(a.context_window, "context_window");
    s.db.runInTransaction(tx => tx.prepare(`INSERT INTO plugin_counters VALUES('verify_source',1)
      ON CONFLICT(name) DO UPDATE SET value=value+1`).run());
    // Raw quotes are returned only to this call. Never retain them automatically in Hindsight.
    return s.archive.verifyRecordById({ namespace, record_id, expected_revision: a.expected_revision, context_window: a.context_window });
  });
  tool("memory", "审批复盘候选，按编号读取、更新、删除精选文档，或检索/巡检当前记忆库。主人明确要求才记住结论、钉住、撤回；模型推断只能用 propose 记入待核对队列，禁止记原话或房间闲聊。日记用 diary，深挖用 deep，巡检过期约定与重复记忆用 maintenance。", {
    action: { ...req, enum: ["pending", "confirm", "reject", "get", "upsert", "delete", "recall", "status", "remember", "propose", "tags", "pin", "retract", "diary", "maintenance"] },
    candidate_id: str, document_id: str, document: { type: "json", description: "CuratedDocument，含版本、类别、正文、原因及来源引用" },
    q:str, limit:integer, tag:str, tags:{type:"json"}, kind:str, subject:str, id:str, text:str, status:str,
    pinned:{type:"boolean"}, deep:{type:"boolean"}, salience:{type:"number"}, source_refs:{type:"json"}, valid_until:integer,
  }, a => {
    if (["confirm","reject","upsert","delete","remember","propose","pin","retract","diary"].includes(String(a.action)))
      requirePermission(opts.getSoulSettings,"confirm_decisions");
    return memoryAction(s,a);
  });
  registerSoulTools(tool, s, opts);
}
