import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStateDb } from "@dafeiyu/contracts";
import { defaultRuntimeSettings,readRuntimeSettings,saveRuntimeSettings } from "../dist/settings.js";
import { migrate } from "../dist/store.js";
import { heuristicHarvestCandidates,LifeHeartbeat,LivingSoul,SenseBridge } from "../dist/living-soul.js";
import { AnchorStore,basePersona,defaultAnchors,evidenceRule,toolGuidance } from "../dist/persona.js";
import { memoryAction,routeMemory } from "../dist/tools.js";
import { OwnerSessions,SessionBridge } from "../dist/session-bridge.js";
import { soulTimelineDetails } from "../dist/soul-timeline.js";
import { InMemoryLedgerReferenceFake } from "@dafeiyu/contracts/testing";
import { testOutbox,todo } from "./support.mjs";

function fixture(t,writer) {
  const root=mkdtempSync(join(tmpdir(),"dfy-life-")),db=openStateDb(join(root,"state.sqlite3"));
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
  migrate(db);
  const state={now:Date.parse("2026-12-23T15:29:00Z"),settings:defaultRuntimeSettings().soul};
  const opts={db,root,tools:new Map(),clock:{now:()=>new Date(state.now)},settings:()=>state.settings,backlog:()=>0,writer};
  const living=new LivingSoul(opts);
  return {root,db,state,opts,living};
}

test("DF-030 · settings merge old snapshots, validate budget and preserve permissions",t=>{
  const {db,opts}=fixture(t);
  const save=soul=>saveRuntimeSettings(db,{soul},{},opts.clock).soul;
  save({tool_permissions:{manage_todos:false},quick_prompts:["之前的设置"]});
  const s=readRuntimeSettings(db).soul;
  assert.equal(s.memory_backend,"both");
  assert.equal(s.life_daily_token_budget,6000);
  assert.equal(s.life_rhythm_room_bubbles,true);
  assert.equal(s.wallpaper_bridge_enabled,true);
  assert.equal(save({wallpaper_bridge_enabled:false}).wallpaper_bridge_enabled,false);
  const next=save({memory_backend:"living",life_daily_token_budget:0,life_rhythm_room_bubbles:false});
  assert.deepEqual(next.quick_prompts,s.quick_prompts);
  assert.equal(next.tool_permissions.manage_todos,false);
  assert.equal(next.wallpaper_bridge_enabled,false);
  assert.throws(()=>save({life_daily_token_budget:50001}));
  assert.throws(()=>save({memory_backend:"other"}));
  assert.deepEqual(readRuntimeSettings(db).soul,next);
});

test("DF-030 · all modes, no remote in living, concurrent result dedup, offline fallback and status",async t=>{
  const {living,state}=fixture(t);
  let calls=0;
  const remote={getBankStatus:()=>({document_count:13}),recallCurated:async()=>{calls++;throw Error("offline");}};
  const svc={living,memory:routeMemory(remote,living)};
  const item=memoryAction(svc,{action:"remember",kind:"preference",text:"喝桂花乌龙茶",tags:["#主人偏好/饮食"]});
  assert.equal(living.recentSignal(state.now),"memory_write");
  const call=()=>memoryAction(svc,{action:"recall",q:"乌龙"});
  const offline=await call();
  assert.equal(offline.hindsight_unavailable,true);
  assert.equal(offline.hits[0].id,item.id);
  state.settings.memory_backend="living";
  assert.equal((await call()).hits[0].text,item.text);
  assert.equal(calls,1);
  const status=memoryAction(svc,{action:"status"});
  assert.equal(status.document_count,13);
  assert.equal(status.living.awake,1);
  assert.equal(status.backend,"living");
  const doc={document_id:"local1",category:"confirmed_fact",content_version:1,content:"西湖看日落",reason:"主人确认",
    source_refs:[{record_id:"r",namespace:"fixture",revision:1}]};
  await memoryAction(svc,{action:"upsert",document:doc});
  assert.equal((await memoryAction(svc,{action:"get",document_id:"local1"})).content,doc.content);
  assert.equal((await svc.memory.recallReadOnlyForExternalBot({q:"乌龙",limit:1})).length,0);
  await memoryAction(svc,{action:"delete",document_id:"local1"});
  remote.recallCurated=async()=>[{content:item.text},{content:"另一条"}];
  state.settings.memory_backend="both";
  assert.equal((await call()).hits.length,2);
  state.settings.memory_backend="hindsight";
  assert.deepEqual(await call(),await remote.recallCurated());
  assert.equal(living.context("乌龙").text,"");
});

