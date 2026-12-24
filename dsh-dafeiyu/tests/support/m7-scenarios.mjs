import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { changeFixtureRecord } from "../../packages/archive/test/support.mjs";
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  fixture_six_groups_tea_party as tea, fixture_5001_messages as stream,
  fixture_collision_and_needle as collision
} from "@dafeiyu/contracts/testing";

const channel = { account_id: "fixture-bot", owner_id: "fixture-owner" };
const policy = (s, i = 0) => s.services.scheduler.getPolicy(tea.policies[i].scope_key);
const archiveFile = s => join(s.profile, "archive.sqlite3");
async function configure(s, delay = 0, allTea = false) {
  for (const g of tea.groups) await s.api("group", g);
  for (const p of tea.policies) await s.api("policy", {
    ...p, delay_s: delay, daily_token_limit: 1000000,
    ...(allTea && { group_id: "gp_tea", allow_urgent_check: true })
  });
  await s.api("roster-import", { format: "json", content: JSON.stringify(tea.roster) });
}
async function ingestAll(s, messages) {
  const refs = [];
  for (const m of messages) {
    const r = await s.ingest(m);
    assert.equal(r.status, "created");
    refs.push(r.source_ref);
  }
  return refs;
}
async function teaBoard(s) {
  await configure(s, 2);
  const refs = await ingestAll(s, tea.messages);
  await s.until(() => policy(s).backlog_count === 2);
  s.clock.advance(2000);
  await s.until(async () => (await s.api("matters")).length === 2);
  return refs;
}
async function review(s) {
  await s.ingest({ ...tea.messages[0], message_id: "completed", text: "三创下午茶活动已完结。" });
  await s.until(() => policy(s).backlog_count === 1);
  s.clock.advance(2000);
  await s.until(async () => (await s.api("pending-memories")).length === 1);
  const [candidate] = await s.tool("memory", { action: "pending" });
  assert.equal(s.hs.requests.length, 0);
  await s.api("memory-review", { action: "confirm", candidate_id: candidate.candidate_id });
  await s.until(() => s.rows("SELECT delivered_bank FROM brain_pending_memories")[0].delivered_bank === "isolated-m7");
  return candidate;
}
const screen = {
  ...tea.messages[2], message_id: "observed-first", time_source: "observed", capture_method: "rapidocr-screen",
  text: "志愿者屏幕合成消息", needs_review: true
};

async function T1(s) {
  async function tick() {
    const run = () => s.runner.tickOnce(s.clock.now().toISOString());
    const report = await run();
    // The first scan may timestamp a new zero-delay window just after the
    // tick's input time. The host interval claims it on its next invocation.
    return !report.claimed_count && policy(s).backlog_count ? run() : report;
  }
  if (s.phase === "T1-seed") {
    await configure(s);
    const messages = stream.map((m, i) => i ? m : { ...m, text: "三创下午茶 14:00 开场。" });
    const first = await ingestAll(s, messages.slice(0, 100));
    await tick();
    assert.equal(policy(s).last_processed_seq, 100);
    const rest = await ingestAll(s, messages.slice(100));
    writeFileSync(join(s.profile, "expected.json"), JSON.stringify([...first, ...rest].map(r => r.record_id)));
    return;
  }
  const histories = () => s.rows("SELECT DISTINCT source_record_id FROM brain_matter_field_history").map(r => r.source_record_id);
  const count = table => s.rows("SELECT count(*) AS n FROM " + table)[0].n;
  if (s.phase.startsWith("T1-fault")) {
    const threshold = Number(s.phase.slice("T1-fault".length));
    assert.ok([1104, 1680, 3984].includes(threshold));
    s.exec("CREATE TRIGGER m7_fault AFTER INSERT ON brain_matter_field_history WHEN NEW.field_name='progress' AND NEW.value_json='" +
      threshold + "' BEGIN SELECT RAISE(ABORT,'m7 injected fault'); END");
    await assert.rejects(tick, /m7 injected fault/);
    s.exec("DROP TRIGGER m7_fault");
    assert.equal(policy(s).last_processed_seq, 100);
    assert.equal(histories().length, 100);
    assert.equal(count("notify_owner_notifications"), 0);
    return;
  }
  if (s.phase === "T1-cut") {
    await tick();
    assert.equal(policy(s).last_processed_seq, 5001);
    assert.deepEqual(new Set(histories()), new Set(JSON.parse(readFileSync(join(s.profile, "expected.json")))));
    assert.equal(count("brain_shared_matters"), 1);
    assert.equal(s.rows("SELECT dispatch_status FROM notify_owner_notifications")[0].dispatch_status, "pending");
    assert.equal(count("notify_clawbot_outbox"), 0);
    // Terminate without Cordis disposal, after commit and before the dispatcher wakes.
    process.exit(73);
  }
  assert.equal(count("brain_shared_matters"), 1);
  assert.equal(histories().length, 5001);
  assert.equal((await s.api("outbox")).length, 1);
  assert.equal((await s.api("desktop")).length, 1);
  assert.equal(s.rows("SELECT dispatch_status FROM notify_owner_notifications")[0].dispatch_status, "dispatched");
  const recoveredMs = performance.now() - s.activationStarted;
  assert.ok(recoveredMs < 3000, String(recoveredMs));
  console.log("T1 startup dispatch ms", Math.round(recoveredMs));
}

