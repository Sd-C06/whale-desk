import test from "node:test";
import assert from "node:assert/strict";
import { fixture_six_groups_tea_party as tea } from "@dafeiyu/contracts/testing";
import { collisionFixture, needle } from "./collision-fixture.mjs";
import { cleanup, configure, fixtureModel, mockHindsight, openStack, parseFixturePrompt, rows, temp } from "./support.mjs";

test("coordination may select only a current candidate in the source group", async (t) => {
  const model = fixtureModel(),
    original = model.invoke.bind(model);
  let selected = "mt_other",
    proposed = [];
  model.invoke = async (slot, prompt) => {
    const reply = await original(slot, prompt);
    if (slot === "coordination") {
      const request = JSON.parse(prompt);
      assert.deepEqual(Object.keys(request), ["task", "group_id", "choices", "summary"]);
      proposed = request.choices.map(c => c.matter_id);
      reply.text = "裁判结果如下。\n```json\n" + JSON.stringify({ matter_id: selected }) + "\n```\n完毕。";
    }
    return reply;
  };
  const { s } = await stack(t, model);
  const matters = ["mt_a", "mt_b", "mt_other"].map((matter_id, i) => ({
    matter_id,
    group_id: i === 2 ? "gp_survey" : "gp_tea",
    title: "筹备活动" + i,
    aliases: ["三创下午茶"],
    status: "active",
    summary: "",
    category: "activity",
    board_visible: true,
    updated_at: s.clock.now().toISOString(),
    fields: [],
  }));
  s.state_db.runInTransaction((tx) =>
    s.processor.commitChangesInTx(tx, {
      matters,
      todos: [],
      conflicts: [],
      notifications: [],
      pending_memories: [],
      local_views: [],
    }),
  );
  s.archive.ingestMessage(tea.messages[0]);
  await s.tick();
  assert.deepEqual(proposed, ["mt_a", "mt_b"]);
  assert.equal(s.ledger.getGroupLocalView(tea.policies[0].scope_key).projects.length, 1);
  assert.ok(matters.every((m) => !s.ledger.getMatterDetail(m.matter_id).fields.length));
  selected = "mt_b";
  s.archive.ingestMessage({ ...tea.messages[0], message_id: "resolved-evidence" });
  await s.tick();
  assert.equal(s.ledger.getMatterDetail("mt_b").fields.find((f) => f.field_name === "start_time").value, "14:00");
  assert.equal(s.ledger.getMatterDetail("mt_other").fields.length, 0);
});

test("entry after opening stays visible as a conflict until the owner reconciles the times", async (t) => {
  const model = fixtureModel(),
    original = model.invoke.bind(model);
  model.invoke = async (slot, prompt) => {
    const reply = await original(slot, prompt);
    if (slot === "group_notes" && JSON.parse(prompt).group === tea.policies[1].display_name) {
      const result = JSON.parse(reply.text);
      result.projects[0].fields = [
        { source: 0, field_name: "entry_time", value: "14:30", confidence: "group_confirmed" },
      ];
      reply.text = JSON.stringify(result);
    }
    return reply;
  };
  const { s } = await stack(t, model);
  s.archive.ingestMessage(tea.messages[0]);
  s.archive.ingestMessage({ ...tea.messages[1], text: "三创下午茶 14:30 进场。" });
  await s.tick();
  assert.match(s.ledger.listConflicts("open")[0].description, /开场 14:00，进场 14:30/);
  const [m] = s.ledger.listMatters({});
  const before = s.ledger.getMatterDetail(m.matter_id).fields;
  assert.equal(before.find((f) => f.field_name === "entry_time").value, "14:30");
  assert.equal(before.find((f) => f.field_name === "start_time").value, "14:00");
  s.ledger.applyOwnerDecision(tea.resolved_owner_decision);
  assert.deepEqual(s.ledger.listConflicts("open"), []);
});

async function stack(t, model = fixtureModel(), window = 0) {
  const root = temp(),
    http = await mockHindsight(t),
    s = openStack(root, model, http.url, undefined, window);
  t.after(() => {
    s.close();
    cleanup(root);
  });
  configure(s, tea);
  return { s, model, http };
}

