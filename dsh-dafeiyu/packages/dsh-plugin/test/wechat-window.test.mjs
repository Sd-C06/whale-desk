import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { registerPanel } from "../dist/panel-api.js";
import { wechatWindowControl } from "../dist/wechat-window.js";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "dafeiyu-window-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let route;
  const fetch = { register(r) { if (r.path === "/api/dafeiyu/wechat-window") route = r; } };
  registerPanel({ connection: { fetch } }, {}, {}, {}, {}, undefined, dir);
  const request = (body) => route.fetch(new Request("http://localhost" + route.path, body === undefined ? {} :
    { method: "POST", body: JSON.stringify(body) }));
  const status = async (fields = {}) => writeFile(join(dir, "config.status.json"), JSON.stringify({
    title: "private", pending_count: 3, pending_unverified_count: 2, sessions: ["private"], status: "receiver_not_found", window_control: {
      mode: "primary", last_result: null, last_command_id: null, taskbar_toggle_enabled: true,
      updated_at: new Date().toISOString(), extra: "private", ...fields } }));
  return { dir, request, status };
}

test("window API reports unavailable, malformed and stale collector states", async t => {
  const { dir, request, status } = await fixture(t);
  assert.equal((await (await request()).json()).available, false);
  await writeFile(join(dir, "config.status.json"), "{");
  assert.equal((await (await request()).json()).mode, "unknown");
  await status({ updated_at: "2000-01-01T00:00:00Z" });
  assert.equal((await (await request()).json()).pending_count, null);
  assert.equal((await (await request()).json()).mode, "unknown");
  assert.equal((await request({ action: "toggle" })).status, 503);
  await rm(dir, { recursive: true });
  assert.equal((await request({ action: "to_primary" })).status, 503);
});

