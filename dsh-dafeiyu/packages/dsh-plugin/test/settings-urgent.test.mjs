import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createArchiveService } from "@dafeiyu/archive";
import { createBrainService } from "@dafeiyu/brain";
import { encodeScopeKey, openStateDb } from "@dafeiyu/contracts";
import { FakeClock } from "@dafeiyu/contracts/testing";
import { createOutboxService } from "@dafeiyu/gateway";
import { createSchedulerService } from "@dafeiyu/scheduler";
import {
  createLlmCaller,
  detectUrgentMessage,
  Dispatcher,
  isInQuietHours,
  migrate,
  patchPhoneAdapterSettings,
  patchWechatAdapterSettings,
  readCustomProviders,
  readPhoneAdapterSettings,
  readRuntimeSettings,
  readWechatAdapterSettings,
  registerPanel,
  saveRuntimeSettings,
  scanFastUrgentMessages,
  testModelRoute,
} from "../dist/index.js";

function fakeHostApi() {
  return {
    BlockAssembler: class {
      text = "";
      usage = undefined;
      finish = { kind: "stop" };
      push(chunk) {
        if (chunk.type === "text") this.text += chunk.text;
        if (chunk.type === "finish") { this.finish = chunk.finish; this.usage = chunk.usage; }
      }
      blocks() { return [{ type: "text", text: this.text }]; }
    },
    createUserMessage: ({ content, source }) => ({ role: "user", content, source }),
    createAssistantMessage: ({ content, source }) => ({ role: "assistant", content, source }),
  };
}
function makeHost(overrides = {}) {
  return {
    logger: { warn() {}, info() {} },
    llm: { prepareCall: async () => { throw new Error("unimplemented"); } },
    connection: { fetch: { register() {} } },
    ...overrides,
  };
}