test("bound namesakes keep their own assignments and the four-character date change cites its G6 record", async (t) => {
  const model = fixtureModel(), invoke = model.invoke.bind(model);
  model.invoke = async (slot, prompt) => {
    const reply = await invoke(slot, prompt);
    if (slot !== "group_notes") return reply;
    const input = parseFixturePrompt(prompt);
    if (input.group_id === "gp_survey") {
      assert.equal(input.records.length, 1);
      assert.match(input.instructions, /只有一条消息.*独立活动.*project/);
      assert.match(input.instructions, /被指派或自领.*todos/);
    }
    if (input.records.some((r) => r.text === needle.text)) {
      assert.ok(input.records.some((r) => r.text.includes("周末闲聊")));
      assert.match(input.instructions, /变更写入.*fields.*变更原话的 source/);
    }
    const assigned = input.records.find((r) => r.text.includes("由我负责"));
    if (!assigned) return reply;
    const expectedId = input.group_id === "gp_tea" ? "ps_fixture-lin-tea" : "ps_fixture-lin-survey";
    assert.equal(assigned.person_id, expectedId);
    if (input.group_id === "gp_survey") {
      const result = JSON.parse(reply.text);
      result.projects[0].todos[0].assignee = assigned.person_id;
      return { ...reply, text: JSON.stringify(result) };
    }
    return reply;
  };
  const { s } = await stack(t, model);
  s.ledger.importRoster("json", JSON.stringify(collisionFixture.roster));
  const refs = new Map(collisionFixture.messages.map((m) => [m.message_id, s.archive.ingestMessage(m).source_ref]));
  await s.tick();
  const namesakes = s.ledger.searchRoster("小林");
  assert.deepEqual(namesakes.map((p) => p.person_id), ["ps_fixture-lin-survey", "ps_fixture-lin-tea"]);
  assert.deepEqual(namesakes[1].identities.map((i) => i.platform).sort(), ["qq", "wechat"]);
  for (const [group, person, title, source] of [
    ["gp_tea", "ps_fixture-lin-tea", "制作海报", "needle-tea"],
    ["gp_survey", "ps_fixture-lin-survey", "准备地图", "needle-survey"],
  ]) {
    const matters = s.ledger.listMatters({ group_id: group });
    assert.deepEqual(matters.map((m) => m.title), ["周末茶会"]);
    const [matter] = matters;
    const todos = s.ledger.listTodos({ matter_id: matter.matter_id });
    assert.deepEqual(todos.map((t) => [t.assignee_person_id, t.title, t.ownership, t.source_ref]),
      [[person, title, "organization", refs.get(source)]]);
    const date = s.ledger.getMatterDetail(matter.matter_id).fields.find((f) => f.field_name === "date");
    if (group === "gp_tea") {
      assert.equal(date.value, "周日");
      assert.deepEqual(date.source_ref, refs.get(needle.message_id));
      assert.equal(s.archive.getRecord(date.source_ref.namespace, date.source_ref.record_id).text, "改到周日");
    } else {
      assert.equal(date, undefined);
    }
  }
});

test("explicit QQ binding reconciles a previously observed namesake and their existing todo", async (t) => {
  const { s } = await stack(t);
  const poster = collisionFixture.messages.find((m) => m.message_id === "needle-tea");
  s.archive.ingestMessage(poster);
  await s.tick();
  const observed = s.ledger.listTodos({})[0].assignee_person_id;
  assert.ok(observed && observed !== "ps_fixture-lin-tea");
  assert.equal(s.ledger.searchRoster("小林").length, 3);
  s.ledger.importRoster("json", JSON.stringify(collisionFixture.roster));
  assert.deepEqual(s.ledger.searchRoster("小林").map((p) => p.person_id), ["ps_fixture-lin-survey", "ps_fixture-lin-tea"]);
  assert.deepEqual(s.ledger.listTodos({}).map((t) => t.assignee_person_id), ["ps_fixture-lin-tea"]);
});

