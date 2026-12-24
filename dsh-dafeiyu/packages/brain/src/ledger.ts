import {
  newId,
  assertSourceRef,
  assertText,
  invalid,
  toBeijingDate,
  type Clock,
  nowUtcIso,
  type LedgerQueryService,
  type PendingMemory,
  type SourceRef,
  type StateDb,
} from "@dafeiyu/contracts";
import { randomUUID } from "node:crypto";
import { boardEvidence, candidate, conflicts, detail, empty, localView, matters, persist, review, todos } from "./store.js";
import { dirty } from "./shared.js";
import { importPeople, people } from "./roster.js";
import { modelTimestamp, timingConflict } from "./timing.js";

export const completed = (value: unknown) =>
  ["completed", "完结", "已完结", "已完成", "已结束"].includes(String(value));

function todoDeadline(value: string | null | undefined) {
  if (value == null) return null;
  assertText(value, "due_at");
  const input = value.trim();
  // Manual entry requires an explicit zone on ISO timestamps and rejects Unix values.
  const local = /^20\d\d-\d\d-\d\d \d\d:\d\d(?::\d\d)?$/u.test(input);
  const zoned = /^20\d\d-\d\d-\d\dT.+(?:Z|[+-]\d\d:?\d\d)$/u.test(input);
  if (!local && !zoned) invalid("截止时间请用带时区的 ISO 8601 或北京时间 YYYY-MM-DD HH:mm[:ss]，年份限 2000–2099");
  return modelTimestamp(input.replace(/([+-]\d\d)(\d\d)$/u, "$1:$2")) ?? invalid("截止日期或时区无效，UTC 年份限 2000–2099");
}

