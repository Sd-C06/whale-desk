import test from "node:test";
import assert from "node:assert/strict";
import { fixture_six_groups_tea_party as fixture } from "@dafeiyu/contracts/testing";
import { cleanup, configure, openStack, rows, temp } from "./support.mjs";

const title = "冬季分享会";
const link = "https://example.org/events/123?date=2026";
const reply = body => ({ text: JSON.stringify(body), model_id: "offline", finish_reason: "stop", usage: null });
const date = value => ({ source: 0, field_name: "date", value, quote: value, confidence: "group_confirmed" });
const task = { source: 0, title: "交海报", quote: "我负责交海报", assignee: "sender" };

function setup(t, explanations = []) {
  const root = temp();
  let sequence = 0, projects, target;
  const s = openStack(root, {
    async invoke(slot) {
      assert.equal(slot, "group_notes");
      return reply({ projects });
    },
    async invokeConversation(slot, messages) {
      assert.equal(slot, "coordination");
      const { notes } = JSON.parse(messages.at(-1).content);
      return reply({ routes: notes.flatMap(n => n.projects.map(p => ({
        project_key: p.project_key, target_group_id: n.related_domains[0], matter_id: target,
      }))), explanations });
    },
  }, "http://127.0.0.1:1");
  t.after(() => { s.close(); cleanup(root); });
  configure(s, fixture);
  async function send(text, project = {}, group = "G1", matter = null, speaker) {
    const message = fixture.messages.find(m => m.conversation_id === group);
    const refs = [text].flat().map(line => s.archive.ingestMessage({
      ...message, ...(speaker && { sender_id: speaker.sender_id, sender_name: speaker.sender_name }),
      message_id: "quality-" + ++sequence, text: line,
      occurred_at: new Date(Date.parse(message.occurred_at) + sequence * 1000).toISOString(),
    }).source_ref);
    target = matter;
    projects = [{ title, summary: title, sources: refs.map((_, i) => i), ...project }];
    await s.tick();
    return refs;
  }
  const details = () => s.ledger.listMatters({}).map(m => s.ledger.getMatterDetail(m.matter_id));
  return { s, send, details };
}

test("新事项没有可附说明的编号时保留路由，真实冲突仍按原文列出", async t => {
  const { s, send, details } = setup(t, [{ matter_id: null, explanation: "不能挂靠的说明" }]);
  await send([title + "定在周日", title + "定在周一"], {
    fields: [date("周日"), { ...date("周一"), source: 1 }],
  });
  assert.equal(details().length, 1);
  const conflicts = s.ledger.listConflicts("open");
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].source_refs.length, 2);
  assert.doesNotMatch(conflicts[0].description, /不能挂靠/);
});

test("同批先处理改期再处理旧日程也按来源时间合并，不把状态变成清单", async t => {
  const { s, send, details } = setup(t);
  const active = { source: 0, field_name: "status", value: "active" };
  await send([title + "定在周日", title + "改到周一", title + "正在筹备"], {
    fields: [{ ...date("周一"), source: 1, intent: "reschedule" }, { ...active, source: 2, intent: "list" },
      date("周日"), active],
  });
  const [detail] = details();
  assert.deepEqual(s.ledger.listConflicts("open").map(c => c.field_name), []);
  assert.equal(detail.fields.find(f => f.field_name === "date").value, "周一");
  assert.equal(detail.fields.find(f => f.field_name === "status").value, "active");
  assert.deepEqual(detail.field_history.filter(f => f.field_name === "date").map(f => f.value), ["周日", "周一"]);
});

test("未知画像类别不阻断同批日程和待办，也不附带额外来源", async t => {
  const { s, send, details } = setup(t);
  const [first] = await send([title + "定在周日，我负责交海报", "我喜欢浅灰色纸张"], {
    sources: [0], fields: [date("周日")], todos: [task],
    profiles: [{ source: 1, fact_type: "material_preference", content: "喜欢浅灰色纸张" }],
  });
  const [detail] = details();
  assert.equal(detail.fields[0].value, "周日");
  assert.equal(detail.todos[0].title, task.title);
  assert.deepEqual(detail.candidate_sources.map(x => x.record_id), [first.record_id]);
  assert.equal(rows(s, "SELECT * FROM brain_member_profiles").length, 0);
});

test("未知画像类别也须校验来源是否在本批", async t => {
  const { send, details } = setup(t);
  await assert.rejects(send(title + "定在周日", {
    fields: [date("周日")], profiles: [{ source: 9, fact_type: "unexpected", content: "无依据" }],
  }), /Source outside the input batch/);
  assert.deepEqual(details(), []);
});