async function T2(s) {
  await configure(s, 300);
  await ingestAll(s, tea.messages.slice(0, -1));
  await s.until(() => policy(s).backlog_count === 1);
  const first = Date.parse(policy(s).scheduled_fire_at);
  assert.equal(first - s.clock.now().getTime(), 300000);
  s.clock.advance(1000);
  await s.ingest(tea.messages.at(-1));
  await s.until(() => policy(s).backlog_count === 2);
  assert.equal(Date.parse(policy(s).scheduled_fire_at), first);
  s.clock.advance(298999);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal((await s.api("matters")).length, 0);
  assert.equal(s.model.calls.length, 0);
  s.clock.advance(1);
  await s.until(async () => (await s.api("matters")).length === 2);
  const overview = await s.tool("overview", {});
  assert.deepEqual(overview.matters.map(m => m.group_id).sort(), ["gp_survey", "gp_tea"]);
  const [conflict] = await s.api("conflicts");
  assert.match(conflict.description, /14:30.*14:00/);
  const view = join(s.profile, "markdown", "ledger.md");
  await s.until(() => existsSync(view) && /🔴.*14:30/.test(readFileSync(view, "utf8")));
  assert.deepEqual((await s.api("todos?ownership=organization")).map(t => t.title), ["制作海报"]);
  assert.deepEqual((await s.api("todos?ownership=mine")).map(t => t.title), ["提交预算"]);
  assert.equal(s.model.calls.filter(c => c.group === tea.policies[2].display_name).length, 0);
  // Real π maps the 13-token chat input to inputTokens=5 plus an 8-token cache read.
  const usage = await s.api("tokens");
  const rows = [...usage.group_notes, ...usage.coordination];
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.equal(row.prompt_tokens, 13 * row.receipt_count);
    assert.equal(row.cache_hit_tokens, 8 * row.receipt_count);
    assert.equal(row.cache_miss_tokens, 5 * row.receipt_count);
    assert.equal(row.cache_hit_rate, 8 / 13);
    assert.equal(row.coverage_rate, 1);
  }
  assert.ok(s.rows("SELECT model_id FROM sched_token_ledger WHERE slot_role='group_notes'").every(r => r.model_id === "probe-processor/processor"));
}

