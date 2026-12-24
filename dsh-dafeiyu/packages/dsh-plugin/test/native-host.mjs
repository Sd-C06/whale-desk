import { mountDesktopServices, exchangeAuthCookie } from "../../../tests/support/native-services.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { factories, ref, until, todo } from "./support.mjs";
import { mockProvider, listen, close } from "../../../tests/support/mock-provider.mjs";
import { encodeScopeKey, openStateDb } from "@dafeiyu/contracts";
import { LivingMemory } from "@dafeiyu/memory";
import { createGatewayServer, createOutboxService } from "@dafeiyu/gateway";
import { createSchedulerService } from "@dafeiyu/scheduler";
import { checkClient } from "./native-client.mjs";
import { checkWallpaper } from "./native-wallpaper.mjs";

const home = process.env.DSH_HOME;
assert.equal(process.cwd(), join(home, "profiles", "m6"));
assert.match(home, /[\\/]dafeiyu-m6-[^\\/]+[\\/]dsh-home$/);
const runtime = join(dirname(process.execPath), "resources", "app.asar", "dsh");
assert.match(JSON.parse(readFileSync(join(runtime, "package.json"))).version, /^0\.(2\.1|3\.0)/);
const installed = createRequire(join(runtime, "package.json"));
const pkg = name => import(pathToFileURL(installed.resolve("@deepseek-ai/" + name)));
const local = createRequire(join(process.cwd(), "profile.cjs"));
const plugin = await import(pathToFileURL(local.resolve("@dafeiyu/dsh-plugin")));
const root = new (await pkg("cordis")).Context();
const historyProbe = ["第一轮", "第一次统筹", "第二轮"];
let seenHistory = false;
const msgText = m => typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map(b => b?.text ?? "").join("") : "";
const mock = await mockProvider(call => {
  if (msgText(call.messages.at(-1)) === historyProbe[2]) {
    assert.deepEqual(call.messages.slice(-3).map(m => [m.role, msgText(m)]),
      historyProbe.map((content,i) => [i === 1 ? "assistant" : "user", content]));
    seenHistory = true;
  }
  if (call.messages.some(m => msgText(m).includes("口吻编号"))) {
    return JSON.stringify({ tone: "urgent_direct" });
  }
  return "probe-" + call.model;
}, call => msgText(call.messages.at(-1)) === historyProbe[2]
  ? { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18, prompt_tokens_details: { cached_tokens: 8 } }
  : { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18 });
