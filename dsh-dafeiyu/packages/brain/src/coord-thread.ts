import {
  assertInteger, DafeiyuError, invalid, type BrainServiceOptions, type CoordThreadStatus,
  type LlmCaller, type LlmChatMessage, type ProcessingBudget, type SqliteTx, type StateDb, type TokenUsage,
} from "@dafeiyu/contracts";
import { parseModelJson, type DomainHint, type Notes, type Project } from "./extractor.js";
import { estimatedInputTokens } from "./prompts.js";
import { matters } from "./store.js";
import { id } from "./shared.js";

export function limits(opts: BrainServiceOptions) {
  const max_turns = opts.coord_max_turns ?? 24, max_prompt_tokens = opts.coord_max_prompt_tokens ?? 28_000;
  assertInteger(max_turns, "coord_max_turns", 1);
  assertInteger(max_prompt_tokens, "coord_max_prompt_tokens", 1);
  return { max_turns, max_prompt_tokens };
}
type Limits = ReturnType<typeof limits>;
export function threadStatus(tx: SqliteTx, limits: Limits): CoordThreadStatus {
  const row = tx.prepare("SELECT generation,turn_count,last_prompt_tokens,rolled_at FROM brain_coord_thread_state WHERE id=1").get()!;
  return { ...limits, generation: Number(row.generation), turn_count: Number(row.turn_count),
    last_prompt_tokens: Number(row.last_prompt_tokens), rolled_at: String(row.rolled_at) };
}
export function resetThread(tx: SqliteTx, at: string) {
  tx.prepare(`UPDATE brain_coord_thread_state SET generation=generation+1,turn_count=0,last_prompt_tokens=0,
    rolled_at=?,updated_at=? WHERE id=1`).run(at, at);
}
export function projectKey(n: Notes, p: Project) {
  return id("q_", n.scope_key, p.title, p.refs.map(r => [r.namespace, r.record_id, r.revision]));
}
export interface Turn {
  generation: number; prior_generation: number; prior_turns: number;
  user: string; assistant: string; tokens: number;
}
export function appendTurn(tx: SqliteTx, turn: Turn, at: string) {
  // Compare the exact head used for inference, including a reset while the provider was running.
  const updated = tx.prepare(`UPDATE brain_coord_thread_state SET
    rolled_at=CASE WHEN generation<>? THEN ? ELSE rolled_at END,
    turn_count=CASE WHEN generation<>? THEN 1 ELSE turn_count+1 END,generation=?,last_prompt_tokens=?,updated_at=?
    WHERE id=1 AND generation=? AND turn_count=?`)
    .run(turn.generation, at, turn.generation, turn.generation, turn.tokens, at, turn.prior_generation, turn.prior_turns);
  if (!updated.changes) {
    const offset = turn.prior_generation === turn.generation ? 2 * turn.prior_turns : 0;
    const pair = tx.prepare("SELECT role,content FROM brain_coord_thread_messages WHERE generation=? ORDER BY seq LIMIT 2 OFFSET ?")
      .all(turn.generation, offset);
    if (pair[0]?.role === "user" && pair[0].content === turn.user && pair[1]?.role === "assistant" && pair[1].content === turn.assistant)
      return false;
    throw new DafeiyuError("SESSION_BUSY", "Coordinator context has changed", true, { coordinator_head_changed: true });
  }
  const insert = tx.prepare("INSERT INTO brain_coord_thread_messages(generation,role,content,created_at) VALUES (?,?,?,?)");
  insert.run(turn.generation, "user", turn.user, at);
  insert.run(turn.generation, "assistant", turn.assistant, at);
  return true;
}
export type RouteChoice = { target_group_id: string | null; matter_id?: string; target_title?: string };
function routingAnswer(answer: unknown) {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) invalid("Expected coordinator JSON object");
  const obj = answer as { routes?: unknown; explanations?: unknown };
  const routes = new Map<string, RouteChoice>(), explanations = new Map<string,string>();
  if (obj.routes !== undefined) {
    if (!Array.isArray(obj.routes)) invalid("Expected coordinator routes");
    for (const item of obj.routes) {
      if (!item || typeof item.project_key !== "string" || routes.has(item.project_key) ||
          !(typeof item.target_group_id === "string" || item.target_group_id === null) ||
          (item.target_title != null && typeof item.target_title !== "string") ||
          (item.matter_id != null && typeof item.matter_id !== "string")) invalid("Invalid coordinator route");
      routes.set(item.project_key, { target_group_id: item.target_group_id, matter_id: item.matter_id ?? undefined, target_title: item.target_title ?? undefined });
    }
  }
  if (obj.explanations !== undefined) {
    if (!Array.isArray(obj.explanations)) invalid("Expected coordinator explanations");
    for (const item of obj.explanations) {
      // A new matter has no id yet. Optional commentary cannot decide a
      // conflict or invalidate the separately checked project routes.
      if (!item || typeof item.matter_id !== "string" || typeof item.explanation !== "string") continue;
      explanations.set(item.matter_id, item.explanation);
    }
  }
  return { routes, explanations };
}