export function createLedger(db: StateDb, clock: Clock): LedgerQueryService {
  function decide(id: string, next: "confirmed" | "rejected"): PendingMemory {
    return db.runInTransaction((tx) => {
      const row = tx.prepare("SELECT * FROM brain_pending_memories WHERE candidate_id=?").get(id);
      if (!row || (row.status !== "pending" && row.status !== next)) invalid("Memory candidate unavailable");
      if (row.status === next) return candidate(row);
      const at = nowUtcIso(clock);
      tx.prepare("UPDATE brain_pending_memories SET status=?,decided_at=? WHERE candidate_id=?").run(next, at, id);
      dirty(tx);
      return { ...candidate(row), status: next, decided_at: at };
    });
  }
  return {
    getDailyOverview: (day) =>
      db.runInTransaction((tx) => {
        const board = matters(tx).filter((m) => toBeijingDate(m.updated_at) === day);
        const ids = new Set(board.map((m) => m.matter_id));
        return {
          biz_date_bj: day,
          matters: board,
          todos: todos(tx).filter((t) => t.due_at && toBeijingDate(t.due_at) === day),
          conflicts: conflicts(tx).filter((c) => c.status === "open" && ids.has(c.matter_id)),
        };
      }),
    listBoardEvidence: day => db.runInTransaction(tx => boardEvidence(tx, day)),
    listMatters: (f) =>
      db.runInTransaction((tx) =>
        matters(tx, f.group_id).filter(
          (m) =>
            (!f.status || f.status === m.status) &&
            (!f.q || [m.title, ...m.aliases].some((n) => n.includes(f.q!))),
        ),
      ),
    getMatterDetail: (mid) => db.runInTransaction((tx) => detail(tx, mid)),
    listConflicts: (status) =>
      db.runInTransaction((tx) => conflicts(tx).filter((c) => !status || c.status === status)),
    applyOwnerDecision: (d) => {
      if (!d.matter_id) assertText(d.title, "title");
      assertText(d.field_name, "field_name");
      assertSourceRef(d.source_ref);
      return db.runInTransaction((tx) => {
        const candidates = matters(tx, d.group_id).filter((m) =>
          d.matter_id
            ? m.matter_id === d.matter_id
            : m.status === "active" && [m.title, ...m.aliases].some((n) => n.includes(d.title!)),
        );
        if (!candidates.length) return { status: "not_found" };
        if (candidates.length > 1) return { status: "ambiguous", code: "AMBIGUOUS_TARGET", candidates };
        const m = detail(tx, candidates[0].matter_id)!;
        const receipt = tx
          .prepare(`INSERT OR IGNORE INTO brain_owner_decisions VALUES (?,?,?,?,?)`)
          .run(m.matter_id, d.field_name, d.source_ref.namespace, d.source_ref.record_id, JSON.stringify(d.value));
        if (!receipt.changes) return { status: "applied", matter: m };
        const at = nowUtcIso(clock),
          change = empty();
        const finishing = d.field_name === "status" && completed(d.value);
        const fields = [
          ...m.fields.filter((f) => f.field_name !== d.field_name),
          {
            field_name: d.field_name,
            value: d.value,
            confidence_level: "owner_confirmed" as const,
            source_ref: d.source_ref,
            evidence_status: "active" as const,
          },
        ];
        const summary = fields
          .map((f) => f.field_name + " " + (typeof f.value === "string" ? f.value : JSON.stringify(f.value)))
          .join("，");
        const updated = {
          ...m,
          updated_at: at,
          summary,
          status: d.field_name === "status" && d.value === "cancelled" ? "cancelled" as const : finishing
            ? ("completed" as const)
            : d.field_name === "status" && d.value === "active"
              ? ("active" as const)
              : m.status,
          fields: fields.slice(-1),
        };
        change.matters.push(updated);
        if (finishing)
          change.pending_memories.push(
            review(
              updated,
              fields.map((f) => f.source_ref),
              at,
            ),
          );
        persist(tx, change, at);
        tx.prepare(
          "UPDATE brain_matter_conflicts SET status='resolved' WHERE matter_id=? AND field_name=? AND status='open'",
        ).run(m.matter_id, d.field_name);
        if (d.field_name === "start_time" || d.field_name === "entry_time") {
          const timing = timingConflict(tx, m.matter_id, fields);
          if (timing) persist(tx, { ...empty(), conflicts: [timing] }, at);
        }
        return { status: "applied", matter: detail(tx, m.matter_id)! };
      });
    },
    createTodo: input => {
      assertText(input.title, "title");
      const title = input.title.trim();
      if ([...title].length > 200) invalid("待办标题最多 200 字");
      const { ownership = "mine", priority = "normal", matter_id = null } = input;
      if (ownership !== "mine" && ownership !== "organization") invalid("未知的待办归属");
      if (priority !== "normal" && priority !== "high") invalid("未知的待办优先级");
      if (matter_id !== null) assertText(matter_id, "matter_id");
      const due_at = todoDeadline(input.due_at);
      const now = nowUtcIso(clock);
      const source_ref: SourceRef = input.source_ref ?? {
        namespace: "manual:soul", record_id: "soul_todo_" + randomUUID(), revision: 1, occurred_at: now, time_source: "platform",
      };
      assertSourceRef(source_ref);
      return db.runInTransaction(tx => {
        if (matter_id && !tx.prepare("SELECT 1 FROM brain_shared_matters WHERE matter_id=?").get(matter_id))
          invalid("找不到关联事项");
        const owner = ownership === "mine" ? tx.prepare("SELECT person_id FROM brain_roster_people WHERE is_owner=1 LIMIT 1").get() : undefined;
        const todo = { todo_id: newId("todo"), title, ownership, priority, due_at, matter_id, source_ref,
          assignee_person_id: owner ? String(owner.person_id) : null, status: "open" as const, evidence_status: "active" as const };
        // Use the shared team/mine mapping and Markdown dirty tracking.
        persist(tx, { ...empty(), todos: [todo] }, now);
        if (!tx.prepare("SELECT 1 FROM brain_shared_todos WHERE todo_id=?").get(todo.todo_id))
          invalid("该来源已存在同名待办");
        return todo;
      });
    },
    updateTodo: (id, action) => db.runInTransaction(tx => {
      assertText(id, "todo_id");
      if (!["claim", "complete", "reopen", "dismiss"].includes(action)) invalid("Unknown todo action");
      const row = tx.prepare("SELECT ownership,status FROM brain_shared_todos WHERE todo_id=?").get(id);
      if (!row) invalid("Todo not found");
      if (action === "claim") {
        if (row.status !== "open") invalid("Only open todos can be claimed");
        // A manual claim establishes ownership, not a roster identity for the original speaker.
        if (row.ownership !== "mine") tx.prepare(`UPDATE brain_shared_todos
          SET ownership='mine', assignee_person_id=NULL, assignee_name=NULL WHERE todo_id=?`).run(id);
      } else {
        const nextStatus = action === "complete" ? "done" : action === "dismiss" ? "dismissed" : "open";
        tx.prepare("UPDATE brain_shared_todos SET status=? WHERE todo_id=?").run(nextStatus, id);
      }
      dirty(tx);
      return todos(tx).find(t => t.todo_id === id)!;
    }),
    listTodos: (f) =>
      db.runInTransaction((tx) =>
        todos(tx).filter(
          (t) =>
            (!f.matter_id || t.matter_id === f.matter_id) &&
            (!f.ownership || t.ownership === f.ownership) &&
            (!f.status || t.status === f.status),
        ),
      ),
    importRoster: (format, content) => db.runInTransaction((tx) => importPeople(tx, format, content)),
    searchRoster: (q) => db.runInTransaction((tx) => people(tx, q)),
    listPendingMemories: () =>
      db.runInTransaction((tx) =>
        tx
          .prepare("SELECT * FROM brain_pending_memories WHERE status='pending' ORDER BY created_at,candidate_id")
          .all()
          .map(candidate),
      ),
    confirmMemoryCandidate: (id) => decide(id, "confirmed"),
    rejectMemoryCandidate: (id) => decide(id, "rejected"),
    markSourcesExpiredInTx: (tx, refs: SourceRef[]) => {
      let count = 0;
      for (const table of [
        "brain_matter_fields",
        "brain_matter_field_history",
        "brain_member_profiles",
        "brain_shared_todos",
      ]) {
        const stmt = tx.prepare(`UPDATE ${table} SET evidence_status='expired_after_retention'
          WHERE source_namespace=? AND source_record_id=? AND evidence_status='active'`);
        for (const ref of refs) count += Number(stmt.run(ref.namespace, ref.record_id).changes);
      }
      if (count) dirty(tx);
    },
    getGroupLocalView: (key) => db.runInTransaction((tx) => localView(tx, key)),
  };
}
