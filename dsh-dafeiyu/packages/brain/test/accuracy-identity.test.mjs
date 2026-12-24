import test from "node:test";
import assert from "node:assert/strict";
import { fixture_six_groups_tea_party as tea } from "@dafeiyu/contracts/testing";
import { cleanup, configure, openStack, rows, temp } from "./support.mjs";

const reply = body => ({ text: JSON.stringify(body), model_id: "offline", finish_reason: "stop", usage: null });

test("owner is included in extractor roster even for unassigned groups and @owner maps to mine", async t => {
  const root = temp();
  let capturedPrompt = null;
  const s = openStack(root, {
    async invoke(slot, prompt) {
      if (slot === "group_notes") {
        capturedPrompt = JSON.parse(prompt);
        return reply({
          projects: [{
            title: "材料提交",
            summary: "同学催促主人提交材料",
            sources: [0],
            todos: [{ source: 0, quote: "请大鱼今晚20点前提交材料", title: "提交材料", assignee: null, assignee_name: "大鱼", due_at: "2026-12-13 20:00", priority: "high" }],
          }],
        });
      }
      return reply({ routes: [], explanations: [] });
    },
    async invokeConversation(slot, messages) {
      assert.equal(slot, "coordination");
      const { notes } = JSON.parse(messages.at(-1).content);
      return reply({
        routes: notes.flatMap(n => n.projects.map(p => ({ project_key: p.project_key, target_group_id: "gp_tea", matter_id: null }))),
        explanations: [],
      });
    },
  }, "http://127.0.0.1:1");
  t.after(() => { s.close(); cleanup(root); });
  configure(s, tea);

  // Save owner profile into plugin_settings and mark owner in a different org than the unassigned group.
  s.state_db.runInTransaction(tx => {
    tx.exec("CREATE TABLE IF NOT EXISTS plugin_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)");
    tx.prepare("INSERT INTO plugin_settings VALUES ('owner_profile', ?, ?)").run(JSON.stringify({
      display_name: "林主人",
      aliases: ["大鱼"],
      qq_accounts: ["77777"],
      wechat_accounts: [],
      role_note: "负责人",
    }), "2026-12-13T00:00:00.000Z");
  });
  s.ledger.importRoster("json", JSON.stringify([{
    person_id: "ps_owner_custom",
    display_name: "林主人",
    org_name: "独立组织",
    is_owner: true,
    identities: [{ platform: "qq", account_id: "fixture-qq", external_sender_id: "77777", display_name: "林主人", confirmed: true }],
  }]));
  // Set G1 policy to have NO group hint (group_id: null, group_ids: [])
  s.scheduler.upsertPolicy({ ...tea.policies[0], group_id: null, group_ids: [], delay_s: 0 });

  s.archive.ingestMessage({
    ...tea.messages[0],
    sender_id: "other-peer",
    sender_name: "同学甲",
    message_id: "at-owner-1",
    text: "[CQ:at,qq=77777] 请大鱼今晚20点前提交材料",
  });
  const report = await s.tick();

  assert.ok(capturedPrompt, "extractor must run");
  assert.ok(capturedPrompt.roster.some(r => r[0] === "ps_owner_custom" && r[2] === true), "owner included despite empty group hints");
  assert.equal(capturedPrompt.owner?.display_name, "林主人");
  assert.equal(capturedPrompt.owner?.person_id, "ps_owner_custom");
  assert.deepEqual(capturedPrompt.owner?.aliases, ["大鱼"]);
  assert.equal(capturedPrompt.mentions?.["0"]?.mentions_owner, true);

  const todos = s.ledger.listTodos({ ownership: "mine" });
  assert.equal(todos.length, 1);
  assert.equal(todos[0].assignee_person_id, "ps_owner_custom");
  assert.equal(todos[0].priority, "high");
  // Standalone high-priority todo must emit an urgent notification even without pre-existing schedule conflicts!
  assert.equal(report.pending_event_ids.length, 1);
  assert.match(rows(s, "SELECT fallback_body FROM notify_owner_notifications")[0].fallback_body, /紧急待办（我）.*提交材料/);
});

