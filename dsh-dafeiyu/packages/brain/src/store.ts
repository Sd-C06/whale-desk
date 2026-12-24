import {
  assertUrgentOwnerEvent,
  invalid,
  type BrainChanges,
  type DailyOverview,
  type GroupLocalView,
  type Matter,
  type MatterDetail,
  type MatterField,
  type MatterConflict,
  type SharedTodo,
  type SourceRef,
  type PendingMemory,
  type SqliteTx,
  type UrgentOwnerEvent,
} from "@dafeiyu/contracts";
import { dirty, id, json, refsUnique, type Row } from "./shared.js";
export type Authority = MatterField["confidence_level"] | "ocr_unverified";
export type RankedField = MatterField & {
  authority?: Authority; intent?: "old_notice" | "objection" | "reschedule" | "list";
};
export function empty(): BrainChanges {
  return { matters: [], conflicts: [], todos: [], local_views: [], pending_memories: [], notifications: [] };
}
// Older rows could carry an active header and a selected cancelled field. Project this consistently
// without rewriting the historical ledger or loading the full field history for each overview row.
const matterQuery = `SELECT m.*,
  EXISTS(SELECT 1 FROM brain_matter_fields f WHERE f.matter_id=m.matter_id
    AND f.field_name='status' AND f.value_json='"cancelled"') AS cancelled_field,
  EXISTS(SELECT 1 FROM brain_matter_fields f JOIN brain_matter_field_history h
    USING (matter_id,field_name,source_namespace,source_record_id)
    WHERE f.matter_id=m.matter_id AND h.intent='reschedule'
      AND f.field_name IN ('date','start_time','entry_time','location')) AS moved
  FROM brain_shared_matters m`;
function matterRow(r: Row): Matter {
  const cancelled = r.status === "cancelled" || !!r.cancelled_field;
  return {
    matter_id: String(r.matter_id),
    group_id: String(r.group_id),
    title: String(r.title),
    aliases: json(r.aliases_json),
    category: String(r.category),
    status: cancelled ? "cancelled" : r.status as Matter["status"],
    summary: cancelled ? "已取消，原安排仅供回查" : String(r.summary),
    ...(cancelled ? { schedule_status: "cancelled" } : r.moved ? { schedule_status: "rescheduled" } : {}),
    board_visible: Boolean(r.board_visible),
    updated_at: String(r.updated_at),
  };
}
export function matters(tx: SqliteTx, group?: string): Matter[] {
  return tx
    .prepare(
      matterQuery + " WHERE board_visible=1 AND (? IS NULL OR group_id=?) ORDER BY group_id,title,matter_id",
    )
    .all(group ?? null, group ?? null)
    .map(matterRow);
}
export function rankedFields(tx: SqliteTx, matterId: string): RankedField[] {
  return tx
    .prepare("SELECT * FROM brain_matter_fields WHERE matter_id=? ORDER BY field_name")
    .all(matterId)
    .map(r => ({ ...fieldRow(r), authority: r.confidence_level as Authority }));
}
function fieldRow(r: Row): MatterField {
  return {
    field_name: String(r.field_name), value: json(r.value_json),
    confidence_level: (r.confidence_level === "ocr_unverified" ? "tentative" : r.confidence_level) as MatterField["confidence_level"],
    source_ref: json(r.source_ref), evidence_status: r.evidence_status as MatterField["evidence_status"],
  };
}
function historyRow(r: Row) {
  return { ...fieldRow(r), ...(r.intent != null && { intent: String(r.intent) }) };
}