const group_notes = { provider: "probe-processor", model: "processor" }, coordination = { provider: "probe-soul", model: "soul" };
try {
  await mountDesktopServices(root, pkg, home, mock, coordination);
  assert.ok(root.get("schedule"));
  const path = join(process.cwd(), "state.sqlite3");
  if (process.argv[2] === "seed") {
    const { sessionId } = await root.sessionController.create({ cwd: process.cwd() });
    await root.sessions.flush(root.sessions.get(sessionId));
    const db = openStateDb(path);
    createOutboxService({ state_db: db });
    plugin.migrate(db);
    const now = new Date().toISOString();
    db.runInTransaction(tx => {
      tx.prepare("INSERT INTO plugin_session VALUES(1,?)").run(sessionId);
      tx.prepare("INSERT INTO notify_clawbot_bindings(account_id,owner_id,session_id,binding_version,active,created_at) VALUES('bot','owner',?,1,1,?)").run(sessionId, now);
      tx.prepare(`INSERT INTO notify_owner_notifications(notification_id,event_id,version,urgency,reason,summary_json,fallback_body,expires_at,created_at)
        VALUES('nt_seed','seed',1,'urgent','urgent_change','{}','恢复通知',?,?)`).run(new Date(Date.now()+3600000).toISOString(), now);
    });
    db.close();
    writeFileSync("session-id", sessionId);
  } else {
    const session = readFileSync("session-id", "utf8");
    assert.equal(root.agents.get(session), undefined);
    const retired = [];
    writeFileSync("persona.json", JSON.stringify({ core: { name: "鲸鱼娘", identity: "台账助手" }, expression: { tone: "自然亲切" } }));
    let port = 0, state;
    const implementation = plugin.createDafeiyuPlugin(() => ({ ...factories(state), latestArchiveSeq:()=>state.archiveSeq ?? 0,
      createSchedulerService: opts => state.scheduler = createSchedulerService(opts),
      createGatewayServer(opts) {
        const gateway = createGatewayServer(opts);
        state.bridge = opts.owner_chat_bridge;
        return { ...gateway, async start() { await gateway.start(); state.port = gateway.address().port; },
          close() { state.gatewayClosing = true; return gateway.close(); } };
      },
    }));
    for (let generation = 0; generation <= 5; generation++) {
      state = { ticks: 0, windows: [] };
      if (generation === 5) state.tickGate = Promise.withResolvers();
      const t0 = performance.now();
      const fiber = root.plugin(implementation, { data_root: process.cwd(), owner_bearer_token: "synthetic-owner",
        clawbot_bearer_token: "synthetic-channel", gateway_port: port, runner_interval_ms: 35, group_notes, coordination,
        soul_persona_file: join(process.cwd(), "persona.json"), soul_preset: "fixture-missing" });
      try {
        await fiber.await();
        assert.ok(state.bridge && state.port, "plugin not active");
        port ||= state.port;
        assert.equal(state.port, port);
        assert.equal((await fetch("http://127.0.0.1:" + port + "/api/health")).status, 200);
        if (!generation) {
          await until(() => state.windows.length === 1, Math.max(1, 3000 - (performance.now() - t0)));
          console.log("Startup pending dispatch ms", Math.round(performance.now() - t0));
          const expectedNoticeBody = plugin.composeFixedFactNotification("恢复通知", "urgent_direct");
          assert.equal(state.outbox.listOutboxStatus()[0].body, expectedNoticeBody);
          const agent = root.agents.get(session);
          assert.ok(agent.session.log.some(e => e.type === "agent/inbox/spliced" && e.data.inserted?.some(m =>
            m.source?.kind === "dafeiyu-urgent" && m.source.eventId === "seed" && m.source.version === 1)));
          const before = root.agentDefaultModel.currentSelection();
          for (const [slot, model] of [["group_notes", "processor"], ["coordination", "soul"]]) {
            const answer = await state.llm.invoke(slot, "合成路由核对");
            assert.equal(answer.text, "probe-" + model);
            assert.equal(answer.finish_reason, "stop");
            assert.deepEqual(answer.usage, { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18, cache_hit_tokens: null, cache_miss_tokens: null });
          }
          const multi = await state.llm.invokeConversation("coordination",
            historyProbe.map((content,i) => ({ role: i === 1 ? "assistant" : "user", content })));
          assert.ok(seenHistory);
          assert.equal(multi.usage.cache_hit_tokens, 8); assert.equal(multi.usage.cache_miss_tokens, 5);
          assert.deepEqual(root.agentDefaultModel.currentSelection(), before);
          const base = "http://127.0.0.1:" + root.webServer.port;
          const api = base + "/api/dafeiyu/";
          assert.equal((await fetch(api + "overview")).status, 401);
          assert.equal((await fetch(api + "services/status")).status, 401);
          for (const route of ["services/stop", "services/ensure-started"]) {
            // The read-only gateway ID can never dispatch a process operation.
            const req = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ service_id: "gateway" }) };
            assert.equal((await fetch(api + route, req)).status, 401);
          }
          const roomIndex = "feiyu-room/room/index.html", homeState = "feiyu-room/api/home/state";
          for (const path of [roomIndex, homeState]) assert.equal((await fetch(api + path)).status, 401);
          const exchange = await exchangeAuthCookie(root, base);
          assert.equal(exchange.status, 302);
          const cookie = exchange.cookie;
          const get = async path => { const res = await fetch(api + path, { headers: { cookie } }); assert.equal(res.status, 200); return res.json(); };
          const roomFetch = (path, options) => fetch(api + path, { ...options, headers: { cookie, "Content-Type": "application/json", ...options?.headers } });
          const html = await roomFetch(roomIndex);
          assert.equal(html.status, 200);
          assert.match(await html.text(), /大肥鱼的家/);
          await checkWallpaper(port,roomFetch,state);
          assert.equal((await get(homeState)).config.nodes.length, 7);
          assert.deepEqual(await get("overview?scope=room"), { scope: "room" });
          const initial = await get("overview");
          for (const scope of ["chat","board","roster","usage","activities","policies"]) {
            const page = await get("overview?scope=" + scope);
            assert.equal(page.scope, scope);
            assert.equal(page.policy_stats.total, initial.policies.length);
            assert.equal(page.inbox_health.unread_gaps, initial.gaps.length);
            assert.equal("policies" in page, scope === "policies");
            assert.equal("evidence" in page, scope === "board");
            if (scope === "board") assert.deepEqual(page.evidence, initial.evidence);
            if (scope === "policies") assert.deepEqual(page.policies, initial.policies);
          }
          assert.deepEqual(initial.default_token_limits, { important: 30_000, normal: 15_000, soul_wakeup: 30_000 });
          assert.equal(initial.desktop_items[0].body, expectedNoticeBody);
          assert.equal(initial.gaps[0].severity, "red");
          assert.equal(initial.pending_memories[0].candidate_id, "mc_a");
          assert.equal(initial.tokens.soul_wakeup[0].settled_tokens, 18);
          assert.equal(initial.outbox[0].event_id, "seed");
          assert.equal(initial.tokens.soul_wakeup[0].coverage_rate, 0);
          assert.deepEqual(initial.tokens.soul_chat, []);
          await state.bridge.sendOwnerMessage({ account_id: "bot", sender_id: "owner", request_id: "t9-model",
            message_id: "t9-model", text: "请整理本周的讨论" });
          const chat = (await get("tokens")).soul_chat[0];
          assert.equal(chat.settled_tokens, 18);
          assert.equal(chat.receipt_count, 1);
          assert.equal(chat.cache_hit_tokens, null);
          const tool = (name, args) => root.tools.get("dafeiyu_" + name).execute(args, { agent });
          for (const [name, args] of [["matter_detail", {}], ["confirm_decision", {}], ["roster_profile", {}],
            ["verify_source", {}], ["memory", {}], ["overview", { biz_date_bj: 1 }]]) await assert.rejects(() => tool(name, args));
          assert.equal((await tool("overview", {})).matters.length, 2);
          assert.equal((await tool("matter_detail", { matter_id: "mt_a" })).matter_id, "mt_a");
          const ambiguous = await tool("confirm_decision", { title: "茶会", field_name: "time", value: "15:00", source_ref: ref });
          assert.equal(ambiguous.code, "AMBIGUOUS_TARGET");
          assert.equal(ambiguous.candidates.length, 2);
          assert.equal((await tool("room_control", { action: "status" })).nodes.length, 7);
          assert.deepEqual(await tool("roster_profile", { q: "小林" }), []);
          assert.equal((await get("overview")).verify_source_calls, 0);
          const found = await tool("verify_source", { namespace: ref.namespace, record_id: ref.record_id, expected_revision: 1 });
          assert.equal(found.status, "found_exact"); assert.equal(found.record.text, "茶会原定三点");
          assert.equal((await get("overview")).verify_source_calls, 1);
          assert.equal((await tool("memory",{action:"status"})).document_count,0);
          assert.equal(state.memory.getBankStatus().document_count, 0);
          assert.equal((await tool("memory", { action: "confirm", candidate_id: "mc_a" })).status, "confirmed");
          const doc = { document_id: "fixture-fact", content_version: 1, category: "confirmed_fact", content: "完成登记", reason: "确认", source_refs: [ref] };
          await tool("memory", { action: "upsert", document: doc });
          assert.equal((await tool("memory", { action: "get", document_id: doc.document_id })).content, doc.content);
          await tool("memory", { action: "delete", document_id: doc.document_id });
          const post = async (route, data) => {
            const r = await fetch(api + route, { method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify(data) });
            assert.equal(r.status, 200, await r.clone().text()); return r.json();
          };
          assert.equal((await post("roster-import", { format: "csv", content: "person_id,display_name,org_name\nps_lin,小林,社团" })).imported_count, 1);
          assert.equal((await get("roster?q=" + encodeURIComponent("小林")))[0].person_id, "ps_lin");
          assert.equal((await post("roster-import", { format: "json", content: JSON.stringify([{ person_id:"ps_li",
            display_name:"小李", org_name:"课程", is_owner:false }]) })).imported_count, 1);
          assert.equal((await post("group", { group_id:"gp_policy", name:"课程", topic_kind:"course",
            board_enabled:true, description:null })).name, "课程");
          const scope = { platform:"qq", account_id:"fixture", conversation_type:"group", conversation_id:"one" };
          const p = { ...scope, scope_key:encodeScopeKey(scope), group_id:"gp_policy", alias_of_scope_key:null, display_name:"A",
            tier:"10m", delay_s:600, allow_extract:true, allow_urgent_check:true, allow_memory_write:false, daily_token_limit:1000 };
          const alt = { ...p, conversation_id:"two" };
          await post("policy", p);
          await post("policy", { ...alt, scope_key:encodeScopeKey(alt) });
          const alias = await post("alias", { scope_key:encodeScopeKey(alt), alias_of_scope_key:p.scope_key, display_name:"B" });
          assert.equal(alias.alias_of_scope_key,p.scope_key);
          assert.equal((await post("backlog-action", {scope_key:p.scope_key,action:"boost_budget",extra_tokens:100})).daily_token_limit,1100);
          const confirmed = await post("decisions", { matter_id:"mt_a",field_name:"time",value:"15:00",source_ref:ref });
          assert.equal(confirmed.status,"applied");
          for (const route of ["matters","conflicts","groups","policies","backlog","gaps","pending-memories","tokens","outbox","desktop"]) await get(route);
          // Real native schedule fires in the original session. The ledger is re-read at that time.
          const scheduled = todo("td_native", new Date(Date.now() + 3600000 + 950).toISOString());
          const original = state.ledger.listTodos.bind(state.ledger);
          state.ledger.listTodos = () => [scheduled];
          state.processed = 1;
          await until(async () => {
            const raw = typeof root.schedule.catalog === "function"
              ? await root.schedule.catalog()
              : await root.schedule.list({ sessionId: session });
            const items = Array.isArray(raw) ? raw : (raw?.items ?? []);
            return items.some(r => r.prompt.startsWith("dafeiyu:todo:") && (!r.target || r.target.sessionId === session));
          });
          await until(() => state.windows.length >= 2, 5000);
          await until(() => agent.session.log.some(e => e.type === "user/message" && e.data.source.kind === "schedule" &&
            e.data.content.some(b => b.text?.includes("dafeiyu:todo:"))), 5000);
          assert.ok(state.outbox.listOutboxStatus().some(i => i.event_id.startsWith("dafeiyu:todo:")));
          state.ledger.listTodos = original;
          await agent.whenIdle();
          const passive = await get("soul-chat");
          assert.equal((await fetch(api + "soul-chat")).status, 401);
          for (const body of [{ text: "   " }, { text: "我的待办", request_id: "" }]) {
            assert.equal((await fetch(api + "soul-chat", { method: "POST", headers: { cookie, "Content-Type": "application/json" },
              body: JSON.stringify(body) })).status, 400);
          }
          assert.equal(passive.persona_name, "鲸鱼娘");
          assert.equal(passive.session_id, session);
          assert.ok(passive.messages.some(m => m.source === "urgent" && m.text === expectedNoticeBody));
          assert.ok(passive.messages.some(m => m.source === "clawbot" && m.text === "请整理本周的讨论"));
          // DF-036A read-only proactive preview, cards, strict action validation & board open_conflicts API contract
          const proPreviewM = await get("proactive/preview?kind=morning");
          assert.equal(proPreviewM.preview, true);
          assert.equal(proPreviewM.kind, "morning");
          const proPreviewE = await get("proactive/preview?kind=evening&backlog=0");
          assert.equal(proPreviewE.preview, true);
          assert.equal(proPreviewE.kind, "evening");
          assert.equal((await fetch(api + "proactive/preview?kind=invalid", { headers: { cookie } })).status, 400);
          assert.equal((await fetch(api + "proactive/action", { method: "POST", headers: { cookie, "Content-Type": "application/json" },
            body: JSON.stringify({ card_id: "pc_missing", action: "dismiss", extra: 1 }) })).status, 400);
          const proCards = await get("proactive/cards");
          assert.equal(proCards.enabled, false);
          assert.deepEqual(proCards.active, []);
          assert.ok(Array.isArray((await get("overview?scope=board")).open_conflicts));
          const now = new Date().toISOString();
          const live = ["alice","bob"].map((id,i) => ({ seq:i+1, scope_key:"qq|fixture|private|"+id, op:"created",
            archived_at:now,display_name: id === "alice" ? "测试好友甲" : "测试好友乙" }));
          state.db.runInTransaction(tx => state.scheduler.syncWatermarksInTx(tx, live));
          state.scheduler.syncConversationMetadata(Array.from({length:101},(_,i) => ({
            platform:"wechat",account_id:"zzz",conversation_type:"group",conversation_id:"directory-"+i,display_name:"目录群"+i })));
          for (let i=1;i<=3;i++) state.scheduler.recordSoulChat("watchdog-fixture",i,now,"synthetic",{
            prompt_tokens:200000,completion_tokens:10,total_tokens:200010,cache_hit_tokens:1000,cache_miss_tokens:199000 });
          for (const [seq, model, hits] of [[1,"provider/deepseek-v4-flash",80],[2,"provider/glm-4",10]]) {
            state.scheduler.recordSoulChat("cache-fixture",seq,now,model,{
              prompt_tokens:100,completion_tokens:10,total_tokens:110,cache_hit_tokens:hits,cache_miss_tokens:100-hits });
          }
          const rates = (await get("overview")).model_cache;
          assert.deepEqual(rates.find(r => r.model === "DeepSeek"), { model:"DeepSeek",hits:80,inputs:100 });
          assert.deepEqual(rates.find(r => r.model === "智谱"), { model:"智谱",hits:10,inputs:100 });
          assert.ok((await get("living-soul")).senses.every(s=>s.state==="absent" && s.consent==="off"));
          const yesterday=Date.now()-86400_000;
          const day=new Date(yesterday+28800_000).toISOString().slice(0,10);
          const memSeed = new LivingMemory(state.db);
          const page = memSeed.writeDiary(day,"昨日小记，窗台上的新叶子展开了。",yesterday);
          state.db.runInTransaction(tx=>tx.prepare("INSERT INTO life_budget(day,diary_id,mood,updated_at) VALUES(?,?,?,?)").run(day,page.id,"安静",yesterday));
          memSeed.remember({ kind: "preference", origin: "fish_inferred", text: "可能喜欢晚间喝热乌龙茶", tags: ["#主人偏好/饮食"] });
          memSeed.remember({ kind: "preference", origin: "fish_inferred", text: "可能不爱吃香菜", tags: ["#主人偏好/饮食"] });
          memSeed.remember({ kind: "preference", origin: "fish_inferred", text: "偏爱雨天开台灯看书", tags: ["#主人偏好/阅读"] });
          // Strict panel API validation: reject impossible Beijing date, non-string valid_until_bj, & nonexistent/boolean desktop/read
          for (const badMem of [
            { action: "remember", kind: "promise", text: "不存在日期", valid_until_bj: "2026-02-30 12:30" },
            { action: "remember", kind: "promise", text: "非字符串期限", valid_until_bj: true },
            { action: "remember", kind: "promise", text: "空时间戳配非法日期", valid_until: null, valid_until_bj: "2026-02-30 12:30" },
          ]) {
            assert.equal((await fetch(api + "living-memory", { method: "POST", headers: { cookie, "Content-Type": "application/json" },
              body: JSON.stringify(badMem) })).status, 400);
          }
          const validPromise = await post("living-memory", { action: "remember", kind: "promise", text: "校验用临时约定", valid_until_bj: "2026-12-25 15:00" });
          assert.equal(validPromise.item.valid_until, Date.UTC(2026, 11, 25, 7, 0, 0));
          await post("living-memory", { action: "retract", id: validPromise.item.id });
          const realDesktop = (await get("desktop")).find(d => !d.read_at && d.version === 1);
          assert.ok(realDesktop, "expected an unread version-1 desktop notification for strict desktop/read test");
          for (const badRead of [{ event_id: "evt_does_not_exist", version: 1 }, { event_id: realDesktop.event_id, version: true }]) {
            assert.equal((await fetch(api + "desktop/read", { method: "POST", headers: { cookie, "Content-Type": "application/json" },
              body: JSON.stringify(badRead) })).status, 400);
          }
          assert.equal((await get("desktop")).find(d => d.event_id === realDesktop.event_id)?.read_at ?? null, null);
          const probe = (await pkg("dsh-tools")).defineTool({name:"see_world",description:"合成视觉插件探测位",parameters:{},
            output:{schema:{type:"json"},render:()=>[]},execute:()=>assert.fail("probe must not capture")});
          const unregister = root.tools.register(probe);
          const removeMic = root.tools.register((await pkg("dsh-tools")).defineTool({name:"mic_fixture",description:"合成听觉探测位",parameters:{},
            output:{schema:{type:"json"},render:()=>[]},execute:()=>assert.fail("probe must not listen")}));
          assert.equal((await get("living-soul")).senses[1].provider,"dsh-camera-bridge");
          removeMic();
          const seedProactiveCard = (id = "pc_edge_1") => {
            const nowIso = new Date().toISOString();
            const expIso = new Date(Date.now() + 8 * 3600_000).toISOString();
            state.db.runInTransaction(tx => {
              tx.prepare(`INSERT OR REPLACE INTO plugin_proactive_cards
                (card_id,dedup_key,kind,biz_date_bj,title,body,meta_json,status,snooze_until,expires_at,created_at,updated_at)
                VALUES(?,?,?,?,?,?,?,'active',NULL,?,?,?)`)
                .run(id, "edge:" + id, "morning", nowIso.slice(0, 10),
                  "晨间小报 · 实测主动卡片",
                  "早安，这是端到端主动卡片测试：LONG_UNBROKEN_TOKEN_0123456789ABCDEF0123456789ABCDEF",
                  JSON.stringify({ has_todos: true, has_conflicts: true, conflict_count: 1, todo_count: 1 }),
                  expIso, nowIso, nowIso);
            });
          };
          console.log("Registered slots:", await checkClient(installed, local, pkg, get, post, roomFetch,
            () => state.bridge.sendOwnerMessage({ account_id: "bot", sender_id: "owner", request_id: "browser-poll",
              message_id: "browser-poll", text: "今日概览" }), ()=>{ state.archiveSeq=(state.archiveSeq ?? 0)+1; }, seedProactiveCard));
          unregister();
          const peers = (await get("policies")).filter(row => row.conversation_type === "private");
          assert.deepEqual(peers.map(row => [row.tier, row.allow_extract, row.discovery_acknowledged, row.backlog_count]),
            [["30m", true, 1, 0], ["30m", true, 1, 0]]);
          assert.equal((await get("policies")).find(row => row.scope_key === p.scope_key).daily_token_limit, 30_000);
          const savedPolicy = (await get("policies")).find(row => row.scope_key === p.scope_key);
          assert.equal(savedPolicy.delay_s, 7 * 60);
          assert.equal(savedPolicy.tier, "custom");
          assert.equal(savedPolicy.group_id, "gp_policy");
          const groups = await get("groups");
          assert.deepEqual(savedPolicy.group_ids.map(id => groups.find(g => g.group_id === id)?.name), ["课程", "批量主题", "内联主题"]);
          const beforeBatch = await get("policies"), beforeGroups = await get("groups");
          for (const [scope_keys, patch] of [
            [[], { monitoring:"enable" }], ["bad", { tier:"daily" }], [[p.scope_key, 7], { allow_extract:true }],
            [[p.scope_key, "unknown"], { new_group:{ name:"回滚主题", topic_kind:"课程" }, monitoring:"blacklist" }],
            [[p.scope_key], {}], [[p.scope_key], { display_name:"错误修改" }], [[p.scope_key], { group_id:"gp_missing" }],
            [[p.scope_key], { tier:"custom" }], [[p.scope_key], { tier:"custom", delay_s:59 }],
            [[p.scope_key], { daily_token_limit:0 }], [[p.scope_key], { daily_run_hhmm:"24:00" }],
            [[p.scope_key], { allow_memory_write:"false" }], [[p.scope_key], { monitoring:["trash"] }]
          ]) {
            const response = await fetch(api + "policies-batch", { method:"POST", headers:{ cookie, "Content-Type":"application/json" },
              body:JSON.stringify({ scope_keys, patch }) });
            assert.equal(response.status, 400);
            assert.equal((await response.json()).error.code, "INVALID_ARGUMENT");
          }
          assert.deepEqual(await get("policies"), beforeBatch);
          assert.deepEqual(await get("groups"), beforeGroups);
          const trashKeys = [p.scope_key, live[0].scope_key, ...beforeBatch.filter(row => row.platform === "wechat").slice(0, 48).map(row => row.scope_key)];
          assert.equal(new Set(trashKeys).size, 50);
          assert.deepEqual(await post("policy-trash", { scope_key: p.scope_key, trashed: true }),
            { updated_count: 1, trashed: true });
          await post("policy", savedPolicy);
          assert.equal((await get("policies")).find(row => row.scope_key === p.scope_key).trashed, true);
          assert.deepEqual(await post("policies-batch", { scope_keys: trashKeys, patch: { monitoring: "trash" } }),
            { updated_count: 50, group_id: null });
          const inTrash = await get("policies");
          assert.ok(trashKeys.every(key => inTrash.find(row => row.scope_key === key)?.trashed));
          for (const body of [{ scope_keys: [...trashKeys, "unknown"], trashed: false }, { scope_keys: trashKeys, trashed: "false" }]) {
            const response = await fetch(api + "policy-trash", { method: "POST", headers: { cookie, "Content-Type": "application/json" },
              body: JSON.stringify(body) });
            assert.equal(response.status, 400);
            assert.deepEqual(await get("policies"), inTrash);
          }
          await post("policies-batch", { scope_keys: trashKeys, patch: { monitoring: "restore" } });
          for (const row of (await get("policies")).filter(row => trashKeys.includes(row.scope_key)))
            assert.deepEqual([row.trashed, row.trashed_at, row.tier, row.allow_extract], [false, null, "archive_only", false]);
          const cleared = await post("policy", { ...savedPolicy, group_hint_mode: "clear" });
          assert.deepEqual([cleared.group_id, cleared.group_ids], [null, []]);
          const added = await post("policy", { ...cleared, group_hint_mode: "add", group_ids: ["gp_policy"] });
          assert.deepEqual([added.group_id, added.group_ids], ["gp_policy", ["gp_policy"]]);
          const next = await post("main-session", { renew:true });
          assert.notEqual(next.session_id, session);
          assert.equal(state.bridge.getBinding().session_id, next.session_id);
          const fresh = await root.sessionController.resolveAgent(next.session_id);
          assert.ok(fresh.agent.session.log.some(e => e.type === "agent/inbox/spliced" &&
            e.data.inserted.some(m => m.source.kind === "dafeiyu-ledger")));
          assert.ok(fresh.agent.session.log.some(e => e.type === "agent/inbox/spliced" &&
            e.data.inserted.some(m => m.source.kind === "dafeiyu-soul-persona" && m.content[0].text.includes("鲸鱼娘"))));
          const send = data => post("soul-chat", data);
          const quick = await send({ text: "我的待办" });
          assert.match(quick.request_id, /^panel-/);
          assert.equal(quick.fast_path, true);
          assert.deepEqual(await send({ text: "我的待办", request_id: quick.request_id }), quick);
          assert.equal((await get("tokens")).soul_chat.find(r => r.scope_key === next.session_id), undefined);
          const model = await send({ text: "请整理本周的桌面讨论", request_id: "desktop-model" });
          assert.equal(model.fast_path, false);
          assert.equal(model.reply, "probe-soul");
          assert.deepEqual(await send({ text: "请整理本周的桌面讨论", request_id: "desktop-model" }), model);
          await state.bridge.sendOwnerMessage({ account_id: "bot", sender_id: "owner", message_id: "wx2",
            request_id: "desktop-model", text: "来自微信的后续问题" });
          const timeline = await get("soul-chat");
          assert.deepEqual(timeline.messages.filter(m => m.source === "panel").map(m => m.text),
            ["我的待办", quick.reply, "请整理本周的桌面讨论", "probe-soul"]);
          assert.deepEqual(timeline.messages.filter(m => m.source === "clawbot").map(m => m.text), ["来自微信的后续问题", "probe-soul"]);
          assert.equal(timeline.messages.filter(m => m.source === "ledger").length, 1);
          assert.equal(timeline.messages.filter(m => m.fast_path).length, 1);
          assert.ok(timeline.messages.every(m => !m.text.includes("dafeiyu_*")));
          const meter = state.db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM sched_soul_chat_usage WHERE session_id=?").get(next.session_id));
          assert.equal(meter.n, 2);
          assert.equal((await get("tokens")).soul_chat.find(r => r.scope_key === next.session_id)?.settled_tokens, 36);
          await assert.rejects(() => tool("overview", {}), /主会话/);
          const fromRoom = await post("feiyu-room/api/room/chat", { text: "今日安排" });
          assert.equal(fromRoom.session_id, next.session_id);
          assert.equal(fromRoom.fast_path, true);
          assert.deepEqual((await get("soul-chat")).messages.filter(m => m.source === "panel").slice(-2).map(m => m.text),
            ["今日安排", fromRoom.reply]);
          assert.equal(state.memory.getBankStatus().document_count, 0);
          await assert.rejects(() => tool("room_control", { action: "status" }), /主会话/);
        }
        if (generation === 1) {
          await delay(250);
          const inserted = performance.now();
          state.db.runInTransaction(tx => tx.prepare(`INSERT INTO notify_owner_notifications
            (notification_id,event_id,version,urgency,reason,summary_json,fallback_body,expires_at,created_at)
            VALUES('nt_poll','periodic',1,'urgent','urgent_change','{}','周期提醒',?,?)`)
            .run(new Date(Date.now()+3600000).toISOString(),new Date().toISOString()));
          await until(() => state.windows.length === 1, 6000);
          assert.equal(state.windows[0].event_id, "periodic");
          const polled = performance.now() - inserted;
          assert.ok(polled > 4000 && polled < 5500, String(polled));
          console.log("Periodic pending dispatch ms", Math.round(polled));
        }
        await until(() => state.ticks > 0);
      } finally {
        const disposing = fiber.dispose();
        if (state.tickGate) {
          try { await until(() => state.gatewayClosing); assert.ok(!state.archiveClosed); }
          finally { state.tickGate.resolve(); }
        }
        await disposing;
      }
      if (state.tickGate) assert.ok(state.tickDrained, "runner must finish before SQLite closes");
      assert.ok(state.archiveClosed);
      assert.throws(() => state.db.runInTransaction(() => 0), /closed/i);
      assert.equal(root.tools.get("dafeiyu_overview"), undefined);
      assert.equal(root.tools.get("dafeiyu_room_control"), undefined);
      const witness = createServer();
      assert.equal(await listen(witness, port), port);
      await close(witness);
      retired.push([state, state.ticks]);
      await delay(75);
      for (const [s, ticks] of retired) assert.equal(s.ticks, ticks);
    }
    console.log(JSON.stringify({ reloads: 5, rebinds: 6, closedConnections: 6, retiredRunnerTicks: retired.map(pair => pair[1]),
      http: [401,302,200], mockModels: mock.models, nativeSchedule: true }));
  }
} finally { try { await root.fiber.dispose(); } finally { await close(mock.server); } }