test("self-assignment by the cited person_id has the same ownership as sender", async (t) => {
  const { s } = await stack(t, {
    async invoke(_slot, prompt) {
      const { records: [r] } = parseFixturePrompt(prompt);
      const todos = ["sender", r.person_id].map((assignee, i) => ({ source: r.source, title: "准备物料" + i, assignee }));
      return { text: JSON.stringify({ projects: [{ title: "例会", summary: "分工", sources: [r.source], todos }] }),
        model_id: "fixture", finish_reason: "stop", usage: null };
    },
  });
  const owner = tea.roster.find((p) => p.is_owner);
  const survey = tea.messages.find((m) => m.message_id === "survey-1");
  for (const confirmed of [false, true]) {
    const sender_id = "owner-survey";
    s.ledger.importRoster("json", JSON.stringify([{ ...owner, identities: [{
      platform: survey.platform, account_id: survey.account_id, external_sender_id: sender_id,
      display_name: owner.display_name, confirmed,
    }] }]));
    const ref = s.archive.ingestMessage({ ...survey, sender_id, sender_name: owner.display_name,
      message_id: "self-" + confirmed, text: "测绘组例会的物料由我准备。" }).source_ref;
    await s.tick();
    const todos = s.ledger.listTodos({}).filter((t) => t.source_ref.record_id === ref.record_id);
    assert.equal(todos.length, 2);
    for (const todo of todos) {
      assert.equal(todo.assignee_person_id, owner.person_id);
      assert.equal(todo.ownership, confirmed ? "mine" : "organization");
    }
  }
});