// The board needs current fields and the sources for moves and open disputes, never the whole detail graph.
export function boardEvidence(tx: SqliteTx, day: DailyOverview) {
  if (!day.matters.length) return [];
  const ids = JSON.stringify(day.matters.map(m => m.matter_id));
  const byMatter = (r: Row) => String(r.matter_id);
  const fields = Map.groupBy(tx.prepare(`SELECT * FROM brain_matter_fields
    WHERE matter_id IN (SELECT value FROM json_each(?)) ORDER BY matter_id,field_name`).all(ids), byMatter);
  const refs = day.conflicts.flatMap(c => c.source_refs.map(r => [c.matter_id, r.namespace, r.record_id, r.revision]));
  const history = Map.groupBy(tx.prepare(`SELECT * FROM brain_matter_field_history
    WHERE matter_id IN (SELECT value FROM json_each(?)) AND (intent='reschedule' OR
      (matter_id,source_namespace,source_record_id,json_extract(source_ref,'$.revision')) IN
      (SELECT value->>0,value->>1,value->>2,value->>3 FROM json_each(?)))
    ORDER BY matter_id,json_extract(source_ref,'$.occurred_at'),rowid`).all(ids, JSON.stringify(refs)), byMatter);
  return day.matters.map(({ matter_id }) => ({ matter_id, fields: (fields.get(matter_id) ?? []).map(fieldRow),
    history: (history.get(matter_id) ?? []).map(historyRow) }));
}
export function detail(tx: SqliteTx, matterId: string): MatterDetail | null {
  const row = tx.prepare(matterQuery + " WHERE m.matter_id=?").get(matterId);
  if (!row) return null;
  const fields = rankedFields(tx, matterId).map(({ authority, ...field }) => field);
  const field_history = tx.prepare(`SELECT * FROM brain_matter_field_history WHERE matter_id=?
    ORDER BY json_extract(source_ref,'$.occurred_at'),rowid`).all(matterId).map(historyRow);
  const related = todos(tx, matterId);
  const refs = tx.prepare(`SELECT namespace,record_id,revision FROM brain_project_sources
    WHERE matter_id=? ORDER BY rowid`).all(matterId).map(r => ({
      namespace: String(r.namespace), record_id: String(r.record_id), revision: Number(r.revision),
    }));
  const candidate_sources = refsUnique([...refs, ...field_history.map(f => f.source_ref), ...related.map(t => t.source_ref)]);
  return { ...matterRow(row), fields, field_history, candidate_sources, todos: related };
}
export function conflicts(tx: SqliteTx): MatterConflict[] {
  return tx
    .prepare("SELECT * FROM brain_matter_conflicts ORDER BY conflict_id")
    .all()
    .map((r) => ({
      conflict_id: String(r.conflict_id),
      matter_id: String(r.matter_id),
      field_name: String(r.field_name),
      description: String(r.description),
      source_refs: json(r.source_refs_json),
      status: r.status as MatterConflict["status"],
    }));
}
export function todos(tx: SqliteTx, matterId?: string): SharedTodo[] {
  return tx
    .prepare("SELECT * FROM brain_shared_todos WHERE (? IS NULL OR matter_id=?) ORDER BY todo_id")
    .all(matterId ?? null, matterId ?? null)
    .map((r) => ({
      todo_id: String(r.todo_id),
      matter_id: r.matter_id as string | null,
      ownership: r.ownership === "team" ? "organization" : "mine",
      ...(r.assignee_name != null && { assignee_name: String(r.assignee_name) }),
      assignee_person_id: r.assignee_person_id as string | null,
      title: String(r.title),
      due_at: r.due_at as string | null,
      priority: r.priority as SharedTodo["priority"],
      status: r.status as SharedTodo["status"],
      source_ref: json(r.source_ref),
      evidence_status: r.evidence_status as SharedTodo["evidence_status"],
    }));
}
export function candidate(r: Row): PendingMemory {
  return {
    candidate_id: String(r.candidate_id),
    matter_id: String(r.matter_id),
    category: r.category as PendingMemory["category"],
    content: String(r.content),
    reason: String(r.reason),
    source_refs: json(r.source_refs_json),
    status: r.status as PendingMemory["status"],
    created_at: String(r.created_at),
    decided_at: r.decided_at as string | null,
  };
}
export function localView(tx: SqliteTx, key: string): GroupLocalView {
  return {
    scope_key: key,
    projects: tx
      .prepare("SELECT * FROM brain_group_local_projects WHERE scope_key=? ORDER BY project_slug")
      .all(key)
      .map((r) => ({
        project_slug: String(r.project_slug),
        title: String(r.title),
        summary: String(r.summary),
        source_refs: json(r.source_refs_json),
      })),
  };
}