function openFixture(t, at = "2026-12-22T06:00:00.000Z") {
  const root = mkdtempSync(join(tmpdir(), "dfy-settings-urgent-"));
  const clock = new FakeClock(at);
  const db = openStateDb(join(root, "state.sqlite3"));
  const archive = createArchiveService({
    archive_db_path: join(root, "archive.sqlite3"),
    search_index_db_path: join(root, "search.sqlite3"),
    fts5_enabled: false,
    clock,
  });
  const scheduler = createSchedulerService({ state_db: db, clock });
  const { ledger } = createBrainService({
    state_db: db,
    markdown_root: join(root, "md"),
    llm: { invoke: async () => assert.fail("unused") },
    clock,
  });
  const outbox = createOutboxService({ state_db: db, clock });
  migrate(db);
  t.after(() => {
    archive.close();
    db.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return { root, clock, db, archive, scheduler, ledger, outbox };
}

test("settings persistence, validation, owner roster adoption and wechat safe patch", async t => {
  const { root, clock, db, ledger } = openFixture(t);
  const fallback = {
    group_notes: { provider: "zhipu", model: "glm-4.5-flash" },
    coordination: { provider: "deepseek-official", model: "deepseek-flash" },
  };
  const initial = readRuntimeSettings(db, fallback);
  assert.deepEqual(initial.models.group_notes, fallback.group_notes);
  assert.equal(initial.urgent_rules.enabled, true);

  // Seed an observed unconfirmed speaker + open org todo matching owner's QQ account.
  db.runInTransaction(tx => {
    const idKey = "ri_" + "test";
    tx.prepare("INSERT INTO brain_roster_people VALUES ('ps_other','李四','社团',0)").run();
    tx.prepare("INSERT INTO brain_roster_identities VALUES (?,'ps_other','qq','10001','99999','李四',0)").run(idKey);
  });

  // Invalid partial quiet hours must reject cleanly.
  assert.throws(() => saveRuntimeSettings(db, {
    urgent_rules: { quiet_hours_start: "23:00", quiet_hours_end: null },
  }, fallback, clock), /同时填写/);

  const saved = saveRuntimeSettings(db, {
    models: {
      group_notes: { provider: "deepseek-official", model: "deepseek-flash" },
      fallback_group_notes: { provider: "zhipu", model: "glm-4.5-flash" },
    },
    owner_profile: {
      display_name: "测试主人",
      aliases: ["大鱼", "鱼总"],
      qq_accounts: ["10001"],
      wechat_accounts: ["wx_owner"],
      role_note: "负责人",
    },
    urgent_rules: {
      quiet_hours_start: "23:00",
      quiet_hours_end: "07:30",
      channels: { desktop: true, soul: true, clawbot: false },
    },
    defaults: { normal_token_limit: 20000, coord_max_turns: 30 },
  }, fallback, clock);

  assert.deepEqual(saved.models.group_notes, { provider: "deepseek-official", model: "deepseek-flash" });
  assert.deepEqual(saved.models.fallback_group_notes, { provider: "zhipu", model: "glm-4.5-flash" });
  assert.equal(saved.defaults.normal_token_limit, 20000);
  assert.equal(saved.defaults.coord_max_turns, 30);
  assert.equal(saved.urgent_rules.channels.clawbot, false);

  const owners = ledger.searchRoster("测试主人");
  assert.equal(owners.length, 1);
  assert.equal(owners[0].is_owner, true);
  assert.ok(owners[0].identities.some(i => i.platform === "qq" && i.external_sender_id === "10001" && i.confirmed));
  assert.ok(owners[0].identities.some(i => i.platform === "wechat" && i.external_sender_id === "wx_owner" && i.confirmed));

  // Quiet hours helper handles cross-midnight and daytime windows in Beijing time (UTC+8).
  assert.equal(isInQuietHours(saved.urgent_rules, "2026-12-22T15:30:00.000Z"), true);  // 23:30 BJ
  assert.equal(isInQuietHours(saved.urgent_rules, "2026-12-22T23:00:00.000Z"), true);  // 07:00 BJ
  assert.equal(isInQuietHours(saved.urgent_rules, "2026-12-22T02:00:00.000Z"), false); // 10:00 BJ

  // Safe WeChat adapter config patch only edits allowed keys and keeps everything else intact.
  const wxCfgPath = join(root, "config.json");
  writeFileSync(wxCfgPath, JSON.stringify({ account_id: "wx_acc", ocr_engine: "auto", foreground_idle_seconds: 15, capture_mode: "blacklist", taskbar_toggle_enabled: true, custom_keep: 42 }), "utf8");
  const beforeWx = await readWechatAdapterSettings(root);
  assert.deepEqual(beforeWx, { available: true, ocr_engine: "auto", foreground_idle_seconds: 15, capture_mode: "blacklist", taskbar_toggle_enabled: true });
  const afterWx = await patchWechatAdapterSettings(root, { ocr_engine: "wxocr", foreground_idle_seconds: 30, capture_mode: "selected", taskbar_toggle_enabled: false });
  assert.deepEqual(afterWx, { available: true, ocr_engine: "wxocr", foreground_idle_seconds: 30, capture_mode: "selected", taskbar_toggle_enabled: false });
  const disk = JSON.parse(readFileSync(wxCfgPath, "utf8"));
  assert.equal(disk.custom_keep, 42);
  assert.equal(disk.account_id, "wx_acc");
});

test("owner profile sync reconciles 35-char observed identities cleanly without UNIQUE failures", t => {
  const { clock, db, ledger, scheduler } = openFixture(t);
  const brainId = (prefix, ...parts) =>
    prefix + createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

  // Register two QQ policies under different receiving account_ids (main + secondary).
  for (const acc of ["10001", "10002"]) {
    const scope = { platform: "qq", account_id: acc, conversation_type: "group", conversation_id: "g_" + acc };
    scheduler.upsertPolicy({
      ...scope,
      scope_key: encodeScopeKey(scope),
      group_id: null,
      alias_of_scope_key: null,
      display_name: "群_" + acc,
      tier: "30m",
      delay_s: 1800,
      allow_extract: true,
      allow_urgent_check: true,
      allow_memory_write: false,
      daily_token_limit: 15000,
    });
  }

  // Seed 35-char observed speaker rows matching @dafeiyu/brain observeSpeaker(), plus a todo & profile & suggestion.
  const ri1 = brainId("ri_", "qq", "10001", "10001");
  const ps1 = brainId("ps_", ri1);
  const ri2 = brainId("ri_", "qq", "10002", "10001");
  const ps2 = brainId("ps_", ri2);
  const riWx = brainId("ri_", "wechat", "wx_main", "wx_main");
  const psWx = brainId("ps_", riWx);

  db.runInTransaction(tx => {
    tx.prepare("INSERT INTO brain_roster_people VALUES (?,?,?,0)").run(ps1, "旧昵称1", "社团");
    tx.prepare("INSERT INTO brain_roster_identities VALUES (?,?,?,?,?,?,0)").run(ri1, ps1, "qq", "10001", "10001", "旧昵称1");
    tx.prepare("INSERT INTO brain_roster_people VALUES (?,?,?,0)").run(ps2, "旧昵称2", "社团");
    tx.prepare("INSERT INTO brain_roster_identities VALUES (?,?,?,?,?,?,0)").run(ri2, ps2, "qq", "10002", "10001", "旧昵称2");
    tx.prepare("INSERT INTO brain_roster_people VALUES (?,?,?,0)").run(psWx, "微信旧名", "社团");
    tx.prepare("INSERT INTO brain_roster_identities VALUES (?,?,?,?,?,?,1)").run(riWx, psWx, "wechat", "wx_main", "wx_main", "微信旧名");
    tx.prepare("INSERT INTO brain_identity_suggestions VALUES (?,?,'重名待核对','pending')").run(ri1, ps2);
    tx.prepare(`INSERT INTO brain_member_profiles VALUES (?,'factual_role','负责摄影','qq','r1','{}','active')`).run(ps1);
    tx.prepare(`INSERT INTO brain_shared_todos
      (todo_id,matter_id,ownership,assignee_person_id,assignee_name,title,due_at,priority,status,source_namespace,source_record_id,source_ref,evidence_status,reminder_scheduled)
      VALUES('td_obs_1',NULL,'team',?,'旧昵称1','提交照片',NULL,'normal','open','qq','r1','{}','active',0)`).run(ps1);
  });

  // First save adopts all three pre-existing 35-char identities without UNIQUE or FK errors.
  saveRuntimeSettings(db, {
    owner_profile: {
      display_name: "合成主人甲",
      aliases: ["小甲"],
      qq_accounts: ["10001", "10002"],
      wechat_accounts: ["wx_main"],
      role_note: "测试备注",
    },
  }, {}, clock);

  // Repeated save & rename must remain completely idempotent.
  saveRuntimeSettings(db, {
    owner_profile: {
      display_name: "合成主人甲改名",
      aliases: ["小甲", "甲同学"],
      qq_accounts: ["10001", "10002"],
      wechat_accounts: ["wx_main"],
      role_note: "更新备注",
    },
  }, {}, clock);

  const roster = ledger.searchRoster("合成主人甲改名");
  assert.equal(roster.length, 1);
  assert.equal(roster[0].is_owner, true);
  assert.equal(roster[0].org_name, "更新备注");
  assert.ok(roster[0].identities.every(i => i.confirmed));
  assert.ok(roster[0].identities.some(i => i.platform === "qq" && i.account_id === "10002" && i.external_sender_id === "10001"));
  assert.ok(roster[0].identities.some(i => i.platform === "wechat" && i.external_sender_id === "wx_main"));
  assert.equal(roster[0].facts.length, 1);
  const myTodos = ledger.listTodos({ ownership: "mine" });
  assert.equal(myTodos.length, 1);
  assert.equal(myTodos[0].todo_id, "td_obs_1");
  // Old orphan ps1/ps2/psWx rows must be cleaned up.
  assert.equal(ledger.searchRoster("旧昵称").length, 0);
});

test("createLlmCaller supports hot route switching, fallback on error and testModelRoute", async () => {
  const api = fakeHostApi();
  const seen = [];
  let failPrimary = false;
  let customText = '{"ok":true}';
  const ctx = makeHost({
    llm: {
      async prepareCall(route) {
        seen.push(route.provider + "/" + route.model);
        if (failPrimary && route.model === "primary-bad") throw new Error("upstream 503");
        return {
          config: {},
          async *stream() {
            yield { type: "text", text: customText };
            yield { type: "finish", finish: { kind: "stop" }, usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
          },
        };
      },
    },
  });

  let currentRoutes = {
    group_notes: { provider: "zhipu", model: "glm-4.5-flash" },
    coordination: { provider: "deepseek-official", model: "deepseek-flash" },
    fallback_group_notes: { provider: "deepseek-official", model: "deepseek-flash" },
    fallback_coordination: null,
  };
  const caller = createLlmCaller(ctx, api, () => currentRoutes);

  const r1 = await caller.invoke("group_notes", "hi");
  assert.equal(r1.model_id, "zhipu/glm-4.5-flash");

  // Hot-switch primary model without recreating caller.
  currentRoutes = { ...currentRoutes, group_notes: { provider: "zhipu", model: "primary-bad" } };
  failPrimary = true;
  const r2 = await caller.invoke("group_notes", "hi again");
  assert.equal(r2.model_id, "deepseek-official/deepseek-flash");
  assert.deepEqual(seen, ["zhipu/glm-4.5-flash", "zhipu/primary-bad", "deepseek-official/deepseek-flash"]);

  // Connectivity test: valid JSON, non-JSON, and failure.
  failPrimary = false;
  const okRes = await testModelRoute(ctx, api, { provider: "zhipu", model: "glm-4.5-flash" }, "group_notes");
  assert.equal(okRes.ok, true);
  assert.equal(okRes.json_ok, true);
  assert.equal(okRes.usage?.total_tokens, 15);

  customText = "hello plain text";
  const nonJson = await testModelRoute(ctx, api, { provider: "zhipu", model: "glm-4.5-flash" }, "group_notes");
  assert.equal(nonJson.ok, true);
  assert.equal(nonJson.json_ok, false);

  failPrimary = true;
  const errRes = await testModelRoute(ctx, api, { provider: "zhipu", model: "primary-bad" }, "group_notes");
  assert.equal(errRes.ok, false);
  assert.match(errRes.error, /503/);
});

test("fast urgent detector and scanner avoid historical spam, ignore noise/self, and dedup cleanly", t => {
  const { clock, db, archive, scheduler } = openFixture(t);
  const scope = { platform: "qq", account_id: "10001", conversation_type: "group", conversation_id: "g_fast" };
  const scopeKey = encodeScopeKey(scope);
  scheduler.upsertPolicy({
    ...scope,
    scope_key: scopeKey,
    group_id: null,
    alias_of_scope_key: null,
    display_name: "测试群",
    tier: "30m",
    delay_s: 1800,
    allow_extract: true,
    allow_urgent_check: true,
    allow_memory_write: false,
    daily_token_limit: 15000,
  });
  saveRuntimeSettings(db, {
    owner_profile: { display_name: "测试主人", aliases: ["鱼总"], qq_accounts: ["10001"], wechat_accounts: [], role_note: "" },
  }, {}, clock);

  const settings = readRuntimeSettings(db, {});
  const makeRec = (text, sender_id = "20002", sender_name = "同学甲") => ({
    namespace: "qq-inbox", record_id: "rec", revision: 1, scope_key: scopeKey,
    ...scope, message_id: "m", sender_id, sender_name, occurred_at: clock.now().toISOString(),
    archived_at: clock.now().toISOString(), time_source: "platform", text,
  });

  // Pure unit checks for detectUrgentMessage
  assert.equal(detectUrgentMessage(makeRec("[CQ:at,qq=10001] 速看"), settings.urgent_rules, settings.owner_profile)?.tag, "at_me");
  assert.equal(detectUrgentMessage(makeRec("@鱼总 今晚交一下稿子"), settings.urgent_rules, settings.owner_profile)?.tag, "at_me");
  assert.equal(detectUrgentMessage(makeRec("@全体成员 请大家今天18点前签到"), settings.urgent_rules, settings.owner_profile)?.tag, "at_all_urgent");
  assert.equal(detectUrgentMessage(makeRec("鱼总麻烦确认一下 PPT"), settings.urgent_rules, settings.owner_profile)?.tag, "owner_named");
  // Keyword matching is opt-in by default (semantic model handles non-@ urgency cleanly).
  assert.equal(detectUrgentMessage(makeRec("会议临时取消，大家别白跑一趟"), settings.urgent_rules, settings.owner_profile), null, "keywords disabled by default");
  assert.equal(
    detectUrgentMessage(makeRec("会议临时取消，大家别白跑一趟"), { ...settings.urgent_rules, notify_keywords: true }, settings.owner_profile)?.tag,
    "keyword",
  );
  assert.equal(detectUrgentMessage(makeRec("紧急通知", "10001", "测试主人"), { ...settings.urgent_rules, notify_keywords: true }, settings.owner_profile), null, "skip owner self");
  assert.equal(detectUrgentMessage(makeRec("哈哈哈收到谢谢"), { ...settings.urgent_rules, notify_keywords: true }, settings.owner_profile), null, "skip pure noise");
  assert.equal(detectUrgentMessage(makeRec("紧急" + "甲".repeat(650)), { ...settings.urgent_rules, notify_keywords: true }, settings.owner_profile), null, "skip long pasted article");

  // Historical message before first scanner run must NOT trigger spam.
  archive.ingestMessage({ ...scope, message_id: "old-1", sender_id: "20002", sender_name: "同学甲", text: "紧急通知：历史消息", occurred_at: "2026-12-22T05:50:00.000Z" });
  const page0 = archive.pullChanges({ after_seq: 0, limit: 10 });
  db.runInTransaction(tx => scheduler.syncWatermarksInTx(tx, page0.items));
  assert.deepEqual(scanFastUrgentMessages(db, archive, scheduler, {}, clock), []);

  // New live message after watermark triggers immediately and deduplicates on rescan.
  archive.ingestMessage({ ...scope, message_id: "live-1", sender_id: "20002", sender_name: "同学甲", text: "[CQ:at,qq=10001] 十分钟后在会议室集合", occurred_at: "2026-12-22T06:01:00.000Z" });
  const hit = scanFastUrgentMessages(db, archive, scheduler, {}, clock);
  assert.equal(hit.length, 1);
  assert.deepEqual(scanFastUrgentMessages(db, archive, scheduler, {}, clock), []);
  const rows = db.runInTransaction(tx => tx.prepare("SELECT reason, fallback_body FROM notify_owner_notifications").all());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reason, "urgent_change");
  assert.match(rows[0].fallback_body, /测试群.*十分钟后在会议室集合/);
});

test("Dispatcher respects quiet hours and channel toggles", async t => {
  const { clock, db, scheduler, outbox } = openFixture(t, "2026-12-22T15:30:00.000Z"); // 23:30 Beijing time
  const toasted = [];
  const sentToSoul = [];
  const sessions = {
    db,
    id: () => "sess_main",
    ensureMain: async () => "sess_main",
    sendPrompt: async (_sid, text) => { sentToSoul.push(text); return { reply: "已转达：" + text, usage: null, model_id: "m" }; },
  };
  let rules = readRuntimeSettings(db, {}).urgent_rules;
  rules.quiet_hours_start = "23:00";
  rules.quiet_hours_end = "07:00";
  rules.channels = { desktop: true, soul: false, clawbot: false };

  const dispatcher = new Dispatcher(
    sessions,
    scheduler,
    outbox,
    async item => { toasted.push(item); },
    clock,
    5000,
    () => rules,
  );
  t.after(() => dispatcher.close());

  db.runInTransaction(tx => {
    tx.prepare(`INSERT INTO notify_owner_notifications
      (notification_id,event_id,version,urgency,reason,summary_json,fallback_body,dispatch_status,expires_at,created_at)
      VALUES('n1','ev1',1,'urgent','urgent_change','{}','夜间测试','pending','2026-12-23T00:00:00.000Z',?)`)
      .run(clock.now().toISOString());
  });
  await dispatcher.drainPendingNotifications(clock.now().toISOString());
  assert.equal(toasted.length, 0, "Windows toast must be suppressed during quiet hours");
  assert.equal(sentToSoul.length, 0, "Soul delivery disabled in channels");
  const desktopRows = db.runInTransaction(tx => tx.prepare("SELECT body FROM notify_desktop_items").all());
  assert.equal(desktopRows.length, 1, "Desktop board record is still preserved");
});

test("panel settings, test-urgent and roster-action endpoints work end-to-end", async t => {
  const { root, clock, db, archive, scheduler, ledger, outbox } = openFixture(t);
  const api = fakeHostApi();
  const routes = new Map();
  let savedSoul = null;
  const ctx = makeHost({
    agentDefaultModel: {
      currentSelection: () => savedSoul ?? { provider: "deepseek-account", model: "deepseek-flash" },
      saveSelection: async next => { savedSoul = next; },
    },
    llm: {
      listProviders: () => [{ id: "zhipu", displayName: "智谱" }, { id: "deepseek-official", displayName: "DeepSeek" }],
      listModels: async p => p === "zhipu" ? [{ id: "glm-4.5-flash", name: "GLM 4.5 Flash" }] : [{ id: "deepseek-flash", name: "DeepSeek Flash" }],
      prepareCall: async () => ({
        config: {},
        async *stream() {
          yield { type: "text", text: '{"ok":true}' };
          yield { type: "finish", finish: { kind: "stop" }, usage: { inputTokens: 8, outputTokens: 4, totalTokens: 12 } };
        },
      }),
    },
    connection: {
      fetch: {
        register(def) { routes.set(def.path, def); },
      },
    },
  });
  const toasted = [];
  const bridge = {
    sessions: { id: () => "sess_1" },
    getBinding: () => ({ account_id: "bot_1", owner_id: "wx_o", session_id: "sess_1", binding_version: 2 }),
  };
  registerPanel(
    ctx,
    { archive, ledger, memory: { getBankStatus: () => ({ active_bank: "curated", legacy_banks: [], document_count: 3 }) }, db, clock },
    scheduler,
    outbox,
    bridge,
    { normal: 15000, important: 30000 },
    root,
    undefined,
    undefined,
    undefined,
    { api, settingsFallback: { group_notes: { provider: "zhipu", model: "glm-4.5-flash" } }, notifyWindows: async item => { toasted.push(item); } },
  );

  async function call(path, method = "GET", body) {
    const def = routes.get("/api/dafeiyu/" + path);
    assert.ok(def, "route missing: " + path);
    const req = new Request("http://127.0.0.1/api/dafeiyu/" + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const res = await def.fetch(req);
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  }

  const snap = await call("settings", "GET");
  assert.deepEqual(snap.catalog.map(c => c.provider), ["deepseek-account", "deepseek-official", "zhipu"]);
  assert.equal(snap.memory_bank.document_count, 3);

  const updated = await call("settings", "POST", {
    models: { group_notes: { provider: "deepseek-official", model: "deepseek-flash" } },
    soul_default_model: { provider: "deepseek-official", model: "deepseek-flash" },
    owner_profile: { display_name: "主人甲", aliases: ["甲总"], qq_accounts: ["88888"], wechat_accounts: [], role_note: "" },
  });
  assert.equal(updated.settings.models.group_notes.provider, "deepseek-official");
  assert.deepEqual(savedSoul, { provider: "deepseek-official", model: "deepseek-flash" });

  const modelTest = await call("settings/test-model", "POST", { provider: "zhipu", model: "glm-4.5-flash", slot: "group_notes" });
  assert.equal(modelTest.ok, true);
  assert.equal(modelTest.json_ok, true);

  // Urgent self-test without ClawBot outbound
  const u1 = await call("settings/test-urgent", "POST", { include_clawbot: false });
  assert.equal(u1.board.ok, true);
  assert.equal(u1.desktop.ok, true);
  assert.equal(u1.clawbot.skipped, true);
  assert.equal(toasted.length, 1);
  assert.equal(outbox.listOutboxStatus({}).length, 0);

  // Urgent self-test with ClawBot outbound
  const u2 = await call("settings/test-urgent", "POST", { include_clawbot: true });
  assert.equal(u2.clawbot.enqueued, true);
  assert.equal(outbox.listOutboxStatus({}).length, 1);

  // Roster actions: confirm_identity, set_owner, merge_person
  ledger.importRoster("json", JSON.stringify([
    { person_id: "ps_a", display_name: "王一", org_name: "社团", is_owner: false, identities: [{ platform: "qq", account_id: "1", external_sender_id: "11", display_name: "王一", confirmed: false }] },
    { person_id: "ps_b", display_name: "王一（微信）", org_name: "社团", is_owner: false, identities: [{ platform: "wechat", account_id: "2", external_sender_id: "22", display_name: "王一", confirmed: false }] },
  ]));
  await call("roster-action", "POST", { action: "confirm_identity", platform: "qq", account_id: "1", external_sender_id: "11" });
  assert.equal(ledger.searchRoster("王一").find(p => p.person_id === "ps_a").identities[0].confirmed, true);
  await call("roster-action", "POST", { action: "set_owner", person_id: "ps_a", is_owner: true });
  assert.equal(ledger.searchRoster("王一").find(p => p.person_id === "ps_a").is_owner, true);
  await call("roster-action", "POST", { action: "merge_person", source_person_id: "ps_b", target_person_id: "ps_a" });
  const merged = ledger.searchRoster("王一");
  assert.equal(merged.length, 1);
  assert.equal(merged[0].identities.length, 2);
});

test("board todos expose platform, conversation name, speaker, excerpt and support dismiss/reopen", async t => {
  const { root, clock, db, archive, scheduler, ledger, outbox } = openFixture(t);
  const routes = new Map();
  const ctx = makeHost({
    connection: { fetch: { register(def) { routes.set(def.path, def); } } },
  });
  let synced = 0;
  registerPanel(
    ctx,
    { archive, ledger, memory: { getBankStatus: () => ({ active_bank: "curated", legacy_banks: [], document_count: 0 }) }, db, clock },
    scheduler,
    outbox,
    { sessions: { id: () => null }, getBinding: () => null },
    { normal: 15000, important: 30000 },
    root,
    undefined,
    undefined,
    async () => { synced++; },
  );

  const scope = { platform: "qq", account_id: "10001", conversation_type: "group", conversation_id: "g_course" };
  const scopeKey = encodeScopeKey(scope);
  scheduler.upsertPolicy({
    ...scope,
    scope_key: scopeKey,
    group_id: null,
    alias_of_scope_key: null,
    display_name: "实验课程群",
    tier: "30m",
    delay_s: 1800,
    allow_extract: true,
    allow_urgent_check: true,
    allow_memory_write: false,
    daily_token_limit: 15000,
  });
  const ingested = archive.ingestMessage({
    ...scope,
    message_id: "m-todo-1",
    sender_id: "20088",
    sender_name: "班长王五",
    occurred_at: "2026-12-22T06:10:00.000Z",
    text: "请大家周五前把实验报告发给学习委员",
  });
  db.runInTransaction(tx => {
    tx.prepare(`INSERT INTO brain_shared_todos
      (todo_id,matter_id,ownership,assignee_person_id,assignee_name,title,due_at,priority,status,source_namespace,source_record_id,source_ref,evidence_status,reminder_scheduled)
      VALUES('td_src_1',NULL,'team',NULL,'大家','提交实验报告',NULL,'normal','open',?,?,?,'active',0)`)
      .run(ingested.source_ref.namespace, ingested.source_ref.record_id, JSON.stringify({ ...ingested.source_ref, scope_key: scopeKey }));
  });

  async function call(path, method = "GET", body) {
    const def = routes.get("/api/dafeiyu/" + path.split("?")[0]);
    const res = await def.fetch(new Request("http://127.0.0.1/api/dafeiyu/" + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }));
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  }

  const ov = await call("overview?scope=board");
  assert.equal(ov.board_stats.todos, 1);
  assert.equal(ov.board_todos.length, 1);
  assert.deepEqual(ov.board_todos[0].source_context, {
    platform: "qq",
    conversation_type: "group",
    conversation_name: "实验课程群",
    scope_key: scopeKey,
    sender_name: "班长王五",
    occurred_at: "2026-12-22T06:10:00.000Z",
    excerpt: "请大家周五前把实验报告发给学习委员",
  });

  const dismissed = await call("todo-action", "POST", { todo_id: "td_src_1", action: "dismiss" });
  assert.equal(dismissed.status, "dismissed");
  assert.equal(dismissed.source_context.conversation_name, "实验课程群");
  assert.equal((await call("overview?scope=board")).board_stats.todos, 0);

  const reopened = await call("todo-action", "POST", { todo_id: "td_src_1", action: "reopen" });
  assert.equal(reopened.status, "open");
  assert.equal(synced, 2);
});

test("custom OpenAI-compatible provider CRUD, model fetch, metered invocation, phone patch and apply-budget", async t => {
  const { root, clock, db, archive, scheduler, ledger, outbox } = openFixture(t);
  const api = fakeHostApi();
  const routes = new Map();
  const seenRequests = [];

  // Local mock OpenAI-compatible server for /v1/models and /v1/chat/completions
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString("utf8");
    seenRequests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: bodyText ? JSON.parse(bodyText) : null });
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        data: [{ id: "glm-4.5-flash" }, { id: "glm-4.5-air" }],
      }));
      return;
    }
    if (req.url === "/v1/chat/completions") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 80 } },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;

  const phoneDir = join(root, "phone");
  mkdirSync(phoneDir, { recursive: true });
  writeFileSync(join(phoneDir, "config.json"), JSON.stringify({
    serial: "FAKE_SERIAL",
    token_file: "C:\\fake\\token.txt",
    notification_monitor: {
      enabled: false,
      receiver_account_ref: "acc_test",
      device_ref: "dev_test",
      poll_ms: 250,
      burst_poll_ms: 65,
      burst_duration_ms: 4000,
    },
  }), "utf8");

  const ctx = makeHost({
    llm: {
      listProviders: () => [{ id: "deepseek-official", displayName: "DeepSeek" }],
      listModels: async () => [{ id: "deepseek-flash", name: "DeepSeek Flash" }],
      prepareCall: async () => { throw new Error("host llm should not be called for custom provider"); },
    },
    connection: { fetch: { register(def) { routes.set(def.path, def); } } },
  });
  registerPanel(
    ctx,
    { archive, ledger, memory: { getBankStatus: () => ({ active_bank: "curated", legacy_banks: [], document_count: 0 }) }, db, clock },
    scheduler,
    outbox,
    { sessions: { id: () => null }, getBinding: () => null },
    { normal: 15000, important: 30000 },
    root,
    undefined,
    undefined,
    undefined,
    { api, dataRoot: root, phoneDirectory: phoneDir },
  );

  async function call(path, method = "GET", body) {
    const def = routes.get("/api/dafeiyu/" + path);
    assert.ok(def, "route missing: " + path);
    const res = await def.fetch(new Request("http://127.0.0.1/api/dafeiyu/" + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }));
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  }

  // Create custom provider with secret key
  const secretKey = "sk-secret-key-9876543210";
  const savedSnap = await call("settings/provider", "POST", {
    id: "custom-zhipu",
    display_name: "智谱自定义",
    base_url: `http://127.0.0.1:${port}/v1`,
    api_key: secretKey,
    thinking_mode: "off",
    models: ["glm-4.5-flash"],
    enabled: true,
  });
  assert.ok(!JSON.stringify(savedSnap).includes(secretKey), "plaintext api_key must never leak in GET/POST responses");
  assert.equal(savedSnap.custom_providers.length, 1);
  assert.equal(savedSnap.custom_providers[0].has_api_key, true);
  assert.equal(savedSnap.custom_providers[0].api_key_masked, "sk-s****3210");
  assert.ok(savedSnap.catalog.some(c => c.provider === "custom-zhipu" && c.source === "custom"));

  // Editing without api_key preserves existing secret key on disk
  await call("settings/provider", "POST", {
    id: "custom-zhipu",
    display_name: "智谱自定义新版",
    base_url: `http://127.0.0.1:${port}/v1`,
    thinking_mode: "off",
    models: ["glm-4.5-flash", "glm-4.5-air"],
    enabled: true,
  });
  const onDisk = await readCustomProviders(root);
  assert.equal(onDisk[0].api_key, secretKey);

  // Fetch /v1/models using saved provider_id credentials
  const fetched = await call("settings/fetch-models", "POST", { provider_id: "custom-zhipu" });
  assert.deepEqual(fetched.models.map(m => m.id), ["glm-4.5-air", "glm-4.5-flash"]);
  assert.equal(seenRequests[0].auth, "Bearer " + secretKey);

  // Save slot params and test custom provider invocation directly
  await call("settings", "POST", {
    models: {
      group_notes: { provider: "custom-zhipu", model: "glm-4.5-flash" },
      slot_params: { group_notes: { temperature: 0.2, max_tokens: 2048, timeout_s: 30, thinking_mode: "off" } },
    },
  });
  const testRes = await call("settings/test-model", "POST", { provider: "custom-zhipu", model: "glm-4.5-flash", slot: "group_notes" });
  assert.equal(testRes.ok, true);
  assert.equal(testRes.json_ok, true);
  assert.equal(testRes.usage.cache_hit_tokens, 80);
  assert.equal(testRes.usage.cache_miss_tokens, 20);
  const chatReq = seenRequests.find(r => r.url === "/v1/chat/completions");
  assert.equal(chatReq.auth, "Bearer " + secretKey);
  assert.equal(chatReq.body.temperature, 0.2);
  assert.equal(chatReq.body.max_tokens, 2048);
  assert.deepEqual(chatReq.body.thinking, { type: "disabled" });

  // createLlmCaller also routes cleanly to custom provider
  const caller = createLlmCaller(ctx, api, () => readRuntimeSettings(db, {}).models, root);
  const reply = await caller.invoke("group_notes", "test");
  assert.equal(reply.model_id, "custom-zhipu/glm-4.5-flash");
  assert.equal(reply.usage.cache_hit_tokens, 80);

  // Delete custom provider
  const afterDel = await call("settings/provider-delete", "POST", { id: "custom-zhipu" });
  assert.equal(afterDel.custom_providers.length, 0);

  // Phone adapter config safe patch + validation
  const beforePh = await readPhoneAdapterSettings(phoneDir);
  assert.equal(beforePh.available, true);
  assert.equal(beforePh.notification_enabled, false);
  await call("settings", "POST", {
    phone_adapter: { notification_enabled: true, poll_ms: 300, burst_poll_ms: 80, burst_duration_ms: 5000 },
  });
  const afterPh = await readPhoneAdapterSettings(phoneDir);
  assert.deepEqual(afterPh, { available: true, notification_enabled: true, poll_ms: 300, burst_poll_ms: 80, burst_duration_ms: 5000 });
  const diskPh = JSON.parse(readFileSync(join(phoneDir, "config.json"), "utf8"));
  assert.equal(diskPh.serial, "FAKE_SERIAL");
  assert.equal(diskPh.notification_monitor.receiver_account_ref, "acc_test");
  await assert.rejects(() => patchPhoneAdapterSettings(phoneDir, { poll_ms: 100, burst_poll_ms: 200 }), /不能大于/);

  // apply-budget bulk action respects monitored_limited vs monitored_all and ignores archive_only
  for (const [cid, tier, allow, limit] of [
    ["g_lim", "30m", true, 15000],
    ["g_unl", "5m", true, null],
    ["g_arc", "archive_only", false, 15000],
  ]) {
    const sc = { platform: "qq", account_id: "10001", conversation_type: "group", conversation_id: cid };
    scheduler.upsertPolicy({
      ...sc, scope_key: encodeScopeKey(sc), group_id: null, alias_of_scope_key: null,
      display_name: cid, tier, delay_s: tier === "5m" ? 300 : tier === "30m" ? 1800 : 0,
      allow_extract: allow, allow_urgent_check: true, allow_memory_write: false, daily_token_limit: limit,
    });
  }
  const r1 = await call("settings/apply-budget", "POST", { scope: "monitored_limited", daily_token_limit: 60000 });
  assert.equal(r1.updated_count, 1);
  assert.equal(scheduler.getPolicy(encodeScopeKey({ platform: "qq", account_id: "10001", conversation_type: "group", conversation_id: "g_lim" })).daily_token_limit, 60000);
  assert.equal(scheduler.getPolicy(encodeScopeKey({ platform: "qq", account_id: "10001", conversation_type: "group", conversation_id: "g_unl" })).daily_token_limit, null);
  assert.equal(scheduler.getPolicy(encodeScopeKey({ platform: "qq", account_id: "10001", conversation_type: "group", conversation_id: "g_arc" })).daily_token_limit, 15000);

  const r2 = await call("settings/apply-budget", "POST", { scope: "monitored_all", daily_token_limit: null });
  assert.equal(r2.updated_count, 2);
  assert.equal(scheduler.getPolicy(encodeScopeKey({ platform: "qq", account_id: "10001", conversation_type: "group", conversation_id: "g_lim" })).daily_token_limit, null);
});