test("Seam-2A · bookmark fault rolls back board, todos, dirty marker and pending notification together", async (t) => {
  const { s } = await stack(t);
  await s.processor.flushMarkdownViews();
  tea.messages.forEach((m) => s.archive.ingestMessage(m));
  s.state_db.runInTransaction((tx) =>
    tx.exec(`CREATE TEMP TRIGGER interrupt AFTER UPDATE OF last_processed_seq ON sched_conversation_policies
    WHEN NEW.last_processed_seq>0 AND EXISTS (SELECT 1 FROM notify_owner_notifications WHERE dispatch_status='pending')
    BEGIN SELECT RAISE(ABORT,'fault after notification insert'); END`),
  );
  await assert.rejects(s.tick(), /fault after notification insert/);
  assert.deepEqual(s.ledger.listMatters({}), []);
  assert.deepEqual(s.ledger.listTodos({}), []);
  for (const table of ["brain_markdown_dirty", "notify_owner_notifications", "brain_matter_field_history"])
    assert.equal(rows(s, "SELECT * FROM " + table).length, 0);
  assert.equal(s.scheduler.getPolicy(tea.policies[0].scope_key).last_processed_seq, 0);
  s.state_db.runInTransaction((tx) => tx.exec("DROP TRIGGER interrupt"));
  assert.equal((await s.tick()).pending_event_ids.length, 1);
  assert.equal(s.scheduler.getPolicy(tea.policies[0].scope_key).last_processed_seq, 6);
});
test("board disabled and unassigned groups keep separate local projects", async (t) => {
  const { s } = await stack(t);
  s.scheduler.upsertGroup({ ...tea.groups[0], board_enabled: false });
  s.scheduler.upsertPolicy({ ...tea.policies[4], group_id: null, delay_s: 0 });
  for (const m of [tea.messages[0], tea.messages[3]]) s.archive.ingestMessage(m);
  await s.tick();
  assert.deepEqual(s.ledger.listMatters({}), []);
  assert.deepEqual(s.ledger.listTodos({}), []);
  const a = s.ledger.getGroupLocalView(tea.policies[0].scope_key),
    b = s.ledger.getGroupLocalView(tea.policies[4].scope_key);
  assert.equal(a.projects.length, 1);
  assert.equal(b.projects.length, 1);
  assert.notEqual(a.projects[0].source_refs[0].scope_key, b.projects[0].source_refs[0].scope_key);
  assert.deepEqual(rows(s, "SELECT * FROM notify_owner_notifications"), []);
});
test("CSV roles, ranked OCR, same-name suggestions and explicit cross-platform identity", async (t) => {
  const { s } = await stack(t);
  const csv =
    "person_id,display_name,org_name,platform,account_id,external_sender_id,role_title,authority_scope,valid_from\r\n" +
    'ps_officer,"罗,同学",茶艺协会,qq,fixture-qq,officer,场务,start_time,2026-01-01';
  assert.equal(s.ledger.importRoster("csv", csv).imported_count, 1);
  const send = async (sender_id, sender_name, time, extra = {}) => {
    s.archive.ingestMessage({
      ...tea.messages[0],
      sender_id,
      sender_name,
      text: "三创下午茶 " + time + " 开场。",
      message_id: "m-" + time,
      ...extra,
    });
    await s.tick();
  };
  await send("unknown", "小林", "12:00", { time_source: "observed", needs_review: true, capture_method: "ocr" });
  assert.deepEqual(
    rows(s, "SELECT confidence_level FROM brain_matter_fields").map((r) => r.confidence_level),
    ["ocr_unverified"],
  );
  assert.equal(s.ledger.searchRoster("小林").length, 3);
  assert.equal(rows(s, "SELECT * FROM brain_identity_suggestions WHERE status='pending'").length, 2);
  await send("group", "其他同学", "13:00");
  await send("officer", "罗,同学", "14:00", { occurred_at: "2026-12-11T01:00:00.000Z" });
  await send("group", "其他同学", "16:00", { occurred_at: "2026-12-14T01:00:00.000Z" });
  const [m] = s.ledger.listMatters({});
  const [f] = s.ledger.getMatterDetail(m.matter_id).fields;
  assert.equal(f.value, "14:00");
  assert.equal(f.confidence_level, "authorized_role");
  const person = tea.roster.find((p) => p.person_id === "ps_fixture-lin-tea");
  s.ledger.importRoster(
    "json",
    JSON.stringify([
      {
        ...person,
        identities: [
          { ...person.identities[0], platform: "qq", account_id: "fixture-qq", external_sender_id: "unknown" },
        ],
      },
    ]),
  );
  assert.equal(s.ledger.searchRoster("小林").length, 2);
  assert.equal(s.ledger.searchRoster("小林").find((p) => p.person_id === person.person_id).identities.length, 2);
});
test("cross-group micro-window collects a new arrival during the first extraction", async (t) => {
  const model = fixtureModel(),
    invoke = model.invoke.bind(model);
  let s,
    arrived = false;
  model.invoke = async (slot, prompt) => {
    if (!arrived) {
      arrived = true;
      s.archive.ingestMessage(tea.messages[1]);
    }
    return invoke(slot, prompt);
  };
  ({ s } = await stack(t, model, 15));
  s.archive.ingestMessage(tea.messages[0]);
  const [a, b] = await Promise.all([s.tick(), s.tick()]);
  assert.deepEqual(a, b);
  assert.equal(a.claimed_count, 2);
  assert.equal(a.archive_cursor_seq, 2);
  assert.equal(a.pending_event_ids.length, 1);
  assert.equal(s.ledger.listConflicts("open").length, 1);
  assert.equal(model.calls.length, 2);
});
test("multiple cross-group conflicts call coordination once, advisory output cannot override", async (t) => {
  const model = fixtureModel(),
    original = model.invoke.bind(model);
  model.invoke = async (slot, prompt) => {
    const reply = await original(slot, prompt);
    if (slot === "coordination") {
      const request = JSON.parse(prompt);
      assert.deepEqual(Object.keys(request), ["task", "conflicts"]);
      assert.doesNotMatch(prompt, /[a-f0-9]{64}|record_id|source_refs/iu);
      assert.ok(request.conflicts.every(c => c.field_name && c.description && c.status === "open"));
    }
    if (slot === "group_notes" && JSON.parse(prompt).group === tea.policies[1].display_name) {
      const result = JSON.parse(reply.text);
      result.projects[0].fields.push({
        source: 0,
        field_name: "location",
        value: "报告厅",
        confidence: "group_confirmed",
      });
      reply.text = JSON.stringify(result);
    }
    return reply;
  };
  const { s } = await stack(t, model);
  s.archive.ingestMessage(tea.messages[0]);
  s.archive.ingestMessage({ ...tea.messages[1], text: tea.messages[1].text + " 地点报告厅。" });
  assert.equal((await s.tick()).pending_event_ids.length, 1);
  assert.equal(model.calls.filter((c) => c.slot === "coordination").length, 1);
  assert.equal(s.ledger.listConflicts("open").length, 2);
  assert.ok(s.ledger.listConflicts("open").every((c) => c.description.includes("两项安排均需主人确认")));
  assert.equal(
    s.scheduler.listBudgetSummary("2026-12-13").find((b) => b.slot_role === "coordination").settled_tokens,
    8,
  );
});
test("invalid extraction leaves bookmark intact, model usage is settled and later tick recovers", async (t) => {
  const model = fixtureModel(),
    original = model.invoke.bind(model);
  let fail = true;
  model.invoke = async (...args) => {
    const reply = await original(...args);
    if (fail) reply.text = '{"projects":[{"title":"bad"}]}';
    return reply;
  };
  const { s } = await stack(t, model);
  s.archive.ingestMessage(tea.messages[0]);
  await assert.rejects(s.tick(), /summary/);
  assert.equal(s.scheduler.getPolicy(tea.policies[0].scope_key).last_processed_seq, 0);
  assert.equal(s.scheduler.listBudgetSummary("2026-12-13")[0].settled_tokens, 8);
  fail = false;
  await s.tick();
  assert.equal(s.scheduler.getPolicy(tea.policies[0].scope_key).last_processed_seq, 1);
});