function fieldArgs(mid: string, f: RankedField) {
  return [
    mid,
    f.field_name,
    f.source_ref.namespace,
    f.source_ref.record_id,
    JSON.stringify(f.value),
    f.authority ?? f.confidence_level,
    JSON.stringify(f.source_ref),
    f.evidence_status,
  ] as const;
}
export function rememberField(tx: SqliteTx, mid: string, f: RankedField) {
  tx.prepare("INSERT OR IGNORE INTO brain_matter_field_history VALUES (?,?,?,?,?,?,?,?,?)").run(
    ...fieldArgs(mid, f), f.intent ?? null,
  );
}
export function saveField(tx: SqliteTx, mid: string, f: RankedField) {
  tx.prepare(
    `INSERT INTO brain_matter_fields (matter_id,field_name,source_namespace,source_record_id,value_json,confidence_level,source_ref,evidence_status)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(matter_id,field_name) DO UPDATE SET value_json=excluded.value_json,
    confidence_level=excluded.confidence_level,source_namespace=excluded.source_namespace,source_record_id=excluded.source_record_id,
    source_ref=excluded.source_ref,evidence_status=excluded.evidence_status`,
  ).run(...fieldArgs(mid, f));
}
export function review(m: Matter, refs: SourceRef[], at: string): PendingMemory {
  return {
    candidate_id: id("mc_", m.matter_id, "activity_review"),
    matter_id: m.matter_id,
    category: "activity_review",
    content: `《${m.title}》活动复盘：${m.summary}`,
    reason: "活动已完结，待主人确认复盘",
    source_refs: refsUnique(refs),
    status: "pending",
    created_at: at,
    decided_at: null,
  };
}
function notification(tx: SqliteTx, e: UrgentOwnerEvent, at: string) {
  assertUrgentOwnerEvent(e);
  return tx
    .prepare(
      `INSERT INTO notify_owner_notifications(notification_id,event_id,version,urgency,matter_id,reason,summary_json,
    fallback_body,dispatch_status,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?,'pending',?,?)
    ON CONFLICT(event_id,version) DO NOTHING`,
    )
    .run(
      id("nt_", e.event_id, e.version),
      e.event_id,
      e.version,
      e.urgency,
      e.matter_id,
      e.reason,
      JSON.stringify({ summary: e.summary, source_refs: e.source_refs }),
      e.fallback_body,
      e.expires_at,
      at,
    ).changes;
}
export function persist(tx: SqliteTx, c: BrainChanges, at: string, recordHistory = true) {
  for (const m of c.matters) {
    const saved = tx
      .prepare(
        `INSERT INTO brain_shared_matters VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(matter_id) DO UPDATE SET
      title=excluded.title,aliases_json=excluded.aliases_json,status=excluded.status,summary=excluded.summary,
      board_visible=excluded.board_visible,updated_at=excluded.updated_at WHERE group_id=excluded.group_id`,
      )
      .run(
        m.matter_id,
        m.group_id,
        m.title,
        JSON.stringify(m.aliases),
        m.category,
        m.status,
        m.summary,
        Number(m.board_visible),
        m.updated_at,
      );
    if (!saved.changes) invalid("Matter id belongs to another workspace group");
    for (const f of m.fields) {
      if (recordHistory) rememberField(tx, m.matter_id, f);
      saveField(tx, m.matter_id, f);
    }
  }
  for (const cft of c.conflicts)
    tx.prepare(
      `INSERT INTO brain_matter_conflicts VALUES (?,?,?,?,?,?) ON CONFLICT(conflict_id)
    DO UPDATE SET description=excluded.description,source_refs_json=excluded.source_refs_json,status=excluded.status`,
    ).run(
      cft.conflict_id,
      cft.matter_id,
      cft.field_name,
      cft.description,
      JSON.stringify(cft.source_refs),
      cft.status,
    );
  for (const m of c.matters) if (m.status === "cancelled" && m.fields.some(f => f.field_name === "status"))
    tx.prepare(`UPDATE brain_matter_conflicts SET status='resolved' WHERE matter_id=? AND status='open'
      AND field_name IN ('start_time','entry_time','date','location','status')`).run(m.matter_id);
  for (const t of c.todos)
    tx.prepare(
      `INSERT INTO brain_shared_todos(todo_id,matter_id,ownership,assignee_person_id,title,due_at,priority,
    status,source_namespace,source_record_id,source_ref,evidence_status,assignee_name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
    ).run(
      t.todo_id,
      t.matter_id,
      t.ownership === "mine" ? "mine" : "team",
      t.assignee_person_id,
      t.title,
      t.due_at,
      t.priority,
      t.status,
      t.source_ref.namespace,
      t.source_ref.record_id,
      JSON.stringify(t.source_ref),
      t.evidence_status,
      t.assignee_name ?? null,
    );
  for (const v of c.local_views)
    for (const p of v.projects) {
      const prior = tx
        .prepare("SELECT source_refs_json FROM brain_group_local_projects WHERE scope_key=? AND project_slug=?")
        .get(v.scope_key, p.project_slug);
      const refs = refsUnique([...(prior ? json<SourceRef[]>(prior.source_refs_json) : []), ...p.source_refs]);
      tx.prepare(
        `INSERT INTO brain_group_local_projects VALUES (?,?,?,?,?) ON CONFLICT(scope_key,project_slug)
      DO UPDATE SET title=excluded.title,summary=excluded.summary,source_refs_json=excluded.source_refs_json`,
      ).run(v.scope_key, p.project_slug, p.title, p.summary, JSON.stringify(refs));
    }
  for (const m of c.pending_memories)
    tx.prepare(
      `INSERT OR IGNORE INTO brain_pending_memories
    (candidate_id,matter_id,category,content,reason,source_refs_json,status,created_at,decided_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(
      m.candidate_id,
      m.matter_id,
      m.category,
      m.content,
      m.reason,
      JSON.stringify(m.source_refs),
      m.status,
      m.created_at,
      m.decided_at,
    );
  const inserted = c.notifications.filter((e) => notification(tx, e, at));
  if (
    c.matters.length ||
    c.todos.length ||
    c.local_views.length ||
    c.conflicts.length ||
    c.pending_memories.length
  )
    dirty(tx);
  return inserted;
}