async function T3(s) {
  await configure(s, 2);
  // This fixture speaks from QQ. Register that identity explicitly alongside
  // the tea member's confirmed WeChat identity before observing either speaker.
  const lin = tea.roster[1], qq = collision.messages[0];
  await s.api("roster-import", {
    format: "json", content: JSON.stringify([{
      ...lin, identities: [...lin.identities,
      { platform: qq.platform, account_id: qq.account_id, external_sender_id: qq.sender_id, display_name: qq.sender_name, confirmed: true }]
    }])
  });
  await ingestAll(s, [qq, collision.messages.at(-1)]);
  await s.until(() => policy(s, 4).backlog_count === 1);
  s.clock.advance(2000);
  await s.until(async () => (await s.api("matters")).length === 2);
  const options = await s.tool("confirm_decision", collision.owner_decision);
  assert.equal(options.code, "AMBIGUOUS_TARGET");
  assert.deepEqual(options.candidates.map(c => c.title), ["周末茶会", "周末茶会"]);
  assert.equal(new Set(options.candidates.map(c => c.group_id)).size, 2);
  const people = await s.tool("roster_profile", { q: "小林" });
  assert.equal(people.length, 2);
  assert.equal(new Set(people.map(p => p.person_id)).size, 2);
  const assigned = await s.api("todos?ownership=organization");
  for (const candidate of options.candidates) {
    const tasks = assigned.filter(t => t.matter_id === candidate.matter_id);
    const org = tea.groups.find(g => g.group_id === candidate.group_id).name;
    assert.deepEqual(tasks.map(t => t.assignee_person_id), [people.find(p => p.org_name === org).person_id]);
  }
  assert.equal((await s.tool("confirm_decision", collision.resolved_owner_decision)).status, "applied");
  await s.ingest(collision.after_decision[0]);
  await s.until(() => policy(s, 3).backlog_count === 1);
  s.clock.advance(2000);
  await s.until(() => s.rows("SELECT * FROM notify_owner_notifications WHERE reason='old_notice_conflict'").length === 1);
  for (const m of options.candidates) {
    const detail = await s.tool("matter_detail", { matter_id: m.matter_id });
    const time = detail.fields.find(f => f.field_name === "start_time");
    if (m.group_id === "gp_tea") { assert.equal(time.value, "15:00"); assert.equal(time.confidence_level, "owner_confirmed"); }
    else assert.equal(time, undefined);
  }
  const observed = await s.ingest(screen);
  assert.equal((await s.ingest({ ...screen, message_id: "observed-repeat" })).status, "ignored_ocr_duplicate");
  await s.ingest({ ...screen, message_id: "observed-new", text: "另一屏内容" });
  assert.deepEqual(await s.ingest({ ...screen, message_id: "observed-scroll-back" }), { status: "ignored_ocr_duplicate", source_ref: observed.source_ref });
  await s.http("ingest/capture-gap", {
    platform: "wechat", account_id: screen.account_id, scope_key: tea.policies[3].scope_key,
    gap_start_at: screen.occurred_at, gap_end_at: screen.occurred_at, reason: "no_screen_overlap"
  });
  assert.equal((await s.api("gaps"))[0].severity, "red");
}

async function T4(s) {
  const [ref] = await teaBoard(s);
  assert.match((await s.ask("summary", "今天的安排")).reply, /三创下午茶/);
  assert.match((await s.ask("todos", "我的待办")).reply, /提交预算/);
  assert.equal((await s.api("overview")).verify_source_calls, 0);
  const verify = (record_id = ref.record_id, expected_revision = 1) => s.tool("verify_source", { namespace: ref.namespace, record_id, expected_revision });
  const found = await verify();
  assert.equal(found.status, "found_exact");
  assert.equal(found.record.text, tea.messages[0].text);
  const revised = { revision: 2, text: "已修订的合成原话" };
  changeFixtureRecord(archiveFile(s), ref, revised, s.clock);
  const changed = await verify();
  assert.equal(changed.status, "found_revised");
  assert.equal(changed.record.revision, 2);
  assert.equal(changed.record.text, revised.text);
  assert.equal((await verify("absent")).status, "not_found");
  changeFixtureRecord(archiveFile(s), ref, { ...revised, revision: 3, deleted: true }, s.clock);
  assert.equal((await verify()).status, "deleted");
  const sql = new DatabaseSync(archiveFile(s));
  try {
    // Remove access to the table only inside this disposable archive.
    sql.exec("ALTER TABLE records RENAME TO m7_offline");
    try { assert.equal((await verify()).status, "unavailable"); } finally { sql.exec("ALTER TABLE m7_offline RENAME TO records"); }
  } finally { sql.close(); }
  s.clock.advance(190 * 86400000);
  await s.until(() => s.services.archive.verifyRecordById(ref).status === "expired_after_retention");
  assert.equal((await verify()).status, "expired_after_retention");
  assert.equal((await s.api("overview")).verify_source_calls, 6);
  assert.equal(s.hs.requests.length, 0);
}

