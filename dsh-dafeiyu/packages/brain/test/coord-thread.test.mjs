import assert from "node:assert/strict";
import test from "node:test";
import { encodeScopeKey } from "@dafeiyu/contracts";
import { fixture_six_groups_tea_party as fixture } from "@dafeiyu/contracts/testing";
import { cleanup, configure, openStack, rows, temp } from "./support.mjs";

const tea = "三创下午茶", survey = "测绘实习报告";
const identity = { platform: "qq", account_id: "fixture", conversation_type: "private", conversation_id: "private-notes" };
const scope_key = encodeScopeKey(identity);
function setup(t, options = {}) {
  const root = temp();
  const c = { chats: [], extracts: [], replies: [], tokens: 31, choose: p => ({
    target_group_id: p.title === tea ? "gp_tea" : "gp_survey" }) };
  const reply = (text, tokens) => ({ text, usage: { prompt_tokens: tokens, completion_tokens: 2, total_tokens: tokens+2 },
    model_id: "local-fixture", finish_reason: "stop" });
  const model = {
    async invoke(slot, body) {
      assert.equal(slot, "group_notes");
      const input = JSON.parse(body); c.extracts.push(input);
      return reply(JSON.stringify({ projects: input.records.map(([source,,,text]) => ({
        title: text, summary: text, sources: [source], fields: text === "地点补充" ? [{ source, field_name: "location", value: "302" }] : [],
      })) }), 8);
    },
    async invokeConversation(slot, messages) {
      assert.equal(slot, "coordination");
      c.chats.push(structuredClone(messages));
      if (c.onCall) c.onCall();
      const routes = JSON.parse(messages.at(-1).content).notes.flatMap(n => n.projects.map(p =>
        ({ project_key: p.project_key, ...c.choose(p,messages) })));
      const response = c.malformed ? "unfinished{" : "  " + JSON.stringify({ routes }) + "\n";
      c.replies.push(response);
      return reply(response, c.tokens);
    },
  };
  c.model = model;
  const open = () => openStack(root, model, "http://127.0.0.1:1", undefined, 0, options);
  c.s = open();
  t.after(() => { c.s.close(); cleanup(root); });
  configure(c.s, fixture);
  c.s.scheduler.upsertPolicy({ ...fixture.policies[0], ...identity, scope_key, delay_s: 0, daily_token_limit: null,
    group_id: "gp_tea", group_ids: ["gp_tea", "gp_survey"] });
  let sequence = 0;
  c.send = (...texts) => {
    for (const text of texts) c.s.archive.ingestMessage({ ...fixture.messages[0], ...identity, text, message_id: "coord-" + ++sequence });
    return c.s.tick();
  };
  c.reopen = () => { c.s.close(); c.s = open(); };
  c.status = () => c.s.ledger.getCoordThreadStatus();
  return c;
}

test("one private chat extraction routes two projects, reopens and extends the exact user/assistant prefix", async t => {
  const c = setup(t);
  await c.send(tea, survey);
  assert.equal(c.extracts.length, 1);
  assert.deepEqual(c.extracts[0].related_domains.map(g => g.group_id), ["gp_tea","gp_survey"]);
  assert.deepEqual(c.s.ledger.listMatters({}).map(m => [m.group_id,m.title,m.board_visible]), [
    ["gp_survey",survey,true], ["gp_tea",tea,true],
  ]);
  const baseline = JSON.parse(c.chats[0][0].content);
  assert.deepEqual(baseline.domains.map(d => d.group_id), ["gp_survey","gp_tea"]);
  assert.deepEqual(baseline.roster.map(r => r.person_id), baseline.roster.map(r => r.person_id).sort());
  assert.deepEqual(baseline.notes[0].related_domains, ["gp_tea","gp_survey"]);
  const [teaMatter] = c.s.ledger.listMatters({ group_id: "gp_tea" });
  c.s.ledger.applyOwnerDecision({ matter_id: teaMatter.matter_id, field_name: "date", value: "周日", source_ref: baseline.notes[0].source_refs[0] });
  c.s.scheduler.upsertGroup({ ...fixture.groups[0], group_id: "gp_new", name: "新专题" });
  c.reopen();
  c.choose = (_,messages) => ({ target_group_id: "gp_tea", target_title: JSON.parse(messages[0].content).notes[0].projects[0].title });
  await c.send("地点补充");
  assert.deepEqual(c.chats[1].slice(0,-1), [...c.chats[0], { role:"assistant", content:c.replies[0] }]);
  const delta = JSON.parse(c.chats[1].at(-1).content);
  assert.deepEqual(Object.keys(delta), ["domains","owner_decisions","notes"]);
  assert.deepEqual(delta.domains.map(d => d.group_id), ["gp_new"]);
  assert.equal(delta.owner_decisions[0].value_json, '"周日"');
  assert.equal(c.status().turn_count, 2);
  assert.equal(c.status().last_prompt_tokens, 31);
  assert.equal(c.s.ledger.listMatters({}).length, 2);
  assert.equal(c.s.ledger.getMatterDetail(teaMatter.matter_id).fields.find(f => f.field_name === "location").value, "302");
  assert.ok(c.s.ledger.getMatterDetail(teaMatter.matter_id).fields.some(f => f.field_name === "date" && f.confidence_level === "owner_confirmed"));
  assert.equal(c.extracts.length, 2);
});