test("model deadlines and ID-only citations round-trip through the archive and ledger", async (t) => {
  const deadlines = [
    ["2026-12-13T15:00:00Z", "2026-12-13T15:00:00.000Z"],
    ["2026-12-14T01:15:16+08:00", "2026-12-13T17:15:16.000Z"],
    ["2026-12-14 01:15", "2026-12-13T17:15:00.000Z"],
    ["2026-12-13T15:00:00.456Z", "2026-12-13T15:00:00.456Z"],
    [1797803460000, "2026-12-20T21:51:00.000Z"],
    ["1797803460000", "2026-12-20T21:51:00.000Z"],
    [1797803460, null], ["9999999999999", null], [1797803460000.5, null],
    ["今晚23:00前", null],
    ["2026-02-30 10:00", null],
    [null, null],
  ];
  let archived;
  const { s } = await stack(t, {
    async invoke(slot, prompt) {
      assert.equal(slot, "group_notes");
      assert.ok(!prompt.includes(archived.record_id));
      const ref = { record_id: archived.record_id };
      const project = {
        title: "海报", summary: '注明 "}" 与 {地点}', source_refs: [ref],
        fields: [{ source_ref: { ...ref, scope_key: "虚构群", occurred_at: "昨天", needs_review: false },
          field_name: "location", value: "活动室" }],
        todos: deadlines.map(([due_at], i) => ({ title: "待办" + i, due_at, source_ref: ref, assignee: "sender" })),
        profiles: [{ source_ref: ref, fact_type: "factual_role", content: "负责海报" }],
      };
      return { text: '说明 {字段}。\n```json\n' + JSON.stringify({ projects: [project] }) + '\n```\n提取完毕。',
        model_id: "fixture", finish_reason: "stop", usage: null };
    },
  });
  const observed_at = "2026-12-13T02:00:00.000Z";
  archived = s.archive.ingestMessage({ ...tea.messages[2], time_source: "observed", observed_at,
    capture_method: "ocr", needs_review: true }).source_ref;
  await s.tick();
  const expected = { ...archived, observed_at, needs_review: true };
  const [matter] = s.ledger.listMatters({});
  const [field] = s.ledger.getMatterDetail(matter.matter_id).fields;
  assert.deepEqual(field.source_ref, expected);
  const todos = s.ledger.listTodos({ matter_id: matter.matter_id });
  assert.equal(todos.length, deadlines.length);
  deadlines.forEach(([, utc], i) => {
    const todo = todos.find((x) => x.title === "待办" + i);
    assert.equal(todo.due_at, utc);
    assert.deepEqual(todo.source_ref, expected);
  });
  const fact = s.ledger.searchRoster("小林").flatMap((p) => p.facts).find((f) => f.content === "负责海报");
  assert.deepEqual(fact.source_ref, expected);
});