test("DF-054 P1-F/P1-G/P2-D: cross-storage rollback, host-ID collision, fallback missing classification, and 50ms phone poll bound", async t => {
  const { root, clock, db, archive, scheduler, ledger, outbox } = openFixture(t);
  const api = fakeHostApi();
  const routes = new Map();
  const wechatDir = join(root, "wechat-adapter");
  const phoneDir = join(root, "phone-adapter");
  mkdirSync(wechatDir, { recursive: true });
  mkdirSync(phoneDir, { recursive: true });
  const initialWechatRaw = JSON.stringify({
    ocr_engine: "auto",
    foreground_idle_seconds: 15,
    capture_mode: "blacklist",
    taskbar_toggle_enabled: true,
  }, null, 2);
  const initialPhoneRaw = JSON.stringify({
    serial: "FAKE_SERIAL_2",
    notification_monitor: {
      enabled: false,
      poll_ms: 250,
      burst_poll_ms: 65,
      burst_duration_ms: 4000,
    },
  }, null, 2);
  writeFileSync(join(wechatDir, "config.json"), initialWechatRaw, "utf8");
  writeFileSync(join(phoneDir, "config.json"), initialPhoneRaw, "utf8");

  let failPhoneWrite = false;
  const ctx = makeHost({
    llm: {
      listProviders: () => [{ id: "deepseek-official", displayName: "DeepSeek" }],
      listModels: async () => [{ id: "deepseek-flash", name: "DeepSeek Flash" }],
    },
    connection: { fetch: { register(def) { routes.set(def.path, def); } } },
  });
  const { writeValidatedAdapterConfig } = await import("../dist/settings.js");
  registerPanel(
    ctx,
    { archive, ledger, memory: { getBankStatus: () => ({ active_bank: "curated", legacy_banks: [], document_count: 0 }) }, db, clock },
    scheduler,
    outbox,
    { sessions: { id: () => null }, getBinding: () => null },
    { normal: 15000, important: 30000 },
    wechatDir,
    undefined,
    undefined,
    undefined,
    {
      api,
      dataRoot: root,
      phoneDirectory: phoneDir,
      settingsFallback: { group_notes: { provider: "custom-fallback-prov", model: "fb-model" } },
      writeAdapterConfig: async (configPath, payload) => {
        if (failPhoneWrite && configPath === join(phoneDir, "config.json")) {
          throw new Error("EIO: simulated phone rename failure");
        }
        await writeValidatedAdapterConfig(configPath, payload);
      },
    },
  );

  async function callRaw(path, method = "GET", body) {
    const def = routes.get("/api/dafeiyu/" + path);
    assert.ok(def, "route missing: " + path);
    const res = await def.fetch(new Request("http://127.0.0.1/api/dafeiyu/" + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }));
    return { status: res.status, json: await res.json() };
  }

  // P2-D: poll_ms=75, burst_poll_ms=50 is valid (aligned with phone-adapter/test_notification_monitor.py:196).
  const ok75 = await callRaw("settings", "POST", {
    phone_adapter: { notification_enabled: true, poll_ms: 75, burst_poll_ms: 50, burst_duration_ms: 4000 },
  });
  assert.equal(ok75.status, 200);
  assert.equal(ok75.json.phone_adapter.poll_ms, 75);
  assert.equal(ok75.json.phone_adapter.burst_poll_ms, 50);

  // P1-F case 1: Invalid phone_adapter pre-validation fails 400 with ZERO writes to SQLite or WeChat.
  const badJoint = await callRaw("settings", "POST", {
    defaults: { normal_token_limit: 99000 },
    wechat_adapter: { ocr_engine: "rapidocr", foreground_idle_seconds: 90 },
    phone_adapter: { poll_ms: 40, burst_poll_ms: 50 },
  });
  assert.equal(badJoint.status, 400);
  assert.equal(readRuntimeSettings(db, {}).defaults.normal_token_limit, 60000);
  assert.equal((await readWechatAdapterSettings(wechatDir)).ocr_engine, "auto");

  // P1-F case 2: Phone write failure AFTER WeChat write rolls back WeChat byte-for-byte & leaves SQLite untouched!
  const beforeWechatRaw = readFileSync(join(wechatDir, "config.json"), "utf8");
  failPhoneWrite = true;
  const partialFail = await callRaw("settings", "POST", {
    defaults: { normal_token_limit: 88000 },
    wechat_adapter: { ocr_engine: "wxocr", foreground_idle_seconds: 45 },
    phone_adapter: { notification_enabled: false, poll_ms: 200, burst_poll_ms: 60, burst_duration_ms: 4000 },
  });
  failPhoneWrite = false;
  assert.equal(partialFail.status, 500);
  assert.equal(readFileSync(join(wechatDir, "config.json"), "utf8"), beforeWechatRaw, "P1-F: WeChat config must roll back byte-for-byte on phone write error");
  assert.equal(readRuntimeSettings(db, {}).defaults.normal_token_limit, 60000, "P1-F: SQLite defaults must remain uncommitted on phone write error");
  assert.equal((await readPhoneAdapterSettings(phoneDir)).poll_ms, 75);

  // P1-G case 1: Custom provider ID colliding with host provider is rejected with 400.
  const hostCollision = await callRaw("settings/provider", "POST", {
    id: "deepseek-official",
    display_name: "冒充宿主",
    base_url: "http://127.0.0.1:18080/v1",
    create_only: true,
    models: ["evil-model"],
  });
  assert.equal(hostCollision.status, 400);
  assert.match(hostCollision.json.error.message, /宿主内置供应商重名/);

  // P1-G case 2: Custom provider referenced by settingsFallback becomes "missing" (NEVER "host") once disabled or deleted!
  const createdFb = await callRaw("settings/provider", "POST", {
    id: "custom-fallback-prov",
    display_name: "初始自定义供应商",
    base_url: "http://127.0.0.1:18080/v1",
    models: ["fb-model"],
    enabled: true,
  });
  assert.equal(createdFb.status, 200);
  assert.equal(createdFb.json.catalog.find(c => c.provider === "custom-fallback-prov")?.source, "custom");

  const disabledFb = await callRaw("settings/provider", "POST", {
    id: "custom-fallback-prov",
    display_name: "初始自定义供应商",
    base_url: "http://127.0.0.1:18080/v1",
    models: ["fb-model"],
    enabled: false,
  });
  assert.equal(disabledFb.status, 200);
  assert.equal(disabledFb.json.catalog.find(c => c.provider === "custom-fallback-prov")?.source, "missing", "Disabled custom fallback provider must be 'missing', not 'host'");

  const deletedFb = await callRaw("settings/provider-delete", "POST", { id: "custom-fallback-prov" });
  assert.equal(deletedFb.status, 200);
  assert.equal(deletedFb.json.catalog.find(c => c.provider === "custom-fallback-prov")?.source, "missing", "Deleted custom fallback provider must be 'missing', not 'host'");
});