test("DF-030 · persona v2, forbidden phrases, hot edits, soft anchors and original guidance",t=>{
  const {living,root}=fixture(t);
  const anchors=defaultAnchors();
  const path=join(root,"soul-anchors.json");
  assert.equal(JSON.parse(readFileSync(path,"utf8")).version,2);
  for (const w of anchors.expression.avoid) {
    assert.ok(!basePersona.includes(w));
    assert.ok(!living.persona().prompt.includes(w));
    const invalid=structuredClone(anchors);
    invalid.expression.habits=[w];
    assert.throws(()=>living.anchors.save(invalid),/禁用词/);
  }
  anchors.core.name="胖鲸";
  living.anchors.save(anchors);
  assert.equal(new AnchorStore(root).current.core.name,"胖鲸");
  living.memory.remember({kind:"anchor",text:"喜欢半夜看星星",subject:"self",tags:["#最近惦记"]});
  const result=living.persona();
  assert.equal(result.name,"胖鲸");
  for (const str of [evidenceRule,toolGuidance,"喜欢半夜看星星","冬天怕冷"]) assert.ok(result.prompt.includes(str));
  assert.doesNotMatch(result.prompt,/\{mood_line\}|\{recent_cares\}/);
});
test("DF-030 · local heartbeat, aggregate-only diary, same day overwrite, restart and midnight",async t=>{
  let calls=0;
  const {living,db,state,opts}=fixture(t,()=>{calls++;throw Error("zero budget");});
  state.settings.life_daily_token_budget=0;
  db.runInTransaction(tx=>{
    tx.exec("CREATE TABLE brain_shared_matters(title TEXT,status TEXT,updated_at TEXT,summary TEXT)");
    tx.prepare("INSERT INTO brain_shared_matters VALUES(?,?,?,?)").run("第三方昵称的茶会","active",opts.clock.now().toISOString(),"绝不能出现的聊天原文");
  });
  living.observe("study","rain",true);
  await living.tick();
  assert.equal(living.pages().length,0);
  state.now+=60_000;
  await living.tick();
  const page=living.pages()[0];
  assert.equal(page.day,"2026-12-23");
  assert.match(page.text,/茶会/);
  assert.match(page.text,/雨珠/);
  assert.doesNotMatch(page.text,/昵称|第三方|聊天原文/);
  assert.ok([...page.text].length<=120);
  const [a,b]=await Promise.all([living.diary(),living.diary()]);
  assert.equal(a.id,b.id);
  assert.equal(living.recentSignal(state.now+19_999),"journal_settle");
  assert.equal(living.recentSignal(state.now+20_000),null);
  assert.match(living.wallpaperDiary(),/1件事/);
  assert.doesNotMatch(living.wallpaperDiary(),/茶会|第三方|聊天原文/);
  assert.deepEqual(new Set(a.tags),new Set(["#鱼的日记","~2026-12"]));
  assert.equal(a.subject,"self");
  assert.equal(living.snapshot().tokens,0);
  const after=new LivingSoul(opts);
  assert.equal(after.wallpaperDiary(),living.wallpaperDiary());
  await after.tick();
  assert.equal(after.pages().length,1);
  state.now+=86400_000;
  await after.tick();
  assert.equal(after.pages().length,2);
  assert.equal(after.memory.stats().diary,2);
  assert.equal(calls,0);
  const heart=new LifeHeartbeat();
  const before=heart.tick(state.now,{backlog:1,rain:true});
  const afterTap=heart.tick(state.now,{backlog:1,rain:true,interacted:true});
  assert.equal(afterTap.mood-before.mood,4);
  const other=new LifeHeartbeat();
  assert.equal(heart.tick(state.now+10800_000).mood-other.tick(state.now+10800_000).mood,2);
});
test("DF-030 · the diary spends only its own budget and falls back without a model",async t=>{
  let calls=0;
  const {living,state}=fixture(t,async input=>{
    assert.deepEqual(Object.keys(input).sort(),["done","interactions","matters","mood","pose","titles","weather"]);
    calls++;return {text:"今日的小事，都夹在书页里了。",usage:{total_tokens:120}};
  });
  state.settings.life_daily_token_budget=1024;
  assert.match((await living.diary()).text,/书页/);
  assert.match((await living.diary()).text,/待办/);
  assert.equal(calls,1);
  assert.equal(living.snapshot().tokens,120);
});

test("DF-030 · optional sense discovery, session scope, bounded transient observations",t=>{
  const {root}=fixture(t),registry=new Map();
  const bridge=new SenseBridge(registry,root);
  assert.ok(bridge.status().every(s=>s.state==="absent" && s.consent==="off"));
  for (const name of ["camera_view","mic_capture","tts_speak"]) registry.set(name,()=>assert.fail("probe must not call tools"));
  assert.ok(bridge.status().every(s=>s.state==="muted"));
  bridge.set("see","session");bridge.set("voice","always");
  for(let n=0;n<35;n++) assert.ok(bridge.accept({sense:"see",at:n,summary:"窗外有雨",confidence:.6,ttl_ms:9e6},n));
  assert.equal(bridge.recent(36).length,32);
  assert.equal(bridge.status(36)[0].state,"active");
  assert.equal(bridge.recent(1_800_050).length,0);
  bridge.endSession();
  assert.equal(bridge.status()[0].consent,"off");
  assert.equal(new SenseBridge(registry,root).status()[2].consent,"always");
  const v3Registry={visible:()=>new Map([["see_world",{}],["mic_probe",{}]])};
  const v3Bridge=new SenseBridge(v3Registry);
  assert.equal(v3Bridge.status().find(s=>s.sense==="see")?.provider,"dsh-see-world");
  assert.equal(v3Bridge.status().find(s=>s.sense==="hear")?.provider,"dsh-camera-bridge");
  assert.equal(v3Bridge.status().find(s=>s.sense==="voice")?.provider,null);
});
test("DF-030 · owner context remains separate, capped, and reinforces only cited items",async t=>{
  const {living,db}=fixture(t);
  const items=Array.from({length:8},(_,i)=>living.memory.remember({kind:"fact",text:"西湖晚风"+i}));
  assert.equal(living.context("无关问题").text,"");
  const input=living.context("西湖");
  assert.equal(input.ids.length,5);assert.ok(input.text.length<=400);
  const log=[],injected=[];
  const agent={session:{id:"m",log},status:"idle",inject:m=>injected.push(m),
    followup:m=>{
      assert.equal(m.content[0].text,"西湖");
      log.push({type:"turn/start",data:{turn:1}},{type:"user/message",data:m},
        {type:"assistant/message",data:{turn:1,message:{content:[{type:"text",text:"记忆#"+input.ids[0]}]}}},
        {type:"turn/end",data:{turn:1,reason:{kind:"completed"}}});
    },whenIdle:async()=>{}};
  const sessions=new OwnerSessions({sessionController:{resolveAgent:async()=>({agent})},sessions:{flush:async()=>true}},
    {createUserMessage:m=>m},db,".",{},living);
  const send=()=>sessions.tryTurn("m","西湖",{kind:"dafeiyu-owner",requestId:"r1"},()=>true,new AbortController().signal);
  await send();await send();
  assert.equal(injected.filter(m=>m.source.kind==="dafeiyu-living-memory").length,1);
  assert.equal(living.memory.get(input.ids[0]).recall_count,1);
  assert.equal(items.reduce((n,m)=>n+living.memory.get(m.id).recall_count,0),1);
});

test("DF-030 · a completion counts on the day it was marked and reopening removes it",async t=>{
  const {state,db,opts}=fixture(t);
  state.now=Date.now();
  db.runInTransaction(tx=>tx.exec("CREATE TABLE brain_shared_todos(todo_id TEXT PRIMARY KEY,status TEXT);INSERT INTO brain_shared_todos VALUES('t1','open')"));
  const living=new LivingSoul(opts);
  db.runInTransaction(tx=>tx.exec("UPDATE brain_shared_todos SET status='done'"));
  assert.match((await living.diary()).text,/划掉了1项待办/);
  db.runInTransaction(tx=>tx.exec("UPDATE brain_shared_todos SET status='open'"));
  assert.doesNotMatch((await living.diary()).text,/划掉了1项待办/);
  assert.equal(living.pages().length,1);
});

