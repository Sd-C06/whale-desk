import {
  assertId, assertSourceRef, assertText, invalid, nowUtcIso, systemClock, toBeijingDate,
  type CoordThreadStatus, type Clock, type GroupLocalView, type LedgerQueryService, type MatterConflict, type MatterDetail,
  type OwnerDecision, type OwnerDecisionResult, type PendingMemory, type RosterPerson, type SharedTodo,
  type SourceRef, type SqliteTx, type StateDb,
} from "../../index.js";
import { referencesAny } from "./memory.js";
import { FakeRows } from "./store.js";

export interface LedgerSeed {
  matters?: MatterDetail[];
  conflicts?: MatterConflict[];
  todos?: SharedTodo[];
  people?: RosterPerson[];
  pending_memories?: PendingMemory[];
  local_views?: GroupLocalView[];
}
function csvRows(content: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    if (c === '"') {
      if (quoted && content[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (c === "," && !quoted) { row.push(cell); cell = ""; }
    else if (c === "\n" && !quoted) { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (quoted) invalid("Unclosed CSV quote");
  if (cell || row.length) { row.push(cell.replace(/\r$/, "")); rows.push(row); }
  const header = rows.shift() ?? [];
  return rows.map(cells => Object.fromEntries(header.map((field, i) => [field, cells[i]])));
}
export class InMemoryLedgerReferenceFake implements LedgerQueryService {
  private readonly db: StateDb;
  private readonly clock: Clock;
  private readonly matters: FakeRows<MatterDetail>;
  private readonly conflicts: FakeRows<MatterConflict>;
  private readonly todos: FakeRows<SharedTodo>;
  private readonly people: FakeRows<RosterPerson>;
  private readonly memories: FakeRows<PendingMemory>;
  private readonly thread: FakeRows<CoordThreadStatus>;
  getCoordThreadStatus() { return this.db.runInTransaction(tx => this.thread.get(tx, "1")!); }
  resetCoordThread() {
    return this.db.runInTransaction(tx => {
      const prior = this.thread.get(tx, "1")!;
      const status = { ...prior, generation: prior.generation + 1, turn_count: 0, last_prompt_tokens: 0, rolled_at: nowUtcIso(this.clock) };
      this.thread.put(tx, "1", status);
      return status;
    });
  }
  private readonly locals: FakeRows<GroupLocalView>;
  constructor(opts: { state_db: StateDb; clock?: Clock; seed?: LedgerSeed }) {
    this.db = opts.state_db;
    this.clock = opts.clock ?? systemClock;
    this.thread = new FakeRows(this.db, "coord_thread");
    this.db.runInTransaction(tx => {
      if (!this.thread.get(tx, "1")) this.thread.put(tx, "1", {
        generation: 1, rolled_at: nowUtcIso(this.clock), turn_count: 0, last_prompt_tokens: 0, max_turns: 24, max_prompt_tokens: 28000,
      });
    });
    this.matters = new FakeRows(this.db, "matters");
    this.conflicts = new FakeRows(this.db, "conflicts");
    this.todos = new FakeRows(this.db, "todos");
    this.people = new FakeRows(this.db, "people");
    this.memories = new FakeRows(this.db, "candidates");
    this.locals = new FakeRows(this.db, "local_views");
    const seed = opts.seed ?? {};
    this.db.runInTransaction(tx => {
      for (const v of seed.matters ?? []) this.matters.put(tx, v.matter_id, v);
      for (const v of seed.conflicts ?? []) this.conflicts.put(tx, v.conflict_id, v);
      for (const v of seed.todos ?? []) this.todos.put(tx, v.todo_id, v);
      for (const v of seed.people ?? []) this.people.put(tx, v.person_id, v);
      for (const v of seed.pending_memories ?? []) this.memories.put(tx, v.candidate_id, v);
      for (const v of seed.local_views ?? []) this.locals.put(tx, v.scope_key, v);
    });
  }
  getDailyOverview(day: string) {
    return this.db.runInTransaction(tx => {
      const matters = this.matters.list(tx).filter(m => m.board_visible && toBeijingDate(m.updated_at) === day);
      const ids = new Set(matters.map(m => m.matter_id));
      return { biz_date_bj: day, matters, todos: this.todos.list(tx).filter(t => t.due_at && toBeijingDate(t.due_at) === day),
        conflicts: this.conflicts.list(tx).filter(c => c.status === "open" && ids.has(c.matter_id)) };
    });
  }
  listMatters(f: Parameters<LedgerQueryService["listMatters"]>[0]) {
    return this.db.runInTransaction(tx => this.matters.list(tx).filter(m => m.board_visible
      && (!f.group_id || f.group_id === m.group_id) && (!f.status || f.status === m.status)
      && (!f.q || [m.title, ...m.aliases].some(title => title.includes(f.q!)))));
  }
  getMatterDetail(id: string) { return this.db.runInTransaction(tx => this.matters.get(tx, id)); }
  listConflicts(status?: MatterConflict["status"]) {
    return this.db.runInTransaction(tx => this.conflicts.list(tx).filter(c => !status || c.status === status));
  }
  applyOwnerDecision(d: OwnerDecision): OwnerDecisionResult {
    if (!d.matter_id && !d.title) invalid("Specify matter_id or title");
    assertSourceRef(d.source_ref);
    return this.db.runInTransaction(tx => {
      const candidates = this.matters.list(tx).filter(m => (!d.group_id || m.group_id === d.group_id)
        && (d.matter_id ? m.matter_id === d.matter_id : [m.title, ...m.aliases].some(n => n.includes(d.title!))));
      if (!candidates.length) return { status: "not_found" };
      if (candidates.length > 1) return { status: "ambiguous", code: "AMBIGUOUS_TARGET", candidates };
      const matter = candidates[0];
      matter.fields = matter.fields.filter(f => f.field_name !== d.field_name);
      matter.fields.push({ field_name: d.field_name, value: d.value, source_ref: d.source_ref, confidence_level: "owner_confirmed", evidence_status: "active" });
      matter.updated_at = nowUtcIso(this.clock);
      this.matters.put(tx, matter.matter_id, matter);
      for (const c of this.conflicts.list(tx)) {
        if (c.matter_id === matter.matter_id && c.field_name === d.field_name) this.conflicts.put(tx, c.conflict_id, { ...c, status: "resolved" });
      }
      return { status: "applied", matter };
    });
  }
  listTodos(f: Parameters<LedgerQueryService["listTodos"]>[0]) {
    return this.db.runInTransaction(tx => this.todos.list(tx).filter(t => (!f.matter_id || t.matter_id === f.matter_id)
      && (!f.ownership || f.ownership === t.ownership) && (!f.status || f.status === t.status)));
  }
  importRoster(format: "csv" | "json", content: string) {
    let rows: unknown;
    try { rows = format === "json" ? JSON.parse(content) : csvRows(content); } catch { invalid("Malformed roster"); }
    if (!Array.isArray(rows)) invalid("Expected roster rows");
    return this.db.runInTransaction(tx => {
      for (const row of rows) {
        if (!row || typeof row !== "object") invalid("Invalid roster row");
        assertId("person", row.person_id);
        assertText(row.display_name, "display_name");
        assertText(row.org_name, "org_name");
        const flag = row.is_owner;
        if (![true, false, "true", "false", "1", "0", undefined].includes(flag)) invalid("Invalid owner flag");
        const person: RosterPerson = { ...this.people.get(tx, row.person_id), person_id: row.person_id,
          display_name: row.display_name, org_name: row.org_name, is_owner: flag === true || flag === "true" || flag === "1" };
        if (format === "json") {
          for (const field of ["identities", "roles", "facts"] as const) {
            if (row[field] === undefined) continue;
            if (!Array.isArray(row[field])) invalid("Invalid roster " + field);
            person[field] = row[field];
          }
        }
        this.people.put(tx, row.person_id, person);
      }
      return { imported_count: rows.length };
    });
  }
  searchRoster(q: string) { return this.db.runInTransaction(tx => this.people.list(tx).filter(p => p.display_name.includes(q))); }
  listPendingMemories() { return this.db.runInTransaction(tx => this.memories.list(tx).filter(m => m.status === "pending")); }
  private decideCandidate(id: string, status: "confirmed" | "rejected") {
    return this.db.runInTransaction(tx => {
      const candidate = this.memories.get(tx, id);
      if (!candidate || (candidate.status !== "pending" && candidate.status !== status)) invalid("Candidate unavailable");
      candidate.status = status;
      candidate.decided_at ??= nowUtcIso(this.clock);
      this.memories.put(tx, id, candidate);
      return candidate;
    });
  }
  confirmMemoryCandidate(id: string) { return this.decideCandidate(id, "confirmed"); }
  rejectMemoryCandidate(id: string) { return this.decideCandidate(id, "rejected"); }
  markSourcesExpiredInTx(tx: SqliteTx, refs: SourceRef[]) {
    for (const m of this.matters.list(tx)) {
      for (const field of m.fields) if (referencesAny(field.source_ref, refs)) field.evidence_status = "expired_after_retention";
      this.matters.put(tx, m.matter_id, m);
    }
    for (const t of this.todos.list(tx)) {
      if (referencesAny(t.source_ref, refs)) this.todos.put(tx, t.todo_id, { ...t, evidence_status: "expired_after_retention" });
    }
    for (const person of this.people.list(tx)) {
      if (!person.facts?.some(f => referencesAny(f.source_ref, refs))) continue;
      for (const fact of person.facts) if (referencesAny(fact.source_ref, refs)) fact.evidence_status = "expired_after_retention";
      this.people.put(tx, person.person_id, person);
    }
  }
  getGroupLocalView(key: string) {
    return this.db.runInTransaction(tx => this.locals.get(tx, key) ?? { scope_key: key, projects: [] });
  }
}