test("runner supplies cross-batch recent_context to extractor without duplicating current batch", async t => {
  const root = temp();
  const seenPrompts = [];
  const s = openStack(root, {
    async invoke(slot, prompt) {
      const parsed = JSON.parse(prompt);
      seenPrompts.push(parsed);
      const isSecond = parsed.records.some(r => r[3].includes("改到20:00"));
      return reply({
        projects: [{
          title: "项目组例会",
          summary: isSecond ? "例会改到20:00" : "例会定在19:00",
          sources: [0],
          fields: [{ source: 0, field_name: "start_time", value: isSecond ? "20:00" : "19:00", quote: isSecond ? "改到20:00" : "19:00", confidence: "group_confirmed", ...(isSecond ? { intent: "reschedule" } : {}) }],
        }],
      });
    },
    async invokeConversation(slot, messages) {
      const { notes } = JSON.parse(messages.at(-1).content);
      const existing = s.ledger.listMatters({ group_id: "gp_tea" })[0]?.matter_id ?? null;
      return reply({
        routes: notes.flatMap(n => n.projects.map(p => ({ project_key: p.project_key, target_group_id: "gp_tea", matter_id: existing }))),
        explanations: [],
      });
    },
  }, "http://127.0.0.1:1");
  t.after(() => { s.close(); cleanup(root); });
  configure(s, tea);

  s.archive.ingestMessage({
    ...tea.messages[0],
    message_id: "ctx-1",
    occurred_at: "2026-12-13T03:01:00.000Z",
    text: "周三19:00在三教201开项目组例会",
  });
  await s.tick();

  s.archive.ingestMessage({
    ...tea.messages[0],
    message_id: "ctx-2",
    occurred_at: "2026-12-13T03:05:00.000Z",
    text: "改到20:00了",
  });
  await s.tick();

  assert.equal(seenPrompts.length, 2);
  assert.equal(seenPrompts[0].recent_context, undefined);
  assert.equal(seenPrompts[1].recent_context?.length, 1);
  assert.match(seenPrompts[1].recent_context[0][2], /三教201开项目组例会/);
  const detail = s.ledger.getMatterDetail(s.ledger.listMatters({})[0].matter_id);
  assert.equal(detail.fields.find(f => f.field_name === "start_time").value, "20:00");
  assert.match(detail.summary, /例会改到20:00/);
  assert.doesNotMatch(detail.summary, /\bstart_time\b/);
});

test("plugin_settings defaults hot-update coord thread limits and urgent_rules toggles", async t => {
  const root = temp();
  const s = openStack(root, {
    async invoke() {
      return reply({
        projects: [{
          title: "紧急演练",
          summary: "高优待办",
          sources: [0],
          todos: [{ source: 0, quote: "立刻处理", title: "立刻处理", assignee: "sender", priority: "high" }],
        }],
      });
    },
    async invokeConversation(_slot, messages) {
      const { notes } = JSON.parse(messages.at(-1).content);
      return reply({
        routes: notes.flatMap(n => n.projects.map(p => ({ project_key: p.project_key, target_group_id: "gp_tea", matter_id: null }))),
        explanations: [],
      });
    },
  }, "http://127.0.0.1:1");
  t.after(() => { s.close(); cleanup(root); });
  configure(s, tea);

  s.state_db.runInTransaction(tx => {
    tx.exec("CREATE TABLE IF NOT EXISTS plugin_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)");
    tx.prepare("INSERT INTO plugin_settings VALUES ('defaults', ?, ?)").run(JSON.stringify({ coord_max_turns: 42, coord_max_prompt_tokens: 36000 }), "2026-12-13T00:00:00.000Z");
    tx.prepare("INSERT INTO plugin_settings VALUES ('urgent_rules', ?, ?)").run(JSON.stringify({ enabled: true, notify_high_priority_todo: false, notify_schedule_change: true }), "2026-12-13T00:00:00.000Z");
  });

  const status = s.ledger.getCoordThreadStatus();
  assert.equal(status.max_turns, 42);
  assert.equal(status.max_prompt_tokens, 36000);

  s.archive.ingestMessage({ ...tea.messages[0], message_id: "muted-hi", text: "紧急演练：我来立刻处理" });
  const report = await s.tick();
  assert.deepEqual(report.pending_event_ids, [], "high priority todo alert suppressed when notify_high_priority_todo=false");
});

