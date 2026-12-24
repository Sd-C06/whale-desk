import { createHash } from "node:crypto";
import {
  type BrainChanges,
  type GroupNotes,
  type LlmCaller,
  type Matter,
  type MatterConflict,
  type MatterDetail,
  type ProcessingBudget,
  type CoordThreadStatus,
  type SourceRef,
  type SharedTodo,
  type SqliteTx,
  type StateDb,
  type UrgentOwnerEvent,
} from "@dafeiyu/contracts";
import { appendTurn, coordinate, projectKey, type RouteChoice, type Turn } from "./coord-thread.js";
import { callJson, hasProjectEvidence, supportsName, type DomainHint, type Notes, type Project } from "./extractor.js";
import { completed } from "./ledger.js";
import { timingConflict } from "./timing.js";
import { observeSpeaker, putFact } from "./roster.js";
import { id, refsUnique } from "./shared.js";
import {
  empty,
  matters,
  persist,
  rankedFields,
  rememberField,
  review,
  todos,
  type Authority,
  type RankedField,
} from "./store.js";

const rank: Record<Authority, number> = {
  ocr_unverified: 0,
  tentative: 1,
  group_confirmed: 2,
  authorized_role: 3,
  owner_confirmed: 4,
};
const normalize = (name: string) => name.trim().normalize("NFKC").toLowerCase();
const hard = (name: string) => /time|date|venue|location|place|status|时间|日期|地点|状态/i.test(name);
const display = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
function sameRoom(a: unknown, b: unknown) {
  const parse = (v: unknown) => /^(.*?)(?:room)?(\d{2,5})(?:室|教室)?(?:[/,。…].*)?$/.exec(normalize(display(v)).replace(/\s/g, ""));
  const left = parse(a), right = parse(b);
  return left && right && left[2] === right[2] && (!left[1] || !right[1] || left[1] === right[1]);
}
const scheduleLabels: Record<string, string> = { date: "日期", start_time: "开场时间", entry_time: "进场时间", location: "地点" };
const keyFor = (ref: SourceRef) => JSON.stringify([ref.namespace, ref.record_id]);
type Decision = { candidates: string[]; selected: string | null };
type Routing = { domains: DomainHint[]; routes: Map<string, RouteChoice> };
type Advice = { routing?: Routing; decisions: Map<string, Decision>; explanations: Map<string, string> };
type Work = { note: Notes; project: Project; target: string; local: boolean; ambiguous?: boolean };
type Compiled = { changes: BrainChanges; history: [string, RankedField][]; work: Work[] };
interface PreparedChanges extends BrainChanges {
  proposals?: { turn?: Turn; domains?: DomainHint[]; routes?: [string, RouteChoice][]; notes: Notes[]; decisions: [string, Decision][]; explanations: [string, string][] };
}
function normalizeNotes(n: GroupNotes): Notes {
  if ("projects" in n) return n as Notes;
  // Public GroupNotes has a single summary and no title. Use that as the local project label.
  return {
    ...n,
    group_name: n.group_id ?? "",
    display_name: n.scope_key,
    allow_urgent: true,
    allow_memory: true,
    projects: [
      {
        title: n.summary,
        aliases: [],
        summary: n.summary,
        refs: n.source_refs,
        fields: n.proposed_fields,
        todos: n.proposed_todos,
        observations: [],
      },
    ],
  };
}
function candidates(board: Matter[], project: Project) {
  const title = normalize(project.title),
    aliases = project.aliases.map(normalize);
  const matching = board.filter(
    (m) => [m.title, ...m.aliases].some((a) => normalize(a) === title) || aliases.includes(normalize(m.title)),
  );
  const active = matching.filter((m) => m.status === "active");
  const pool = active.length ? active : matching;
  const exact = pool.filter((m) => normalize(m.title) === title);
  return exact.length ? exact : pool;
}
function shell(mid: string, n: Notes, p: Project, at: string): Matter {
  return {
    matter_id: mid,
    group_id: n.group_id!,
    title: p.title,
    aliases: p.aliases,
    category: "activity",
    status: "active",
    summary: p.summary,
    board_visible: true,
    updated_at: at,
  };
}
function resolveDomain(note: Notes, project: Project, board: Matter[], routing: Routing) {
  const hints = note.group_ids ?? (note.group_id ? [note.group_id] : []);
  const suggested = routing.routes.get(projectKey(note, project));
  const evidence = normalize(project.evidence?.join(" ") ?? project.summary);
  const named = routing.domains.filter(d => evidence.includes(normalize(d.name)));
  const active = board.filter(m => m.status === "active");
  const matching = candidates(active, project);
  const followup = suggested?.target_title ?? board.find(m => m.matter_id === suggested?.matter_id)?.title;
  const linked = !matching.length && followup ? candidates(active, { ...project, title: followup, aliases: [] }) : matching;
  const groups = [...new Set(linked.map(m => m.group_id))];
  const namedGroup = named.length === 1 ? named[0].group_id : null;
  const defaultGroup = hints.length === 1 ? hints[0] : null;
  const crossDomain = suggested?.target_group_id && suggested.target_group_id !== defaultGroup;
  const ambiguous = groups.length > 1 && !namedGroup && (!defaultGroup || !groups.includes(defaultGroup) || crossDomain);
  // Re-evaluate current candidates during commit. Advice alone cannot resolve an unqualified cross-domain homonym.
  if (ambiguous) return { group: undefined, ambiguous: true };
  const selected = namedGroup ?? (suggested ? suggested.target_group_id : undefined);
  const fallback = defaultGroup ?? (groups.length === 1 && hints.length ? groups[0] : null);
  const target = !namedGroup && groups.length > 1 && defaultGroup ? defaultGroup
    : selected === undefined ? fallback : selected;
  const group = routing.domains.find(d => d.group_id === target);
  return { group, suggested: suggested?.target_group_id === target ? suggested : undefined,
    ambiguous: !group && (hints.length > 1 || !!target) };
}
// A stale model suggestion must not close another event's conflicts. Only split when the
// cancellation summary and independent messages name the same event, with no old name cited.
function cancellationTitle(p: Project, prior: Matter) {
  if (!p.fields.some(f => f.field_name === "status" && f.value === "cancelled" && f.intent !== "old_notice")) return;
  const title = /^([^，。！？：、\s]{3,48}?)(?:现已取消|已取消|取消了)/u.exec(p.summary)?.[1];
  if (!title || /^(?:该|本次|此次|原定|这个)/.test(title)) return;
  const evidence = p.evidence ?? [];
  if ([prior.title, ...prior.aliases].some(name => name && evidence.some(text => normalize(text).includes(normalize(name))))) return;
  if (evidence.filter(text => text.includes(title)).length >= 2) return title;
}
function route(tx: SqliteTx, notes: Notes[], advice: Advice, at: string) {
  const board = matters(tx),
    work: Work[] = [];
  const questions: { key: string; note: Notes; project: Project; matches: Matter[] }[] = [];
  const applied = tx.prepare(`SELECT 1 FROM brain_project_sources s JOIN brain_shared_matters m USING(matter_id)
    WHERE m.group_id=? AND s.title_key=? AND s.namespace=? AND s.record_id=? AND s.revision=?`);
  for (const source of notes)
    for (const original of source.projects) {
      if (!hasProjectEvidence(original)) continue;
      let n = source, p = { ...original, aliases: original.aliases.filter(name => supportsName(original, name)) };
      let proposed: RouteChoice | undefined;
      if (advice.routing) {
        const { group, suggested, ambiguous } = resolveDomain(n, p, board, advice.routing);
        proposed = suggested;
        if (!group) {
          work.push({ note: { ...n, group_name: "", group_id: null, board_enabled: false }, project: p, target: "", local: true, ambiguous });
          continue;
        }
        if (group.group_id !== n.group_id) p = { ...p, fields: p.fields.map(f =>
          f.authority === "authorized_role" ? { ...f, authority: "group_confirmed", confidence_level: "group_confirmed" } : f) };
        n = { ...n, group_id: group.group_id, board_enabled: group.board_enabled, group_name: group.name };
      }
      if (!n.group_id || !n.board_enabled) {
        work.push({ note: n, project: p, target: "", local: true });
        continue;
      }
      const previous = board.find(m => m.group_id === n.group_id && (proposed?.matter_id
        ? m.matter_id === proposed.matter_id : normalize(m.title) === normalize(proposed?.target_title ?? p.title)));
      const distinct = previous && cancellationTitle(p, previous);
      if (distinct) {
        p = { ...p, title: distinct, aliases: [] };
        proposed = undefined;
      }
      if (
        p.refs.length &&
        p.refs.every((r) => applied.get(n.group_id, normalize(p.title), r.namespace, r.record_id, r.revision))
      )
        continue;
      const matches = candidates(
        board.filter((m) => m.group_id === n.group_id),
        p,
      );
      // A coordinator may echo a new project's own title in the follow-up field.
      // Accept it as new only when the source names it and no existing candidate matches.
      if (!matches.length && !proposed?.matter_id && proposed?.target_title &&
          normalize(proposed.target_title) === normalize(p.title) &&
          p.evidence?.some(text => normalize(text).includes(normalize(p.title)))) proposed = undefined;
      if (proposed?.matter_id || proposed?.target_title) {
        const eligible = matches.length ? matches : board.filter(m => m.group_id === n.group_id && m.status === "active");
        const targets = eligible.filter(m => proposed?.matter_id ? m.matter_id === proposed.matter_id
          : normalize(m.title) === normalize(proposed!.target_title!));
        if (targets.length !== 1) {
          work.push({ note: n, project: p, target: "", local: true, ambiguous: true });
          continue;
        }
        work.push({ note: n, project: p, target: targets[0].matter_id, local: false });
        continue;
      }
      const key = id("q_", n.scope_key, p.title, p.refs.map(keyFor));
      let mid = matches[0]?.matter_id;
      if (matches.length > 1) {
        const choice = advice.decisions.get(key),
          ids = matches.map((m) => m.matter_id).sort();
        if (
          !choice ||
          JSON.stringify(ids) !== JSON.stringify(choice.candidates) ||
          !ids.includes(choice.selected ?? "")
        ) {
          questions.push({ key, note: n, project: p, matches });
          work.push({ note: n, project: p, target: "", local: true, ambiguous: !!advice.routing });
          continue;
        }
        mid = choice.selected!;
      }
      if (!mid) {
        mid = id("mt_", n.group_id, normalize(p.title), p.refs[0]?.namespace, p.refs[0]?.record_id);
        board.push(shell(mid, n, p, at));
      }
      work.push({ note: n, project: p, target: mid, local: false });
    }
  return { work, questions };
}
type Alert = { reason: UrgentOwnerEvent["reason"]; text: string; refs: SourceRef[] };
function aggregate(m: Matter, alerts: Alert[], sources: SourceRef[], at: string): UrgentOwnerEvent {
  const reason = alerts.some((a) => a.reason === "old_notice_conflict")
    ? "old_notice_conflict"
    : alerts.some((a) => a.reason === "matter_conflict")
      ? "matter_conflict"
      : "urgent_change";
  const refs = refsUnique([...alerts.flatMap((a) => a.refs), ...sources]).sort((a, b) =>
    keyFor(a).localeCompare(keyFor(b)),
  );
  const summary = [...new Set(alerts.map((a) => a.text))].sort().join("；");
  const crossGroupConflict = reason === "matter_conflict" && alerts.some(alert =>
    alert.reason === "matter_conflict" && new Set(alert.refs.map(ref => ref.scope_key).filter(Boolean)).size > 1);
  return {
    event_id: id("nt_", m.matter_id, reason, refs.map(keyFor)),
    version: 1,
    matter_id: m.matter_id,
    reason,
    urgency: crossGroupConflict ? "urgent" : "attention",
    summary,
    fallback_body: `【${crossGroupConflict ? "紧急" : "待关注"}】《${m.title}》\n${summary}\n关联来源 ${refs.length} 条，请在活动台账核对。`,
    source_refs: refs,
    expires_at: new Date(Date.parse(at) + 86400_000).toISOString(),
  };
}
function todoKey(t: SharedTodo) {
  return JSON.stringify([normalize(t.title), t.ownership, t.assignee_person_id, t.assignee_name,
    t.due_at, t.priority]);
}
function readUrgentRulesInTx(tx: SqliteTx) {
  const defaults = {
    enabled: true,
    notify_model_urgent: true,
    notify_high_priority_todo: true,
    notify_schedule_change: true,
  };
  const has = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_settings'").get();
  if (!has) return defaults;
  const row = tx.prepare("SELECT value_json FROM plugin_settings WHERE key='urgent_rules'").get();
  if (!row) return defaults;
  try {
    const parsed = JSON.parse(String(row.value_json)) as Record<string, unknown>;
    return {
      enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : true,
      notify_model_urgent: typeof parsed.notify_model_urgent === "boolean" ? parsed.notify_model_urgent : true,
      notify_high_priority_todo: typeof parsed.notify_high_priority_todo === "boolean" ? parsed.notify_high_priority_todo : true,
      notify_schedule_change: typeof parsed.notify_schedule_change === "boolean" ? parsed.notify_schedule_change : true,
    };
  } catch {
    return defaults;
  }
}
function fastWatchEventId(namespace: string, recordId: string) {
  return "nt_fast_" + createHash("sha256").update(JSON.stringify([namespace, recordId])).digest("hex").slice(0, 24);
}
function compile(tx: SqliteTx, notes: Notes[], advice: Advice, at: string): Compiled {
  const { work } = route(tx, notes, advice, at);
  const urgentRules = readUrgentRulesInTx(tx);
  const changes = empty(),
    history: Compiled["history"] = [];
  const boards = matters(tx);
  const byMatter = Map.groupBy(
    work.filter((w) => !w.local),
    (w) => w.target,
  );
  for (const w of work.filter((w) => w.local)) {
    if (advice.routing) changes.todos.push(...w.project.todos.filter(t => t.ownership === "mine").map(t => ({ ...t, matter_id: null })));
    if (w.ambiguous && w.note.allow_urgent) {
      const summary = "《" + w.project.title + "》的归属待确认";
      changes.notifications.push({ event_id: id("nt_", projectKey(w.note, w.project), "ambiguous"), version: 1,
        reason: "matter_conflict", urgency: "attention", matter_id: null, summary, fallback_body: summary,
        source_refs: w.project.refs, expires_at: new Date(Date.parse(at) + 86400_000).toISOString() });
    }
    changes.local_views.push({
      scope_key: w.note.scope_key,
      projects: [
        {
          project_slug: id("proj_", w.note.scope_key, normalize(w.project.title)),
          title: w.project.title,
          summary: w.project.summary,
          source_refs: w.project.refs,
        },
      ],
    });
  }
  for (const [mid, items] of byMatter) {
    const { note, project } = items[0],
      prior = boards.find((m) => m.matter_id === mid);
    const m: MatterDetail = { ...(prior ?? shell(mid, note, project, at)), fields: [], updated_at: at };
    const current = new Map(rankedFields(tx, mid).map((f) => [f.field_name, f]));
    const edits = new Map<string, RankedField>(),
      seen = new Set<string>(),
      alerts: Alert[] = [];
    const sources: SourceRef[] = [];
    const openTasks = new Set(prior && items.some(w => w.project.todos.length)
      ? todos(tx, mid).filter(t => t.status === "open").map(todoKey) : []);
    const lookup = tx.prepare(
      `SELECT 1 FROM brain_matter_field_history WHERE matter_id=? AND field_name=? AND source_namespace=? AND source_record_id=?`,
    );
    for (const { note: n, project: p } of items) {
      const names = supportsName(p, p.title) ? [...p.aliases, p.title] : p.aliases;
      m.aliases = [...new Set([...m.aliases, ...names])].filter(
        (a) => normalize(a) !== normalize(m.title),
      );
      if (n.allow_urgent) sources.push(...p.refs);
      for (const t of p.todos) {
        const key = todoKey(t);
        if (openTasks.has(key)) continue;
        openTasks.add(key);
        changes.todos.push({ ...t, matter_id: mid });
      }
    }
    // Conversation scheduling order can put the revision before the original.
    // Use source times for this batch only. Equal timestamps retain input order.
    const fields = items.flatMap(({ note, project }) => project.fields.map(field => ({ note, field })));
    if (fields.every(({ field }) => field.source_ref.occurred_at)) {
      fields.sort((a, b) => Date.parse(a.field.source_ref.occurred_at!) - Date.parse(b.field.source_ref.occurred_at!));
    }
    for (const { note: n, field: f } of fields) {
      const ref = f.source_ref,
        k = JSON.stringify([f.field_name, ref.namespace, ref.record_id]);
      if (seen.has(k) || lookup.get(mid, f.field_name, ref.namespace, ref.record_id)) continue;
      seen.add(k);
      history.push([mid, f]);
      const old = current.get(f.field_name);
      const prev = old ? rank[old.authority ?? old.confidence_level] : -1,
        incoming = rank[f.authority ?? f.confidence_level];
      const different = old && normalize(display(old.value)) !== normalize(display(f.value));
      const later = (ref.occurred_at ?? "") >= (old?.source_ref.occurred_at ?? "");
      if (f.intent === "old_notice" && prev !== rank.owner_confirmed) continue;
      const equivalent = different && f.field_name === "location" && sameRoom(old.value, f.value);
      if (equivalent && incoming <= prev) continue;
      if (f.intent === "list" && prev !== rank.owner_confirmed) {
        const values = [old?.value ?? [], f.value].flat();
        const merged = { ...f, value: [...new Map(values.map(v => [normalize(display(v)), v])).values()] };
        current.set(f.field_name, merged);
        edits.set(f.field_name, merged);
        continue;
      }
      const refs = old ? [old.source_ref, ref] : [ref];
      const movesSchedule = f.intent === "reschedule" && Object.hasOwn(scheduleLabels, f.field_name);
      const changesStatus = f.field_name === "status" && old?.value === "active" &&
        (completed(f.value) || f.value === "cancelled");
      const supersedes = (movesSchedule || changesStatus) && incoming >= prev && later;
      if (supersedes && movesSchedule && old && different && !equivalent && n.allow_urgent)
        alerts.push({ reason: "urgent_change", text: `安排已调整，${scheduleLabels[f.field_name]}改为 ${display(f.value)}`, refs });
      if (old && different && !equivalent && hard(f.field_name) && !supersedes) {
        const desc = `${n.display_name}的${f.field_name}为 ${display(f.value)}，当前记录为 ${display(old.value)}`;
        if (prev === rank.owner_confirmed && incoming < prev) {
          if (n.allow_urgent)
            alerts.push({
              reason: "old_notice_conflict",
              text: `${n.display_name}仍在发 ${display(f.value)}，与你确认的 ${display(old.value)} 不一致`,
              refs,
            });
        } else {
          const cid = id("cf_", mid, f.field_name, ...refs.map(keyFor).sort());
          const explanation = advice.explanations.get(mid);
          const c: MatterConflict = {
            conflict_id: cid,
            matter_id: mid,
            field_name: f.field_name,
            description: explanation ? desc + "。" + explanation : desc,
            source_refs: refs,
            status: "open",
          };
          changes.conflicts.push(c);
          if (n.allow_urgent) alerts.push({ reason: "matter_conflict", text: c.description, refs });
        }
        if (incoming <= prev || f.intent === "objection") continue;
      }
      if (f.intent === "objection" || f.intent === "old_notice") continue;
      if (
        incoming < prev ||
        (incoming === prev && (ref.occurred_at ?? "") < (old?.source_ref.occurred_at ?? ""))
      )
        continue;
      current.set(f.field_name, f);
      edits.set(f.field_name, f);
      if (f.field_name === "status")
        m.status = completed(f.value) ? "completed" : f.value === "cancelled" ? "cancelled" :
          f.value === "active" ? "active" : m.status;
    }
    if (m.status === "cancelled" && edits.has("status")) {
      const schedule = new Set(["start_time", "entry_time", "date", "location", "status"]);
      for (const c of changes.conflicts) if (c.matter_id === mid && schedule.has(c.field_name)) c.status = "resolved";
      alerts.splice(0, alerts.length);
      const cancelled = edits.get("status")!;
      if (items.some(w => w.note.allow_urgent && w.project.fields.includes(cancelled)))
        alerts.push({ reason: "urgent_change", text: "活动已取消，原安排不再执行", refs: [cancelled.source_ref] });
    }
    if (m.status !== "cancelled" && (edits.has("start_time") || edits.has("entry_time"))) {
      const conflict = timingConflict(tx, mid, [...current.values()]);
      if (conflict) {
        changes.conflicts.push(conflict);
        if (
          conflict.status === "open" &&
          items.some(
            (w) =>
              w.note.allow_urgent &&
              w.project.fields.some(
                (f) => edits.get(f.field_name) === f && ["entry_time", "start_time"].includes(f.field_name),
              ),
          )
        )
          alerts.push({ reason: "matter_conflict", text: conflict.description, refs: conflict.source_refs });
      }
    }
    m.fields = [...edits.values()];
    const summaryLabels: Record<string, string> = {
      date: "日期", start_time: "开始时间", entry_time: "入场时间", time: "时间",
      location: "地点", deadline: "截止时间", status: "状态", checklist: "清单",
      requirements: "要求", conclusion: "结论",
    };
    const humanValue = (field: string, value: unknown) => {
      const s = display(value);
      if (field === "status") {
        if (s === "active") return "进行中";
        if (s === "completed" || s === "done") return "已完成";
        if (s === "cancelled") return "已取消";
      }
      return s;
    };
    const latestProse = [...items].reverse().map(w => w.project.summary.trim()).find(Boolean) ?? "";
    const scheduleKeys = ["date", "start_time", "entry_time", "location", "deadline"];
    const scheduleParts = [...current.values()]
      .filter(f => scheduleKeys.includes(f.field_name))
      .map(f => {
        const val = humanValue(f.field_name, f.value);
        return { text: `${summaryLabels[f.field_name] ?? f.field_name} ${val}`, val };
      });
    const fallbackDetail = [...current.values()]
      .filter(f => !(f.field_name === "status" && display(f.value) === "active"))
      .map(f => `${summaryLabels[f.field_name] ?? f.field_name} ${humanValue(f.field_name, f.value)}`);
    if (m.status === "cancelled") m.summary = "已取消，原安排仅供回查";
    else if (latestProse) {
      const missing = scheduleParts.filter(p => !latestProse.includes(p.val)).map(p => p.text);
      m.summary = missing.length ? `${latestProse}（${missing.join("，")}）` : latestProse;
    } else if (fallbackDetail.length) m.summary = fallbackDetail.join("，");
    changes.matters.push(m);
    if (
      m.status === "completed" &&
      prior?.status !== "completed" &&
      items.some((w) => w.note.allow_memory && w.project.fields.some((f) => f === edits.get("status")))
    )
      changes.pending_memories.push(
        review(
          m,
          [...current.values()].map((f) => f.source_ref),
          at,
        ),
      );
    if (!urgentRules.enabled) alerts.splice(0, alerts.length);
    else if (!urgentRules.notify_schedule_change) {
      const kept = alerts.filter(a => a.reason !== "urgent_change" && a.reason !== "matter_conflict" && a.reason !== "old_notice_conflict");
      alerts.splice(0, alerts.length, ...kept);
    }
    if (urgentRules.enabled && urgentRules.notify_schedule_change && !alerts.length &&
        new Set(items.filter((w) => w.note.allow_urgent).map((w) => w.note.scope_key)).size > 1)
      alerts.push({ reason: "urgent_change", text: `多个群更新了活动：${m.summary}`, refs: sources });
    const allowUrgentTodos = items.filter((w) => w.note.allow_urgent).flatMap((w) => w.project.todos);
    if (urgentRules.enabled && urgentRules.notify_high_priority_todo && !alerts.length) {
      const urgentTodos = allowUrgentTodos.filter((t) => t.priority === "high");
      for (const task of urgentTodos) {
        alerts.push({
          reason: "urgent_change",
          text: (task.ownership === "mine" ? "紧急待办（我）" : "紧急待办（团队）") + " · " + task.title,
          refs: [task.source_ref],
        });
      }
      if (alerts.length) changes.notifications.push(aggregate(m, alerts, sources, at));
    } else if (alerts.length) {
      for (const task of allowUrgentTodos)
        alerts.push({
          reason: "urgent_change",
          text: (task.ownership === "mine" ? "我的待办" : "团队待办") + " · " + task.title,
          refs: [task.source_ref],
        });
      changes.notifications.push(aggregate(m, alerts, sources, at));
    }
  }
  if (urgentRules.enabled && urgentRules.notify_model_urgent) {
    const alreadyCoveredRefs = new Set(changes.notifications.flatMap(n => n.source_refs.map(keyFor)));
    const fastCheck = tx.prepare("SELECT 1 FROM notify_owner_notifications WHERE event_id=? LIMIT 1");
    for (const n of notes) {
      if (!n.allow_urgent || !n.urgent_alerts?.length) continue;
      for (const alert of n.urgent_alerts) {
        const refKey = keyFor(alert.source_ref);
        if (alreadyCoveredRefs.has(refKey)) continue;
        // Skip if 0-Token fast-watch already alerted for this exact message.
        if (fastCheck.get(fastWatchEventId(alert.source_ref.namespace, alert.source_ref.record_id))) continue;
        alreadyCoveredRefs.add(refKey);
        const bjTime = Number.isFinite(Date.parse(alert.occurred_at))
          ? new Date(Date.parse(alert.occurred_at) + 8 * 3_600_000).toISOString().slice(5, 16).replace("T", " ")
          : "";
        const speaker = alert.sender_name ? `${alert.sender_name}` : "群成员";
        const quotePart = alert.quote ? `\n原话：“${alert.quote}”` : "";
        const body = `【${alert.urgency === "urgent" ? "要紧消息" : "重点关注"}】「${n.display_name}」${speaker}：${alert.title}\n判定理由：${alert.reason}${quotePart}${bjTime ? `\n时间：北京时间 ${bjTime}` : ""}`;
        changes.notifications.push({
          event_id: id("nt_ai_", alert.source_ref.namespace, alert.source_ref.record_id),
          version: 1,
          matter_id: null,
          reason: "urgent_change",
          urgency: alert.urgency,
          summary: `${n.display_name} · ${alert.title}（${alert.reason}）`,
          fallback_body: body,
          source_refs: [alert.source_ref],
          expires_at: new Date(Date.parse(at) + 86400_000).toISOString(),
        });
      }
    }
  }
  return { changes, history, work };
}
export async function merge(
  db: StateDb,
  llm: LlmCaller,
  input: GroupNotes[],
  budget: ProcessingBudget,
  at: string,
  limits: Pick<CoordThreadStatus, "max_turns" | "max_prompt_tokens">,
) {
  const notes = input.map(normalizeNotes),
    advice: Advice = { decisions: new Map(), explanations: new Map() };
  const known = budget.listGroups?.() ?? notes.flatMap(n => n.related_domains ??
    (n.group_id ? [{ group_id: n.group_id, name: n.group_name, board_enabled: n.board_enabled, topic_kind: "general" }] : []));
  const unique = new Map(known.map(({ group_id, name, topic_kind, board_enabled }) =>
    [group_id, { group_id, name, topic_kind, board_enabled }]));
  const domains = [...unique.values()].sort((a,b) => a.group_id < b.group_id ? -1 : 1);
  const hasProjects = notes.some(n => n.projects.length > 0);
  const needsRouting = hasProjects && notes.some(n => (n.group_ids?.length ?? 0) > 1 || n.group_id && n.projects.some(p =>
    domains.some(d => d.group_id !== n.group_id && (p.evidence ?? [p.summary]).some(text => text.includes(d.name)))));
  if (hasProjects && (llm.invokeConversation || needsRouting)) {
    let turn: Turn | undefined;
    advice.routing = { domains, routes: new Map() };
    try {
      const answer = await coordinate(db, llm, budget, limits, domains, notes);
      turn = answer.turn;
      advice.routing.routes = answer.routes;
      advice.explanations = answer.explanations;
    } catch (e) {
      if ((e as { code?: string }).code !== "BUDGET_EXCEEDED") throw e;
    }
    const result = db.runInTransaction(tx => compile(tx, notes, advice, at));
    return { ...result.changes, proposals: { notes, domains, turn, routes: [...advice.routing.routes],
      decisions: [], explanations: [...advice.explanations] } } satisfies PreparedChanges;
  }
  async function consult(scope: string, request: object) {
    try {
      return await callJson(llm, budget, scope, "coordination", JSON.stringify(request));
    } catch (e) {
      // On exhaustion, keep ambiguous projects local and publish observed hard conflicts.
      if ((e as { code?: string }).code === "BUDGET_EXCEEDED") return null;
      throw e;
    }
  }
  const { questions } = db.runInTransaction((tx) => route(tx, notes, advice, at));
  for (const q of questions) {
    const choices = q.matches.map((m) => ({ matter_id: m.matter_id, title: m.title, summary: m.summary }))
      .sort((a, b) => a.matter_id < b.matter_id ? -1 : a.matter_id > b.matter_id ? 1 : 0);
    const a = await consult(q.note.scope_key, {
      task: '从同一主题域候选中找出明确对应的活动，以 JSON 对象返回其 matter_id。不确定时返回 {"matter_id":null}。',
      group_id: q.note.group_id,
      choices,
      summary: q.project.summary,
    });
    advice.decisions.set(q.key, {
      selected: typeof a?.matter_id === "string" ? a.matter_id : null,
      candidates: choices.map((c) => c.matter_id).sort(),
    });
  }
  let result = db.runInTransaction((tx) => compile(tx, notes, advice, at));
  // A single discrepant field can be flagged without a second model. Multiple disputed
  // fields across conversations get one explanation, never a model-selected winner.
  for (const [mid, cs] of Map.groupBy(result.changes.conflicts, (c) => c.matter_id)) {
    const inputs = result.work.filter((w) => w.target === mid);
    if (
      new Set(cs.map((c) => c.field_name)).size < 2 ||
      new Set(cs.flatMap((c) => c.source_refs.map((r) => r.scope_key))).size < 2
    )
      continue;
    const reply = await consult(inputs[0].note.scope_key, {
      task: "解释这些跨群冲突，返回 {explanation:简短说明}。保留全部候选值，由主人拍板。",
      conflicts: cs.map(({ field_name, description, status }) => ({ field_name, description, status })),
    });
    if (typeof reply?.explanation === "string") advice.explanations.set(mid, reply.explanation);
  }
  if (advice.explanations.size) result = db.runInTransaction((tx) => compile(tx, notes, advice, at));
  const changes: PreparedChanges = {
    ...result.changes,
    proposals: { notes, decisions: [...advice.decisions], explanations: [...advice.explanations] },
  };
  return changes;
}
export function commit(tx: SqliteTx, changes: BrainChanges, at: string) {
  const plan = (changes as PreparedChanges).proposals;
  if (!plan) {
    persist(tx, changes, at);
    return;
  }
  if (plan.turn && !appendTurn(tx, plan.turn, at)) {
    changes.notifications = [];
    return;
  }
  // Re-read authority and history under the caller's write lock. An owner can decide
  // while the coordination model is running.
  const live = compile(
    tx,
    plan.notes,
    { decisions: new Map(plan.decisions), explanations: new Map(plan.explanations),
      routing: plan.domains && { domains: plan.domains, routes: new Map(plan.routes) } },
    at,
  );
  const inserted = persist(tx, live.changes, at, false);
  for (const [mid, f] of live.history) rememberField(tx, mid, f);
  const record = tx.prepare("INSERT OR IGNORE INTO brain_project_sources VALUES (?,?,?,?,?)");
  for (const { note, project, target, local } of live.work) {
    if (!local)
      for (const r of project.refs)
        record.run(target, normalize(project.title), r.namespace, r.record_id, r.revision);
    for (const o of project.observations) {
      const person = observeSpeaker(tx, o.speaker, note.group_name);
      if (!local && person && o.fact)
        putFact(tx, person, { ...o.fact, source_ref: o.ref, evidence_status: "active" });
    }
  }
  Object.assign(changes, live.changes, { notifications: inserted });
}
