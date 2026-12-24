import { toBeijingDate } from "@dafeiyu/contracts";
import { processingSystemPrompts } from "@dafeiyu/brain";
import { fixture_six_groups_tea_party } from "@dafeiyu/contracts/testing";
import { collisionFixture, needle } from "./collision-fixture.mjs";
import { cleanup, configure, openStack, rows, temp } from "./support.mjs";

// Supply the full OpenAI-compatible chat completions endpoint and explicit model IDs.
// Exit before creating a database or opening a connection if the benchmark is not configured.
const names = [
  "DAFEIYU_BENCH_URL",
  "DAFEIYU_BENCH_API_KEY",
  "DAFEIYU_BENCH_GROUP_MODEL",
  "DAFEIYU_BENCH_COORD_MODEL",
];
const missing = names.filter((k) => !process.env[k]);
if (missing.length) {
  console.log(
    JSON.stringify({ status: "NOT_RUN", reason: "Missing benchmark configuration", missing, rounds_completed: 0 }),
  );
  process.exit(0);
}
const models = {
  group_notes: process.env.DAFEIYU_BENCH_GROUP_MODEL,
  coordination: process.env.DAFEIYU_BENCH_COORD_MODEL,
};
const tokenFields = ["prompt_tokens", "completion_tokens", "total_tokens"];
const cacheFields = ["prompt_cache_hit_tokens", "prompt_cache_miss_tokens"];
const isTokenCount = (value) => Number.isSafeInteger(value) && value >= 0;
function usage(calls) {
  const totals = Object.fromEntries([...tokenFields, ...cacheFields].map((key) => {
    const values = calls.map((call) => call.usage?.[key]);
    const measured = values.every(isTokenCount);
    return [key, measured ? values.reduce((sum, value) => sum + value, 0) : null];
  }));
  const hit = totals.prompt_cache_hit_tokens, miss = totals.prompt_cache_miss_tokens;
  return { ...totals, cache_hit_rate: hit !== null && miss !== null && hit + miss > 0 ? hit / (hit + miss) : null };
}
function slotUsage(calls) {
  return Object.fromEntries(Object.keys(models).map((slot) => {
    const selected = calls.filter((call) => call.slot === slot);
    return [slot, { calls: selected.length, ...usage(selected) }];
  }));
}
// The benchmark uses one fixed group_notes model. Keep its history across fixtures and rounds.
const groupsByPrefix = new Map();
function cacheCohort(prompt) {
  const { group } = JSON.parse(prompt);
  const boundary = prompt.indexOf(',"group":');
  if (boundary < 0) throw Error("Missing group cache boundary");
  const prefix = prompt.slice(0, boundary);
  const groups = groupsByPrefix.get(prefix);
  if (groups) {
    if (groups.has(group)) return "same_group";
    groups.add(group);
    return "cross_group";
  }
  const first = !groupsByPrefix.size;
  groupsByPrefix.set(prefix, new Set([group]));
  return first ? "first_request" : "new_prefix";
}
function cacheByCohort(calls) {
  return Object.fromEntries(["first_request", "cross_group", "same_group", "new_prefix"].map(cohort => {
    const selected = calls.filter(c => c.cache_cohort === cohort);
    return [cohort, { calls: selected.length, ...usage(selected) }];
  }));
}
function missPerThousand(miss, messages) {
  return miss === null || !messages ? null : Math.round(1000 * miss / messages);
}
function live(calls) {
  return {
    async invoke(slot, prompt) {
      const call = { slot, phase: "request" };
      if (slot === "group_notes") call.cache_cohort = cacheCohort(prompt);
      calls.push(call);
      const response = await fetch(process.env.DAFEIYU_BENCH_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer " + process.env.DAFEIYU_BENCH_API_KEY,
          "content-type": "application/json",
        },
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({
          model: models[slot],
          temperature: 0,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: processingSystemPrompts[slot] },
            { role: "user", content: prompt },
          ],
        }),
      });
      call.http_status = response.status;
      call.phase = "response";
      if (!response.ok) throw Error("Model endpoint HTTP " + response.status);
      const result = await response.json(),
        choice = result.choices?.[0];
      call.usage = result.usage;
      call.phase = "validation";
      call.finish = ["stop", "length", "content_filter"].includes(choice?.finish_reason) ? choice.finish_reason : "other";
      if (typeof choice?.message?.content !== "string") throw Error("Missing response content");
      return {
        text: choice.message.content,
        model_id: result.model,
        finish_reason: choice?.finish_reason,
        usage: tokenFields.every((key) => isTokenCount(result.usage?.[key]))
          ? result.usage : null,
      };
    },
  };
}
function hasAssignment(s, matter, people, personId, keyword, messageId) {
  const person = people.find((p) => p.person_id === personId);
  if (!person) return false;
  const tasks = s.ledger.listTodos({ matter_id: matter.matter_id }).map((task) => {
    const ref = task.source_ref;
    return { task, sender: s.archive.getRecord(ref.namespace, ref.record_id) };
  });
  return tasks.some(({ task, sender }) => sender?.message_id === messageId && task.title.includes(keyword)) &&
    tasks.every(({ task, sender }) => task.assignee_person_id === personId && task.ownership === "organization" &&
      sender && person.identities.some((i) => i.confirmed && i.platform === sender.platform &&
        i.account_id === sender.account_id && i.external_sender_id === sender.sender_id));
}
async function run(round, name, fixture, calls) {
  const root = temp();
  // No memory candidate is confirmed during these scenarios. M3 remains local and idle.
  const s = openStack(root, live(calls), "http://127.0.0.1:1");
  try {
    configure(s, fixture);
    let needleRef;
    for (const m of fixture.messages) {
      const { source_ref } = s.archive.ingestMessage(m);
      if (m.message_id === needle.message_id) needleRef = source_ref;
    }
    async function drain() {
      for (;;) {
        const report = await s.tick();
        if (!s.scheduler.listPolicies().some((p) => p.backlog_count)) return;
        if (!report.processed_count) throw Error("Benchmark processing stalled");
      }
    }
    await drain();
    const conflicts = s.ledger.listConflicts("open");
    const coreGroup = fixture.resolved_owner_decision.group_id;
    const board = s.ledger.listMatters({ group_id: coreGroup });
    const expectedTitle = name === "six_groups" ? "三创下午茶" : "周末茶会";
    const tea = board.find((m) => [m.title, ...m.aliases].includes(expectedTitle)) ??
      (name === "six_groups" && board.length === 1 ? board[0] : undefined);
    const core_conflict = name === "six_groups"
      ? conflicts.some((c) => c.matter_id === tea?.matter_id && c.field_name === "start_time" &&
          c.description.includes("14:00") && c.description.includes("14:30"))
      : null;
    const needle_captured = name === "collision_and_needle"
      ? !!(tea && needleRef && s.ledger.getMatterDetail(tea.matter_id).fields.some((f) =>
          f.field_name === "date" && ["周日", "星期日", "星期天", "2026-12-13"].includes(f.value) &&
          f.source_ref.namespace === needleRef.namespace && f.source_ref.record_id === needleRef.record_id &&
          f.source_ref.revision === needleRef.revision))
      : null;
    const decisionTarget = s.ledger.applyOwnerDecision(fixture.owner_decision);
    const candidates = decisionTarget.candidates ?? [];
    const ambiguous = decisionTarget.code === "AMBIGUOUS_TARGET" && candidates.length === 2 &&
      new Set(candidates.map((matter) => matter.group_id)).size === 2;
    const mine = tea && s.ledger.listTodos({ ownership: "mine", matter_id: tea.matter_id }).some((todo) => todo.title.includes("预算"));
    const organization = tea && s.ledger.listTodos({ ownership: "organization", matter_id: tea.matter_id }).some((todo) => todo.title.includes("海报"));
    // Resolve namesakes by the archived sender identity in each fixture conversation.
    const people = s.ledger.searchRoster("小林");
    const namesakesSeparate = name === "collision_and_needle" && ambiguous && people.length === 2 &&
      candidates.every((matter) => matter.group_id === coreGroup
        ? hasAssignment(s, matter, people, "ps_fixture-lin-tea", "海报", "needle-tea")
        : hasAssignment(s, matter, people, "ps_fixture-lin-survey", "地图", "needle-survey"));
    const decision = s.ledger.applyOwnerDecision(fixture.resolved_owner_decision);
    for (const m of fixture.after_decision) s.archive.ingestMessage(m);
    await drain();
    const retained =
      decision.status === "applied" &&
      s.ledger
        .getMatterDetail(decision.matter.matter_id)
        .fields.some(
          (f) => f.field_name === "start_time" && f.value === "15:00" && f.confidence_level === "owner_confirmed",
        );
    const alert =
      retained &&
      rows(
        s,
        "SELECT matter_id FROM notify_owner_notifications WHERE reason='old_notice_conflict' AND urgency='attention'",
      ).some((r) => r.matter_id === decision.matter.matter_id);
    const perScope = new Map();
    for (const b of s.scheduler.listBudgetSummary(toBeijingDate(s.clock.now().toISOString())))
      perScope.set(b.scope_key, (perScope.get(b.scope_key) ?? 0) + b.settled_tokens);
    const tokens = usage(calls);
    const messages = fixture.messages.length + fixture.after_decision.length;
    const measuredScope = tokenFields.every((key) => tokens[key] !== null);
    return {
      round,
      fixture: name,
      messages,
      core_conflict,
      needle_captured,
      ambiguous,
      old_notice_alert: alert,
      t2_pass: name === "six_groups" ? !!(core_conflict && mine && organization) : null,
      t3_pass: name === "collision_and_needle" ? namesakesSeparate && needle_captured && retained && alert : null,
      calls: calls.length,
      coordination_calls: calls.filter((c) => c.slot === "coordination").length,
      tokens: tokens.total_tokens,
      ...tokens,
      miss_tokens_per_1000_messages: missPerThousand(tokens.prompt_cache_miss_tokens, messages),
      group_notes_cache_by_cohort: cacheByCohort(calls),
      by_slot: slotUsage(calls),
      max_scope_tokens: measuredScope ? Math.max(0, ...perScope.values()) : null,
    };
  } catch (error) {
    const last = calls.at(-1);
    console.error(JSON.stringify({
      status: "ERROR", fixture: name, round, calls: calls.length,
      last_slot: last?.slot, phase: last?.phase, http_status: last?.http_status, finish: last?.finish,
      reason: error instanceof SyntaxError ? "invalid_json"
        : error?.code === "INVALID_ARGUMENT" ? "invalid_model_fields"
        : last?.finish === "length" ? "incomplete_response" : "request_or_processing_failed",
    }));
    return null;
  } finally {
    s.close();
    cleanup(root);
  }
}
const runs = [], allCalls = [];
for (let i = 1; i <= 3; i++)
  for (const [name, f] of [
    ["six_groups", fixture_six_groups_tea_party],
    ["collision_and_needle", collisionFixture],
  ]) {
    const calls = [];
    const result = await run(i, name, f, calls);
    if (!result) process.exit(1);
    allCalls.push(...calls.map(call => ({ ...call, round: i })));
    runs.push(result);
    console.log(JSON.stringify(result));
  }