test("out-of-batch or conflicting citations reject the batch until a valid retry", async (t) => {
  let project;
  const { s } = await stack(t, {
    async invoke() {
      return { text: "[处理结果] {说明} " + JSON.stringify({ projects: [project] }) + "（完毕）",
        model_id: "fixture", finish_reason: "stop", usage: null };
    },
  });
  const first = s.archive.ingestMessage(tea.messages[0]).source_ref;
  const second = s.archive.ingestMessage(tea.messages[5]).source_ref;
  const missing = { record_id: "outside-this-batch" };
  const base = { title: "事项", summary: '带有 "引号"、反斜杠 \\ 和 } 的说明', sources: [0] };
  for (const invalid of [
    { source_refs: [missing] },
    { source_refs: [{ ...first, revision: first.revision + 1 }] },
    { source_refs: [{ ...first, namespace: "other" }] },
    { fields: [{ field_name: "location", value: "活动室", source: 0, source_ref: missing }] },
    { todos: [{ title: "预算", source: 0, source_ref: { record_id: second.record_id } }] },
    { profiles: [{ fact_type: "factual_role", content: "负责海报", source_ref: missing }] },
  ]) {
    project = { ...base, ...invalid };
    await assert.rejects(s.tick(), /Unknown or ambiguous source/);
    assert.equal(s.scheduler.getPolicy(first.scope_key).last_processed_seq, 0);
    assert.deepEqual(s.ledger.listMatters({}), []);
  }
  project = { ...base, source_refs: [{ record_id: first.record_id }] };
  await s.tick();
  assert.equal(s.scheduler.getPolicy(first.scope_key).last_processed_seq, 2);
  assert.equal(s.ledger.listMatters({}).length, 1);
});

test("each extraction retries from its own finish time while healthy notes enter coordination once", async t => {
  const calls = [], merges = [];
  let fail = true;
  const { s } = await stack(t, {
    async invoke(slot, prompt) {
      const text = JSON.parse(prompt).records[0][3];
      calls.push(text);
      if (text === "超长" && fail) {
        s.clock.advance(135000);
        return { text: "partial", model_id: "test", usage: null, finish_reason: "length" };
      }
      if (text === "坏格式" && fail) return { text: '{"projects":', model_id: "test", usage: null, finish_reason: "stop" };
      return { text: JSON.stringify({ projects: [{ title: text, summary: text, sources: [0] }] }),
        model_id: "test", usage: null, finish_reason: "stop" };
    },
    async invokeConversation(slot, messages) {
      const ps = JSON.parse(messages.at(-1).content).notes.flatMap(n => n.projects);
      merges.push(ps.map(p => p.title));
      return { text: JSON.stringify({ routes: ps.map(p => ({ project_key: p.project_key, target_group_id: "gp_tea" })) }),
        model_id: "test", usage: null, finish_reason: "stop" };
    },
  }, 5);
  const policies = [tea.policies[0], tea.policies[1], tea.policies[3]];
  for (const p of policies) s.scheduler.upsertPolicy({ ...p, delay_s: 300, daily_token_limit: 100000 });
  ["成功", "超长", "坏格式"].forEach((text, i) => s.archive.ingestMessage({ ...tea.messages[i], text }));
  await s.tick();
  s.clock.advance(300000);
  const result = await s.tick();
  assert.equal(result.processed_count, 1);
  assert.deepEqual(merges, [["成功"]]);
  assert.equal(result.extraction_failures.length, 2);
  assert.equal(s.scheduler.getPolicy(policies[0].scope_key).last_processed_seq, 1);
  for (const failure of result.extraction_failures) {
    const policy = s.scheduler.getPolicy(policies[failure.through_seq - 1].scope_key);
    assert.equal(policy.last_processed_seq, 0);
    assert.equal(Date.parse(policy.scheduled_fire_at) - Date.parse(failure.failed_at), 300000);
  }
  assert.equal(result.extraction_failures.find(f => f.through_seq === 2).failed_at, s.clock.now().toISOString());
  fail = false;
  s.clock.advance(300000);
  assert.equal((await s.tick()).processed_count, 2);
  assert.equal(calls.filter(c => c === "成功").length, 1);
  assert.equal(s.ledger.listMatters({}).length, 3);
});