for (const [limit, value, tokens] of [["coord_max_turns",1,31],["coord_max_prompt_tokens",20,20]]) {
  test("automatic rollover at " + limit + " and manual reset retain archived generations", async t => {
    const c = setup(t, { [limit]: value });
    c.tokens = tokens;
    await c.send(tea); await c.send(survey);
    assert.equal(c.chats[1].length, 1);
    assert.ok(JSON.parse(c.chats[1][0].content).matters.some(m => m.title === tea));
    assert.deepEqual([c.status().generation,c.status().turn_count], [2,1]);
    c.s.ledger.resetCoordThread(); c.reopen();
    assert.deepEqual([c.status().generation,c.status().turn_count,c.status().last_prompt_tokens], [3,0,0]);
    assert.deepEqual(rows(c.s,"SELECT generation,count(*) AS n FROM brain_coord_thread_messages GROUP BY generation")
      .map(r => [r.generation,r.n]), [[1,2],[2,2]]);
  });
}

test("a guessed cross-domain homonym stays local and raises a sourced conflict", async t => {
  const c = setup(t);
  await c.send(tea);
  const [original] = c.s.ledger.listMatters({});
  c.s.state_db.runInTransaction(tx => c.s.processor.commitChangesInTx(tx, {
    matters: [{ ...original, matter_id: "mt_second", group_id: "gp_survey", fields: [] }],
    todos: [], local_views: [], notifications: [], pending_memories: [], conflicts: [],
  }));
  await c.send(tea);
  assert.equal(c.s.ledger.getGroupLocalView(scope_key).projects.length, 1);
  assert.equal(rows(c.s,"SELECT reason FROM notify_owner_notifications WHERE matter_id IS NULL")[0].reason, "matter_conflict");
  const ref = JSON.parse(c.chats[0][0].content).notes[0].source_refs[0];
  assert.equal(c.s.ledger.applyOwnerDecision({title: tea,field_name:"date",value:"周日",source_ref:ref}).code,"AMBIGUOUS_TARGET");
  assert.equal(rows(c.s,"SELECT count(*) AS n FROM brain_project_sources")[0].n, 1);
});

test("failed JSON and failed ledger commits leave the thread, rollover and watermarks unchanged", async t => {
  const c = setup(t, { coord_max_turns: 1 });
  await c.send(tea);
  const status = c.status();
  c.malformed = true;
  await assert.rejects(c.send(survey));
  c.malformed = false;
  c.s.state_db.runInTransaction(tx => tx.exec("CREATE TRIGGER interrupt BEFORE INSERT ON brain_project_sources BEGIN SELECT RAISE(ABORT,'interrupt'); END;"));
  await assert.rejects(c.s.tick(), /interrupt/);
  assert.deepEqual(c.status(), status);
  assert.equal(c.s.scheduler.getPolicy(scope_key).last_processed_seq, 1);
  assert.equal(rows(c.s,"SELECT count(*) AS n FROM brain_coord_thread_messages")[0].n, 2);
  c.s.state_db.runInTransaction(tx => tx.exec("DROP TRIGGER interrupt"));
  await c.s.tick();
  assert.deepEqual([c.status().generation,c.status().turn_count], [2,1]);
  assert.equal(c.s.scheduler.getPolicy(scope_key).last_processed_seq, 2);
});

test("manual reset during inference rebases coordination without repeating extraction", async t => {
  const c = setup(t);
  c.onCall = () => { c.onCall = null; c.s.ledger.resetCoordThread(); };
  await c.send(tea,survey);
  assert.equal(c.extracts.length, 1);
  assert.equal(c.chats.length, 2);
  assert.deepEqual([c.status().generation,c.status().turn_count], [2,1]);
  assert.equal(rows(c.s,"SELECT count(*) AS n FROM brain_coord_thread_messages WHERE generation=1")[0].n, 0);
});