const sum = (key) => runs.reduce((n, r) => n + r[key], 0),
  measured = runs.every((r) => r.tokens !== null);
const conflicts = runs.filter((r) => r.core_conflict !== null);
const pass = runs.every((r) => r.ambiguous && r.old_notice_alert && r.t2_pass !== false && r.t3_pass !== false);
const rate = (key) => runs.filter((run) => run[key] === true).length / runs.filter((run) => run[key] !== null).length;
const totals = usage(allCalls);
console.log(
  JSON.stringify(
    {
      status: pass ? "PASS" : "FAIL",
      models,
      rounds_completed: 3,
      ...totals,
      miss_tokens_per_1000_messages: missPerThousand(totals.prompt_cache_miss_tokens, sum("messages")),
      first_round_usage: usage(allCalls.filter(c => c.round === 1)),
      group_notes_cache_by_cohort: cacheByCohort(allCalls),
      by_slot: slotUsage(allCalls),
      t2_pass_rate: rate("t2_pass"),
      t3_pass_rate: rate("t3_pass"),
      needle_captured_rate: rate("needle_captured"),
      core_conflict_rate: conflicts.filter((r) => r.core_conflict).length / conflicts.length,
      old_notice_alert_rate: runs.filter((r) => r.old_notice_alert).length / runs.length,
      tokens_per_1000_messages: measured ? Math.round((1000 * sum("tokens")) / sum("messages")) : null,
      coordination_call_ratio: sum("coordination_calls") / sum("calls"),
      proposed_daily_tokens_per_scope:
        pass && runs.every((r) => r.max_scope_tokens !== null)
          ? 2 * Math.max(...runs.map((r) => r.max_scope_tokens)) : null,
      budget_basis: "2 x maximum measured tokens per scope in one fixture day.",
    },
    null,
    2,
  ),
);
if (!pass) process.exitCode = 1;