test("DF-035 · smart context trims before recall-log, surfaces upcoming promise on schedule queries and annotates hazy", t => {
  const { living, db, state } = fixture(t);
  const now = state.now;
  living.memory.remember({ kind: "preference", text: "喝乌龙不加糖", tags: ["#主人偏好/饮食"] }, now);
  living.memory.remember({ kind: "promise", text: "明早带保温杯去图书馆", valid_until: now + 12 * 3600_000 }, now);
  living.memory.remember({ kind: "episode", text: "去年在西湖看落日", salience: 0 }, now - 22 * 86_400_000);
  // Schedule query injects upcoming 24h promise alongside direct match
  const sched = living.context("明天安排带什么茶，是乌龙吗", now);
  assert.match(sched.text, /喝乌龙不加糖/);
  assert.match(sched.text, /明早带保温杯去图书馆/);
  assert.ok(sched.text.length <= 400);
  // Explicit past-recall annotates hazy memory clearly
  const hazy = living.context("还记得上次在西湖的事吗", now);
  assert.match(hazy.text, /有点模糊，需要时核对来源/);
  assert.match(hazy.text, /西湖/);
  // Recall log records ONLY surviving items after 400-char trim
  const bigItems = Array.from({ length: 5 }, (_, i) => living.memory.remember({ kind: "fact", text: "超长预算检验" + i + "啊".repeat(120) }, now));
  const beforeLogs = db.runInTransaction(tx => tx.prepare("SELECT count(*) n FROM mem_living_recall_log").get().n);
  const trimmed = living.context("超长预算检验", now);
  const afterLogs = db.runInTransaction(tx => tx.prepare("SELECT count(*) n FROM mem_living_recall_log").get().n);
  assert.ok(trimmed.ids.length < bigItems.length && trimmed.ids.length > 0);
  assert.equal(afterLogs - beforeLogs, trimmed.ids.length);
});