test("disabled domains remain local and a single hinted chat can explicitly refer to another domain", async t => {
  const c = setup(t);
  const policy = c.s.scheduler.getPolicy(scope_key);
  c.s.scheduler.upsertPolicy({ ...policy, group_id: "gp_tea", group_ids: ["gp_tea"] });
  c.s.scheduler.upsertGroup({ ...fixture.groups.find(g => g.group_id === "gp_survey"), board_enabled: false });
  await c.send("测绘组的报告");
  assert.equal(c.s.ledger.listMatters({}).length, 0);
  assert.equal(c.s.ledger.getGroupLocalView(scope_key).projects[0].title, "测绘组的报告");
  c.s.scheduler.upsertGroup({ ...fixture.groups.find(g => g.group_id === "gp_survey"), board_enabled: true });
  await c.send("测绘组实习");
  assert.deepEqual(c.s.ledger.listMatters({}).map(m => [m.group_id,m.board_visible]), [["gp_survey",true]]);
  assert.equal(c.extracts.length, 2);
});

test("legacy single-turn caller can route a multi-hint batch through the same coordinator prompt", async t => {
  const c = setup(t);
  const single = c.model.invoke.bind(c.model), reply = c.model.invokeConversation.bind(c.model);
  delete c.model.invokeConversation;
  c.model.invoke = (slot, text) => slot === "coordination" ? reply(slot, [{ role: "user", content: text }]) : single(slot, text);
  await c.send(tea,survey);
  assert.equal(c.extracts.length, 1);
  assert.equal(c.status().turn_count, 1);
  assert.deepEqual(c.s.ledger.listMatters({}).map(m => m.group_id), ["gp_survey","gp_tea"]);
});

test("an unrelated cancellation cannot inherit the title and conflicts of an earlier cancelled event", async t => {
  const c = setup(t);
  await c.send(tea);
  const [prior] = c.s.ledger.listMatters({});
  const ref = JSON.parse(c.chats[0][0].content).notes[0].source_refs[0];
  // Earlier versions kept an active header alongside an authoritative cancelled field.
  const field = { field_name:"status", value:"cancelled", source_ref:ref, confidence_level:"group_confirmed", evidence_status:"active" };
  c.s.state_db.runInTransaction(tx => c.s.processor.commitChangesInTx(tx, {
    matters:[{...prior,fields:[field]}], todos:[], conflicts:[], notifications:[], pending_memories:[], local_views:[],
  }));
  c.s.state_db.runInTransaction(tx => tx.prepare("INSERT INTO brain_matter_conflicts VALUES (?,?,?,?,?,?)")
    .run("cf_old",prior.matter_id,"location","原场地待确认",JSON.stringify([ref]),"open"));
  const before = c.s.ledger.getMatterDetail(prior.matter_id);
  let hints;
  c.model.invoke = async (_,body) => {
    hints = JSON.parse(body).existing_titles;
    return { text:JSON.stringify({projects:[{ title:tea, summary:"春季摄影展已取消，核对展板的待办保留。",
      sources:[0,1,2], fields:[{source:0,field_name:"start_time",value:"14:00",intent:"old_notice"},
        {source:1,field_name:"start_time",value:"15:30",intent:"reschedule"},
        {source:2,field_name:"status",value:"cancelled"}] }]}),
      model_id:"fixture",finish_reason:"stop",usage:{prompt_tokens:12,completion_tokens:2,total_tokens:14} };
  };
  c.choose = () => ({ target_group_id: "gp_tea", target_title: tea });
  await c.send("春季摄影展原定14:00开场","春季摄影展改期到15:30","春季摄影展现已取消，保留核对展板的待办");
  assert.deepEqual(c.s.ledger.getMatterDetail(prior.matter_id),before);
  assert.equal(c.s.ledger.listConflicts("open")[0].conflict_id,"cf_old");
  assert.deepEqual(hints,[]);
  const [next] = c.s.ledger.listMatters({q:"春季摄影展"});
  assert.equal(next.status,"cancelled");
  assert.equal(c.s.ledger.getMatterDetail(next.matter_id).fields.find(f=>f.field_name==="start_time").value,"15:30");
  assert.equal(c.s.ledger.getMatterDetail(next.matter_id).candidate_sources.length,3);
});

test("a coordinator echo of a new title creates one matter but a missing follow-up target stays local", async t => {
  const c = setup(t);
  c.choose = p => ({ target_group_id: "gp_tea", target_title: p.title === tea ? tea : "未找到的旧事项" });
  await c.send(tea);
  const [created] = c.s.ledger.listMatters({});
  assert.equal(created?.title, tea);
  await c.send(tea, "地点补充");
  assert.deepEqual(c.s.ledger.listMatters({}).map(m => m.matter_id), [created.matter_id]);
  const detail = c.s.ledger.getMatterDetail(created.matter_id);
  assert.equal(detail.candidate_sources.length, 2);
  assert.ok(!detail.fields.some(f => f.field_name === "location"));
});