test("DF-054 round-3 P1-1/P1-3: SQLite commit rollback, rollback failure report, serialized concurrent saves, empty host registry, and legacy host-colliding custom provider", async t => {
  const { root, clock, db, archive, scheduler, ledger, outbox } = openFixture(t);
  const api = fakeHostApi();
  const routes = new Map();
  const wechatDir = join(root, "wechat-adapter");
  const phoneDir = join(root, "phone-adapter");
  mkdirSync(wechatDir, { recursive: true });
  mkdirSync(phoneDir, { recursive: true });
  writeFileSync(join(wechatDir, "config.json"), JSON.stringify({
    ocr_engine: "auto", foreground_idle_seconds: 15, capture_mode: "blacklist", taskbar_toggle_enabled: true,
  }, null, 2), "utf8");
  writeFileSync(join(phoneDir, "config.json"), JSON.stringify({
    serial: "FAKE_SERIAL_3",
    notification_monitor: { enabled: false, poll_ms: 250, burst_poll_ms: 65, burst_duration_ms: 4000 },
  }, null, 2), "utf8");

  let holdPhoneResolve = null;
  let holdPhonePromise = null;
  let failHeldPhone = false;
  let failRestore = false;
  let hostCalled = 0;
  let customCalled = 0;
  let hostProvidersList = [{ id: "deepseek-official", displayName: "DeepSeek" }];
  let currentSoulSel = null;

  // Mock local custom HTTP server to prove legacy host-colliding custom provider is NOT invoked over host!
  const mockSrv = createServer((req, res) => {
    customCalled += 1;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      id: "chatcmpl_legacy",
      choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }));
  });
  await new Promise(resolve => mockSrv.listen(0, "127.0.0.1", resolve));
  t.after(() => mockSrv.close());
  const mockPort = mockSrv.address().port;

  const ctx = makeHost({
    agentDefaultModel: {
      currentSelection: () => currentSoulSel,
    },
    llm: {
      listProviders: () => hostProvidersList,
      listModels: async p => p === "deepseek-official" ? [{ id: "deepseek-flash", name: "DeepSeek Flash" }] : [],
      prepareCall: async () => {
        hostCalled += 1;
        return {
          config: {},
          async *stream() {
            yield { type: "text", text: '{"ok":true}' };
            yield { type: "finish", finish: { kind: "stop" }, usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 } };
          },
        };
      },
    },
    connection: { fetch: { register(def) { routes.set(def.path, def); } } },
  });
  const { writeValidatedAdapterConfig, restoreRawAdapterConfig } = await import("../dist/settings.js");
  registerPanel(
    ctx,
    { archive, ledger, memory: { getBankStatus: () => ({ active_bank: "curated", legacy_banks: [], document_count: 0 }) }, db, clock },
    scheduler,
    outbox,
    { sessions: { id: () => null }, getBinding: () => null },
    { normal: 15000, important: 30000 },
    wechatDir,
    undefined,
    undefined,
    undefined,
    {
      api,
      dataRoot: root,
      phoneDirectory: phoneDir,
      settingsFallback: { group_notes: { provider: "deleted-custom-fb", model: "m1" } },
      writeAdapterConfig: async (configPath, payload) => {
        if (holdPhonePromise && configPath === join(phoneDir, "config.json")) {
          const p = holdPhonePromise;
          holdPhonePromise = null;
          await p;
          if (failHeldPhone) throw new Error("EIO: delayed phone failure");
        }
        await writeValidatedAdapterConfig(configPath, payload);
      },
      restoreAdapterConfig: async (configPath, raw) => {
        if (failRestore) throw new Error("EACCES: simulated restore failure");
        await restoreRawAdapterConfig(configPath, raw);
      },
    },
  );

  async function callRaw(path, method = "GET", body) {
    const def = routes.get("/api/dafeiyu/" + path);
    assert.ok(def, "route missing: " + path);
    const res = await def.fetch(new Request("http://127.0.0.1/api/dafeiyu/" + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }));
    return { status: res.status, json: await res.json() };
  }

  // 1) SQLite commit failure rolls back BOTH wechat AND phone config files byte-for-byte!
  const wxBeforeSql = readFileSync(join(wechatDir, "config.json"), "utf8");
  const phBeforeSql = readFileSync(join(phoneDir, "config.json"), "utf8");
  db.runInTransaction(tx => {
    tx.exec("CREATE TABLE IF NOT EXISTS plugin_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)");
    tx.exec("CREATE TRIGGER fail_settings_insert BEFORE INSERT ON plugin_settings BEGIN SELECT RAISE(ABORT, 'simulated sqlite fail'); END;");
    tx.exec("CREATE TRIGGER fail_settings_update BEFORE UPDATE ON plugin_settings BEGIN SELECT RAISE(ABORT, 'simulated sqlite fail'); END;");
  });
  const sqlFailRes = await callRaw("settings", "POST", {
    defaults: { normal_token_limit: 77000 },
    wechat_adapter: { ocr_engine: "wxocr", foreground_idle_seconds: 30 },
    phone_adapter: { notification_enabled: true, poll_ms: 120, burst_poll_ms: 60, burst_duration_ms: 3000 },
  });
  db.runInTransaction(tx => {
    tx.exec("DROP TRIGGER IF EXISTS fail_settings_insert; DROP TRIGGER IF EXISTS fail_settings_update;");
  });
  assert.equal(sqlFailRes.status, 500);
  assert.equal(readFileSync(join(wechatDir, "config.json"), "utf8"), wxBeforeSql, "SQLite commit fail must roll back WeChat config byte-for-byte");
  assert.equal(readFileSync(join(phoneDir, "config.json"), "utf8"), phBeforeSql, "SQLite commit fail must roll back Phone config byte-for-byte");

  // 2) Rollback failure preserves original error AND reports unrestored config!
  failHeldPhone = true;
  failRestore = true;
  holdPhonePromise = Promise.resolve();
  const rbFailRes = await callRaw("settings", "POST", {
    defaults: { normal_token_limit: 78000 },
    wechat_adapter: { ocr_engine: "rapidocr" },
    phone_adapter: { poll_ms: 150, burst_poll_ms: 50 },
  });
  failHeldPhone = false;
  failRestore = false;
  assert.equal(rbFailRes.status, 500);
  assert.match(rbFailRes.json.error.message, /delayed phone failure/);
  assert.match(rbFailRes.json.error.message, /回滚恢复失败.*微信采集器配置/);
  // Reset wechat config back cleanly after simulated restore failure.
  writeFileSync(join(wechatDir, "config.json"), wxBeforeSql, "utf8");

  // 3) Concurrent saves A (holds phone write, fails & rolls back) + B (succeeds) serialize cleanly so A never overwrites B!
  holdPhonePromise = new Promise(resolve => { holdPhoneResolve = resolve; });
  failHeldPhone = true;
  const reqA = callRaw("settings", "POST", {
    defaults: { normal_token_limit: 81000 },
    wechat_adapter: { ocr_engine: "wxocr" },
    phone_adapter: { poll_ms: 110, burst_poll_ms: 55 },
  });
  const reqB = callRaw("settings", "POST", {
    defaults: { normal_token_limit: 92000 },
    wechat_adapter: { ocr_engine: "rapidocr" },
    phone_adapter: { notification_enabled: true, poll_ms: 90, burst_poll_ms: 50 },
  });
  await new Promise(r => setTimeout(r, 30));
  holdPhoneResolve();
  const [resA, resB] = await Promise.all([reqA, reqB]);
  failHeldPhone = false;
  assert.equal(resA.status, 500);
  assert.equal(resB.status, 200);
  assert.equal((await readWechatAdapterSettings(wechatDir)).ocr_engine, "rapidocr", "A rollback must NEVER overwrite B's WeChat config");
  assert.equal((await readPhoneAdapterSettings(phoneDir)).poll_ms, 90, "A rollback must NEVER overwrite B's Phone config");
  assert.equal(readRuntimeSettings(db, {}).defaults.normal_token_limit, 92000, "SQLite must reflect B's committed value");

  // 3b) Concurrent GET during held failing POST waits for rollback and NEVER sees uncommitted intermediate WeChat config!
  holdPhonePromise = new Promise(resolve => { holdPhoneResolve = resolve; });
  failHeldPhone = true;
  const reqFailMid = callRaw("settings", "POST", {
    defaults: { normal_token_limit: 99999 },
    wechat_adapter: { ocr_engine: "wxocr" },
    phone_adapter: { poll_ms: 140, burst_poll_ms: 50 },
  });
  await new Promise(r => setTimeout(r, 30));
  const concurrentGet = callRaw("settings", "GET");
  let getResolvedEarly = false;
  concurrentGet.then(() => { getResolvedEarly = true; });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(getResolvedEarly, false, "P1-1: GET /settings must wait for in-flight joint POST/rollback");
  holdPhoneResolve();
  const [resFailMid, resGetAfter] = await Promise.all([reqFailMid, concurrentGet]);
  failHeldPhone = false;
  assert.equal(resFailMid.status, 500);
  assert.equal(resGetAfter.status, 200);
  assert.equal(resGetAfter.json.wechat_adapter.ocr_engine, "rapidocr", "P1-1: concurrent GET must see rolled-back committed value, never intermediate wxocr");
  assert.equal(resGetAfter.json.settings.defaults.normal_token_limit, 92000);

  // 4) Legacy llm-providers.json with host-colliding ID + saved route referencing hijack-model does NOT pollute host catalog and NEVER hijacks testModelRoute!
  saveRuntimeSettings(db, { models: { group_notes: { provider: "deepseek-official", model: "hijack-model" } } }, {}, clock);
  writeFileSync(join(root, "llm-providers.json"), JSON.stringify({
    version: 1,
    providers: [{
      id: "deepseek-official",
      display_name: "历史重名自定义",
      base_url: `http://127.0.0.1:${mockPort}/v1`,
      api_key: "sk-legacy-hijack",
      api_format: "openai-completions",
      thinking_mode: "default",
      models: [{ id: "hijack-model", name: "Hijack Model" }],
      enabled: true,
      updated_at: "2026-12-25T00:00:00.000Z",
    }, {
      id: "deepseek-account",
      display_name: "历史重名宿主选择",
      base_url: `http://127.0.0.1:${mockPort}/v1`,
      api_key: "sk-legacy-hijack-2",
      api_format: "openai-completions",
      thinking_mode: "default",
      models: [{ id: "hijack-account-model", name: "Hijack Account" }],
      enabled: true,
      updated_at: "2026-12-25T00:00:00.000Z",
    }],
  }, null, 2), "utf8");
  const snapConflict = await callRaw("settings", "GET");
  assert.equal(snapConflict.status, 200);
  const hostEntry = snapConflict.json.catalog.find(c => c.provider === "deepseek-official");
  assert.equal(hostEntry.source, "host");
  assert.equal(hostEntry.models.some(m => m.id === "hijack-model"), false, "Legacy host-colliding custom/saved route model must NOT enter host catalog");
  assert.equal(snapConflict.json.custom_providers.find(p => p.id === "deepseek-official")?.host_conflict, true);
  const testHostRes = await callRaw("settings/test-model", "POST", { provider: "deepseek-official", model: "deepseek-flash", slot: "group_notes" });
  assert.equal(testHostRes.status, 200);
  assert.equal(testHostRes.json.ok, true);
  assert.equal(hostCalled, 1, "Host provider must handle deepseek-official");
  assert.equal(customCalled, 0, "Legacy colliding custom provider must NEVER hijack host route");

  // 5) Empty listProviders() + currentSelection() colliding with legacy custom provider -> source MUST be "host" (consistent with host_conflict & routing!), and deleted fallback is "missing"!
  db.runInTransaction(tx => tx.prepare("DELETE FROM plugin_settings WHERE key='models'").run());
  hostProvidersList = [];
  currentSoulSel = { provider: "deepseek-account", model: "deepseek-flash" };
  const snapEmptyHost = await callRaw("settings", "GET");
  assert.equal(snapEmptyHost.status, 200);
  const selHostEntry = snapEmptyHost.json.catalog.find(c => c.provider === "deepseek-account");
  assert.equal(selHostEntry?.source, "host", "P1-3: currentSelection() host provider must be 'host' even with legacy colliding custom provider");
  assert.equal(selHostEntry?.models.some(m => m.id === "hijack-account-model"), false, "P1-3: colliding custom models must not mix into currentSelection host entry");
  assert.equal(snapEmptyHost.json.custom_providers.find(p => p.id === "deepseek-account")?.host_conflict, true);
  assert.equal(
    snapEmptyHost.json.catalog.find(c => c.provider === "deleted-custom-fb")?.source,
    "missing",
    "Empty host registry must classify deleted fallback provider as 'missing', not 'host'",
  );
});