async function T5(s) {
  await configure(s, 2, true);
  const messages = tea.policies.map((p, i) => ({
    ...tea.messages[0], platform: p.platform, account_id: p.account_id, conversation_id: p.conversation_id,
    message_id: "t5-" + i, text: i === 0 ? "三创下午茶 14:00 开场。" : i === 1 ? "三创下午茶 14:30 开场。" : "三创下午茶在活动室。"
  }));
  await ingestAll(s, [...messages, tea.messages.at(-1)]);
  await s.until(() => policy(s).backlog_count === 2);
  s.stall = true;
  await s.until(() => s.stalls === 1);
  const start = performance.now();
  const holder = s.ask("write-hold", "请帮我梳理安排");
  await s.until(() => s.stalls >= 2, 5000);
  const busyStart = performance.now();
  const reply = await s.ask("write", "请帮我调整安排");
  assert.match(reply.reply, /稍后回复/);
  const busyMs = performance.now() - busyStart;
  assert.ok(busyMs >= 4700 && busyMs < 5600);
  await s.until(async () => (await s.api("outbox")).length >= 1, 11500);
  const fallbackMs = performance.now() - start;
  assert.ok(fallbackMs < 15100 && fallbackMs > 14000, String(fallbackMs));
  s.stall = false;
  await holder;
  const { session_id } = await s.api("overview");
  const rawSchedules = typeof s.root.schedule.catalog === "function"
    ? await s.root.schedule.catalog()
    : await s.root.schedule.list({ sessionId: session_id });
  const schedules = Array.isArray(rawSchedules) ? rawSchedules : (rawSchedules?.items ?? []);
  assert.ok(schedules.some(item => item.prompt.startsWith("dafeiyu:todo:") && (!item.target || item.target.sessionId === session_id)));
  const { agent } = await s.root.sessionController.resolveAgent(session_id);
  await s.until(() => agent.session.log.some(e => e.type === "user/message" && e.data.source?.kind === "schedule" &&
    e.data.content.some(b => b.text?.includes("dafeiyu:todo:"))));
  await s.until(async () => (await s.api("outbox")).some(j => j.event_id.startsWith("dafeiyu:todo:")));
  const notices = s.rows("SELECT * FROM notify_owner_notifications");
  const conflicts = notices.filter(n => n.reason === "matter_conflict");
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].urgency, "urgent");
  assert.match(conflicts[0].fallback_body, /^【紧急】/);
  assert.equal(new Set(JSON.parse(conflicts[0].summary_json).source_refs.map(r => r.scope_key)).size, 6);
  assert.ok(conflicts[0].rendered_body.endsWith("\n" + conflicts[0].fallback_body));
  assert.equal(notices.filter(n => n.reason === "todo_due").length, 1);
  const claim = async () => (await s.http("clawbot/outbox/claim", { ...channel, limit: 10 })).items;
  const report = (item, status) => s.http("clawbot/outbox/result", { ...channel, delivery_id: item.delivery_id, lease_token: item.lease_token, status });
  const jobs = await claim();
  const urgent = jobs.find(j => j.event_id === conflicts[0].event_id);
  assert.ok(jobs.some(j => j.event_id.startsWith("dafeiyu:todo:")));
  for (const j of jobs) await report(j, j === urgent ? "unknown" : "platform_accepted");
  const retry = (await claim()).find(j => j.delivery_id === urgent.delivery_id);
  assert.equal(retry.unknown_retry_count, 1);
  await report(retry, "unknown");
  assert.ok(!(await claim()).some(j => j.delivery_id === urgent.delivery_id));
  console.log("T5 busy / fallback elapsed ms", Math.round(busyMs), Math.round(fallbackMs));
}