export async function coordinate(db: StateDb, llm: LlmCaller, budget: ProcessingBudget, limits: Limits,
  domains: DomainHint[], notes: Notes[]) {
  const snapshot = db.runInTransaction(tx => {
    const state = threadStatus(tx, limits);
    const rollover = state.turn_count >= limits.max_turns || state.last_prompt_tokens >= limits.max_prompt_tokens;
    const generation = state.generation + Number(rollover);
    const history: LlmChatMessage[] = tx.prepare("SELECT role,content FROM brain_coord_thread_messages WHERE generation=? ORDER BY seq")
      .all(generation).map(r => ({ role: r.role as LlmChatMessage["role"], content: String(r.content) }));
    const decisions = tx.prepare("SELECT matter_id,field_name,value_json,namespace,record_id FROM brain_owner_decisions ORDER BY matter_id,field_name,namespace,record_id").all();
    const seenDomains = new Map<string,string>(), seenDecisions = new Set<string>();
    for (const m of history) {
      if (m.role !== "user") continue;
      const prior = JSON.parse(m.content);
      for (const d of prior.domains ?? []) seenDomains.set(d.group_id, JSON.stringify(d));
      for (const d of prior.owner_decisions ?? []) seenDecisions.add(JSON.stringify(d));
    }
    const newDomains = domains.filter(d => seenDomains.get(d.group_id) !== JSON.stringify(d));
    const newDecisions = decisions.filter(d => !seenDecisions.has(JSON.stringify(d)));
    const baseline = !history.length;
    const user = JSON.stringify({
      ...(baseline || newDomains.length ? { domains: newDomains } : {}),
      ...(baseline && { roster: tx.prepare("SELECT person_id,display_name,org_name,is_owner FROM brain_roster_people ORDER BY person_id").all(),
        matters: matters(tx).filter(m => m.status === "active").map(({ matter_id,group_id,title,aliases,summary }) =>
          ({ matter_id, group_id, title, aliases, summary })) }),
      ...(baseline || newDecisions.length ? { owner_decisions: newDecisions } : {}),
      notes: notes.map(n => ({ scope_key: n.scope_key, related_domains: n.group_ids ?? (n.group_id ? [n.group_id] : []),
        source_refs: n.source_refs, projects: n.projects.map(p => ({
          project_key: projectKey(n,p), title: p.title, aliases: p.aliases, summary: p.summary,
          fields: p.fields.map(({ field_name, value, intent, source_ref }) =>
            ({ field_name, value, intent, source: p.refs.findIndex(r => r.record_id === source_ref.record_id && r.namespace === source_ref.namespace && r.revision === source_ref.revision) })),
          todos: p.todos.map(({ title, assignee_name, assignee_person_id, ownership, due_at, source_ref }) =>
            ({ title, assignee_name, assignee_person_id, ownership, due_at, source_ref })), source_refs: p.refs,
        })) })),
    });
    return { generation, history, user, prior_generation: state.generation, prior_turns: state.turn_count };
  });
  const { history, ...prepared } = snapshot;
  const messages: LlmChatMessage[] = [...history, { role: "user", content: prepared.user }];
  const estimate = estimatedInputTokens("coordination", prepared.user) + (llm.invokeConversation
    ? history.reduce((n,m) => n + Math.ceil(Buffer.byteLength(m.content) / 3.8) + 4, 0) : 0);
  const reservation = budget.reserveTokens({ scope_key: notes[0].scope_key, slot_role: "coordination",
    model_id: "coordination", estimated_tokens: estimate + 256 });
  let usage: (TokenUsage & { model_id: string }) | undefined;
  try {
    const reply = llm.invokeConversation ? await llm.invokeConversation("coordination", messages)
      : await llm.invoke("coordination", prepared.user);
    if (reply.usage) usage = { ...reply.usage, model_id: reply.model_id };
    if (reply.finish_reason === "length") throw Error("Incomplete coordinator response");
    const advice = routingAnswer(parseModelJson(reply.text));
    return { ...advice, turn: { ...prepared, assistant: reply.text, tokens: usage?.prompt_tokens ?? estimate } };
  } finally {
    budget.settleTokens(reservation.usage_id, usage ?? undefined);
  }
}