test("model-prompt semantic urgent_alerts fires without projects, honors custom criteria, validates quotes and deduplicates fast-watch", async t => {
  const root = temp();
  const capturedPrompts = [];
  let coordCalls = 0;
  const s = openStack(root, {
    async invoke(slot, prompt) {
      assert.equal(slot, "group_notes");
      const parsed = JSON.parse(prompt);
      capturedPrompts.push(parsed);
      return reply({
        projects: [],
        urgent_alerts: [
          { source: 0, urgency: "urgent", title: "实验课临时改到下午两点", reason: "助教通知课程时间变更", quote: "改到下午两点" },
          { source: 1, urgency: "urgent", title: "伪造引用应被过滤", reason: "测试校验", quote: "不存在的文字" },
          { source: 99, urgency: "urgent", title: "越界序号应被过滤", reason: "测试校验", quote: "" },
        ],
      });
    },
    async invokeConversation() {
      coordCalls++;
      return reply({ routes: [], explanations: [] });
    },
  }, "http://127.0.0.1:1");
  t.after(() => { s.close(); cleanup(root); });
  configure(s, tea);

  // Set custom natural-language urgent criteria and recent_context_count=0
  s.state_db.runInTransaction(tx => {
    tx.exec("CREATE TABLE IF NOT EXISTS plugin_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)");
    tx.prepare("INSERT INTO plugin_settings VALUES ('urgent_rules', ?, ?)").run(JSON.stringify({
      enabled: true,
      notify_model_urgent: true,
      model_prompt_hint: "凡涉及实验课时间地点变动必须提醒",
    }), "2026-12-13T00:00:00.000Z");
    tx.prepare("INSERT INTO plugin_settings VALUES ('defaults', ?, ?)").run(JSON.stringify({
      recent_context_count: 0,
    }), "2026-12-13T00:00:00.000Z");
  });

  const m1 = s.archive.ingestMessage({
    ...tea.messages[0],
    sender_id: "ta-1",
    sender_name: "助教老师",
    message_id: "sem-urg-1",
    text: "通知大家：明早实验课改到下午两点，地点不变",
  });
  s.archive.ingestMessage({
    ...tea.messages[0],
    sender_id: "peer-2",
    sender_name: "同学乙",
    message_id: "sem-urg-2",
    text: "好的收到",
  });
  const report = await s.tick();

  assert.equal(capturedPrompts.length, 1);
  assert.equal(capturedPrompts[0].urgent_criteria, "凡涉及实验课时间地点变动必须提醒");
  assert.equal(coordCalls, 0, "standalone urgent_alerts without projects must not spend coordination tokens");
  assert.equal(report.pending_event_ids.length, 1);
  const notifs = rows(s, "SELECT event_id, urgency, fallback_body FROM notify_owner_notifications");
  assert.equal(notifs.length, 1);
  assert.match(notifs[0].event_id, /^nt_ai_/);
  assert.equal(notifs[0].urgency, "urgent");
  assert.match(notifs[0].fallback_body, /实验课临时改到下午两点[\s\S]*助教通知课程时间变更/);

  // Second message already alerted by 0-Token fast-watch (nt_fast_...) must NOT emit a duplicate nt_ai_ alert.
  const { createHash } = await import("node:crypto");
  const m3 = s.archive.ingestMessage({
    ...tea.messages[0],
    sender_id: "ta-1",
    sender_name: "助教老师",
    message_id: "sem-urg-3",
    occurred_at: "2026-12-13T03:20:00.000Z",
    text: "再次提醒：改到下午两点别迟到",
  });
  const fastId = "nt_fast_" + createHash("sha256").update(JSON.stringify([m3.source_ref.namespace, m3.source_ref.record_id])).digest("hex").slice(0, 24);
  s.state_db.runInTransaction(tx => {
    tx.prepare(`INSERT INTO notify_owner_notifications
      (notification_id,event_id,version,urgency,reason,summary_json,fallback_body,dispatch_status,expires_at,created_at)
      VALUES('n_fast_dup',?,1,'urgent','urgent_change','{}','fast','dispatched','2026-12-14T00:00:00.000Z','2026-12-13T03:20:01.000Z')`).run(fastId);
  });
  const report2 = await s.tick();
  assert.equal(capturedPrompts[1].recent_context, undefined, "recent_context_count=0 must omit recent_context");
  assert.deepEqual(report2.pending_event_ids, [], "already fast-watched message must not double-alert");
  assert.equal(m1.source_ref.record_id !== m3.source_ref.record_id, true);
});