for (const [name, text] of [
  ["孤立链接", link], ["纯闲聊", "哈哈哈，今天天气真好呀！"], ["纯表情", "🤣👍🏽 [捂脸] ❤️"],
]) test(name + "不因模型猜测新建、改名或挂靠，归档与水位保留", async t => {
  const { s, send, details } = setup(t);
  const guess = { title: "新项目", summary: "分享材料", aliases: ["材料领取"],
    todos: [{ source: 0, title: "确认材料" }] };
  await send(text, guess);
  assert.deepEqual(details(), []);
  await send(title + "定在周日", { fields: [date("周日")] });
  const before = details();
  const [ref] = await send(text, guess, "G1", before[0].matter_id);
  assert.deepEqual(details(), before);
  assert.equal(s.ledger.getCoordThreadStatus().turn_count, 1);
  assert.equal(s.archive.getRecord(ref.namespace, ref.record_id).text, text);
  assert.equal(s.scheduler.getPolicy(fixture.policies[0].scope_key).backlog_count, 0);
});

test("有说明的链接保留两条来源和真实待办，改期更新现值并保留原话", async t => {
  const { s, send, details } = setup(t);
  const [first, url] = await send([title + "定在周日，我负责交海报，报名表如下", link],
    { fields: [date("周日")], todos: [task] });
  const [next] = await send("改到周一", { title: "活动调整", aliases: ["猜测名称"],
    fields: [{ ...date("周一"), intent: "reschedule" }] }, "G1", details()[0].matter_id);
  const [result] = details();
  assert.equal(details().length, 1);
  assert.deepEqual(result.aliases, []);
  assert.deepEqual(result.field_history.map(f => [f.value, f.source_ref.record_id]),
    [["周日", first.record_id], ["周一", next.record_id]]);
  assert.equal(result.fields[0].value, "周一");
  assert.equal(result.fields[0].source_ref.record_id, next.record_id);
  const day = s.ledger.getDailyOverview("2026-12-13");
  const [batch] = s.ledger.listBoardEvidence(day);
  assert.deepEqual(batch.fields, result.fields);
  assert.deepEqual(batch.history, result.field_history.filter(f => f.intent === "reschedule"));
  day.conflicts = [{ matter_id: result.matter_id, source_refs: [{ ...first, revision: first.revision + 1 }] }];
  assert.deepEqual(s.ledger.listBoardEvidence(day)[0].history, batch.history);
  day.conflicts[0].source_refs = [first];
  assert.deepEqual(s.ledger.listBoardEvidence(day)[0].history, result.field_history);
  assert.ok(result.candidate_sources.some(r => r.record_id === url.record_id));
  assert.equal(result.todos[0].source_ref.record_id, first.record_id);
  assert.deepEqual(s.ledger.listConflicts("open"), []);
});

test("另一群转发相同公告只留一个待办，两个来源均可回查", async t => {
  const { s, send, details } = setup(t);
  const text = title + "定在周日，我负责交海报";
  const announcement = { fields: [date("周日")], todos: [task] };
  const [a] = await send(text, announcement);
  const [b] = await send(text, announcement, "G2", null, fixture.messages[0]);
  const [result] = details();
  assert.equal(details().length, 1);
  assert.equal(result.todos.length, 1);
  assert.deepEqual(new Set(result.candidate_sources.map(r => r.record_id)), new Set([a.record_id, b.record_id]));
  assert.deepEqual(s.ledger.listConflicts("open"), []);
  await send(text, announcement, "G2");
  assert.equal(details()[0].todos.length, 2, "另一人自领相同工作仍是独立待办");
});

test("不同专题跨群同名活动按日期、分工和来源分开", async t => {
  const { send, details } = setup(t);
  for (const [group, day, action] of [["G1", "周日", "交海报"], ["G5", "周一", "交地图"]]) {
    await send(title + "定在" + day + "，我负责" + action,
      { fields: [date(day)], todos: [{ ...task, title: action, quote: "我负责" + action }] }, group);
  }
  assert.deepEqual(details().map(m => [m.group_id, m.title, m.fields[0].value,
    m.todos.map(todo => todo.title), m.fields[0].source_ref.scope_key, m.todos[0].source_ref.scope_key]).sort(), [
    ["gp_survey", title, "周一", ["交地图"], ...Array(2).fill(fixture.policies[4].scope_key)],
    ["gp_tea", title, "周日", ["交海报"], ...Array(2).fill(fixture.policies[0].scope_key)],
  ]);
});