test("DF-035 · cancelled turn never reinforces memory, stable persona ignores mood shifts, heartbeat persists across restart", async t => {
  const { living, db, state, opts } = fixture(t);
  const item = living.memory.remember({ kind: "preference", text: "喜欢桂花乌龙茶" }, state.now);
  const personaBefore = living.persona().prompt;
  living.observe("study", "rain", true);
  living.observe("study", "rain", true);
  const personaAfter = living.persona().prompt;
  assert.equal(personaAfter, personaBefore);
  const moodBeforeRestart = living.life.mood;
  // Non-zero strain accumulated during sustained study also persists and halves cleanly across 3h restart
  living.observe("study", "rain", true);
  state.now += 60 * 60_000;
  living.observe("study", "rain", true);
  const persistedBefore = db.runInTransaction(tx => tx.prepare("SELECT bonus, strain FROM life_heartbeat_state WHERE id=1").get());
  assert.ok(persistedBefore.bonus >= 7);
  assert.ok(persistedBefore.strain > 4, "strain must accumulate during sustained study: " + persistedBefore.strain);
  // Restart 3 hours later: persisted bonus & strain halve smoothly instead of jumping to zero
  state.now += 3 * 3600_000;
  const restarted = new LivingSoul(opts);
  assert.ok(Math.abs(restarted.heart.snapshotState().bonus - persistedBefore.bonus / 2) < 0.2);
  assert.ok(Math.abs(restarted.heart.snapshotState().strain - persistedBefore.strain / 2) < 0.2);
  restarted.observe("wait", "rain");
  const persistedAfter = db.runInTransaction(tx => tx.prepare("SELECT bonus, strain FROM life_heartbeat_state WHERE id=1").get());
  assert.ok(Math.abs(persistedAfter.bonus - persistedBefore.bonus / 2) < 0.2);
  assert.ok(Math.abs(persistedAfter.strain - persistedBefore.strain / 2) < 0.2);
  assert.ok(restarted.life.mood > 0 && moodBeforeRestart > 0);

  // Cancelled turn containing canonical ref must NOT increment recall_count
  const log = [], injected = [];
  let turnNum = 0;
  let cancelMode = true;
  const agent = {
    session: { id: "m", log }, status: "idle",
    inject: m => injected.push(m),
    followup(m) {
      turnNum++;
      log.push({ type: "turn/start", data: { turn: turnNum } }, { type: "user/message", data: m },
        { type: "assistant/message", data: { turn: turnNum, message: { content: [{ type: "text", text: "记着呢 记忆#" + item.id }] } } },
        { type: "turn/end", data: { turn: turnNum, reason: { kind: cancelMode ? "cancelled" : "completed" } } });
    },
    whenIdle: async () => {},
  };
  const sessions = new OwnerSessions(
    { sessionController: { resolveAgent: async () => ({ agent }) }, sessions: { flush: async () => true } },
    { createUserMessage: m => m }, db, ".", {}, living,
  );
  await sessions.tryTurn("m", "乌龙", { kind: "dafeiyu-panel", requestId: "cancel-1" }, () => true, new AbortController().signal);
  assert.equal(living.memory.get(item.id).recall_count, 0);
  // Presence injected alongside living memory and hidden from soulTimeline
  assert.ok(injected.some(m => m.source.kind === "dafeiyu-presence"));
  assert.ok([...injected.find(m => m.source.kind === "dafeiyu-presence").content[0].text].length <= 80);
  // Completed turn reinforces exactly once (replay is idempotent)
  cancelMode = false;
  await sessions.tryTurn("m", "乌龙", { kind: "dafeiyu-panel", requestId: "ok-1" }, () => true, new AbortController().signal);
  assert.equal(living.memory.get(item.id).recall_count, 1);
  await sessions.tryTurn("m", "乌龙", { kind: "dafeiyu-panel", requestId: "ok-1" }, () => true, new AbortController().signal);
  assert.equal(living.memory.get(item.id).recall_count, 1);

  // Non-turn reference, inline/unclosed code block reference, and empty-reply turn NEVER record turn_usage (checked directly in DB)
  const uninjected = living.memory.remember({ kind: "preference", text: "从没注入过的芒果干" }, state.now);
  let replyOverride = `只放代码 \`记忆#${item.id}\` 和非本轮 记忆#${uninjected.id}\n\`\`\`\n未闭合 记忆#${item.id}`;
  const origFollowup = agent.followup;
  agent.followup = m => {
    turnNum++;
    log.push({ type: "turn/start", data: { turn: turnNum } }, { type: "user/message", data: m },
      ...(replyOverride === null ? [] : [{ type: "assistant/message", data: { turn: turnNum, message: { content: [{ type: "text", text: replyOverride }] } } }]),
      { type: "turn/end", data: { turn: turnNum, reason: { kind: "completed" } } });
  };
  await sessions.tryTurn("m", "乌龙", { kind: "dafeiyu-panel", requestId: "code-and-foreign" }, () => true, new AbortController().signal);
  assert.equal(db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM mem_living_turn_usage WHERE request_id='code-and-foreign'").get().n), 0);
  assert.equal(living.memory.get(uninjected.id).recall_count, 0);
  replyOverride = null;
  await assert.rejects(() => sessions.tryTurn("m", "乌龙", { kind: "dafeiyu-panel", requestId: "no-reply" }, () => true, new AbortController().signal), /without a reply/);
  assert.equal(db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM mem_living_turn_usage WHERE request_id='no-reply'").get().n), 0);
  agent.followup = origFollowup;
});

test("DF-035 · presence, continuity capsule on renew/compact, null compact skip, warm Beijing fastReply and rebind isolation", async t => {
  const { living, db, state, opts } = fixture(t);
  state.now = Date.parse("2026-12-23T15:30:00.000Z"); // 23:30 BJ
  const outbox = testOutbox(db);
  // Todo due at UTC 23:30 -> next-day Beijing 07:30
  const dueUtc = "2026-12-23T23:30:00.000Z";
  const ledger = new InMemoryLedgerReferenceFake({ state_db: db, seed: { matters: [], todos: [todo("td_bj", dueUtc, { title: "提交周报" })] } });
  living.memory.writeDiary("2026-12-23", "今天窗外下小雨，守着台账写了一页小记。", state.now);
  const pinned = living.memory.remember({ kind: "preference", text: "晚上喜欢热茶", pinned: true }, state.now);
  living.memory.remember({ kind: "promise", text: "周五下午三点排练", valid_until: state.now + 2 * 86_400_000 }, state.now);
  assert.equal(pinned.pinned, true);

  // Presence <= 80 chars, read-only, shows Beijing date and counts
  const p = living.presence({ lastOwnerAt: state.now - 9 * 3600_000, openMineTodos: 3, unreadUrgent: 2, now: state.now });
  assert.ok([...p.line].length <= 80, p.line);
  assert.match(p.line, /北京时间12月23日周三23:30/);
  assert.match(p.line, /卧室窗外/);
  assert.match(p.line, /距上次交流9小时/);
  assert.match(p.line, /本人待办3，要紧未读2/);

  const agents = new Map();
  let compactResult = { shadowedSeqs: [1, 2], shadowedTokenCount: 150 };
  const ctx = {
    sessionController: {
      create() {
        const id = "sess-" + (agents.size + 1);
        const agent = { id, status: "idle", session: { id, log: [] }, injected: [],
          inject(m) { this.injected.push(m); this.session.log.push({ type: "agent/inbox/spliced", data: { inserted: [m] } }); },
          followup() {}, whenIdle: async () => {} };
        agents.set(id, agent);
        return { sessionId: id };
      },
      async resolveAgent(id) { return { agent: agents.get(id) }; },
    },
    sessions: { flush: async () => true },
    agentDefaultModel: { currentSelection: () => ({ provider: "local", model: "soul" }) },
    get: name => name === "compaction" ? { async compactNow() { return compactResult; } } : undefined,
  };
  const api = { createUserMessage: m => ({ ...m, id: "msg-" + Math.random().toString(36).slice(2) }) };
  const sessions = new OwnerSessions(ctx, api, db, ".", {}, living);
  const bridge = new SessionBridge(sessions, ledger, outbox, opts.clock, undefined, { getSoulSettings: () => state.settings });
  t.after(() => bridge.close());

  // Warm fastReply renders UTC 23:30 as next-day Beijing 07:30 & matches 今天的安排
  const todoReply = await bridge.sendPanelMessage({ text: "我的待办" });
  assert.equal(todoReply.fast_path, true);
  assert.match(todoReply.reply, /明天 07:30/);
  assert.doesNotMatch(todoReply.reply, /23:30:00Z/);
  const schedReply = await bridge.sendPanelMessage({ text: "今天的安排" });
  assert.equal(schedReply.fast_path, true);

  // Renew injects bounded ledger + hidden continuity capsule (<=600 chars)
  const { session_id: s2 } = await bridge.openMainSession(true);
  const a2 = agents.get(s2);
  const cont = a2.injected.find(m => m.source.kind === "dafeiyu-continuity");
  assert.ok(cont);
  assert.ok([...cont.content[0].text].length <= 600);
  assert.match(cont.content[0].text, /最近手账/);
  assert.match(cont.content[0].text, /晚上喜欢热茶/);
  assert.match(cont.content[0].text, /周五下午三点排练/);
  // Hidden internal blocks never show up in soulTimelineDetails
  const timeline = soulTimelineDetails(a2.session, []).messages;
  assert.ok(timeline.every(m => !m.text.includes("会话连续性摘要")));

  // Compact returning null does NOT inject capsule; non-null injects continuity capsule
  compactResult = null;
  const beforeCount = a2.injected.length;
  const cNull = await bridge.compactMainSession();
  assert.equal(cNull.compacted, false);
  assert.equal(a2.injected.length, beforeCount);
  compactResult = { shadowedSeqs: [1], shadowedTokenCount: 80 };
  const cOk = await bridge.compactMainSession();
  assert.equal(cOk.compacted, true);
  assert.equal(a2.injected.filter(m => m.source.kind === "dafeiyu-continuity").length, 2);

  // Rebind isolates last_owner_at; first bind v0 -> v1 inherits desktop last_owner_at
  const beforeBindGap = (await bridge.getSoulChatSnapshot()).presence.last_chat_gap;
  assert.ok(beforeBindGap !== null);
  await bridge.bindOwnerChannel({ account_id: "bot", owner_id: "owner1" });
  assert.equal((await bridge.getSoulChatSnapshot()).presence.last_chat_gap, beforeBindGap);
  await bridge.sendOwnerMessage({ account_id: "bot", sender_id: "owner1", message_id: "m1", request_id: "r1", text: "我的待办" });
  assert.ok((await bridge.getSoulChatSnapshot()).presence.last_chat_gap !== null);
  await bridge.bindOwnerChannel({ account_id: "bot", owner_id: "owner2" });
  assert.equal((await bridge.getSoulChatSnapshot()).presence.last_chat_gap, null);
});

test("DF-035 · GPT Ultra P1/P2 audit: promise noise guard, dormant diary skip, heartbeat rollback, flush-fail replay, compact+queue, desktop/read strictness", async t => {
  const { living, db, state, opts } = fixture(t);
  const now = state.now;
  // Upcoming promise must NOT pollute weather, empty, or generic nouns like 计划经济 / 系统提醒音
  living.memory.remember({ kind: "promise", text: "一小时后带杯子", valid_until: now + 3600_000 }, now);
  assert.equal(living.context("你还记得吗", now).text, "");
  assert.equal(living.context("今天天气怎么样", now).text, "");
  assert.equal(living.context("帮我解释计划经济", now).text, "");
  assert.equal(living.context("今天讲讲计划经济", now).text, "");
  assert.equal(living.context("如何关闭系统提醒音", now).text, "");
  assert.equal(living.context("我的系统提醒音怎么关", now).text, "");
  assert.match(living.context("今天有什么安排", now).text, /带杯子/);

  // Legacy extreme valid_until=8640000000000000 in DB must NOT crash continuity capsule (+8h Date overflow guard)
  db.runInTransaction(tx => tx.prepare(`INSERT INTO mem_living_items(id,kind,subject,text,origin,status,created_at,valid_until)
    VALUES('lm_extreme_ms','promise','owner','极端时间约定','owner_said','active',?,8640000000000000)`).run(now));

  // Dormant diary (50 days old) skipped in capsule; pinned item beyond 40 recent items still included
  const oldDay = now - 50 * 86_400_000;
  living.memory.writeDiary("2026-11-01", "五十天前的旧手账", oldDay);
  living.memory.remember({ kind: "preference", text: "很早钉住的习惯", pinned: true }, now - 10 * 86_400_000);
  for (let i = 0; i < 45; i++) living.memory.remember({ kind: "fact", text: "普通碎片" + i }, now - (45 - i) * 1000);
  const fakeLedger = new InMemoryLedgerReferenceFake({ state_db: db, seed: { matters: [], todos: [] } });
  const cap = living.buildContinuityCapsule(fakeLedger, { day: "2026-12-23", includeLedger: false, now });
  assert.doesNotMatch(cap.continuityText, /五十天前/);
  assert.match(cap.continuityText, /很早钉住的习惯/);

  // Heartbeat persistence & clock rollback re-anchor
  const heart = new LifeHeartbeat();
  heart.tick(now, { interacted: true });
  assert.equal(heart.snapshotState().bonus, 4);
  heart.tick(now - 7 * 86_400_000); // 7-day rollback re-anchors cleanly
  heart.tick(now - 7 * 86_400_000 + 3 * 3600_000);
  assert.equal(Math.round(heart.snapshotState().bonus), 2);

  // First flush fails -> retry hits cached turnResult and STILL reinforces memory exactly once; code blocks ignored
  const targetMem = living.memory.remember({ kind: "preference", text: "喜欢冰拿铁" }, now);
  let failFlush = true;
  const log = [];
  const agent = {
    id: "m", status: "idle", session: { id: "m", log }, injected: [],
    inject(m) { this.injected.push(m); log.push({ type: "agent/inbox/spliced", data: { inserted: [m] } }); },
    followup(m) {
      log.push({ type: "turn/start", data: { turn: 1 } }, { type: "user/message", data: m },
        { type: "assistant/message", data: { turn: 1, message: { content: [{ type: "text", text: "记着呢 记忆#" + targetMem.id }] } } },
        { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } });
    },
    whenIdle: async () => {},
  };
  let compactGate;
  const ctx = {
    sessionController: { create: () => ({ sessionId: "m" }), async resolveAgent() { return { agent }; } },
    sessions: { async flush() { if (failFlush) { failFlush = false; return false; } return true; } },
    agentDefaultModel: { currentSelection: () => ({ provider: "local", model: "soul" }) },
    get: name => name === "compaction" ? { async compactNow() { await compactGate.promise; return { shadowedSeqs: [1], shadowedTokenCount: 50 }; } } : undefined,
  };
  const api = { createUserMessage: m => ({ ...m, id: "id-" + Math.random().toString(36).slice(2) }) };
  const sessions = new OwnerSessions(ctx, api, db, ".", {}, living);
  await assert.rejects(() => sessions.tryTurn("m", "冰拿铁", { kind: "dafeiyu-panel", requestId: "flush-r1" }, () => true, new AbortController().signal), /not persisted/);
  assert.equal(living.memory.get(targetMem.id).recall_count, 0);
  // Replay succeeds and settles memory usage exactly once
  await sessions.tryTurn("m", "冰拿铁", { kind: "dafeiyu-panel", requestId: "flush-r1" }, () => true, new AbortController().signal);
  assert.equal(living.memory.get(targetMem.id).recall_count, 1);

  // Compaction with concurrent ClawBot enqueue STILL injects continuity capsule before pumping queued turn
  const outbox = testOutbox(db);
  const bridge = new SessionBridge(sessions, fakeLedger, outbox, opts.clock, 30, { getSoulSettings: () => state.settings });
  t.after(() => bridge.close());
  db.runInTransaction(tx => tx.prepare("INSERT OR REPLACE INTO plugin_session VALUES(1,'m')").run());
  await bridge.bindOwnerChannel({ account_id: "bot", owner_id: "owner" });
  compactGate = Promise.withResolvers();
  const compacting = bridge.compactMainSession();
  await new Promise(r => setTimeout(r, 15));
  const wxQueued = bridge.sendOwnerMessage({ account_id: "bot", sender_id: "owner", message_id: "cq1", request_id: "cq1", text: "压缩中发来的问题" });
  await new Promise(r => setTimeout(r, 15));
  compactGate.resolve();
  const cRes = await compacting;
  assert.equal(cRes.compacted, true);
  assert.ok(agent.injected.some(m => m.source.kind === "dafeiyu-continuity"));
  await wxQueued;

  // Completed todo never displays 已逾期 in fastReply
  const doneTodo = todo("td_done_old", new Date(now - 3600_000).toISOString(), { title: "已完成上报", status: "done" });
  fakeLedger.getDailyOverview = () => ({ biz_date_bj: "2026-12-23", matters: [], todos: [doneTodo], conflicts: [] });
  const ovReply = await bridge.sendPanelMessage({ text: "今天的安排" });
  assert.match(ovReply.reply, /【已完成】已完成上报/);
  assert.doesNotMatch(ovReply.reply, /已逾期/);

  // Disabled auto_inject_ledger_on_renew WITH LivingSoul skips dafeiyu-ledger but keeps dafeiyu-continuity
  state.settings.auto_inject_ledger_on_renew = false;
  agent.injected.length = 0;
  const renewNoLedger = await bridge.openMainSession(true);
  assert.equal(renewNoLedger.partial_continuity, undefined);
  assert.equal(agent.injected.some(m => m.source.kind === "dafeiyu-ledger"), false);
  assert.equal(agent.injected.some(m => m.source.kind === "dafeiyu-continuity"), true);

  // Capsule build failure surfaces partial_continuity: true on both renew and compact
  const origCapsule = living.buildContinuityCapsule.bind(living);
  living.buildContinuityCapsule = () => { throw new Error("simulated capsule boom"); };
  const renewPartial = await bridge.openMainSession(true);
  assert.equal(renewPartial.partial_continuity, true);
  compactGate = Promise.withResolvers();
  compactGate.resolve();
  const compactPartial = await bridge.compactMainSession();
  assert.equal(compactPartial.compacted, true);
  assert.equal(compactPartial.partial_continuity, true);
  living.buildContinuityCapsule = origCapsule;
});

test("DF-035 · GPT Ultra re-audit: cross-channel same requestId isolation, body-embedded ref isolation, empty final assistant reply, and zero-delay compact pump race", async t => {
  const { living, db, state, opts } = fixture(t);
  const now = state.now;
  const memB = living.memory.remember({ kind: "fact", text: "不该被串引用的秘密条目" }, now);
  const memA = living.memory.remember({ kind: "fact", text: "关于绿茶可参考记忆#" + memB.id }, now);

  let mode = "normal";
  let turnSeq = 0;
  const log = [];
  const injected = [];
  let compactGate;
  const agent = {
    id: "m", status: "idle", session: { id: "m", log },
    inject(m) { injected.push(m); log.push({ type: "agent/inbox/spliced", data: { inserted: [m] } }); },
    followup(m) {
      turnSeq++;
      log.push({ type: "turn/start", data: { turn: turnSeq } }, { type: "user/message", data: m });
      if (mode === "intermediate-then-empty") {
        log.push(
          { type: "assistant/message", data: { turn: turnSeq, message: { content: [{ type: "text", text: "查一下 记忆#" + memA.id }] } } },
          { type: "assistant/message", data: { turn: turnSeq, message: { content: [] } } },
          { type: "turn/end", data: { turn: turnSeq, reason: { kind: "completed" } } },
        );
      } else if (mode === "cite-both") {
        log.push(
          { type: "assistant/message", data: { turn: turnSeq, message: { content: [{ type: "text", text: `看 记忆#${memA.id} 和 记忆#${memB.id}` }] } } },
          { type: "turn/end", data: { turn: turnSeq, reason: { kind: "completed" } } },
        );
      } else {
        log.push(
          { type: "assistant/message", data: { turn: turnSeq, message: { content: [{ type: "text", text: "已收到并回答" }] } } },
          { type: "turn/end", data: { turn: turnSeq, reason: { kind: "completed" } } },
        );
      }
    },
    whenIdle: async () => {},
  };
  let failFlush = false;
  let onCompactStarted;
  const ctx = {
    sessionController: { create: () => ({ sessionId: "m" }), async resolveAgent() { return { agent }; } },
    sessions: { async flush() { if (failFlush) { failFlush = false; return false; } return true; } },
    agentDefaultModel: { currentSelection: () => ({ provider: "local", model: "soul" }) },
    get: name => name === "compaction" ? { async compactNow() { onCompactStarted?.(); await compactGate.promise; return { shadowedSeqs: [1], shadowedTokenCount: 40 }; } } : undefined,
  };
  const api = { createUserMessage: m => ({ ...m, id: "id-" + Math.random().toString(36).slice(2) }) };
  const sessions = new OwnerSessions(ctx, api, db, ".", {}, living);

  // P1-B: panel request "same" injects memA (whose text mentions memB); flush fails, then replays -> ONLY memA reinforced, NEVER memB!
  mode = "cite-both";
  failFlush = true;
  await assert.rejects(() => sessions.tryTurn("m", "绿茶", { kind: "dafeiyu-panel", requestId: "same" }, () => true, new AbortController().signal), /not persisted/);
  await sessions.tryTurn("m", "绿茶", { kind: "dafeiyu-panel", requestId: "same" }, () => true, new AbortController().signal);
  assert.equal(living.memory.get(memA.id).recall_count, 1);
  assert.equal(living.memory.get(memB.id).recall_count, 0);

  // P1-B: WeChat (dafeiyu-owner) with SAME requestId="same" & ZERO memory injected must NOT inherit panel's memA
  await sessions.tryTurn("m", "完全无关的话", { kind: "dafeiyu-owner", requestId: "same" }, () => true, new AbortController().signal);
  assert.equal(db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM mem_living_turn_usage WHERE channel='dafeiyu-owner' AND request_id='same'").get().n), 0);

  // P1-F: intermediate assistant message mentioning memA followed by empty final assistant message throws & never reinforces
  mode = "intermediate-then-empty";
  await assert.rejects(() => sessions.tryTurn("m", "绿茶", { kind: "dafeiyu-panel", requestId: "empty-final" }, () => true, new AbortController().signal), /without a reply/);
  assert.equal(db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM mem_living_turn_usage WHERE request_id='empty-final'").get().n), 0);

  // P1-B: legacy channel-less WeChat injection + same-id panel turn with empty injection -> panel replay NEVER steals WeChat memory!
  const memWx = living.memory.remember({ kind: "fact", text: "旧微信注入专用条目" }, now);
  log.push(
    { type: "agent/inbox/spliced", data: { inserted: [{ id: "leg-mem", source: { kind: "dafeiyu-living-memory", requestId: "leg-same" }, content: [{ type: "text", text: `[记忆#${memWx.id}|#事实|来源0] 旧微信注入专用条目` }] }] } },
    { type: "turn/start", data: { turn: 90 } },
    { type: "user/message", data: { id: "leg-wx", source: { kind: "dafeiyu-owner", requestId: "leg-same" }, content: [{ type: "text", text: "wx" }] } },
    { type: "assistant/message", data: { turn: 90, message: { content: [{ type: "text", text: "好的" }] } } },
    { type: "turn/end", data: { turn: 90, reason: { kind: "completed" } } },
    { type: "turn/start", data: { turn: 91 } },
    { type: "user/message", data: { id: "leg-pn", source: { kind: "dafeiyu-panel", requestId: "leg-same" }, content: [{ type: "text", text: "pn" }] } },
    { type: "assistant/message", data: { turn: 91, message: { content: [{ type: "text", text: "提到 记忆#" + memWx.id }] } } },
    { type: "turn/end", data: { turn: 91, reason: { kind: "completed" } } },
  );
  await sessions.tryTurn("m", "pn", { kind: "dafeiyu-panel", requestId: "leg-same" }, () => true, new AbortController().signal);
  assert.equal(living.memory.get(memWx.id).recall_count, 0);

  // P1-E: compaction unlock across 1..10 microtask release delays — NEVER drops queued message behind stale pump
  mode = "normal";
  const fakeLedger = new InMemoryLedgerReferenceFake({ state_db: db, seed: { matters: [], todos: [] } });
  const outbox = testOutbox(db);
  const bridge = new SessionBridge(sessions, fakeLedger, outbox, opts.clock, 500, { getSoulSettings: () => state.settings });
  t.after(() => bridge.close());
  db.runInTransaction(tx => tx.prepare("INSERT OR REPLACE INTO plugin_session VALUES(1,'m')").run());
  await bridge.bindOwnerChannel({ account_id: "bot", owner_id: "owner" });
  for (let ticks = 1; ticks <= 10; ticks++) {
    const reqId = "race-" + ticks;
    injected.length = 0;
    compactGate = Promise.withResolvers();
    let wxPromise;
    onCompactStarted = () => {
      wxPromise = bridge.sendOwnerMessage({ account_id: "bot", sender_id: "owner", message_id: reqId, request_id: reqId, text: "压缩竞态" + ticks });
      let left = ticks;
      const step = () => { if (--left <= 0) compactGate.resolve(); else queueMicrotask(step); };
      queueMicrotask(step);
    };
    const cRes = await bridge.compactMainSession();
    const wxRes = await wxPromise;
    assert.equal(cRes.compacted, true);
    assert.equal(wxRes.reply, "已收到并回答", "failed at microtask delay=" + ticks);
  }
  const contIdx = log.findLastIndex(e => e.type === "agent/inbox/spliced" && e.data.inserted?.some(m => m.source?.kind === "dafeiyu-continuity"));
  const wxIdx = log.findLastIndex(e => e.type === "user/message" && e.data.source?.requestId === "race-10");
  assert.ok(contIdx >= 0 && wxIdx > contIdx, "continuity capsule must land BEFORE queued WeChat turn");

  // P2-07 & P1-09: room origin & persisted prior_owner_at survive queue consumption and land on exact model turn + presence
  const nineHoursAgo = state.now - 9 * 3600_000;
  db.runInTransaction(tx => {
    tx.prepare("INSERT OR REPLACE INTO plugin_owner_activity(binding_version,last_owner_at,last_source,last_request_id) VALUES(1,?,'panel','prev-9h')")
      .run(nineHoursAgo);
  });
  await bridge.sendPanelMessage({ text: "卧室里轻声问候", request_id: "room-origin-1" }, { origin: "room" });
  const roomUserMsg = log.find(e => e.type === "user/message" && e.data.source?.requestId === "room-origin-1");
  assert.equal(roomUserMsg?.data.source?.origin, "room");
  const roomPresence = injected.find(m => m.source?.kind === "dafeiyu-presence" && m.source?.requestId === "room-origin-1");
  assert.match(roomPresence?.content?.[0]?.text ?? "", /距上次交流9小时/);
  const tl = soulTimelineDetails(agent.session, []);
  assert.equal(tl.messages.find(m => m.text === "卧室里轻声问候")?.source, "panel");
});

test("DF-039 · auto-harvest turn (model/heuristic/budget/idempotent/end-to-end) and memory maintenance tool", async t => {
  // 1. Conservative 0-Token heuristic extractor
  assert.deepEqual(heuristicHarvestCandidates("好的"), []);
  assert.deepEqual(heuristicHarvestCandidates("我喜欢喝什么茶？"), []);
  assert.deepEqual(heuristicHarvestCandidates("原话：「我喜欢绿茶」"), []);
  const prefCands = heuristicHarvestCandidates("我平时喜欢喝冰美式，以后提醒我尽量简短点。");
  assert.equal(prefCands.length, 2);
  assert.equal(prefCands[0].kind, "preference");
  assert.match(prefCands[0].text, /冰美式/);
  const lessonCands = heuristicHarvestCandidates("下次别在午休时提醒我；记得周五交材料");
  assert.equal(lessonCands.some(c => c.kind === "lesson"), true);
  assert.equal(lessonCands.some(c => c.kind === "promise"), true);

  // 2. Settings default & toggle
  const { db, root, state, opts } = fixture(t);
  assert.equal(readRuntimeSettings(db).soul.auto_harvest_memory, true);
  assert.equal(saveRuntimeSettings(db, { soul: { auto_harvest_memory: false } }, {}, opts.clock).soul.auto_harvest_memory, false);
  assert.equal(saveRuntimeSettings(db, { soul: { auto_harvest_memory: true } }, {}, opts.clock).soul.auto_harvest_memory, true);

  // 3. Model harvester with budget accounting, avoid-word filtering, idempotency, and heuristic fallback
  let modelCalls = 0;
  let failModel = false;
  const living = new LivingSoul({
    ...opts,
    harvester: async () => {
      modelCalls++;
      if (failModel) throw new Error("harvester down");
      return {
        text: "```json\n[{\"kind\":\"preference\",\"text\":\"很高兴为你服务主人习惯深夜写代码听白噪音\",\"tags\":[\"#主人偏好/专注\"]}]\n```",
        usage: { total_tokens: 180 },
      };
    },
  });

  // Disabled switch skips everything
  state.settings.auto_harvest_memory = false;
  const off = await living.harvestTurn({
    sessionId: "s1", channel: "dafeiyu-panel", requestId: "r-off",
    userText: "我平时习惯深夜写代码听白噪音", assistantText: "记着呢", now: state.now,
  });
  assert.equal(off.skipped, true);
  assert.equal(off.reason, "disabled");
  assert.equal(modelCalls, 0);

  // Enabled -> model mode writes strictly to pending_verify + #待核对, strips avoid-words, accounts budget, keeps recentSignal untouched
  state.settings.auto_harvest_memory = true;
  const res1 = await living.harvestTurn({
    sessionId: "s1", channel: "dafeiyu-panel", requestId: "r-1",
    userText: "我平时习惯深夜写代码听白噪音", assistantText: "明白啦", now: state.now,
  });
  assert.equal(res1.skipped, false);
  assert.equal(res1.mode, "model");
  assert.equal(res1.created.length, 1);
  assert.equal(modelCalls, 1);
  assert.equal(living.recentSignal(state.now), null);
  const createdItem = living.memory.get(res1.created[0].id);
  assert.equal(createdItem?.status, "pending_verify");
  assert.equal(createdItem?.origin, "fish_inferred");
  assert.equal(createdItem?.tags.includes("#待核对"), true);
  assert.doesNotMatch(createdItem?.text ?? "", /很高兴为你服务/);
  assert.equal(living.snapshot().tokens, 180);

  // Idempotent replay with same turn key makes ZERO extra model calls
  const replay = await living.harvestTurn({
    sessionId: "s1", channel: "dafeiyu-panel", requestId: "r-1",
    userText: "我平时习惯深夜写代码听白噪音", assistantText: "明白啦", now: state.now,
  });
  assert.equal(replay.skipped, true);
  assert.equal(replay.reason, "already_harvested");
  assert.equal(modelCalls, 1);

  // Model error falls back cleanly to 0-Token heuristic extractor
  failModel = true;
  const fallback = await living.harvestTurn({
    sessionId: "s1", channel: "dafeiyu-panel", requestId: "r-2",
    userText: "我平时讨厌吃香菜", assistantText: "记下啦", now: state.now,
  });
  assert.equal(fallback.mode, "heuristic");
  assert.equal(fallback.created.length, 1);
  assert.equal(living.memory.get(fallback.created[0].id)?.status, "pending_verify");

  // Budget = 0 skips model call entirely and uses 0-Token heuristic
  failModel = false;
  const callsBeforeZero = modelCalls;
  state.settings.life_daily_token_budget = 0;
  const zeroBudget = await living.harvestTurn({
    sessionId: "s1", channel: "dafeiyu-panel", requestId: "r-3",
    userText: "下次别在早上八点前打扰我", assistantText: "好咧", now: state.now,
  });
  assert.equal(zeroBudget.mode, "heuristic");
  assert.equal(zeroBudget.created.length, 1);
  assert.equal(modelCalls, callsBeforeZero);

  // 4. dafeiyu_memory(action="maintenance") read-only inspection
  living.memory.remember({ kind: "promise", text: "已经过期的旧提醒", valid_until: state.now - 3600_000 }, state.now - 7200_000);
  living.memory.remember({ kind: "preference", text: "主人平时最喜欢喝手冲浅烘咖啡" }, state.now - 10_000);
  living.memory.remember({ kind: "preference", text: "主人平时喜欢喝手冲浅烘咖啡" }, state.now - 5_000);
  const maint = await memoryAction({ living, memory: routeMemory({ getBankStatus: () => ({}), recallCurated: async () => [] }, living) }, { action: "maintenance" });
  assert.equal(maint.summary.expired_promises, 1);
  assert.equal(maint.summary.duplicate_pairs, 1);

  // 5. End-to-end OwnerSessions.tryTurn automatically triggers harvestTurn into pending_verify
  const log = [];
  const agent = {
    id: "m-harvest", status: "idle", session: { id: "m-harvest", log },
    inject(m) { log.push({ type: "agent/inbox/spliced", data: { inserted: [m] } }); },
    followup(m) {
      log.push({ type: "turn/start", data: { turn: 1 } }, { type: "user/message", data: m },
        { type: "assistant/message", data: { turn: 1, message: { content: [{ type: "text", text: "记着呢，放心交给我" }] } } },
        { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } });
    },
    whenIdle: async () => {},
  };
  const ctx = {
    sessionController: { create: () => ({ sessionId: "m-harvest" }), async resolveAgent() { return { agent }; } },
    sessions: { async flush() { return true; } },
    agentDefaultModel: { currentSelection: () => ({ provider: "local", model: "soul" }) },
  };
  const api = { createUserMessage: m => ({ ...m, id: "id-" + Math.random().toString(36).slice(2) }) };
  const sessions = new OwnerSessions(ctx, api, db, root, {}, living);
  await sessions.tryTurn("m-harvest", "我平时喜欢晚上跑步听播客", { kind: "dafeiyu-panel", requestId: "e2e-h1" }, () => true, new AbortController().signal);
  // Wait briefly for fire-and-forget harvestTurn to commit
  for (let i = 0; i < 30; i++) {
    if (living.memory.listPending(state.now).some(p => p.text.includes("跑步听播客"))) break;
    await new Promise(r => setTimeout(r, 15));
  }
  const harvested = living.memory.listPending(state.now).find(p => p.text.includes("跑步听播客"));
  assert.ok(harvested, "OwnerSessions.tryTurn should auto-harvest durable owner preference into pending_verify");
  assert.equal(harvested.status, "pending_verify");
});