async function T6(s) {
  await configure(s);
  const p = tea.policies[0], scope_key = p.scope_key;
  await s.api("policy", { ...p, delay_s: 0, allow_extract: false, allow_memory_write: false });
  await s.ingest(tea.messages[0]);
  await s.until(() => s.services.scheduler.getArchiveCursorSeq() === 1);
  assert.equal(s.model.calls.length, 0);
  assert.equal(s.hs.requests.length, 0);
  await s.api("policy", { ...p, delay_s: 0, daily_token_limit: 5 });
  const reservation = s.services.scheduler.reserveTokens({ scope_key, slot_role: "group_notes", model_id: "crash", estimated_tokens: 5 });
  const status = () => s.rows("SELECT status FROM sched_token_ledger WHERE usage_id=?", reservation.usage_id)[0].status;
  s.clock.advance(599999);
  assert.equal(status(), "reserved");
  s.clock.advance(1);
  await s.until(() => status() === "expired_release");
  await s.ingest({ ...tea.messages[0], message_id: "too-expensive" });
  await s.until(() => policy(s).status === "budget_paused");
  const ref = (await s.ingest({ ...tea.messages[0], message_id: "while-paused" })).source_ref;
  assert.equal((await s.tool("verify_source", { namespace: ref.namespace, record_id: ref.record_id })).status, "found_exact");
  for (let start = 0; start < 2000; start += 20) {
    const receipts = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      s.ingest({ ...tea.messages[0], message_id: "backlog-" + (start + i) })));
    assert.ok(receipts.every(r => r.status === "created"));
  }
  await s.until(() => s.services.scheduler.getArchiveCursorSeq() === 2003);
  await s.until(async () => (await s.api("backlog")).some(a => a.reason === "high_backlog"));
  assert.equal(s.model.calls.length, 0);
  const resolved = await s.api("backlog-action", { scope_key, action: "fast_forward" });
  assert.equal(resolved.backlog_count, 0);
  assert.equal(resolved.last_processed_seq, 2003);
}

async function T7(s) {
  await teaBoard(s);
  s.hs.banks.set("old-m7", { docs: new Map([["old", { id: "old", original_text: "旧库污染", tags: [] }]]), overrides: {} });
  const c = await review(s);
  assert.equal(s.hs.banks.get("isolated-m7").overrides.retain_extraction_mode, "chunks");
  assert.equal((await s.tool("memory", { action: "get", document_id: c.candidate_id })).content, c.content);
  const countWrites = () => s.hs.requests.filter(r => r.method === "POST" && r.resource === "memories" && r.id !== "recall").length;
  const before = countWrites();
  assert.equal(before, 1);
  const recall = q => s.api("recall?q=" + encodeURIComponent(q));
  assert.equal((await recall("旧库污染")).length, 0);
  assert.ok((await recall("三创下午茶")).some(hit => hit.document_id === c.candidate_id));
  assert.equal(countWrites(), before);
  assert.ok(s.hs.requests.every(r => r.bank !== "old-m7"));
}