test("window routes validate actions, publish atomically and return the matching acknowledgement", async t => {
  const { dir, request, status } = await fixture(t);
  await status();
  for (const input of [{action:"execute"}, {action:"set_taskbar_toggle",enabled:1}, {action:"toggle",enabled:false}])
    assert.equal((await request(input)).status, 400);
  const state = await (await request()).json();
  assert.deepEqual(Object.keys(state).sort(), ["available","collector_status","last_command_id","last_result",
    "mode","pending_count","pending_unverified_count","taskbar_toggle_enabled","updated_at"].sort());
  assert.equal(state.pending_count, 3);
  assert.equal(state.pending_unverified_count, 2);
  assert.equal(state.collector_status, "receiver_not_found");
  const response = request({ action: "to_offscreen" });
  let command;
  for (let i = 0; i < 50 && !command; i++) {
    await delay(10);
    try { command = JSON.parse(await readFile(join(dir, "window-control.json"), "utf8")); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  assert.equal(command.action, "to_offscreen");
  assert.equal((await request({action:"toggle"})).status, 503);
  await status({last_command_id: command.id, mode: "offscreen", last_result: "ok"});
  const ack = await response;
  assert.equal(ack.status, 200);
  assert.equal((await ack.json()).last_command_id, command.id);
  assert.equal((await request({action:"toggle"})).status, 503);
});

test("diagnostics follow scan freshness independently of the window loop", async t => {
  const { dir, request } = await fixture(t);
  const now = new Date().toISOString();
  const publish = async changes => {
    await writeFile(join(dir, "config.status.json"), JSON.stringify({
      at: now, account_id: "private", title: "private", status: "user_control",
      window_control: { mode: "offscreen", updated_at: now },
      ocr_engine: { active: "wxocr", fallback_count: 2 }, pinned_checked_at: now, pinned_state: "expanded",
      scan_metrics: { scans: 12, skipped: 8 }, scroll_pending: true,
      recovery: { attempts: 4, successes: 3, last_pages: 5, last_elapsed_ms: 5860,
        last_reason: "user_takeover", aborts: { user_takeover: 1 } }, ...changes,
    }));
    return (await request()).json();
  };
  const live = await publish({});
  assert.equal(live.collector_status, "user_control");
  assert.doesNotMatch(JSON.stringify(live), /private/);
  assert.deepEqual(live.diagnostics, { scan_at: now, engine: "wxocr", fallbacks: 2, pinned_checked_at: now,
    pinned_state: "expanded", scans: 12, skipped: 8, scroll_pending: true, attempts: 4, successes: 3,
    last_reason: "user_takeover", last_pages: 5, last_elapsed_ms: 5860, last_started_at: null, takeovers: 1 });
  const old = await publish({ ocr_engine: undefined, scan_metrics: undefined, recovery: undefined });
  assert.equal(old.diagnostics.engine, null);
  assert.equal(old.diagnostics.skipped, null);
  assert.equal(old.diagnostics.attempts, null);
  const stale = await publish({ at: "2000-01-01T00:00:00Z", status: "window_unavailable" });
  assert.equal(stale.available, true);
  assert.equal(stale.diagnostics, undefined);
});

test("wechat trash blacklist sync resolves session titles, isolates accounts and handles missing config", async t => {
  const dir = await mkdtemp(join(tmpdir(), "dafeiyu-blacklist-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ctrl = wechatWindowControl(dir);
  assert.deepEqual(await ctrl.syncBlacklist([]), { synced: false, count: 0, account_id: null });

  await writeFile(join(dir, "config.json"), "\uFEFF" + JSON.stringify({
    account_id: "wx_main", conversation_id: "wechat-main-chat", title: "主校准私聊", blacklist: ["手动项"],
  }), "utf8");
  await mkdir(join(dir, "sessions", "wechat-group-abc"), { recursive: true });
  await writeFile(join(dir, "sessions", "wechat-group-abc", "config.json"), JSON.stringify({
    account_id: "wx_main", conversation_id: "wechat-group-abc", title: "微信原始群名",
  }), "utf8");

  const policies = [
    { platform: "wechat", account_id: "wx_main", conversation_id: "wechat-group-abc", display_name: "工作台自定义备注", trashed: true },
    { platform: "wechat", account_id: "wx_main", conversation_id: "wechat-main-chat", display_name: "wechat-main-chat", trashed: true },
    { platform: "wechat", account_id: "wx_main", conversation_id: "wechat-fallback", display_name: "无档案群名", trashed: true },
    { platform: "wechat", account_id: "wx_main", conversation_id: "wechat-active", display_name: "仍在正常列表", trashed: false },
    { platform: "wechat", account_id: "wx_other", conversation_id: "wechat-other", display_name: "别的微信账号群", trashed: true },
    { platform: "qq", account_id: "wx_main", conversation_id: "12345", display_name: "QQ群不写入", trashed: true },
  ];
  const first = await ctrl.syncBlacklist(policies);
  assert.deepEqual(first, { synced: true, count: 3, account_id: "wx_main" });
  const saved = JSON.parse(await readFile(join(dir, "panel-blacklist.json"), "utf8"));
  assert.equal(saved.account_id, "wx_main");
  assert.deepEqual(saved.titles, ["主校准私聊", "微信原始群名", "无档案群名"].sort((a, b) => a.localeCompare(b)));
  assert.deepEqual(JSON.parse((await readFile(join(dir, "config.json"), "utf8")).replace(/^\uFEFF/, "")).blacklist, ["手动项"]);

  const restored = await ctrl.syncBlacklist(policies.map(p =>
    p.conversation_id === "wechat-group-abc" ? { ...p, trashed: false } : p));
  assert.deepEqual(restored, { synced: true, count: 2, account_id: "wx_main" });
  const after = JSON.parse(await readFile(join(dir, "panel-blacklist.json"), "utf8"));
  assert.deepEqual(after.titles, ["主校准私聊", "无档案群名"].sort((a, b) => a.localeCompare(b)));
});