test("a move supersedes the previous slot, disputed and obsolete evidence stay historical, list and labels survive", async t => {
  const fixture = ["开场 14:30 在 302 室", "改至 16:00，305 室", "16:00 场务仍称 302 室待确认", "无关",
    "另请小乙负责交清单", "Room 305 /", ...Array.from({ length: 8 }, (_, i) => "展品 A0" + (i+1))];
  const { s } = await stack(t, {
    async invoke(_slot, prompt) {
      const records = JSON.parse(prompt).records;
      const field = (source, field_name, value, quote) => ({ source, field_name, value, quote });
      const project = { title: "物资会", summary: "合成安排", sources: records.map(r => r[0]) };
      if (records.length > 2) Object.assign(project, {
        fields: [
          field(0,"status","active"), field(0,"start_time","14:30"), field(0,"location","302室"),
          field(2,"start_time","16:00","16:00"), field(2,"location","305室","305 室"),
          field(3,"location","302室","场务仍称 302 室"), field(5,"location","Room305 /"),
          field(3,"quantity",77), ...fixture.slice(6).map((v,i) => field(i+6,"exhibit",v)),
        ],
        todos: [{ source: 3, quote: "小乙负责交清单", title: "交清单", assignee: "sender" }],
        profiles: [{ source: 4, fact_type: "factual_role", content: "负责交清单" }],
      });
      else project.fields = [field(0,"status","cancelled"), field(1,"status","active"), field(1,"location","302室")];
      return { text: JSON.stringify({ projects: [project] }), model_id: "test", usage: null, finish_reason: "stop" };
    },
  });
  const ingest = (text, i) => s.archive.ingestMessage({ ...tea.messages[0], text, message_id: "schedule-" + i,
    occurred_at: new Date(Date.parse(tea.messages[0].occurred_at) + i * 1000).toISOString() }).source_ref;
  const refs = fixture.map(ingest);
  await s.tick();
  const [m] = s.ledger.listMatters({});
  const read = () => s.ledger.getMatterDetail(m.matter_id);
  const item = key => read().fields.find(f => f.field_name === key);
  assert.equal(read().schedule_status, "rescheduled");
  assert.equal(m.schedule_status, "rescheduled");
  assert.match(rows(s, "SELECT fallback_body FROM notify_owner_notifications")[0].fallback_body, /开场时间改为 16:00/);
  assert.equal(item("start_time").value, "16:00");
  assert.equal(item("location").value, "305室");
  for (const key of ["start_time", "location"]) assert.deepEqual(item(key).source_ref, refs[1]);
  assert.equal(item("quantity"), undefined);
  assert.deepEqual(item("exhibit").value, fixture.slice(6));
  assert.deepEqual(read().field_history.filter(f => f.field_name === "exhibit").map(f => f.value), fixture.slice(6));
  assert.equal(s.ledger.listConflicts("open").length, 1);
  assert.deepEqual(s.ledger.listConflicts("open")[0].source_refs, [refs[1], refs[2]]);
  const [todo] = read().todos;
  assert.equal(todo.assignee_name, "小乙");
  assert.equal(todo.assignee_person_id, null);
  assert.deepEqual(todo.source_ref, refs[4]);
  assert.equal(rows(s, "SELECT * FROM brain_member_profiles").length, 0);
  ingest("取消物资会", 20);
  ingest("日通知作废：原 302 室", 21);
  await s.tick();
  assert.equal(read().status, "cancelled");
  assert.match(read().summary, /^已取消/);
  assert.equal(item("status").value, "cancelled");
  assert.equal(read().candidate_sources.length, fixture.length + 2);
  assert.equal(read().todos[0].status, "open");
  assert.deepEqual(s.ledger.listConflicts("open"), []);
  assert.equal(read().field_history.filter(f => f.intent === "old_notice").length, 2);
});