async function T8(s) {
  const [ref] = await teaBoard(s);
  const c = await review(s);
  assert.deepEqual(s.hs.banks.get("isolated-m7").overrides, {});
  const attachment = join(s.profile, "attachments", "orphan.txt");
  mkdirSync(join(s.profile, "attachments"), { recursive: true });
  writeFileSync(attachment, "synthetic");
  const q = { ...tea.messages[0], message_id: "attachment", attachments: ["orphan.txt"], text: "T8RawMarker882712" };
  await s.ingest(q);
  const ocr = await s.ingest(screen);
  const retained = () => [
    "SELECT matter_id,title,summary,status FROM brain_shared_matters ORDER BY matter_id",
    "SELECT * FROM brain_roster_people ORDER BY person_id",
    "SELECT * FROM brain_roster_identities ORDER BY identity_id",
    "SELECT person_id,fact_type,content,source_ref FROM brain_member_profiles ORDER BY person_id,content",
    "SELECT todo_id,title,status,ownership,source_ref FROM brain_shared_todos ORDER BY todo_id",
    "SELECT document_id,content_version,content_hash,source_refs_json FROM mem_hindsight_documents ORDER BY document_id",
  ].map(sql => s.rows(sql));
  const before = retained();
  assert.ok(before.every(rows => rows.length > 0));
  const sixMonths = s.clock.now(); sixMonths.setUTCMonth(sixMonths.getUTCMonth() + 6);
  s.clock.set(sixMonths.toISOString());
  const verify = () => s.tool("verify_source", { namespace: ref.namespace, record_id: ref.record_id });
  await s.until(async () => (await verify()).status === "expired_after_retention");
  assert.equal(existsSync(attachment), false);
  for (const [file, table] of [["archive.sqlite3", "records"], ["search_index.sqlite3", "fts_docs"]]) {
    const sql = new DatabaseSync(join(s.profile, file), { readOnly: true });
    try { assert.equal(sql.prepare("SELECT count(*) AS n FROM " + table).get().n, 0); } finally { sql.close(); }
    for (const suffix of ["", "-wal"]) {
      const path = join(s.profile, file + suffix);
      if (existsSync(path)) assert.ok(!readFileSync(path).includes(Buffer.from(q.text)));
    }
  }
  assert.equal((await s.ingest(q)).status, "ignored_purged");
  const replay = await s.ingest({ ...screen, message_id: "observed-ancient" });
  assert.equal(replay.source_ref.record_id, ocr.source_ref.record_id);
  assert.equal(replay.status, "ignored_ocr_duplicate");
  assert.deepEqual(retained(), before);
  const document = await s.tool("memory", { action: "get", document_id: c.candidate_id });
  assert.equal(document.content, c.content);
  assert.equal(document.evidence_status, "expired_after_retention");
}
async function T10(s) {
  const peer = { platform:"qq", account_id:"fixture", conversation_type:"private", conversation_id:"peer" };
  const directory = item => s.http("ingest/conversation-metadata", {items:[item]});
  await directory({...peer,conversation_id:"dormant",display_name:"好友备注"});
  await directory({...peer,conversation_type:"group",conversation_id:"known",display_name:"目录群"});
  const catalog = await s.api("policies");
  assert.deepEqual(catalog.map(p => [p.display_name,p.tier,p.allow_extract,p.discovery_acknowledged,p.backlog_count]),
    [["目录群","archive_only",false,1,0],["好友备注","archive_only",false,1,0]]);
  const original = {...tea.messages[0], ...peer, sender_id:"peer", sender_name:"", message_id:"new-private"};
  await s.ingest(original);
  const find = async () => (await s.api("policies")).find(p => p.conversation_id === "peer");
  await s.until(async () => !!(await find()));
  const fresh = await find();
  assert.deepEqual([fresh.display_name,fresh.tier,fresh.allow_extract,fresh.discovery_acknowledged,fresh.backlog_count],
    ["peer","archive_only",false,0,0]);
  assert.equal(fresh.discovered_at,s.clock.now().toISOString());
  await s.ingest({...original,message_id:"named",sender_name:"新好友"});
  await s.until(async () => (await find()).display_name === "新好友");
  await directory({...peer,display_name:"通讯录备注"});
  const scope_key = fresh.scope_key;
  await s.api("policy-ack",{scope_key});
  const blocked = await find();
  assert.deepEqual([blocked.tier,blocked.allow_extract,blocked.discovery_acknowledged],["archive_only",false,1]);
  const enabled = await s.api("policy-monitor",{scope_key,enabled:true});
  assert.equal(enabled.daily_token_limit,fresh.daily_token_limit);
  assert.deepEqual([enabled.tier,enabled.delay_s,enabled.scheduled_fire_at],["30m",1800,null]);
  const renamed = await s.api("alias",{scope_key,display_name:"手动备注",alias_of_scope_key:null});
  assert.equal(renamed.display_name_custom,1);
  await directory({...peer,display_name:"后来的备注"});
  await s.api("group",{group_id:"gp_private",name:"课程",topic_kind:"课程",board_enabled:true,description:null});
  const saved = await s.api("policy",{...enabled,tier:"custom",delay_s:900,daily_token_limit:null,group_id:"gp_private"});
  assert.deepEqual([saved.display_name,saved.daily_token_limit,saved.delay_s,saved.group_id],["手动备注",null,900,"gp_private"]);
  const again = await s.api("policy-monitor",{scope_key,enabled:true});
  assert.deepEqual([again.tier,again.delay_s,again.daily_token_limit],["custom",900,null]);
  // Simulate an older, unnamed row after its archive cursor already passed the message.
  const earlier = {...original,conversation_type:"group",conversation_id:"history",message_id:"history-1",conversation_title:"归档里的群名"};
  await s.ingest(earlier);
  const oldKey = "qq|fixture|group|history";
  await s.until(() => !!s.services.scheduler.getPolicy(oldKey));
  s.services.scheduler.upsertPolicy({...s.services.scheduler.getPolicy(oldKey),display_name:"history"});
  const restored = (await s.api("policies")).find(p => p.scope_key === oldKey);
  assert.equal(restored.display_name,"归档里的群名");
  assert.deepEqual([restored.tier,restored.allow_extract,restored.discovery_acknowledged,restored.discovered_at],
    ["archive_only",false,0,s.clock.now().toISOString()]);
  s.clock.advance(86_400_000);
  await s.ingest({...earlier,message_id:"history-2"});
  await s.until(() => s.services.scheduler.getArchiveCursorSeq() === 4);
  assert.equal(s.rows("SELECT count(*) n FROM sched_pending_changes")[0].n,0);
  assert.equal(s.rows("SELECT count(*) n FROM sched_token_ledger")[0].n,0);
  assert.equal(s.model.calls.length,0);
  const group = await s.api("policy-monitor",{scope_key:oldKey,enabled:true});
  assert.deepEqual([group.tier,group.daily_run_hhmm,group.discovery_acknowledged,group.scheduled_fire_at],["daily","21:30",1,null]);
  const custom = await s.api("policy-monitor",{scope_key:catalog[0].scope_key,enabled:true,tier:"custom",delay_s:420});
  assert.deepEqual([custom.tier,custom.delay_s,custom.allow_extract],["custom",420,true]);
  await s.ingest({...earlier,message_id:"after-enable",text:"周末闲聊"});
  const monitored = () => s.services.scheduler.getPolicy(oldKey);
  await s.until(() => monitored().backlog_count === 1);
  assert.equal(monitored().scheduled_fire_at,"2026-12-14T13:30:00.000Z");
  assert.deepEqual(s.services.scheduler.listPendingSequences(oldKey,0,5),[5]);
  s.clock.set(monitored().scheduled_fire_at);
  await s.until(() => monitored().last_processed_seq === 5 && monitored().backlog_count === 0);
  assert.deepEqual(s.model.calls.filter(c => c.slot === "group_notes").map(c => c.count),[1]);
}
export const scenarios = { T1, T2, T3, T4, T5, T6, T7, T8, T10 };
