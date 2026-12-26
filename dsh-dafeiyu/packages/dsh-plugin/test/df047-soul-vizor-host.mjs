import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { mountDesktopServices, exchangeAuthCookie } from "../../../tests/support/native-services.mjs";
import { mockProvider, close } from "../../../tests/support/mock-provider.mjs";
import { encodeScopeKey, toBeijingDate } from "@dafeiyu/contracts";
import { createSchedulerService } from "@dafeiyu/scheduler";
import { withEdge } from "./native-room.mjs";
import { createBrainService } from "@dafeiyu/brain";
import { factories, matter, ref, todo, until } from "./support.mjs";

const home = process.env.DSH_HOME;
assert.match(home, /[\\/]dafeiyu-df047-[^\\/]+[\\/]dsh-home$/);
const runtime = join(dirname(process.execPath), "resources", "app.asar", "dsh");
const installed = createRequire(join(runtime, "package.json"));
const pkg = name => import(pathToFileURL(installed.resolve("@deepseek-ai/" + name)));
const local = createRequire(join(process.cwd(), "profile.cjs"));
const plugin = await import(pathToFileURL(local.resolve("@dafeiyu/dsh-plugin")));
const root = new (await pkg("cordis")).Context();

let blockReply;
const mock = await mockProvider(async () => {
  if (blockReply) await blockReply.promise;
  return "vizor-probe-reply";
}, () => ({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }));
const coordination = { provider: "probe-soul", model: "soul" };
const group_notes = { provider: "probe-processor", model: "processor" };

try {
  const verified = { header_widths_verified: [], narrow_heights_verified: [], nested_sessions_verified: 0 };
  function verify(name, condition) {
    assert.ok(condition, name);
    verified[name] = Boolean(condition);
  }
  await mountDesktopServices(root, pkg, home, mock, coordination);
  const state = { ticks: 0, windows: [], phoneOnline: false, phoneWakes: 0, previewCalls: 0, freshPreviewCalls: 0 };
  const TINY_JPEG = Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
    "base64",
  );
  const baseFactories = factories(state);
  const syntheticNotifs = (() => {
    const baseMs = Date.now() - 60000;
    const rows = [];
    for (let i = 0; i < 12; i++) {
      const isMain = i < 7;
      const acct = isMain ? "acc_pc_main_raw_001" : "acc_sub_indep_raw_002";
      const status = i === 0 ? "linked" : i % 3 === 1 ? "truncated_pending" : "unmatched";
      rows.push({
        observation_id: "obs_df055_" + String(i + 1).padStart(2, "0"),
        receiver_account_ref: acct,
        observed_at: new Date(baseMs - i * 10000).toISOString(),
        archived_at: new Date(baseMs - i * 10000 + 500).toISOString(),
        source: "webhook-notification",
        characters: i === 0 ? 153 : 24 + i,
        has_sender: i % 2 === 0,
        unread_count: i === 0 ? 3 : null,
        truncated: i === 0 || status === "truncated_pending",
        status,
        ...(i === 0 ? { pc: { namespace: "wechat:pc", record_id: "rec_pc_secret_99887766", revision: 2 } } : {}),
      });
    }
    return rows;
  })();
  const implementation = plugin.createDafeiyuPlugin(() => ({
    ...baseFactories, busyMs: 300,
    createArchiveService() {
      const archive = baseFactories.createArchiveService();
      archive.phoneNotificationAccounts = () => {
        const byAcct = new Map();
        for (const r of syntheticNotifs) {
          const cur = byAcct.get(r.receiver_account_ref) ?? {
            receiver_account_ref: r.receiver_account_ref, total: 0, linked: 0, truncated_pending: 0, unmatched: 0, last_archived_at: null,
          };
          cur.total += 1;
          if (r.status === "linked") cur.linked += 1;
          else if (r.status === "truncated_pending") cur.truncated_pending += 1;
          else cur.unmatched += 1;
          if (!cur.last_archived_at || r.archived_at > cur.last_archived_at) cur.last_archived_at = r.archived_at;
          byAcct.set(r.receiver_account_ref, cur);
        }
        return [...byAcct.values()];
      };
      archive.pagePhoneNotifications = ({ receiver_account_ref, status, limit = 10, offset = 0 } = {}) => {
        const filtered = syntheticNotifs.filter(r =>
          (!receiver_account_ref || r.receiver_account_ref === receiver_account_ref) &&
          (!status || r.status === status));
        return { total: filtered.length, items: filtered.slice(offset, offset + limit) };
      };
      return archive;
    },
    phoneClient: {
      baseUrl: "http://127.0.0.1:47325",
      health: async () => state.phoneOnline
        ? { ok: true, online: true, service: "isolated-test", serial: "HW-SYNTH-SERIAL-99", screen_size: [1080, 2400] }
        : { ok: false, online: false, service: "isolated-test", error: "手机控制服务未启动或无法连接 (http://127.0.0.1:47325)：ECONNREFUSED" },
      notificationStatus: async () => ({
        enabled: true, running: true, persistent_shell: true, configuration_error: false,
        last_success_at: new Date().toISOString(), last_delivery_at: new Date().toISOString(),
        poll_mode: "idle", shell_starts: 1, consecutive_adb_errors: 0, adb_errors: 1,
        delivery_errors: 0, dropped: 0, possible_overwrites: 2, unparsed_active: 1,
        pending: 0, last_period_ms: 248, next_interval_ms: 250,
      }),
      wake: async () => {
        state.phoneWakes += 1;
        return { was_on: false, screen_on: true, stay_on_usb: true };
      },
      previewJpeg: async (fresh = false) => {
        state.previewCalls += 1;
        if (fresh) state.freshPreviewCalls += 1;
        return { jpg: TINY_JPEG, captured_at: new Date().toISOString() };
      },
      device: async () => ({
        serial: "HW-SYNTH-SERIAL-99", online: state.phoneOnline, model: "Synthetic", android_version: "14",
        harmony_version: null, screen_size: [1080, 2400], density: 480, screen_on: true,
        battery_level: 88, battery_temp_c: 31, foreground_package: "com.test.launcher",
        foreground_activity: ".Home", last_action_at: new Date().toISOString(), has_adb_keyboard: true,
      }),
      observe: async () => ({
        observation_id: "obs-1", captured_at: new Date().toISOString(), elapsed_ms: 10,
        foreground_package: "com.test.launcher", foreground_activity: ".Home",
        screen_size: [1080, 2400], image_size: [1, 1], ui_tree_ok: true, element_count: 0, elements: [],
        image_media_type: "image/jpeg", image_bytes: TINY_JPEG.length, image_base64: TINY_JPEG.toString("base64"),
      }),
      act: async () => ({
        ok: true, at: new Date().toISOString(), action: "home", resolved: {},
        foreground_package: "com.test.launcher", foreground_activity: ".Home", elapsed_ms: 5,
      }),
      apps: async () => ({ apps: [] }),
      audit: async () => ({ entries: [] }),
    },
    serviceSupervisor: (() => {
      let wechatRunning = false;
      const snap = (results) => ({
        checked_at: new Date().toISOString(),
        autostart_enabled: false,
        autostart_task: "DafeiyuAutostart",
        services: [
          {
            id: "gateway",
            name: "DSH 兼容网关",
            running: true,
            controllable: false,
            pid: 43210,
            status: "running",
            detail: "监听 http://127.0.0.1:47321 健康在线",
            endpoint: "http://127.0.0.1:47321",
          },
          {
            id: "wechat",
            name: "微信采集器",
            running: wechatRunning,
            controllable: true,
            pid: wechatRunning ? 43211 : null,
            status: wechatRunning ? "running" : "stopped",
            detail: wechatRunning ? "WinSta0\\Default 运行中，已监听 6200 端口 (http://127.0.0.1:47321/wechat)" : "未运行，端口 6200 空闲 (http://127.0.0.1:47321/wechat)",
            endpoint: "http://127.0.0.1:47321/wechat",
          },
        ],
        ...(results ? { results } : {}),
      });
      return {
        inspect: async () => snap(),
        ensure: async (id) => {
          wechatRunning = true;
          return snap([{ id: id || "wechat", status: "started", detail: "ok" }]);
        },
        stop: async (id) => {
          wechatRunning = false;
          return snap([{ id: id || "wechat", status: "stopped", detail: "ok" }]);
        },
      };
    })(),
    createBrainService(opts) {
      const brain = createBrainService(opts);
      state.ledger = brain.ledger;
      const meeting = { ...matter("mt_today", "gp_tea"), title: "茶会筹备", fields: [
        { field_name: "start_time", value: "15:00", confidence_level: "group_confirmed", source_ref: ref, evidence_status: "active" },
        { field_name: "location", value: "第一会议室", confidence_level: "group_confirmed", source_ref: ref, evidence_status: "active" },
      ] };
      const yesterday = new Date(Date.now() - 86400000).toISOString();
      const older = { ...matter("mt_older", "gp_tea"), title: "昨日登记的今日例会", updated_at: yesterday, fields: [
        { ...meeting.fields[0], field_name: "date", value: toBeijingDate(new Date().toISOString()) },
        { ...meeting.fields[0], field_name: "time", value: "09:30" },
      ] };
      opts.state_db.runInTransaction(tx => brain.processor.commitChangesInTx(tx, {
        matters: [meeting, older,
          { ...older, matter_id: "mt_cancelled_today", title: "今日已取消会议", status: "cancelled" },
          { ...older, matter_id: "mt_past", title: "昨日例会", fields: [
          { ...older.fields[0], value: toBeijingDate(yesterday) },
        ] }], pending_memories: [], notifications: [], local_views: [],
        todos: [todo("td_mine", new Date(Date.now() - 60000).toISOString()),
          todo("td_team", null, { title: "准备茶具", ownership: "organization" }),
          todo("td_timeout", null, { title: "核对超时锁", ownership: "mine" })],
        conflicts: [{ conflict_id: "cf_time", matter_id: meeting.matter_id, field_name: "start_time",
          status: "open", description: "群内通知的开始时间不一致", source_refs: [ref] }],
      }));
      return brain;
    },
    createSchedulerService: opts => state.scheduler = createSchedulerService(opts),
    createGatewayServer(opts) {
      state.bridge = opts.owner_chat_bridge;
      return {
        address: () => ({ port: 0 }),
        async start() {},
        async close() {},
      };
    },
  }));

  const fiber = root.plugin(implementation, {
    data_root: process.cwd(),
    owner_bearer_token: "synthetic-owner",
    clawbot_bearer_token: "synthetic-channel",
    gateway_port: 0,
    runner_interval_ms: 60000,
    group_notes,
    coordination,
  });
  await fiber.await();

  // Synthetic activity with no real phone, model, or session. Cancellation uses the real manager and database.
  state.db.runInTransaction(tx => {
    const at = new Date().toISOString();
    tx.prepare(`INSERT INTO plugin_activity_tasks
      (task_id, activity_type, goal, status, max_steps, steps_used, created_at, started_at)
      VALUES('activity-probe','phone','打开项目统筹表查日程','running',10,1,?,?)`).run(at, at);
  });
  const reopen = (id, field = "start_time", refs = [ref]) => state.db.runInTransaction(tx =>
    tx.prepare("INSERT OR REPLACE INTO brain_matter_conflicts(conflict_id,matter_id,field_name,description,source_refs_json,status) VALUES(?, 'mt_today', ?, '需要核对', ?, 'open')")
      .run(id, field, JSON.stringify(refs)));
  const base = "http://127.0.0.1:" + root.webServer.port;
  const { cookie } = await exchangeAuthCookie(root, base);

  // Create Soul main session
  const mainRes = await fetch(base + "/api/dafeiyu/main-session", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ renew: false }),
  });
  assert.equal(mainRes.status, 200);
  const { session_id: soulSessionId } = await mainRes.json();
  assert.ok(soulSessionId);

  const trigTimes = {
    human: "2026-12-25T06:20:00.123Z",
    tricky: "2026-12-25T06:20:30.456Z",
    sys: "2026-12-25T06:21:00.789Z",
    unknown: "2026-12-25T06:21:30.000Z",
    ambig: "2026-12-25T06:21:45.000Z",
  };

  // 1. Verify backend loopback VIZOR telemetry, media, skills, plugins routes (auth-protected on DSH 0.3.0)
  const anonMetrics = await fetch(base + "/api/dsh-skin-vizor/system/metrics");
  assert.equal(anonMetrics.status, 401, "unauthenticated telemetry must be rejected with 401");
  const authHeaders = { headers: { cookie } };

  const metricsRes = await fetch(base + "/api/dsh-skin-vizor/system/metrics", authHeaders);
  assert.equal(metricsRes.status, 200);
  const metrics = await metricsRes.json();
  assert.equal(typeof metrics.platform, "string");
  assert.ok(typeof metrics.memory === "number" && typeof metrics.total === "number" && metrics.total > 0);

  const clockRes = await fetch(base + "/api/dsh-skin-vizor/system/clock", authHeaders);
  assert.equal(clockRes.status, 200);
  const clockData = await clockRes.json();
  assert.ok(Number.isFinite(clockData.at));

  const mediaRes = await fetch(base + "/api/dsh-skin-vizor/media/jellyfish.mp4", authHeaders);
  assert.equal(mediaRes.status, 200);
  assert.equal(mediaRes.headers.get("content-type"), "video/mp4");
  const mediaBytes = (await mediaRes.arrayBuffer()).byteLength;
  assert.ok(mediaBytes > 100_000, "jellyfish.mp4 should be >100 KB, got " + mediaBytes);

  const rangeRes = await fetch(base + "/api/dsh-skin-vizor/media/jellyfish.mp4", { headers: { cookie, range: "bytes=0-1023" } });
  assert.equal(rangeRes.status, 206);
  assert.equal((await rangeRes.arrayBuffer()).byteLength, 1024);

  const bootUrl = base + "/api/dsh-skin-vizor/media/soul-boot.mp4";
  const boot = await fetch(bootUrl, authHeaders);
  assert.equal(boot.status, 200);
  assert.equal(boot.headers.get("content-type"), "video/mp4");
  const bytes = Buffer.from(await boot.arrayBuffer());
  assert.ok(bytes.length > 2_000_000);
  const partial = await fetch(bootUrl, { headers: { cookie, range: "bytes=321-1344" } });
  verify("boot_range_verified", partial.status === 206);
  assert.equal(partial.headers.get("content-range"), "bytes 321-1344/" + bytes.length);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), bytes.subarray(321, 1345));

  const traversalRes = await fetch(base + "/api/dsh-skin-vizor/media/../../package.json", authHeaders);
  assert.equal(traversalRes.status, 404, "path traversal must return 404");

  const skillsRes = await fetch(base + "/api/dsh-skin-vizor/skills", authHeaders);
  assert.equal(skillsRes.status, 200);
  const skillsData = await skillsRes.json();
  assert.ok(Array.isArray(skillsData.groups));

  const pluginsRes = await fetch(base + "/api/dsh-skin-vizor/plugins", authHeaders);
  assert.equal(pluginsRes.status, 200);
  const pluginsData = await pluginsRes.json();
  verify("telemetry_routes_verified", Array.isArray(pluginsData.plugins) && metricsRes.ok && skillsRes.ok && clockRes.ok);

  // 2. Mount an isolated DSH 0.3.0-rc.5 client harness in headless Edge and verify BOTH Work & Soul views!
  const clientCode = readFileSync(local.resolve("@dafeiyu/dsh-plugin/client"), "utf8");
  const uiReactPath = installed.resolve("@deepseek-ai/dsh-client-ui-react/client");
  const uiReactDir = dirname(uiReactPath);
  const reactChunkNames = readdirSync(uiReactDir).filter(f => /^client(?:\.[^.]+)?\.js$/.test(f));
  const reactFiles = Object.fromEntries(reactChunkNames.map(f => ["/" + f, readFileSync(join(uiReactDir, f), "utf8")]));

  const harnessRoute = root.webServer.register({
    kind: "prefix",
    path: "/__df047_harness",
    handler(req, res) {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const sub = url.pathname.slice("/__df047_harness".length);
      if (Object.hasOwn(reactFiles, sub)) {
        res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
        res.end(reactFiles[sub]);
        return;
      }
      if (sub === "/plugin-client.js") {
        res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
        res.end(clientCode);
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>DF-047 Work vs Soul Isolation Harness</title>
<style>
  html, body { margin: 0; height: 100%; background: rgb(248, 249, 251); color: rgb(24, 28, 36); font: 14px/1.5 system-ui, "Microsoft YaHei", sans-serif; }
  .shell { display: grid; grid-template-rows: 38px 1fr; height: 100vh; }
  #dsh-desktop-window-chrome { display: flex; align-items: center; justify-content: space-between; padding: 0 16px; background: rgb(241, 243, 247); border-bottom: 1px solid rgba(0,0,0,0.08); font-size: 12px; }
  .body { display: grid; grid-template-columns: 220px 1fr; min-height: 0; }
  .pI_x6G_sidebarCol { background: rgb(244, 246, 250); border-right: 1px solid rgba(0,0,0,0.08); padding: 14px 10px; display: flex; flex-direction: column; gap: 6px; }
  .side-btn { text-align: left; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(0,0,0,0.08); background: rgba(255,255,255,0.7); color: inherit; cursor: pointer; font: inherit; }
  .side-btn.active { border-color: #4d8eff; font-weight: 600; }
  .an3WzG_root { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0; background: rgb(252, 253, 255); color: rgb(24, 28, 36); }
  .an3WzG_header { flex: none; box-sizing: border-box; min-height: 76px; display: grid; grid-template-columns: auto minmax(0,1fr); padding: 10px 28px 0 20px; border-bottom: 1px solid #8795a529; }
  .an3WzG_titleRow { height: 25px; font-weight: 600; }
  .an3WzG_tabs { grid-column: 1/-1; display: flex; gap: 12px; align-items: center; min-width: 0; overflow: hidden; }
  .an3WzG_tabs button { font: inherit; color: inherit; background: transparent; border: 0; white-space: nowrap; }
  [data-conversation-content] { position: relative; flex: 1; display: flex; flex-direction: column; min-height: 0; overflow: hidden; background: rgb(252, 253, 255); }
  [data-conversation-scroll] { flex: 1; display: flex; flex-direction: column; justify-content: space-between; padding: 20px 28px; min-height: 0; overflow: auto; }
  :root {
    --dsw-alias-markdown-code-block: #f0f2f5;
    --dsw-alias-markdown-inline-code: #e8edf4;
    --dsw-specific-bubble: #e9f0fc;
    --dsw-alias-button-elevated-fill: #ffffff;
    --dsw-alias-state-success-primary: #126243;
    --dsw-alias-state-warn-primary: #874607;
    --dsw-alias-interactive-bg-hover: #edf1f6;
    --dsw-alias-code-diff-added: #d9f6e9;
    --dsw-alias-code-diff-deleted: #ffe2e2;
    --dsw-alias-border-l1: #dce3ec;
    --dsw-alias-label-primary: #181c24;
    --dsw-static-neutral-bluish-850: #263546;
  }
  .chat-stream { flex: none; display: flex; flex-direction: column; gap: 12px; max-width: 760px; margin: 0 auto; width: 100%; }
  .msg { padding: 10px 14px; border-radius: 12px; background: var(--dsw-alias-bg-layer-1,rgba(127,127,127,0.12)); }
  .msg.user { align-self: end; background: var(--dsw-specific-bubble); }
  .msg { color: var(--dsw-alias-label-primary); }
  .msg pre, .msg > code { font: 13px/1.6 Consolas, monospace; border-radius: 6px; }
  .msg pre { background: var(--dsw-alias-markdown-code-block); padding: 12px; margin: 10px 0 0; }
  .msg > code { background: var(--dsw-alias-markdown-inline-code); padding: 2px 6px; }
  .tool-card { background: var(--dsw-alias-button-elevated-fill); border: 1px solid var(--dsw-alias-border-l1);
    border-radius: 10px; padding: 10px 14px; color: var(--dsw-alias-state-warn-primary); }
  .tool-card b { float: right; font-weight: 500; color: var(--dsw-alias-state-success-primary); }
  [data-composer-seat] { max-width: 760px; width: 100%; margin: 12px auto 0; padding: 12px; border-radius: 16px; border: 1px solid rgba(127,127,127,0.22); background: rgba(255,255,255,0.92); box-sizing: border-box; }
  [data-composer-seat] textarea { box-sizing: border-box; width: 100%; min-height: 44px; border: 0; background: transparent; color: inherit; font: inherit; resize: none; outline: none; }
  [data-composer-card] { padding: 8px 12px; border-radius: 14px; }
  [data-composer-card] .side-btn { background: var(--dsw-alias-bg-layer-2, #e9f0fc); }
  .composer-footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 6px; }
  /* Give the management panel a complete light host palette. Conversation isolation
     still checks that the native chat inherits no VIZOR background tokens. */
  .workbench-pane {
    flex: 1; overflow: auto; min-height: 0;
    --dsw-alias-bg-base: #f8f9fb;
    --dsw-alias-bg-layer-1: #fff;
    --dsw-alias-bg-layer-2: #f2f5fa;
    --dsw-alias-bg-layer-3: #e8edf4;
    --dsw-alias-label-secondary: #424e62;
    --dsw-alias-label-tertiary: #58677d;
    --dsw-alias-brand-primary: #2861c2;
    --dsw-alias-border-l2: #bdc9db;
  }
  .body[data-sidebar-collapsed] { grid-template-columns: 0 minmax(0,1fr); }
  .body[data-sidebar-collapsed] aside { overflow: hidden; padding: 0; border: none; }
</style>
</head>
<body>
<div id="app"></div>
<script>
(() => {
  const mods = new Map(), provides = new Map(), cache = new Map();
  const resolveId = (from, id) => id.startsWith("./") && from ? from + "/" + id.slice(2) : id;
  const req = (id, from = "") => {
    const key = resolveId(from, id);
    if (cache.has(key)) return cache.get(key);
    if (cache.has(id)) return cache.get(id);
    if (provides.has(id)) {
      const { owner, fn } = provides.get(id);
      const out = fn(dep => req(dep, owner));
      cache.set(id, out);
      return out;
    }
    const m = mods.get(key) ?? mods.get(id);
    if (!m) throw new Error("Missing module: " + id + " (key=" + key + ", loaded=" + [...mods.keys()].join(",") + ")");
    const out = m.factory(dep => req(dep, m.id));
    cache.set(m.chunk ? m.id + "/" + m.chunk : m.id, out);
    return out;
  };
  window.__ModuleLoader__ = {
    load(m) {
      const storeKey = m.chunk ? m.id + "/" + m.chunk : m.id;
      mods.set(storeKey, m);
      if (m.provides) {
        for (const [alias, fn] of Object.entries(m.provides)) provides.set(alias, { owner: m.id, fn });
      }
    },
    require: id => req(id),
  };
})();
</script>
${reactChunkNames.map(f => `<script src="/__df047_harness/${f}"></script>`).join("\n")}
<script src="/__df047_harness/plugin-client.js"></script>
<script>
(async () => {
  const loader = window.__ModuleLoader__;
  const React = loader.require("react");
  const ReactDOM = loader.require("react-dom/client");
  const h = React.createElement;
  const { useState, useEffect } = React;

  // Lightweight Cordis-compatible slot host matching DSH 0.3.0-rc.5 client runtime
  const listeners = new Map();
  const slotEntries = new Map();
  const emitSlot = name => {
    for (const fn of (listeners.get(name) ?? [])) fn();
  };
  const disposers = [];
  window.__df047State = { selectedPanels: [], openedSessions: [], soulSessionId: ${JSON.stringify(soulSessionId)} };
  const probe = window.__df047State;
  probe.toggles = 0;
  probe.keep = location.search === "?keep";
  probe.observed = [];
  probe.mountComposer = () => {
    const seat=document.querySelector('[data-composer-seat]'), mount=document.createElement('div');
    mount.id='editor-fixture';
    mount.style.cssText='display:flex;height:44px;gap:2px;overflow:hidden';
    const native=seat.querySelector('[data-composer-input]'), before=native.style.display;
    native.style.display='none';
    seat.prepend(mount);
    const editor=ReactDOM.createRoot(mount);
    function Controlled() {
      const [value, set] = useState('保留文字');
      return h(React.Fragment,null,
        h('input',{type:'search',defaultValue:'搜索内容'}),
        h('div',{role:'menu'},h('textarea',{'data-composer-input':'',defaultValue:'菜单'})),
        h('input',{type:'text',defaultValue:'辅助输入'}),
        h('textarea',{'data-composer-input':'',id:'controlled',value,onChange:e=>set(e.target.value)}),
        h('output',null,value));
    }
    editor.render(h(Controlled));
    probe.removeComposer = () => { editor.unmount(); mount.remove(); native.style.display=before; };
  };
  probe.plays = [];
  probe.posts = [];
  probe.polls = { hardware: 0, agenda: 0 };
  probe.trayPolls = 0;
  probe.draftPosts = [];
  probe.roomPosts = [];
  probe.roomReads = [];
  probe.behaviorWrites = 0;
  const fifteen = new Set();
  probe.fifteen = () => [...fifteen];
  const intervals = new Map(), startInterval = window.setInterval, stopInterval = window.clearInterval;
  window.setInterval = (callback, ms, ...args) => {
    const id = startInterval(callback, ms, ...args);
    if (ms === 15000) fifteen.add(id);
    if ([1000,2000,20000].includes(ms)) intervals.set(id, ms);
    return id;
  };
  window.clearInterval = id => { fifteen.delete(id); intervals.delete(id); stopInterval(id); };
  probe.timers = () => [...intervals.values()].sort((a,b) => a-b);
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function() {
    if (this.src.endsWith("/soul-boot.mp4")) probe.plays.push(this.muted);
    return play.call(this);
  };
  const realFetch = window.fetch;
  window.fetch = async (url, init) => {
    const path = new URL(url, location.href).pathname;
    if ((path.endsWith("/proactive/cards") || path.endsWith("/drafts")) && (init?.method ?? "GET") === "GET") probe.trayPolls++;
    if (path.endsWith("/drafts") && init?.method === "POST") probe.draftPosts.push(JSON.parse(init.body));
    if (path.endsWith("/soul-chat")) {
      if (init?.method === "POST") probe.roomPosts.push(JSON.parse(init.body));
      else if (String(url).includes("request_id=")) probe.roomReads.push(new URL(url, location.href).searchParams.get("request_id"));
    }
    if (path.endsWith("/behaviors") && (!init?.method || init.method === "GET") && probe.holdBehaviorRead) {
      probe.holdBehaviorRead = false;
      await new Promise(resolve => { probe.releaseBehaviorRead = resolve; });
    }
    if (path.endsWith("/behaviors") && init?.method === "POST") {
      probe.behaviorWrites++;
      if (probe.holdBehavior) {
        probe.holdBehavior = false;
        await new Promise(resolve => { probe.releaseBehavior = resolve; });
      }
      if (probe.lostBehavior) {
        probe.lostBehavior = false;
        await realFetch(url,init);
        throw Error("synthetic lost save receipt");
      }
    }
    if (path.endsWith("/soul-meta") && probe.urgent) {
      const data = await (await realFetch(url,init)).json();
      return Response.json({...data,unread_urgent:3});
    }
    if (path.endsWith("/proactive/cards") && probe.holdCards) {
      probe.holdCards = false;
      probe.heldSignal = init.signal;
      await new Promise(resolve => { probe.releaseCards = resolve; });
      return Response.json({enabled:true,active:[{card_id:"old",title:"过期响应",body:"不应重新出现"}]});
    }
    if (path.endsWith("/system/metrics")) probe.polls.hardware++;
    if (path.endsWith("/overview") && String(url).includes("scope=board")) probe.polls.agenda++;
    if (init?.method === "POST") probe.posts.push(path);
    if (probe.delayEntry && path.endsWith("/main-session")) {
      probe.entrySignal = init.signal;
      await new Promise(resolve => { probe.releaseEntry = resolve; });
      return Response.json({ session_id: probe.soulSessionId });
    }
    if (probe.delayBoard && path.endsWith("/overview")) {
      await new Promise(resolve => { probe.releaseBoard = resolve; });
    }
    if (probe.failOverview && path.endsWith("/overview")) throw Error("synthetic board offline");
    if (probe.timeoutAfterWrite && path.endsWith("/todo-action")) {
      await realFetch(url, init);
      const err = new Error("timeout");
      err.name = "TimeoutError";
      throw err;
    }
    if (probe.delayCancel && path.endsWith("/activities/cancel")) {
      await new Promise(resolve => { probe.releaseCancel = resolve; });
    }
    if (probe.failActivities && path.endsWith("/activities")) throw Error("synthetic offline");
    if (probe.requestOnly && path.endsWith("/activities/cancel")) return Response.json({task_id:"activity-probe",status:"running"});
    const response = await realFetch(url, init);
    if (path.endsWith("/activities") && response.ok) {
      const data = await response.json();
      const probeTask = data.tasks.find(t => t.task_id === "activity-probe");
      if (probeTask) {
        data.tasks.push({ ...probeTask, task_id: "different-owner", parent_session_id: "another-soul", goal: "另一主会话派发" });
        if (probe.longGoal) probeTask.goal += " / " + "verylongfilename".repeat(10);
      }
      return Response.json(data);
    }
    return response;
  };
  const selectionListeners = new Set();
  probe.session = "work-session-001";
  const setSelected = id => {
    probe.session = id;
    for (const fn of selectionListeners) fn();
  };
  probe.selectOnly = setSelected;
  const child = (id, title, parentId = probe.soulSessionId) => ({ id, title, parentId, origin: "subagent" });
  const noopSubscribe = () => () => {};
  const sessionListeners = new Set();
  probe.running = value => {
    probe.mainRunning = value;
    for (const fn of sessionListeners) fn();
  };
  const ctx = {
    effect(fn) {
      const stop = fn();
      if (typeof stop === "function") disposers.push(stop);
    },
    layout: {
      panelInfo: { getSnapshot: () => ({activePanelId: probe.panel}), subscribe: noopSubscribe },
      selectPanel(id) {
        probe.selectPanelCalls = (probe.selectPanelCalls || 0) + 1;
        if (id === "dafeiyu" && probe.failPanel) {
          probe.panelErrors = (probe.panelErrors || 0) + 1;
          throw new Error("synthetic panel unavailable");
        }
        if (id === "dafeiyu" && probe.failPanelAsync) {
          probe.panelErrors = (probe.panelErrors || 0) + 1;
          return Promise.reject(new Error("synthetic async panel unavailable"));
        }
        if (id === "dafeiyu" && probe.delayPanel) {
          probe.roomCoverAtSwitch = !!document.querySelector("body > #dafeiyu-room-transition");
          probe.panelResolvers = probe.panelResolvers || [];
          return new Promise(resolve => {
            const finish = () => {
              window.__df047State.selectedPanels.push(id);
              window.__df047SetPanel?.(id);
              resolve();
            };
            probe.panelResolvers.push(finish);
            probe.releasePanel = () => {
              const all = probe.panelResolvers.splice(0);
              probe.releasePanel = null;
              for (const fn of all) fn();
            };
          });
        }
        if (id === "dafeiyu") {
          const layer = document.querySelector("body > #dafeiyu-room-transition");
          probe.roomCoverAtSwitch = !!layer;
          if (layer) {
            const esc = new KeyboardEvent("keydown", {key:"Escape",bubbles:true,cancelable:true});
            layer.dispatchEvent(esc);
            probe.escAtPeak = esc.defaultPrevented && layer.isConnected;
          }
        }
        window.__df047State.selectedPanels.push(id);
        window.__df047SetPanel?.(id);
      },
      toggleSidebar() { probe.toggles++; window.__df047Toggle?.(); },
    },
    uiWorkspace: {
      selection: {
        getSnapshot: () => ({sessionId: probe.session}),
        subscribe(fn) { selectionListeners.add(fn); return () => selectionListeners.delete(fn); },
      },
      openSession(id) {
        if (probe.failExitOpen && id === probe.failExitOpen) {
          return new Promise((_, reject) => { probe.rejectExitOpen = () => reject(new Error("open failed")); });
        }
        window.__df047State.openedSessions.push(id);
        window.__df047SetSession?.(id);
      },
      clearMain() {
        probe.clearMainCalls = (probe.clearMainCalls || 0) + 1;
        window.__df047SetPanel?.(null);
      },
    },
    sessions: {
      retain: () => ({ ready: Promise.resolve(), release() {} }),
      binding(id) {
        probe.observed.push(id);
        return {
          session: { getSnapshot: () => ({ openState: "open", running: id === probe.soulSessionId ? !!probe.mainRunning : id !== "queued" && !probe.idleChildren,
            pendingSubmissions: id === "queued" ? [{}] : [] }),
            subscribe(fn) { sessionListeners.add(fn); return () => sessionListeners.delete(fn); } },
          eventSource: { getSnapshot: () => ({ entries: id === "assistant-1" ? [
            {event:{seq:1,time:Date.now()-2000,type:"tool/result",data:{message:{isError:true,content:"synthetic-raw-tool-body"}}}},
            {event:{seq:2,time:Date.now()-1000,type:"turn/end",data:{reason:{kind:"error",message:"synthetic-raw-stack"}}}},
          ] : [] }), subscribe: noopSubscribe },
        };
      },
      list: {
        getSnapshot: () => ({
          phase: "ready",
          byId: {
            "meta-activity": {id:"meta-activity", title:"禁入会话活动",metadata:{activity_type:"phone"}},
            "meta-slot": {id:"meta-slot", title:"禁入会话槽位",metadata:{slot:"coordination"}},
            "legacy-preset": {id:"legacy-preset", title:"禁入会话预设",presetId:"group-notes"},
            "meta-tag": {id:"meta-tag", title:"禁入会话标签",metadata:{tags:["coordination"]}},
            "old-soul": {id:"old-soul",title:"禁入会话投影",projectionValues:{agentPreset:"dafeiyu-soul"}},
            "phone-session": {id:"phone-session",activity_type:"phone"},
            ...(!probe.noWork && { "work-other": { id: "work-other", title: "另一个工作会话" },
              "work-coord": { id: "work-coord", title: "改进大肥鱼主会话的导航统筹" } }),
            "queued": child("queued", "等待派发"),
            "projected": {...child("projected", "隐藏投影"), projectionValues:{agentPreset:"group_notes"}},
            "derived": child("derived", "隐藏派生", "projected"),
            "tagged": {...child("tagged", "隐藏标签"), tags:["group_notes"]},
            "slot-only": {...child("slot-only", "隐藏槽位"), metadata:{slot:"coordination"}},
            "assistant-1": child("assistant-1", "整理资料"),
            "group_notes": child("group_notes", "内部速记"),
            "notes-2": child("notes-2", "群聊精炼"),
            "notes-3": child("notes-3", "group-notes"),
            "coord": child("coord", "统筹"),
            "nested": child("nested", "不应出现的下级", "group_notes"),
            "unrelated": child("unrelated", "其他会话助手", "work-other"),
            ...(!probe.noWork && { "work-session-001": { id: "work-session-001", title: "日常代码开发（工作会话）", cwd: "C:/workspace/app" } }),
            [${JSON.stringify(soulSessionId)}]: { id: ${JSON.stringify(soulSessionId)}, title: "大肥鱼 Soul", cwd: "C:/dafeiyu" },
          },
        }),
        subscribe: () => () => {},
      },
    },
    slots: {
      entriesOfSlot(name) { return [...(slotEntries.get(name) ?? [])]; },
      subscribe(name, fn) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(fn);
        return () => listeners.get(name)?.delete(fn);
      },
      inject(name, cb) { cb(); },
      register(options, view) {
        const name = options.name;
        if (!slotEntries.has(name)) slotEntries.set(name, []);
        const entry = { options, view };
        slotEntries.get(name).push(entry);
        emitSlot(name);
        return () => {
          const list = slotEntries.get(name);
          if (list) {
            const idx = list.indexOf(entry);
            if (idx >= 0) list.splice(idx, 1);
            emitSlot(name);
          }
        };
      },
    },
    get(name) { return this[name]; },
  };

  const pluginMod = loader.require("@dafeiyu/dsh-plugin");
  pluginMod.apply(ctx);

  const doubleSlotWrap = location.search !== "?keep";
  function hostHeader(title, wrapped = false) {
    const hdr = h("header", {className:"an3WzG_header", "data-window-drag":"true"},
      h("div", {"data-conversation-header-leading":""}),
      h("div", {"data-slot":"conversation.session.header", style:{display:"contents"}},
        h("div", {className:"an3WzG_titleRow"}, title),
        h("div", {className:"an3WzG_tabs"},
          h("div", {className:"an3WzG_viewTabs", role:"tablist", "data-conversation-tabs":""},
            ...["对话","轨迹","上下文","编队","统计"].map(label => h("button", {type:"button",key:label}, label))),
          h("button", {type:"button"}, "…"))));
    if (!wrapped) return hdr;
    const body = doubleSlotWrap ? h("div", {"data-plugin":"@deepseek-ai/dsh-client-ui-conversation", "data-slot-item":"", style:{display:"contents"}}, hdr) : hdr;
    return h("div", {"data-plugin":"@deepseek-ai/dsh-client-ui-conversation", "data-slot":"conversation.header", style:{display:"contents"}}, body);
  }
  function wrapFactoryContent(node) {
    const body = doubleSlotWrap ? h("div", {"data-plugin":"@deepseek-ai/dsh-client-ui-conversation", "data-slot-item":"", style:{display:"contents"}}, node) : node;
    return h("div", {"data-plugin":"@deepseek-ai/dsh-client-ui-conversation", "data-slot-factory":"conversation.content", style:{display:"contents"}}, body);
  }

  function MockTrigger({ id, title, time, dateTime, text }) {
    const [open, setOpen] = useState(false);
    const bodyId = "trig-body-" + id;
    return h("div", { "data-chat-flow-kind": "turn-trigger", "data-mock-trigger": id },
      h("div", { "data-slot": "conversation.chat.node", style: { display: "contents" } },
        h("section", { "data-turn-trigger": "true" },
          h("button", { type: "button", "aria-expanded": String(open), "aria-controls": bodyId, onClick: () => setOpen(v => !v) },
            h("span", { "aria-hidden": "true" }, "⚡"),
            h("span", null, title),
            h("time", { dateTime }, time),
            h("span", { "aria-hidden": "true" }, "▾")),
          open && h("div", { id: bodyId },
            h("p", null, "这条通知触发了本轮回复。"),
            h("div", null, h("div", { "data-context-text": "true" }, text))))));
  }

  function MockStepProcess({ id, activity, label, members }) {
    const bodyId = "step-body-" + id;
    return h("div", { "data-step-process": "true", "data-mock-step": id },
      h("div", null,
        h("button", { type: "button", "aria-expanded": String(Boolean(members?.length)), "aria-controls": bodyId, "data-process-activity": activity },
          h("span", null, h("span", { "aria-hidden": "true" }, "•")),
          h("span", null, label))),
      h("div", { id: bodyId, "data-step-process-body": "true" },
        h("div", { "data-step-process-content": "true", "data-chat-flow": "" },
          ...(members || []).map((m, idx) => h("div", { key: idx, "data-chat-flow-kind": m.kind }, m.text)))));
  }

  function MockCostMeter() {
    const [open, setOpen] = useState(false);
    return h("div", { "data-chat-flow-kind": "turn-tail" },
      h("div", { "data-turn-tail": "1" },
        h("div", { "data-slot": "conversation.chat.turnTail", style: { display: "contents" } },
          h("button", { type: "button", "data-cost-meter-toggle": "1", "aria-expanded": String(open), onClick: () => setOpen(v => !v) },
            "用量 1,280 tok · ¥0.004 ▾"),
          open && h("div", { "data-cost-meter-detail": "1" }, "输入 960 · 输出 320 · 缓存命中 640"))));
  }

  function App() {
    const [sessionId, setSessionId] = useState("work-session-001");
    const [panel, setPanel] = useState("conversation");
    const [collapsed, setCollapsed] = useState(false);
    const [embedded, setEmbedded] = useState(false);
    const [hero, setHero] = useState(false);
    const [messages, setMessages] = useState([]);
    const [sending, setSending] = useState(false);
    probe.hero = setHero;
    probe.append = message => setMessages(old => [...old, message]);
    const [history, setHistory] = useState(false);
    probe.history = setHistory;
    const [attachment, setAttachment] = useState(null);
    probe.setAttachment = setAttachment;
    const [showHostSettings, setShowHostSettings] = useState(false);
    probe.setHostSettings = setShowHostSettings;
    const send = () => {
      const input = document.querySelector('[data-conversation-variant=main] [data-composer-input]');
      const message = input.value.trim();
      if ((!message && !attachment) || sending) return;
      if (!message && attachment) {
        setMessages(old => [...old, "[附件] " + attachment]);
        setAttachment(null);
        setHero(false);
        return;
      }
      setMessages(old => [...old, message]);
      setSending(true);
      setHero(false);
      input.value = "";
      probe.running(true);
      setTimeout(() => setSending(false), 180);
    };
    probe.embed = setEmbedded;
    probe.panel = panel;
    probe.dispose = () => disposers.forEach(fn => fn());
    const main = ctx.slots.entriesOfSlot("main").find(slot => slot.options.key === "dafeiyu");
    window.__df047Toggle = () => setCollapsed(old => !old);
    const [, bump] = useState(0);
    useEffect(() => {
      window.__df047SetSession = sid => { setSelected(sid); setPanel("conversation"); setSessionId(sid); };
      window.__df047SetPanel = p => setPanel(p ?? "conversation");
      return ctx.slots.subscribe("conversation.hero.frame", () => bump(n => n + 1));
    }, []);

    const heroEntry = ctx.slots.entriesOfSlot("conversation.hero.frame")[0];
    const dockEntry = ctx.slots.entriesOfSlot("conversation.composer.dock")[0];
    const settingsEntry = ctx.slots.entriesOfSlot("settings.section").find(slot => slot.options.id === "dafeiyu");

    const scrollBody = h("div", { "data-conversation-scroll": "1" },
      !hero && h("div", { className: "chat-stream", "data-chat-flow":"" },
        history && Array.from({length: 16}, (_, i) => h("div", {key:"turn-" + i, "data-chat-node-key":i,
          "data-chat-flow-kind":"assistant-step", className:"msg"}, "第 " + (i+1) + " 轮 · 已核对会议室和参会名单，今天的筹备事项已同步。")),
        sessionId === probe.soulSessionId && h("div", { "data-chat-flow-kind": "system-prompt", "data-mock-sys": "1" }, "系统提示词 · dafeiyu:soul-persona"),
        sessionId === probe.soulSessionId && h("div", { "data-chat-flow-kind": "context", "data-mock-ctx": "1" }, "上下文注入 · 活体记忆召回（仅开发者查看）"),
        sessionId === probe.soulSessionId && h(MockStepProcess, { id: "ctx-collapsed", activity: "context", label: "已注入上下文", members: [] }),
        sessionId === probe.soulSessionId && h(MockStepProcess, { id: "ctx-expanded", activity: "context", label: "已注入上下文", members: [{ kind: "context", text: "展开的纯上下文块" }] }),
        sessionId === probe.soulSessionId && h(MockStepProcess, { id: "failed-ctx-only", activity: "failed", label: "处理失败", members: [{ kind: "context", text: "失败前的上下文块" }] }),
        sessionId === probe.soulSessionId && h(MockStepProcess, { id: "mixed-collapsed", activity: "context", label: "已注入上下文并读取文件", members: [] }),
        sessionId === probe.soulSessionId && h(MockStepProcess, { id: "mixed-expanded", activity: "context", label: "已注入上下文", members: [{ kind: "context", text: "上下文块" }, { kind: "tool-call", text: "读取日程文件" }] }),
        sessionId === probe.soulSessionId && h("div", { "data-chat-flow-kind": "turn-process", "data-mock-proc-tool": "1" }, "已完成，用时 3 秒"),
        sessionId === probe.soulSessionId && h("div", { "data-chat-flow-kind": "turn-process", "data-mock-proc-fail": "1" }, "处理失败"),
        sessionId === probe.soulSessionId && h(MockTrigger, { id: "human", title: "收到执行请求", time: "14:20", dateTime: ${JSON.stringify(trigTimes.human)}, text: "帮我查下明天下午茶会的地点" }),
        sessionId === probe.soulSessionId && h(MockTrigger, { id: "tricky", title: "收到执行请求", time: "14:20", dateTime: ${JSON.stringify(trigTimes.tricky)}, text: ${JSON.stringify('[系统设计] {"kind":"course"} 帮我整理讲义')} }),
        sessionId === probe.soulSessionId && h(MockTrigger, { id: "sys", title: "收到执行请求", time: "14:21", dateTime: ${JSON.stringify(trigTimes.sys)}, text: "活体记忆召回 · 内部片段" }),
        sessionId === probe.soulSessionId && h(MockTrigger, { id: "unknown", title: "收到执行请求", time: "14:21", dateTime: ${JSON.stringify(trigTimes.unknown)}, text: "第三方插件通知内容" }),
        sessionId === probe.soulSessionId && h(MockTrigger, { id: "ambig", title: "收到执行请求", time: "14:21", dateTime: ${JSON.stringify(trigTimes.ambig)}, text: "同毫秒冲突正文" }),
        h("div", { className: "msg", "data-chat-flow-kind": "assistant-step" }, sessionId === "work-session-001"
          ? "【工作会话】请帮我重构一个 TypeScript 排序模块（此处应 100% 保持 DSH 原生亮色主题，零 VIZOR 泄漏）。"
          : "早安主人！今天台账已经对齐好啦，有什么安排随时告诉我～"),
        sessionId === probe.soulSessionId && h(MockCostMeter, null),
        sessionId === probe.soulSessionId && messages.map((message,i) => h("div",{key:i, "data-chat-flow-kind":"user"}, h("div",{className:"msg user","data-message-bubble":""},message))),
        history && h("div",{className:"msg markdown","data-chat-flow-kind":"assistant-step"},
          "今天的日程已整理到 ", h("code",null,"agenda.json"), "，你可以这样筛选未完成的事项。",
          h("pre",null,h("code",null,"const pending = agenda.filter(item => !item.done);"+String.fromCharCode(10)+"console.table(pending);"))),
        history && h("div",{className:"tool-card","data-chat-call-id":"tool-1"}, "读取日程 · agenda.json",h("b",null,"✓ 已完成")),
        embedded === "chat" && childConversation("stream-sibling-conversation", {position:"relative",width:360,height:160}),
        embedded === "chat" && h("div",{id:"parent-wrapping-bubble",className:"msg user","data-message-bubble":""},
          h("p",{className:"parent-copy"},"父气泡正文"),
          h("code",{className:"parent-code"},"bubble.ts"),
          childConversation("in-bubble-conversation", {position:"relative",width:320,height:150}))),
      h("div", { "data-composer-seat": "1" },
        hero && h("div",{className:"HeroShell_headline"},"默认欢迎标题"),
        h("div", {"data-composer-card":""},
        attachment && h("span",{"data-composer-chip":"attachment"}, attachment),
        h("textarea", { "data-composer-input":"", onKeyDown: e => {
          if (probe.passThrough) return;
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (e.target.value === "/to") { e.target.value = ""; return; }
            send();
          }
        }, placeholder: sessionId === "work-session-001" ? "在工作会话输入任务…" : "和大肥鱼 Soul 说点什么… (支持 /today /todo /health)" }),
        h("div", { className: "composer-footer" },
          dockEntry ? h(dockEntry.view, null) : null,
          h("button", { type: "button", className: "side-btn", "aria-label":"发送消息", "data-sending":sending?"":undefined, onClick:send }, "发送")))),
      embedded === "chat" && childConversation("inline-conversation", {position:"absolute",right:0,width:360,height:220}));

    function childConversation(id, style) {
      return embedded && h("div", {id,className:"an3WzG_root",style},
      hostHeader("嵌入会话", true),
      wrapFactoryContent(h("div", {"data-conversation-content":"", "data-conversation-variant":"embedded", "data-conversation-session":"work-other"},
        h(heroEntry.view, {hero:false}, h("div", {"data-conversation-scroll":""},
          h("div", {"data-chat-flow-kind":"context", "data-embedded-ctx":"1"}, "嵌入会话原生上下文"),
          h("div", {className:"msg user","data-message-bubble":""}, "嵌入会话", h("code",null,"sample")),
          h("form", {"data-composer-seat":""}, h("textarea", {defaultValue:"嵌入输入"})))))));
    }
    const nested = childConversation("nested-conversation", {position:"absolute",width:360,height:220,zIndex:100});
    // rc.5 composes the native PixelWhale and plugin HOCs through display:contents anchors.
    const contents = {display:"contents"};
    const inner = child => h("div", {"data-slot-children":"conversation.hero.frame",style:contents}, child);
    const whale = child => h("div", {className:"Zuoq9q_layer",style:contents},
      hero && h("canvas", {"data-home-whale":""}), child);
    const frame = child => heroEntry ? h(heroEntry.view, {hero}, child) : child;
    const outlet = h("div", {"data-slot":"conversation.hero.frame",style:contents},
      location.search === "?keep" ? frame(inner(whale(scrollBody))) : whale(inner(frame(inner(scrollBody)))));
    const conversationContent = h("div", {id:"main-conversation", className:"an3WzG_root", "data-phase":hero?"hero":"active",
      style: panel === "conversation" ? undefined : { display: "none" }},
      hostHeader(sessionId === probe.soulSessionId ? "dafeiyu · 标准模式" : "工作会话 · 标准模式", true),
      wrapFactoryContent(h("div", {
      "data-conversation-content": "1",
      "data-conversation-session": sessionId, "data-conversation-variant": "main",
    }, outlet, nested)));
    const embeddedContent = childConversation("embedded", {position:"fixed",right:0,top:40,width:360,height:220,zIndex:100});

    return h("div", { className: "shell" },
      h("header", { id: "dsh-desktop-window-chrome" },
        h("strong", null, "DeepSeek Harness Desktop 0.3.0-rc.5"),
        h("span", null, panel === "conversation" ? ("会话：" + sessionId) : ("面板：" + panel))),
      h("div", { className: "body", "data-sidebar-collapsed": collapsed ? "true" : undefined },
        h("aside", { className: "pI_x6G_sidebarCol" },
          h("button", { type: "button", className: "side-btn" + (panel === "conversation" && sessionId === "work-session-001" ? " active" : ""),
            onClick: () => { setPanel("conversation"); setSessionId("work-session-001"); } }, "工作会话 · 代码开发"),
          h("button", { type: "button", className: "side-btn" + (panel === "conversation" && sessionId !== "work-session-001" ? " active" : ""),
            onClick: () => { setPanel("conversation"); setSessionId(${JSON.stringify(soulSessionId)}); } }, "大肥鱼 Soul 空间"),
          h("button", { type: "button", className: "side-btn" + (panel === "dafeiyu" ? " active" : ""),
            id: "enter-soul", onClick: () => ctx.layout.selectPanel("dafeiyu") }, "大肥鱼")),
        h("main", { style: { position: "relative", minHeight: 0, display: "flex", flexDirection: "column" } },
          // DSH's keyed main slot replaces conversation on panel selection. Also exercise
          // hosts that keep the hidden conversation mounted in the alternate DPI run.
          (panel === "conversation" || probe.keep) && conversationContent,
          embeddedContent,
          panel === "dafeiyu" && h("div", { className: "workbench-pane", "data-workbench-visible": "1" },
            h(main.view, null)))),
      showHostSettings && settingsEntry && h("div", {
        id: "host-settings-entry",
        style: { position: "fixed", bottom: "12px", right: "12px", zIndex: 99999, background: "#fff", color: "#181c24", padding: "12px", borderRadius: "10px", boxShadow: "0 8px 24px rgba(0,0,0,0.28)" },
      }, h(settingsEntry.view, null)));
  }

  ReactDOM.createRoot(document.getElementById("app")).render(h(App));
  window.__df047Ready = true;
})();
</script>
</body>
</html>`);
    },
  });

  const shotDir = process.env.DFY_VIZOR_SCREENSHOT;
  // Start Edge at the tested DPI. Changing only CDP's parent viewport leaves the sandboxed
  // WebGL iframe at the previous device scale and clips its drawing surface.
  const dpi = process.argv[2] === "150" ? 1.5 : 1;
  await withEdge("df047-" + dpi, async ({ call, run, wait, errors }) => {
    const resize = async (width, height) => {
      await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: dpi, mobile: false });
      await wait(`innerWidth === ${width} && innerHeight === ${height}`);
      await run("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    };
    const capture = async name => {
      if (!shotDir) return;
      mkdirSync(shotDir, { recursive: true });
      const image = Buffer.from((await call("Page.captureScreenshot", { format: "png" })).data, "base64");
      const suffix = name.endsWith("-150") ? "" : "-" + dpi * 100;
      writeFileSync(join(shotDir, name + suffix + ".png"), image);
    };
    await call("Page.enable");
    await call("Emulation.setFocusEmulationEnabled", {enabled:true});
    await call("Network.enable");
    await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: dpi, mobile: false });
    // Set authenticated DSH session cookie cleanly via CDP before opening harness
    const eq = cookie.indexOf("=");
    await call("Network.setCookie", {
      name: cookie.slice(0, eq),
      value: cookie.slice(eq + 1),
      url: base + "/",
      httpOnly: true,
    });
    const harnessUrl = base + "/__df047_harness/" + (dpi === 1.5 ? "?keep" : "");
    await call("Page.navigate", { url: harnessUrl });
    await wait("window.__df047Ready === true", 15000);
    await delay(500);

    // SCENE A: WORK SESSION — 100% untouched native DSH!
    const workCheck = await run(`({
      htmlAttr: document.documentElement.getAttribute('data-dafeiyu-soul-vizor'),
      overlayCount: document.querySelectorAll('.vizor-overlay-root').length,
      pillCount: document.querySelectorAll('.vizor-return-pill').length,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      chromeBg: getComputedStyle(document.getElementById('dsh-desktop-window-chrome')).backgroundColor,
      soulDock: document.querySelector('[data-dfy-soul-dock]')?.getAttribute('data-dfy-soul-dock') ?? null,
      dockText: document.querySelector('.dfy-dock-btn')?.textContent ?? ''
    })`);
    assert.equal(workCheck.htmlAttr, null, "Work session must NOT set data-dafeiyu-soul-vizor");
    verify("work_isolated", workCheck.overlayCount === 0 && workCheck.pillCount === 0);
    assert.equal(workCheck.pillCount, 0, "Work session must NOT render any floating Vizor pill");
    assert.equal(workCheck.bodyBg, "rgb(248, 249, 251)", "Work session body background must stay 100% original light DSH");
    assert.equal(workCheck.chromeBg, "rgb(241, 243, 247)", "Work session titlebar must stay 100% original light DSH");
    assert.equal(workCheck.soulDock, null, "Work session dock must stay minimal");
    assert.ok(workCheck.dockText.includes("打开大肥鱼台账"));
    assert.equal(await run("document.title"), "DF-047 Work vs Soul Isolation Harness");
    assert.equal(await run("location.href"), harnessUrl);
    assert.equal(await run("!!document.querySelector('[data-sidebar-collapsed]')"), false);
    const checkTabs = async (hidden, rootId = "main-conversation") => {
      const info = await run(`(() => {
        const root = document.getElementById(${JSON.stringify(rootId)});
        const header = root.querySelector(':scope > header, :scope > [data-slot="conversation.header"] > header, :scope > [data-slot="conversation.header"] > [data-slot-item] > header');
        const row = header.querySelector('.an3WzG_tabs'), tabs = row.querySelector('[data-conversation-tabs]');
        const content = root.querySelector(':scope > [data-conversation-content], :scope > [data-slot-factory="conversation.content"] > [data-conversation-content], :scope > [data-slot-factory="conversation.content"] > [data-slot-item] > [data-conversation-content]');
        const chrome = document.getElementById('dsh-desktop-window-chrome');
        return [getComputedStyle(header).display, header.offsetHeight, row.offsetHeight, tabs.offsetHeight,
          header.querySelector('.an3WzG_titleRow').offsetHeight,
          ${JSON.stringify(rootId)} === 'main-conversation' && content && chrome ? Math.abs(content.getBoundingClientRect().top - chrome.getBoundingClientRect().bottom) < 2 : true];
      })()`);
      if (hidden) assert.deepEqual(info, ["none", 0, 0, 0, 0, true]);
      else {
        assert.equal(info[0], "grid");
        assert.ok(info[1] >= 76 && info[2] > 0 && info[3] > 0 && info[4] > 0, JSON.stringify(info));
      }
    };
    await checkTabs(false);
    const passThroughKeys = async selector => {
      assert.deepEqual(await run(`(() => {
        const target=document.querySelector('${selector}');
        const before=target.closest('[data-conversation-content]');
        return [{key:'k',ctrlKey:true},{key:'k',metaKey:true},{key:'Escape'},{key:'k',ctrlKey:true,keyCode:229},{key:'Escape',keyCode:229}].map(opts => {
          const event=new KeyboardEvent('keydown',{...opts,bubbles:true,cancelable:true});
          let delivered = 0;
          const receive = e => { if (e === event) delivered++; };
          target.addEventListener('keydown',receive,{once:true});
          document.addEventListener('keydown',receive,{once:true});
          target.dispatchEvent(event);
          return delivered === 2 && !event.defaultPrevented && target.isConnected && target.closest('[data-conversation-content]')===before;
        });
      })()`), [true,true,true,true,true]);
    };
    await passThroughKeys('[data-composer-input]');
    await capture("01-work-session");
    // The native composer dock has its own 20s metadata timer, also present in Work.
    const dockTimers = await run("__df047State.timers()");
    assert.deepEqual(dockTimers, [20000]);

    // B. Exercise the registered main slot, boot player and host navigation.
    const click = async (selector, text) => {
      const query = JSON.stringify(selector);
      const target = text ? `[...document.querySelectorAll(${query})].find(b => b.textContent.includes(${JSON.stringify(text)}))`
        : `document.querySelector(${query})`;
      await wait(target);
      const point = await run(`(() => {
        const el = ${target};
        el.scrollIntoView({block:"nearest", inline:"nearest", behavior:"instant"});
        const rect = el.getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        const hit = document.elementFromPoint(x,y);
        return { x, y, covered: el.contains(hit) ? null : hit?.outerHTML.slice(0,100) ?? "off-screen" };
      })()`);
      assert.equal(point.covered, null, selector + " " + text + " " + JSON.stringify(point));
      const { x, y } = point;
      for (const type of ["mousePressed", "mouseReleased"]) await call("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    };
    const escape = () => call("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    const waitMode = value => wait(`document.querySelector('[data-dafeiyu-soul-frame=on]')?.dataset.vizorMode === '${value}'`);
    const checkBack = async (label, selector = ".vizor-entry > button:first-child") => {
      await wait(`document.querySelector('${selector}')?.textContent.trim() === '${label}'`);
      const back = await run(`(() => {
        const b=document.querySelector('${selector}'), r=b.getBoundingClientRect();
        const origin = document.querySelector("main").getBoundingClientRect().left;
        return [r.left >= origin && r.left - origin < 200, b.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2)),
          [...document.querySelectorAll('.vizor-header button, [data-soul-navigation] button, .vizor-return-actions button')]
            .filter(el=>el.textContent.includes('返回 DSH')).length];
      })()`);
      assert.deepEqual(back, [true,true,label === "← 返回 DSH" ? 1 : 0], label);
    };
    const backToHub = async (selector = ".vizor-entry > button:first-child") => {
      await checkBack("← 返回空间", selector);
      await click(selector);
      await waitMode("workspace");
      await wait("document.querySelector('.scene[data-motion-settled=\"1\"]')");
      await checkBack("← 返回 DSH");
    };
    await click("#enter-soul");
    await wait("document.querySelector('.vizor-boot-layer video')?.currentTime > 0", 12000);
    assert.equal(await run("__df047State.plays[0]"), false);
    assert.equal(await run("document.activeElement.matches('.vizor-boot-layer')"), true);
    await wait("document.querySelector('[data-sidebar-collapsed]') && !document.querySelector('.workbench-pane')");
    assert.equal(await run("__df047State.openedSessions.at(-1)"), soulSessionId);
    assert.equal(await run("__df047State.toggles"), 1);
    assert.equal(await run("sessionStorage.getItem('dafeiyu.soul.lastWorkSessionId')"), "work-session-001");
    await capture("02-boot");
    await run("__df047State.embed(true)");
    await wait("document.querySelector('#nested-conversation header button')");
    await passThroughKeys("#nested-conversation header button");
    await run("__df047State.embed(false)");
    const space = async () => {
      for (const type of ["keyDown", "keyUp"]) await call("Input.dispatchKeyEvent", { type, key: " ", code: "Space", windowsVirtualKeyCode: 32 });
    };
    await run("document.querySelector('.vizor-boot-controls button').focus()");
    const initiallyMuted = await run("document.querySelector('.vizor-boot-layer video').muted");
    await space();
    assert.equal(await run("document.querySelector('.vizor-boot-layer video').muted"), !initiallyMuted);
    if (!initiallyMuted) await space();
    await run("localStorage.removeItem('dafeiyu.soul.boot.muted')");
    await run("document.querySelector('.vizor-boot-controls select').focus()");
    assert.equal(await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:' ',code:'Space',bubbles:true,cancelable:true}))"), true);
    assert.equal(await run("!!document.querySelector('.vizor-boot-layer.is-leaving')"), false);
    await escape();
    await wait("!document.querySelector('.vizor-boot-layer')");
    await wait(`document.documentElement.getAttribute('data-dafeiyu-soul-vizor') === 'on' && document.querySelectorAll('.vizor-shell[data-dafeiyu-vizor-shell="1"]').length === 1`, 10000);
    await wait(`document.querySelectorAll('.vizor-shell .jelly-label[data-module]').length === 6`, 10000);
    await delay(2600); // Wait for the last jellyfish to settle.

    const soulHubCheck = await run(`(() => {
      const labels = [...document.querySelectorAll('.vizor-shell .jelly-label[data-module] .jl-name')].map(el => el.childNodes[0]?.textContent?.trim());
      const composerRect = document.querySelector('[data-composer-seat]').getBoundingClientRect();
      return {
        htmlAttr: document.documentElement.getAttribute('data-dafeiyu-soul-vizor'),
        vizorMode: document.querySelector('[data-conversation-content]').getAttribute('data-vizor-mode'),
        labels,
        chromeBg: getComputedStyle(document.getElementById('dsh-desktop-window-chrome')).backgroundColor,
        bodyBg: getComputedStyle(document.body).backgroundColor,
        composerVisible: composerRect.height > 40 && composerRect.bottom <= 805 && composerRect.top > 400,
        composerHeight: Math.round(composerRect.height),
        soulDock: document.querySelector('[data-dfy-soul-dock]')?.getAttribute('data-dfy-soul-dock') ?? null,
        hasTelemetry: !!document.querySelector('.vz-sys-panel'),
        hasWeather: !!document.querySelector('.vz-weather-panel'),
      };
    })()`);
    verify("six_jellyfish_verified", soulHubCheck.labels.length === 6);
    assert.equal(soulHubCheck.htmlAttr, "on");
    assert.equal(soulHubCheck.vizorMode, "workspace");
    for (const expected of ["收件与待办", "能力与扩展", "人脉与频道", "人格与日记", "偏好与系统", "手机与行动"]) {
      assert.ok(soulHubCheck.labels.includes(expected), `Expected customized jellyfish module "${expected}", got: ${JSON.stringify(soulHubCheck.labels)}`);
    }
    assert.notEqual(soulHubCheck.chromeBg, "rgb(241, 243, 247)", "Soul session titlebar must fuse into dark VIZOR theme");
    assert.equal(soulHubCheck.composerVisible, true, "Native DSH composer must float visibly at bottom-center: " + JSON.stringify(soulHubCheck));
    assert.equal(soulHubCheck.soulDock, null, "No legacy Soul dock");
    assert.equal(await run("document.querySelectorAll('[data-dafeiyu-soul-frame] [data-composer-seat] .dfy-dock-btn').length"), 0);
    assert.match(await run("document.querySelector('[data-vizor-search]').textContent"), /Ctrl\+K/);
    assert.equal(soulHubCheck.hasTelemetry, true, "Left SYSTEM NODE telemetry panel must render");
    assert.equal(soulHubCheck.hasWeather, false);
    assert.equal(await run("document.querySelectorAll('.vz-globe-button,.vz-route-view').length"), 0);
    await wait("document.querySelector('.vz-agenda-panel [data-todo=td_mine]') && document.querySelector('[data-conflict=cf_time]') && document.querySelector('[data-matter=mt_today]')");
    assert.equal(await run("document.querySelectorAll('.stage-tools,.legend').length"), 0);
    assert.equal(await run("document.querySelector('[data-matter=mt_older] summary').textContent.includes('今日举行')"), true);
    assert.equal(await run("document.querySelector('[data-matter=mt_cancelled_today] summary').textContent.includes('原定今日 · 已取消')"), true);
    assert.equal(await run("document.querySelector('[data-matter=mt_cancelled_today] summary').textContent.includes('今日举行')"), false);
    assert.equal(await run("document.querySelector('[data-matter=mt_today] summary').textContent.includes('今日更新')"), true);
    assert.equal(await run("!!document.querySelector('[data-matter=mt_past]')"), false);
    await checkTabs(true);
    await checkBack("← 返回 DSH");
    assert.deepEqual(await run("[...document.querySelectorAll('.vizor-header nav button')].map(el=>el.textContent)"), ["01空间","02对话","03小屋"]);
    assert.doesNotMatch(await run("document.querySelector('.vizor-header').innerText"), /重播|有声|静音|原生视图|拓展坞|管理中心/);
    assert.equal(await run("document.querySelectorAll('[data-dfy-soul-dock],.vizor-dock-backdrop,.vizor-header .vz-urgent').length"),0);
    await capture("03-soul-hub");
    assert.deepEqual(await run(`[...document.querySelectorAll('.vz-sys-panel,.agenda-body')].map(el=>getComputedStyle(el).scrollbarWidth)`), ["thin","thin"]);
    await run("document.querySelector('[data-matter=mt_older]').scrollIntoView({block:'nearest'})");
    await capture("03-today-events");
    await run("document.querySelector('.agenda-body').scrollTop=0");
    await run("__df047State.embed(true)");
    await wait("document.querySelector('#embedded .vizor-frame-layer')");
    await delay(350);
    assert.deepEqual(await run(`(() => {
      const el = document.querySelector('#embedded');
      return [getComputedStyle(el).backgroundColor, getComputedStyle(el.querySelector('[data-composer-seat]')).backgroundColor,
        getComputedStyle(el.querySelector('[data-conversation-tabs]')).display,
        getComputedStyle(el).getPropertyValue('--dsw-alias-bg-base').trim(),
        el.hasAttribute('data-dafeiyu-soul-frame'),document.querySelectorAll('[data-dafeiyu-soul-frame=on]').length,
        getComputedStyle(document.querySelector('#main-conversation header')).display, __df047State.toggles];
    })()`), ["rgb(252, 253, 255)", "rgba(255, 255, 255, 0.92)", "block", "", false, 1, "none", 1]);
    assert.deepEqual(await run(`(() => {
      const el = document.querySelector('#nested-conversation');
      const ta = el.querySelector('textarea');
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      ta.value = '';
      ta.dataset.sending = 'true';
      const message = document.createElement('div');
      message.dataset.messageBubble = '';
      el.querySelector('[data-conversation-scroll]').append(message);
      el.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      return [getComputedStyle(el.querySelector('[data-composer-seat]')).backgroundColor,
        getComputedStyle(el.querySelector('[data-conversation-tabs]')).display,
        getComputedStyle(el).getPropertyValue('--dsw-alias-bg-base').trim(),
        getComputedStyle(el.querySelector('[data-conversation-scroll]')).getPropertyValue('--dsw-alias-bg-base').trim(),
        el.hasAttribute('data-dafeiyu-soul-frame')];
    })()`), ["rgba(255, 255, 255, 0.92)", "block", "", "", false]);
    await checkTabs(false, "nested-conversation");
    await checkTabs(false, "embedded");
    await delay(120);
    assert.equal(await run("document.querySelector('[data-dafeiyu-soul-frame=on]').getAttribute('data-vizor-mode')"), "workspace");
    await run("__df047State.embed(false)");
    await wait("!document.querySelector('#embedded') && document.querySelector('[data-dafeiyu-soul-frame=on] .vizor-shell')");
    assert.equal(await run("document.documentElement.dataset.dafeiyuSoulVizor"), "on");
    // C. Check real hit targets and geometry, including 150% scaling in a smaller logical viewport.
    async function checkLayout() {
      const issues = await run(`(() => {
        const issues = [];
        const rect = el => el.getBoundingClientRect();
        const boxes = [...document.querySelectorAll(".vz-sys-panel,.vz-agenda-panel,.vizor-header,.jelly-label,[data-composer-seat],.jelly,.vz-quick")];
        const intersects = (a,b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        for (const [i, el] of boxes.entries()) {
          const a = rect(el);
          if (!a.width || !a.height || a.left < -1 || a.right > innerWidth + 1 || a.bottom > innerHeight + 1) issues.push(el.className + " outside " + JSON.stringify(a));
          for (const other of boxes.slice(i+1)) {
            if (el.matches('.jelly-label') && other.matches('.jelly') || other.matches('.jelly-label') && el.matches('.jelly')) continue;
            if (intersects(a, rect(other))) issues.push(el.className + " vs " + other.className);
          }
        }
        const header = [...document.querySelectorAll('.vizor-header button, .vizor-soul-mood-chip')];
        for (const [i, button] of header.entries()) {
          if (rect(button).right > innerWidth || header.slice(i + 1).some(b => intersects(rect(b),rect(button)))) issues.push(button.innerText);
        }
        return issues;
      })()`);
      assert.deepEqual(issues, []);
      assert.equal(await run("window.devicePixelRatio"), dpi);
    }
    await checkLayout();
    assert.doesNotMatch(await run("document.querySelector('.vizor-header-actions').innerText"), /拓展坞/);
    for (const width of [940,1130]) {
      await resize(width, 760);
      await checkLayout();
      verified.header_widths_verified.push(await run("innerWidth"));
      await capture("03-header-" + width);
    }
    await resize(1280,800);
    if (dpi === 1.5) {
      await call("Emulation.setDeviceMetricsOverride", { width: 1152, height: 720, deviceScaleFactor: dpi, mobile: false });
      await delay(1700);
      await capture("04-hub-150");
      await checkLayout();
      await call("Emulation.setDeviceMetricsOverride", { width: 853, height: 533, deviceScaleFactor: 1.5, mobile: false });
      await delay(1500);
      await capture("04-compact-150");
      await checkLayout();
      const bottomRow = "Math.max(...[...document.querySelectorAll('.jelly-label')].map(e=>e.getBoundingClientRect().bottom))";
      const before = await run(bottomRow);
      await run(`(() => {
        const input = document.querySelector('[data-composer-seat] textarea');
        input.style.height = '122px';
        input.value = ['请核对今天的会议安排','再帮我整理附件','列出待办和冲突'].join(String.fromCharCode(10));
      })()`);
      await wait(bottomRow + " < " + (before - 25));
      await checkLayout();
      assert.equal(await run(`(() => {
        const seat=document.querySelector('[data-composer-seat]');
        const button=seat.querySelector('[aria-label=发送消息]').getBoundingClientRect();
        return button.bottom <= seat.getBoundingClientRect().bottom && button.bottom < innerHeight;
      })()`),true);
      await capture("04-multiline-150");
      await run("__df047State.longGoal=true; document.dispatchEvent(new Event('visibilitychange'))");
      await click(".vizor-agents-toggle");
      await wait("document.querySelector('.ag-view')");
      await delay(650);
      await click(".ag-show-roster");
      await wait("document.querySelector('.ag-side.open')?.textContent.includes('verylongfilename')");
      await capture("07-compact-roster-150");
      await click(".ag-r-row", "打开项目统筹表");
      await wait("document.querySelector('.ag-detail')");
      await delay(450);
      await click(".ag-stop");
      await wait("document.querySelector('.ag-confirm')");
      await run("document.querySelector('.ag-confirm .danger').scrollIntoView({block:'nearest'})");
      assert.equal(await run(`(() => {
        const el = document.querySelector('.ag-confirm .danger'), r = el.getBoundingClientRect();
        return r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)) &&
          document.querySelector('.ag-detail').scrollWidth <= document.querySelector('.ag-detail').clientWidth + 1;
      })()`), true);
      await capture("07-compact-detail-150");
      assert.deepEqual(errors, []);
      await run(`(() => {
        __df047State.longGoal = false;
        const input = document.querySelector('[data-composer-seat] textarea');
        input.style.height = ''; input.value = '';
        document.dispatchEvent(new Event('visibilitychange'));
      })()`);
      await click(".vizor-agents-toggle");
      await call("Emulation.setDeviceMetricsOverride", {width:1280,height:800,deviceScaleFactor:dpi,mobile:false});
      await wait("!document.querySelector('.ag-view')");
      await delay(550);
      await checkLayout();
    }
    const api = async () => (await fetch(base + "/api/dafeiyu/overview?scope=board", authHeaders)).json();
    const field = name => state.ledger.getMatterDetail("mt_today").fields.find(f => f.field_name === name);
    const initialBoard = await api();
    assert.deepEqual(initialBoard.overview.matters.map(m => m.matter_id), ["mt_today"]);
    assert.equal(initialBoard.board_stats.matters, 1);
    assert.equal(initialBoard.agenda_matters.find(m => m.matter_id === "mt_older").agenda_tag, "today_event");
    assert.equal(initialBoard.agenda_matters.find(m => m.matter_id === "mt_cancelled_today").agenda_tag, "today_cancelled");
    assert.equal(initialBoard.evidence.find(e => e.matter_id === "mt_older").fields.find(f => f.field_name === "time").value, "09:30");
    const fill = async (selector, text) => {
      await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select(); })()`);
      await call("Input.insertText", { text });
    };
    const refreshBoard = () => click("[aria-label=刷新看板]");
    const key = (key, code, windowsVirtualKeyCode, modifiers = 0) => call("Input.dispatchKeyEvent",
      { type: "keyDown", key, code, windowsVirtualKeyCode, modifiers });
    const palette = async (text = "") => {
      await key("k","KeyK",75,2);
      await wait("document.querySelector('[aria-label=快速跳转与指令] input')===document.activeElement");
      if (text) {
        await fill(".vz-palette input",text);
        await wait("document.querySelector('.vz-palette [aria-selected=true]')");
      }
    };
    const command = async text => {
      await palette(text);
      await key("Enter","Enter",13);
      await wait("!document.querySelector('.vz-palette')");
    };
    const nativeIdentity = "['[data-conversation-scroll]','[data-composer-seat]','[data-composer-input]'].map(s=>document.querySelector(s))";
    await run("window.nativeNodes=" + nativeIdentity + ";nativeNodes[2].focus()");
    await palette();
    const recent = await run("document.querySelector('.vz-palette').textContent");
    assert.match(recent, /改进大肥鱼主会话的导航统筹/);
    assert.doesNotMatch(recent, /隐藏投影|隐藏标签|隐藏槽位|内部速记|禁入会话/);
    await capture("df050-palette");
    await key("ArrowDown","ArrowDown",40);
    await wait("document.querySelector('.vz-palette [aria-selected=true]')?.textContent.includes('对话流')");
    await key("ArrowUp","ArrowUp",38);
    await escape();
    await wait("document.activeElement===nativeNodes[2]");
    await run("__df047State.urgent=true; window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await wait("document.querySelector('.vz-urgent')?.textContent.includes('3 条提醒')");
    await click(".vz-urgent");
    await wait("document.querySelector('[data-vizor-workspace=inbox] [data-inbox-tab=notices][aria-selected=true]')");
    await run("__df047State.urgent=false; window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await escape();
    await wait("!document.querySelector('[data-vizor-workspace=inbox]') && document.querySelector('.module-browser h1')?.textContent==='收件与待办'");
    await escape();
    await waitMode("workspace");
    await wait("!document.querySelector('.vz-urgent')");
    await click("[data-vizor-search]");
    await wait("document.querySelector('.vz-palette')");
    await escape();
    await waitMode("workspace");
    await command("shouji");
    await wait("document.querySelector('.module-browser h1')?.textContent==='手机与行动'");
    await escape();
    await waitMode("workspace");
    await command("preferences");
    await wait("document.querySelector('.module-browser h1')?.textContent==='偏好与系统'");
    await escape();
    await waitMode("workspace");
    await command("切换启动动画为");
    assert.equal(await run("localStorage.getItem('dafeiyu.soul.boot.muted')"),"1");
    await command("切换启动动画为");
    assert.equal(await run("localStorage.getItem('dafeiyu.soul.boot.muted')"),"0");
    // Restore the unset preference before the independent browser-autoplay fallback scenario.
    await run("localStorage.removeItem('dafeiyu.soul.boot.muted')");
    await command("编辑快捷提问");
    await wait("document.querySelector('.vz-modal button')");
    await click(".vz-modal button","添加提问");
    await wait("document.querySelector('.vz-prompt-row:nth-of-type(4) input')");
    await fill(".vz-prompt-row:nth-of-type(4) input","临时测试");
    await wait("document.querySelector('.vz-prompt-row:nth-of-type(4) input')?.value==='临时测试'");
    await run("window.unsaved=document.querySelector('.vz-prompt-row:nth-of-type(4) input'); unsaved.focus(); true");
    await palette();
    assert.equal(await run("unsaved.isConnected && !!unsaved.closest('[inert]')"),true);
    assert.deepEqual(await run(`['Enter','ArrowDown','Escape','k','Process'].map(key => {
      const e=new KeyboardEvent('keydown',{key,ctrlKey:key==='k',keyCode:229,bubbles:true,cancelable:true});
      document.activeElement.dispatchEvent(e);
      return !e.defaultPrevented && !!document.querySelector('.vz-palette');
    })`),[true,true,true,true,true]);
    await escape();
    await wait("document.activeElement===unsaved && unsaved.value==='临时测试' && !unsaved.closest('[inert]')");
    verify("palette_and_shortcuts_verified", await run("unsaved===document.activeElement && !document.querySelector('.vz-palette')"));
    await capture("df050-restored-prompts");
    await click(".vz-modal button","保存提问");
    await wait("document.querySelectorAll('.vz-quick > div button').length===4");
    assert.equal(await run("JSON.parse(localStorage.getItem('dafeiyu.soul.spacePrefs')).quickPrompts.at(-1)"),"临时测试");
    await command("编辑快捷提问");
    await click(".vz-prompt-row:nth-of-type(4) button");
    await click(".vz-modal button","保存提问");
    await wait("document.querySelectorAll('.vz-quick > div button').length===3");
    await click(".vz-quick > div button","今日");
    await wait("nativeNodes[2]===document.activeElement && nativeNodes[2].value.includes('今日安排')");
    await run("nativeNodes[2].value=''");
    await run("__df047State.mountComposer()");
    const quickClear = "document.querySelector('.vz-quick').getBoundingClientRect().bottom<=nativeNodes[1].getBoundingClientRect().top";
    await wait("document.querySelector('#controlled') && " + quickClear);
    await click(".vz-quick > div button","今日");
    await wait("document.querySelector('#editor-fixture output').textContent==='保留文字 今日安排'");
    assert.deepEqual(await run("[...document.querySelectorAll('#editor-fixture input,#editor-fixture [role=menu] textarea')].map(el=>el.value)"),["搜索内容","菜单","辅助输入"]);
    await run(`(() => {
      __df047State.removeComposer();
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{__df047State.clip=text}}});
      const editor=document.createElement('div');
      editor.id='rich-editor';
      editor.contentEditable='true';
      editor.dataset.lexicalEditor='true';
      editor.textContent='已有内容';
      nativeNodes[1].prepend(editor);
    })()`);
    await wait(quickClear);
    await click(".vz-quick > div button","随便");
    await wait("document.querySelector('#rich-editor').textContent==='已有内容 随便聊聊'");
    await run(`(() => {
      const editor=document.querySelector('#rich-editor');
      editor.addEventListener('input',()=>queueMicrotask(()=>{editor.textContent='撤销写入'}),{once:true});
    })()`);
    await click(".vz-quick > div button","待我");
    await wait("__df047State.clip==='待我处理' && document.querySelector('.vizor-notice')?.innerText.includes('已复制')");
    // Shared [data-composer-input] wrapper with preceding plain text input must still target the rich editor, and clipboard rejection must not throw.
    await run(`(() => {
      nativeNodes[2].removeAttribute('data-composer-input');
      const wrap=document.createElement('div');
      wrap.id='shared-input-wrap';
      wrap.dataset.composerInput='1';
      const aux=document.createElement('input');
      aux.id='aux-plain-text';
      aux.type='text';
      aux.value='前置辅助';
      const rich=document.querySelector('#rich-editor');
      rich.removeAttribute('data-lexical-editor');
      rich.textContent='富文本原值';
      wrap.append(aux, rich);
      nativeNodes[1].prepend(wrap);
    })()`);
    await wait(quickClear);
    await click(".vz-quick > div button","今日");
    await wait("document.querySelector('#rich-editor').textContent==='富文本原值 今日安排'");
    assert.equal(await run("document.querySelector('#aux-plain-text').value"),"前置辅助");
    await run(`(() => {
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw new Error('clipboard denied');}}});
      const rich=document.querySelector('#rich-editor');
      rich.addEventListener('input',()=>queueMicrotask(()=>{rich.textContent='保持原样'}),{once:true});
    })()`);
    await click(".vz-quick > div button","随便");
    await wait("document.querySelector('.vizor-notice')?.innerText.includes('手动复制')");
    verify("composer_verified", await run("document.querySelector('#rich-editor').textContent==='保持原样' && document.querySelector('#aux-plain-text').value==='前置辅助'"));
    await run(`(() => {
      document.querySelector('#shared-input-wrap')?.remove();
      nativeNodes[2].dataset.composerInput='1';
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{__df047State.clip=text}}});
    })()`);
    await click(".vizor-notice button");
    await click("[data-vizor-voice-trigger]");
    assert.match(await run("document.querySelector('.vz-voice').textContent"), /路线 A.*VAD.*ASR\/TTS/);
    for (const [text,state] of [["待机","idle"],["聆听","listening"],["思考","thinking"],["说话","speaking"]]) {
      await click(".vz-voice button", text);
      await wait("document.querySelector('.vizor-silk-background').dataset.silkState==='" + state + "'");
      await capture("df050-voice-" + state);
    }
    await escape();
    await wait("!document.querySelector('.vz-voice') && document.querySelector('.vizor-silk-background').dataset.silkState==='idle'");
    verify("voice_preview_verified", await run("document.querySelector('.vizor-silk-background').dataset.silkState==='idle'"));
    await command("隐藏左翼");
    await wait("!document.querySelector('.vz-sys-panel') && document.querySelector('.vz-agenda-panel')");
    const leftOff = await run("__df047State.polls.hardware");
    await delay(2150);
    assert.equal(await run("__df047State.polls.hardware"),leftOff);
    await checkLayout();
    await capture("df050-left-off");
    await command("隐藏右翼");
    await wait("!document.querySelector('.vz-agenda-panel,.vz-sys-panel')");
    const off = await run("__df047State.polls");
    await run("window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await delay(500);
    assert.deepEqual(await run("__df047State.polls"),off);
    assert.deepEqual(await run("__df047State.timers()"),dockTimers);
    await checkLayout();
    verify("rail_preferences_verified", await run("!document.querySelector('.vz-sys-panel,.vz-agenda-panel')"));
    await capture("df050-both-off");
    await command("显示左翼");
    await wait("document.querySelector('.vz-sys-panel') && !document.querySelector('.vz-agenda-panel')");
    await delay(600);
    await checkLayout();
    await command("显示右翼");
    await wait("document.querySelector('.vz-agenda-panel')");
    await delay(650);
    await checkLayout();
    await run("__df047State.failOverview=true");
    await refreshBoard();
    await wait("document.querySelector('.vz-alert details')");
    await click(".vz-alert summary");
    assert.match(await run("document.querySelector('.vz-alert code').textContent"), /今日速览/);
    await refreshBoard();
    await delay(200);
    await click("[data-vizor-dev-trigger]");
    await wait("document.querySelector('[aria-label=开发者与诊断] article')?.textContent.includes('×2')");
    assert.equal(await run("document.querySelectorAll('[aria-label=开发者与诊断] article').length"),1);
    await capture("df050-dev-drawer");
    await run("window.devDrawer=document.querySelector('[aria-label=开发者与诊断]');true");
    await palette();
    await escape();
    await wait("devDrawer.isConnected && !devDrawer.closest('[inert]')");
    await click(".vz-modal button","清空");
    await wait("!document.querySelector('.vz-modal article')");
    await run("window.storageWrite=Storage.prototype.setItem;Storage.prototype.setItem=()=>{throw Error('synthetic unavailable storage')};true");
    await click(".vz-modal button","最终纯净预览");
    await wait("!document.querySelector('[data-vizor-dev-trigger],.vz-modal,.vz-alert details') && document.querySelector('.vz-alert')");
    assert.doesNotMatch(await run("document.querySelector('.vz-alert').textContent"),/offline|synthetic|详情|Error/);
    await run("__df047State.failOverview=false");
    await refreshBoard();
    await wait("!document.querySelector('.vz-alert')");
    await delay(450);
    await capture("df050-clean");
    await click("[data-vizor-voice-trigger]");
    assert.equal(await run("document.querySelectorAll('.vz-voice .vz-actions button').length"),0);
    await escape();
    await click(".vizor-agents-toggle");
    await wait("document.querySelector('.ag-r-row')");
    assert.equal(await run("document.querySelector('.ag-view').innerText.includes(__df047State.soulSessionId)"),false);
    await click(".ag-r-row","整理资料");
    await wait("document.querySelector('.ag-log')?.textContent.includes('工具暂时没有完成')");
    assert.doesNotMatch(await run("document.querySelector('.ag-view').innerText"),/synthetic-raw|assistant-1|Error/);
    await escape();
    await run("Storage.prototype.setItem=window.storageWrite;true");
    await palette("开发者");
    assert.equal(await run("document.querySelectorAll('.vz-palette [role=option]').length"),1);
    await key("Enter","Enter",13);
    await wait("document.querySelector('[data-vizor-dev-trigger]')");
    verify("dev_modes_verified", await run("localStorage.getItem('dafeiyu.soul.devMode')==='true'"));
    for (const [name, sel, expected, parentTitle] of [
      ["待审记忆", "[data-vizor-workspace=inbox] h2", "待你处理", "收件与待办"],
      ["未读通知", "[data-vizor-workspace=inbox] h2", "桌面通知", "收件与待办"],
    ]) {
      await click(".vz-agenda-panel footer button", name);
      await wait(`document.querySelector('${sel}')?.textContent===${JSON.stringify(expected)}`);
      await escape();
      await wait(`!document.querySelector('${sel}') && document.querySelector('.module-browser h1')?.textContent===${JSON.stringify(parentTitle)}`);
      await escape();
      await waitMode("workspace");
    }
    await wait("document.querySelector('[data-todo=td_mine]')");
    assert.equal(await run(nativeIdentity + ".every((el,i)=>el===nativeNodes[i])"),true);
    const decisionCount = () => state.db.runInTransaction(tx => tx.prepare("SELECT count(*) n FROM brain_owner_decisions WHERE matter_id='mt_today'").get().n);
    const postCount = name => run(`__df047State.posts.filter(p=>p.endsWith('/${name}')).length`);
    await click("[data-todo=td_mine] summary");
    await wait("document.querySelector('[data-todo=td_mine] details[open]')");
    await click("[data-todo=td_mine] [data-action=complete]");
    await wait("!document.querySelector('[data-todo=td_mine]')");
    assert.equal((await api()).board_todos.find(t => t.todo_id === "td_mine").status, "done");
    // P1-07: POST writes done to SQLite then times out while refresh also fails -> card stays locked until refresh succeeds!
    await run("__df047State.timeoutAfterWrite=true; __df047State.failOverview=true");
    await click("[data-todo=td_timeout] [data-action=complete]");
    await wait("document.querySelector('[data-todo=td_timeout][data-uncertain=\"1\"] [data-action=dismiss]')?.disabled === true");
    assert.equal((await api()).board_todos.find(t => t.todo_id === "td_timeout").status, "done");
    await run("__df047State.timeoutAfterWrite=false; __df047State.failOverview=false");
    await refreshBoard();
    await wait("!document.querySelector('[data-todo=td_timeout]') && document.querySelector('[data-todo=td_team]')");
    assert.equal(await run("!!document.querySelector('.vz-agenda-panel > [role=alert]')"), false);
    assert.equal((await api()).board_todos.find(t => t.todo_id === "td_timeout").status, "done");
    const posts = await postCount("todo-action");
    await run(`(() => {
      __df047State.delayBoard = true;
      const button = document.querySelector('[data-todo=td_team] [data-action=claim]');
      button.click(); button.click();
    })()`);
    await wait("!document.querySelector('[data-action=claim]')");
    await wait("__df047State.releaseBoard && document.querySelector('[data-todo=td_team] [data-action=dismiss]').disabled");
    assert.equal(await postCount("todo-action"), posts + 1);
    assert.equal((await api()).board_todos.find(t => t.todo_id === "td_team").ownership, "mine");
    await run("__df047State.delayBoard=false; __df047State.releaseBoard()");
    await wait("!document.querySelector('[data-action=dismiss]').disabled");
    await click("[data-todo=td_team] [data-action=dismiss]");
    await wait("!document.querySelector('[data-todo=td_team]')");
    assert.equal((await api()).board_todos.find(t => t.todo_id === "td_team").status, "dismissed");
    await click("[data-conflict=cf_time] summary");
    await click("[data-conflict=cf_time] button", "选用");
    await wait("document.querySelector('[data-conflict=cf_time] input').value === '15:00'");
    // A poll replaces the source list. The old candidate must not survive.
    reopen("cf_time", "start_time", [ref, { ...ref, record_id:"r-2" }]);
    await refreshBoard();
    await wait("!document.querySelector('[data-conflict=cf_time]').open && !document.querySelector('[data-conflict=cf_time] input').value");
    await click("[data-conflict=cf_time] summary");
    const invalid = async (scope, text, submit, expected) => {
      const before = await postCount("decisions");
      await fill(scope + " input", text);
      await click(scope + " button", submit);
      await wait(`document.querySelector('${scope} [role=alert]')?.textContent.includes('${expected}')`);
      assert.equal(await postCount("decisions"), before);
    };
    await invalid("[data-conflict=cf_time]", "99:99", "确认决定", "有效时间");
    await click("[data-conflict=cf_time] button", "选用");
    await run("document.querySelector('[data-conflict=cf_time] input').focus()");
    assert.equal(await run("getComputedStyle(document.activeElement).outlineColor"), "rgba(155, 208, 232, 0.82)");
    await capture("05-confirm");
    await click("[data-conflict=cf_time] button", "确认决定");
    await wait("!document.querySelector('[data-conflict=cf_time]')");
    assert.equal((await api()).open_conflicts.length, 0);
    assert.equal(field("start_time").confidence_level, "owner_confirmed");
    assert.equal(field("start_time").value, "15:00");
    const firstRef = field("start_time").source_ref.record_id;
    assert.equal(decisionCount(), 1);
    reopen("cf_time");
    await refreshBoard();
    await click("[data-conflict=cf_time] summary");
    await fill("[data-conflict=cf_time] input", "16:30");
    await click("[data-conflict=cf_time] button", "确认决定");
    await wait("!document.querySelector('[data-conflict=cf_time]')");
    assert.equal(field("start_time").value, "16:30");
    assert.notEqual(field("start_time").source_ref.record_id, firstRef);
    assert.equal(decisionCount(), 2);
    reopen("cf_status", "status");
    await refreshBoard();
    await click("[data-conflict=cf_status] summary");
    await invalid("[data-conflict=cf_status]", "挂起", "确认决定", "状态仅限");
    await fill("[data-conflict=cf_status] input", "进行中");
    await click("[data-conflict=cf_status] button", "确认决定");
    await wait("!document.querySelector('[data-conflict=cf_status]')");
    assert.equal(field("status").value, "active");
    reopen("cf_entry", "entry_time", [field("start_time").source_ref]);
    await refreshBoard();
    await click("[data-conflict=cf_entry] summary");
    assert.match(await run("document.querySelector('[data-conflict=cf_entry]').innerText"), /开始时间 16:30/);
    await fill("[data-conflict=cf_entry] input", "16:00");
    await click("[data-conflict=cf_entry] button", "确认决定");
    await wait("!document.querySelector('[data-conflict=cf_entry]')");
    assert.equal(field("entry_time").value, "16:00");
    await click("[data-matter=mt_today] summary");
    await click("[data-matter=mt_today] button", "修正");
    for (const [key, value, error] of [["date","2026-02-30","真实日期"],["start_time","24:00","有效时间"],["entry_time","99:99","有效时间"]]) {
      await run(`(() => {
        const select = document.querySelector('[data-matter=mt_today] select');
        select.value = '${key}'; select.dispatchEvent(new Event('change', {bubbles:true}));
      })()`);
      await invalid("[data-matter=mt_today]", value, "保存修正", error);
      if (key === "date") await capture("06-invalid-date");
    }
    await click("[data-matter=mt_today] button", "取消");
    for (const value of ["第二会议室", "第三会议室"]) {
      await click("[data-matter=mt_today] button", "修正");
      await run("document.querySelector('[data-matter=mt_today] input').select()");
      await call("Input.insertText", { text: value });
      await capture("06-correction");
      await click("[data-matter=mt_today] button", "保存修正");
      await wait(`document.querySelector('[data-matter=mt_today] summary').innerText.includes('${value}')`);
      assert.equal(field("location").value, value);
    }
    assert.equal(decisionCount(), 6);

    // All 4 assistant origins: Hub, plain Branch, Detail (plus single-layer Esc), and Chat (below).
    for (const close of [".vizor-entry > button:first-child", ".ag-crumbs .crumb-back"]) {
      await click(".vizor-agents-toggle");
      await wait("document.querySelector('.ag-crumbs .crumb-back')?.ariaLabel==='返回空间'");
      await checkBack("← 返回空间");
      await click(close);
      await wait("!document.querySelector('.ag-view')");
      await checkBack("← 返回 DSH");
    }
    await click(".jelly-label[data-module=concepts]");
    for (const close of [".vizor-entry > button:first-child", ".ag-crumbs .crumb-back"]) {
      await click(".vizor-agents-toggle");
      await wait("document.querySelector('.ag-crumbs .crumb-back')?.ariaLabel==='返回能力与扩展'");
      await checkBack("← 返回能力与扩展");
      await click(close);
      await wait("!document.querySelector('.ag-view') && !document.querySelector('.analysis-wrap')");
      await checkBack("← 返回空间");
    }
    await click(".fan-item", "Soul 隔离预设");
    await wait("document.querySelector('.analysis-wrap')");
    for (const close of [".vizor-entry > button:first-child", ".ag-crumbs .crumb-back", "escape"]) {
      await click(".vizor-agents-toggle");
      await wait("document.querySelector('.ag-crumbs .crumb-back')?.ariaLabel==='返回能力与扩展'");
      await checkBack("← 返回能力与扩展");
      if (close === "escape") {
        await run("__df047State.hero(true)");
        await wait("document.querySelector('[data-home-whale]')");
        await run("__df047State.hero(false)");
        await wait("!document.querySelector('[data-home-whale]') && document.querySelector('.ag-view')");
        await click(".ag-r-row", "整理资料");
        await click(".ag-stop");
        await wait("document.querySelector('.ag-confirm')");
        await escape();
        await wait("!document.querySelector('.ag-confirm') && document.querySelector('.ag-view .ag-detail')");
        verify("assistant_escape_verified", await run("!!document.querySelector('.ag-detail') && !document.querySelector('.ag-confirm')"));
        await escape();
      } else await click(close);
      await wait("!document.querySelector('.ag-view') && document.querySelector('.analysis-wrap')?.offsetHeight>0");
      await checkBack("← 返回能力与扩展");
    }
    await click(".vizor-entry > button:first-child");
    await backToHub();

    // D. Excluded sessions are rejected before subscribing, including their descendants.
    await wait("document.querySelector('.vizor-agents-toggle').textContent.includes('2 个助手忙碌')");
    await click(".vizor-agents-toggle");
    await wait("document.querySelectorAll('.ag-r-row').length === 4");
    const observed = await run("[...new Set(__df047State.observed)].sort()");
    assert.deepEqual(observed, [soulSessionId, "assistant-1", "queued"].sort());
    verified.summary_sessions_observed = observed.filter(id => ![soulSessionId, "assistant-1", "queued"].includes(id)).length;
    const roster = await run("document.querySelector('.ag-view').innerText");
    assert.match(roster, /大肥鱼 · 主助理/);
    assert.match(roster, /整理资料/);
    assert.doesNotMatch(roster, /group[_-]notes|coord|速记|精炼|隐藏投影|隐藏派生|另一主会话派发|其他会话助手|不应出现/);
    assert.match(roster, /独立手机任务 · 打开项目统筹表查日程/);
    await delay(800);
    await capture("07-assistants");
    await click(".ag-r-row","整理资料");
    await wait("document.querySelector('.ag-log')?.textContent.includes('本轮执行失败')");
    assert.doesNotMatch(await run("document.querySelector('.ag-view').innerText"),/synthetic-raw/);
    await click(".ag-back");
    await click(".ag-r-row", "等待派发");
    await wait("document.querySelector('.ag-stop')?.disabled");
    await run("window.agentDetail=document.querySelector('.ag-detail');true");
    await palette();
    await escape();
    await wait("agentDetail.isConnected && !agentDetail.closest('[inert]')");
    await click(".ag-back");
    await run("__df047State.failActivities=true; document.dispatchEvent(new Event('visibilitychange'))");
    await wait("document.querySelector('.ag-live-note').textContent.includes('暂时无法刷新')");
    await run("__df047State.failActivities=false; document.dispatchEvent(new Event('visibilitychange'))");
    await wait("!document.querySelector('.ag-live-note').textContent.includes('暂时无法刷新')");
    await click(".ag-r-row", "打开项目统筹表");
    await run("__df047State.requestOnly=true; __df047State.delayCancel=true");
    await click(".ag-stop");
    await click(".ag-confirm button", "确认中止");
    await wait("__df047State.releaseCancel");
    // P1-06: switching to another assistant while cancel is in-flight must NOT bleed receipt onto the other card!
    await click(".ag-back");
    await click(".ag-r-row", "整理资料");
    await run("__df047State.delayCancel=false; __df047State.releaseCancel()");
    await delay(250);
    assert.equal(await run("document.querySelector('.ag-actions').textContent.includes('已提交停止请求')"), false);
    await click(".ag-back");
    await click(".ag-r-row", "打开项目统筹表");
    await wait("document.querySelector('.ag-actions').textContent.includes('已提交停止请求')");
    await run("__df047State.requestOnly=false");
    await click(".ag-stop");
    await click(".ag-confirm button", "确认中止");
    await wait("document.querySelector('.vizor-agents-toggle').textContent.includes('1 个助手忙碌')");
    await wait("document.querySelector('.ag-actions').textContent.includes('已取消')");
    await run("__df047State.mainRunning=true; __df047State.idleChildren=true");
    await wait("document.querySelector('.vizor-agents-toggle').textContent.includes('主助理处理中')");
    assert.equal(state.db.runInTransaction(tx => tx.prepare("SELECT status FROM plugin_activity_tasks WHERE task_id='activity-probe'").get().status), "cancelled");
    await escape();
    await wait("!document.querySelector('.ag-view')");

    // E. Real mouse hits on both the label and body, including unselected branch shortcuts.
    const panelBack = "[data-soul-navigation] button";
    const checkPanel = async tab => {
      await wait(`document.querySelector('.dfy-root[data-tab=${tab}]') && !document.documentElement.hasAttribute('data-dafeiyu-soul-vizor')`);
      await wait("!document.querySelector('#dafeiyu-room-transition')");
      assert.equal(await run("document.querySelectorAll('[data-soul-navigation] button').length"), 1);
      await checkBack("← 返回空间", panelBack);
      assert.equal(await run("document.querySelectorAll('.vizor-boot-layer,.vizor-return-actions,.vizor-overlay-root').length"), 0);
      assert.equal(await run("getComputedStyle(document.body).backgroundColor"), "rgb(248, 249, 251)");
    };
    const label = id => `.jelly-label[data-module=${id}]`;
    const body = id => `.jelly:has(+ ${label(id)})`;
    const branch = async (id, title, item, selector = label(id)) => {
      await click(selector);
      await waitMode("branch");
      await wait(`document.querySelector('.module-browser h1')?.textContent === '${title}' &&
        document.querySelector('.module-search input')?.value === '' &&
        [...document.querySelectorAll('.fan-item')].some(b => b.style.opacity === '1' && b.textContent.includes('${item}'))`);
      await wait("document.querySelector('.scene[data-motion-settled=\"1\"]')");
      await checkBack("← 返回空间");
      await checkTabs(true);
      assert.deepEqual(await run(`[...document.querySelectorAll('.jelly, .jelly-label')].map(b => {
        const r=b.getBoundingClientRect();
        return !b.inert && getComputedStyle(b).pointerEvents === 'auto' && b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      })`), Array(12).fill(true), title);
      assert.equal(await run("document.querySelector('[data-conversation-scroll]').offsetHeight"), 0);
    };
    const patchSettings = async body => {
      const res = await fetch(base + "/api/dafeiyu/settings", {
        method: "POST",
        headers: { ...authHeaders.headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 200);
    };
    await patchSettings({ soul: { tool_permissions: { dispatch_activities: false } } });
    await branch("concepts", "能力与扩展", "Soul 隔离预设");
    await click(".fan-item", "Soul 隔离预设");
    await wait("document.querySelector('.analysis-wrap [data-persona-panel=soul-preset] [data-preset-perm=manage_todos] b')?.textContent === '已开启'");
    // P1-1: Verify ALL FIVE real tool_permissions from backend settings (mixed on/off!) AND stale degradation on refresh failure!
    assert.deepEqual(await run(`Object.fromEntries([...document.querySelectorAll('[data-preset-perm]')].map(el => [el.dataset.presetPerm, el.querySelector('b')?.textContent]))`), {
      manage_todos: "已开启",
      manage_conversations: "已开启",
      ack_gaps: "已开启",
      confirm_decisions: "已开启",
      dispatch_activities: "只读保护",
    });
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings') && (!init?.method || init.method === 'GET')) {
          window.fetch = orig;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-persona-panel=soul-preset] [aria-label="刷新Soul 隔离预设"]');
    await wait("document.querySelector('[data-persona-panel=soul-preset] .vz-alert') && document.querySelector('[data-preset-perm=manage_todos] b')?.textContent === '状态未知'");
    // P2-A: Dismissing the error banner MUST keep stale permissions marked '状态未知' until a successful readback!
    await click('[data-persona-panel=soul-preset] .vz-alert [aria-label=关闭提示]');
    await wait("!document.querySelector('[data-persona-panel=soul-preset] .vz-alert')");
    assert.equal(await run("document.querySelector('[data-preset-perm=manage_todos] b')?.textContent"), "状态未知", "P2-A: dismissing error banner must not resurrect stale cached permissions");
    await patchSettings({ soul: { tool_permissions: { dispatch_activities: true } } });
    await click('[data-persona-panel=soul-preset] [aria-label="刷新Soul 隔离预设"]');
    await wait("document.querySelector('[data-preset-perm=dispatch_activities] b')?.textContent === '已开启'");
    await checkBack("← 返回能力与扩展");
    await capture("04-plugin-detail");
    // P2-3: Clicking top back button from Level 3 -> Level 2 restores focus to the original .fan-item!
    await click(".vizor-entry > button:first-child");
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.module-browser h1')?.textContent==='能力与扩展'");
    assert.equal(await run("document.activeElement?.dataset?.itemId"), "concepts:soul-preset", "P2-3: clicking top back must restore focus to concepts:soul-preset");
    await backToHub();
    await wait("document.querySelector('.jelly-label[data-module=concepts]').style.opacity==='1'");
    await branch("concepts", "能力与扩展", "Soul 隔离预设", body("concepts"));
    await fill(".module-search input", "Soul 隔离预设");
    await click(".fan-item", "Soul 隔离预设");
    await wait("document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
    await checkBack("← 返回能力与扩展");
    await click(".vizor-entry > button:first-child");
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");
    await branch("ideas", "人格与日记", "大肥鱼人格与节律");
    assert.equal(await run("!!document.querySelector('.analysis-wrap')"), false);
    await branch("methods", "人脉与频道", "QQ 频道与策略");
    verify("branch_switch_verified", await run("document.querySelector('.module-browser h1')?.textContent==='人脉与频道' && [...document.querySelectorAll('.fan-item')].some(b => b.textContent.includes('微信频道与策略'))"));
    await capture("04-branch-switch");
    await branch("works", "收件与待办", "待你处理", body("works"));
    await branch("agents", "手机与行动", "备用机系统通知");
    assert.equal(await run("!!document.querySelector('#dafeiyu-room-transition')"),false);
    await branch("drafts", "偏好与系统", "模型与路由");
    if (dpi === 1.5) {
      await call("Emulation.setDeviceMetricsOverride", {width:853,height:533,deviceScaleFactor:dpi,mobile:false});
      await delay(300);
      await branch("concepts", "能力与扩展", "Soul 隔离预设");
      await capture("04-compact-branch");
    }
    const checkShortcuts = async () => {
      const issues = await run(`(() => {
        const targets=[...document.querySelectorAll('.jelly,.jelly-label')];
        const top = document.querySelector('.analysis-wrap') || document.querySelector('.vz-module-stage') || document.querySelector('.module-browser');
        const boxes=targets.map(el=>el.getBoundingClientRect());
        return targets.flatMap((el,i)=>{
          const r=boxes[i], css=getComputedStyle(el);
          const overlaps=boxes.some((b,k)=>k!==i && r.left<b.right && b.left<r.right && r.top<b.bottom && b.top<r.bottom);
          return !overlaps && r.width>0 && r.left>=0 && r.right<=innerWidth && r.bottom<=top.getBoundingClientRect().top &&
            !el.inert && css.pointerEvents==='auto' && css.visibility==='visible' && Number(css.opacity)>.5 &&
            el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)) ? [] : [[el.ariaLabel,r.toJSON()]];
        });
      })()`);
      assert.deepEqual(issues, []);
      assert.equal(await run("document.querySelectorAll('.jelly-label').length"), 6);
    };
    for (const height of [720,533]) {
      await resize(710,height);
      await branch("concepts", "能力与扩展", "Soul 隔离预设");
      await checkShortcuts();
      await click(".fan-item", "Soul 隔离预设");
      await wait("document.querySelector('.analysis-wrap')?.offsetHeight>0");
      await wait("document.querySelector('.analysis-wrap')?.contains(document.activeElement)");
      await checkShortcuts();
      await capture("04-narrow-detail-" + height);
      assert.equal(await run(`(() => {
        document.querySelector('.vizor-header nav button:nth-child(3)').click();
        const layer=document.getElementById('dafeiyu-room-transition');
        layer?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
        return !!layer && !layer.isConnected;
      })()`),true);
      await branch("methods", "人脉与频道", "QQ 频道与策略");
      await branch("ideas", "人格与日记", "大肥鱼人格与节律", body("ideas"));
      await checkShortcuts();
      if (height <= 560) {
        await wait("document.querySelector('.fan-track').offsetHeight>0 && document.querySelector('.fan-item:last-child').inert");
        const point = await run(`(() => {
          const r=document.querySelector('.fan-item').getBoundingClientRect();
          return {x:r.x+100,y:r.y+20};
        })()`);
        await call("Input.dispatchMouseEvent", {type:"mouseWheel", ...point, deltaX:0, deltaY:1800});
        await wait("document.querySelector('.fan-item:last-child').style.opacity==='1'");
      } else {
        // Reclaiming the collapsed conversation <header> height allows all 7 items to fit cleanly at 710x720 without scrolling.
        await wait("document.querySelector('.fan-item:last-child').style.opacity==='1' && !document.querySelector('.fan-item:last-child').inert");
      }
      verified.narrow_heights_verified.push(await run("innerHeight"));
      await capture("04-narrow-tail-" + height);
      await click(".fan-item:last-child");
      await wait("document.querySelector('.analysis-wrap')?.offsetHeight>0");
      await checkShortcuts();
      await branch("drafts", "偏好与系统", "模型与路由");
      await branch("works", "收件与待办", "待你处理");
      await checkShortcuts();
      await capture("df051-narrow-inbox-" + height);
      await run("__df047State.hero(true)");
      await wait("document.querySelector('[data-home-whale]')");
      await run("__df047State.hero(false)");
      await wait("!document.querySelector('[data-home-whale]')");
      await waitMode("branch");
      await checkShortcuts();
    }
    await resize(1280,800);
    assert.equal(await run("document.querySelectorAll('.home-stage .crumbs').length"), 0, "DF-056: redundant jellyfish-space .crumbs must be removed");
    await click(".vizor-entry > button:first-child", "返回空间");
    await waitMode("workspace");
    await wait("document.querySelector('.jelly-label[data-module=concepts]').style.opacity==='1'");
    await branch("concepts", "能力与扩展", "Soul 隔离预设");
    const priorPanels = await run("__df047State.selectedPanels.length");
    // Send the selection notification before React changes the frame. Even an immediate return must cancel.
    assert.deepEqual(await run(`(() => {
      const button=document.querySelector('.vizor-header nav button:nth-child(3)');
      button.focus(); button.click();
      const focused=document.activeElement.id;
      __df047State.selectOnly('work-other');
      const removed=!document.getElementById('dafeiyu-room-transition');
      __df047State.selectOnly(__df047State.soulSessionId);
      return [focused,removed];
    })()`), ["dafeiyu-room-transition",true]);
    await delay(210);
    assert.equal(await run("__df047State.selectedPanels.length"), priorPanels);
    await run("__df047State.embed(true)");
    await wait("document.querySelector('#nested-conversation header button')");
    assert.deepEqual(await run(`(() => {
      const button=document.querySelector('.vizor-header nav button:nth-child(3)');
      button.focus(); button.click();
      const event = new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});
      const childEvent = new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});
      document.querySelector('#nested-conversation header button').dispatchEvent(childEvent);
      document.activeElement.dispatchEvent(event);
      return [childEvent.defaultPrevented,event.defaultPrevented,document.activeElement===button,!!document.getElementById('dafeiyu-room-transition')];
    })()`), [false,true,true,false]);
    await run("__df047State.embed(false)");
    await delay(210);
    await waitMode("branch");
    assert.equal(await run("__df047State.selectedPanels.length"), priorPanels);
    const openWorkbenchPanel = async () => {
      await run("__df047State.setHostSettings(true)");
      await wait("document.querySelector('#host-settings-entry button')");
      await click("#host-settings-entry button", "模型与提醒设置");
      await run("__df047State.setHostSettings(false)");
    };
    await run("__df047State.failPanel=true");
    await openWorkbenchPanel();
    await wait("__df047State.panelErrors===1");
    await run("__df047State.failPanel=false");
    await waitMode("branch");
    await branch("drafts", "偏好与系统", "模型与路由");
    await click(".vizor-header nav button","小屋");
    await wait("document.querySelector('body > #dafeiyu-room-transition')?.textContent.includes('BEDROOM')");
    assert.equal(await run("!!document.querySelector('.jelly-label[data-module=agents].active')"), false);
    await run("document.querySelector('.vizor-header nav button:nth-child(3)')?.click()");
    await delay(110);
    verify("room_transition_verified", await run("!!document.querySelector('#dafeiyu-room-transition')"));
    await capture("05-bedroom-transition");
    const roomReady = async () => {
      await waitMode("room");
      await wait("!document.querySelector('#dafeiyu-room-transition') && document.querySelector('.vz-room iframe')?.contentDocument?.documentElement?.dataset.vizorRoom==='on'");
      assert.equal(await run("document.querySelectorAll('.home-stage,.vz-agenda-panel,.vz-sys-panel').length"),0);
      assert.equal(await run("document.querySelector('[data-conversation-scroll]').offsetHeight"),0);
      await checkBack("← 返回空间");
    };
    await roomReady();
    assert.equal(await run("__df047State.selectedPanels.length"), priorPanels);
    const beforeRoom = await run("__df047State.polls");
    await delay(950);
    await capture("df050-room");
    assert.deepEqual(await run("__df047State.polls"),beforeRoom);
    assert.equal(await run("document.querySelector('.vz-room iframe').contentWindow.__roomDebug().errors.length"),0);
    const behaviors = async () => (await fetch(base + "/api/dafeiyu/feiyu-room/api/behaviors",authHeaders)).json();
    const originalBehavior = (await behaviors()).config;
    await click(".vz-room-trigger");
    await wait("document.querySelector('.vz-room-settings [data-room-quick]')");
    await capture("df050-room-settings");
    assert.equal(await run("document.querySelectorAll('[data-room-fixed=light],[data-quick=lamp]').length"),2);
    assert.match(await run("document.querySelector('[data-quick=today]').textContent"),/发送主会话指令/);
    await click("[data-room-fixed=journal]");
    const roomDoc = "document.querySelector('.vz-room iframe').contentDocument";
    const insideDiary = roomDoc + ".querySelector('#drawer.journal:not([hidden])')";
    await wait(insideDiary + " && document.activeElement===document.querySelector('.vz-room iframe')");
    await run("document.querySelector('.vizor-header nav button:nth-child(3)').focus()");
    await escape();
    await wait(roomDoc + ".querySelector('#drawer').hidden && document.querySelector('.vz-room-trigger')");
    await waitMode("room");
    await click(".vz-room-trigger");
    await wait("document.querySelector('.vz-room-settings [data-room-quick]')");
    await fill("[data-room-quick=work] input","   ");
    await click(".vz-room-settings button","保存并立即生效");
    await wait("document.querySelector('.vz-room-settings [role=alert]')");
    assert.equal(await run("document.querySelector('[data-room-quick=work] input').value"),"   ");
    await fill("[data-room-quick=work] input",originalBehavior.quick_actions[0].label);
    await click(".vz-room-settings fieldset > label input");
    await click(".vz-room-settings button","新增快捷按钮");
    await click(".vz-room-settings button","新增自动规则");
    await wait("document.querySelectorAll('[data-room-quick]').length===7 && document.querySelectorAll('[data-room-rule]').length===10");
    await run("__df047State.holdBehavior=true; __df047State.lostBehavior=true");
    await click(".vz-room-settings button","保存并立即生效");
    await wait("__df047State.releaseBehavior");
    await escape();
    await wait("!document.querySelector('.vz-room-settings')");
    await click(".vz-room-trigger");
    await wait("document.querySelector('.vz-room-settings footer button')?.disabled");
    assert.equal(await run("__df047State.behaviorWrites"),2);
    await run("__df047State.releaseBehavior()");
    await wait("document.querySelector('.vz-room-settings [role=status]')?.textContent.includes('已重新核对，行为已保存')");
    const savedBehavior = (await behaviors()).config;
    assert.equal(savedBehavior.auto_sync,!originalBehavior.auto_sync);
    assert.equal(savedBehavior.quick_actions.at(-1).label,"新动作");
    assert.equal(savedBehavior.auto_rules.at(-1).start_hhmm,"13:00");
    // Close while saving, let save finish while closed, then reopen while GET is held: first frame must not show stale config or saved status.
    await run("__df047State.holdBehavior=true; __df047State.releaseBehavior=null");
    await click(".vz-room-settings button","保存并立即生效");
    await wait("__df047State.releaseBehavior");
    await escape();
    await wait("!document.querySelector('.vz-room-settings')");
    await run("__df047State.releaseBehavior()");
    await delay(120);
    await run("__df047State.holdBehaviorRead=true; __df047State.releaseBehaviorRead=null");
    await click(".vz-room-trigger");
    await wait("document.querySelector('.vz-room-settings') && __df047State.releaseBehaviorRead");
    assert.equal(await run("document.querySelectorAll('.vz-room-settings [data-room-quick], .vz-room-settings [role=status]').length"),0);
    await run("__df047State.releaseBehaviorRead()");
    await wait("document.querySelectorAll('[data-room-quick]').length===7 && document.querySelectorAll('[data-room-rule]').length===10");
    // Opening Assistants from top header while room settings is open must dismiss room settings so visual z-index and Escape order stay consistent.
    await click(".vizor-agents-toggle");
    await wait("!document.querySelector('.vz-room-settings') && !!document.querySelector('.ag-view')");
    await escape();
    await wait("!document.querySelector('.ag-view') && !document.querySelector('.vz-room-settings')");
    await waitMode("room");
    await click(".vz-companion button","聊一句");
    await fill(".vz-companion input","今天想在家里做点什么？");
    await click(".vz-companion button","发送");
    await wait("document.querySelector('.vz-reply')?.textContent.includes('vizor-probe-reply')",15000);
    const message = state.db.runInTransaction(tx => tx.prepare("SELECT request_id,reply_text FROM plugin_panel_messages WHERE request_id LIKE 'room-%'").get());
    assert.match(message.request_id,/^room-[0-9a-f-]{36}$/);
    assert.match(message.reply_text,/vizor-probe-reply/);
    assert.equal(await run(`(() => {
      const iframe=document.querySelector('.vz-room iframe'), scene=iframe.contentDocument.querySelector('#scene').getBoundingClientRect();
      return document.querySelector('.vz-companion form').getBoundingClientRect().left >
        iframe.getBoundingClientRect().left + scene.left + .27 * scene.width;
    })()`),true);
    await capture("df050-room-chat");
    const point = await run(`(() => {
      const iframe=document.querySelector('.vz-room iframe'), frame=iframe.getBoundingClientRect();
      const hot=iframe.contentDocument.querySelector('[data-hotspot=nightstand]'), rect=hot.getBoundingClientRect();
      const x=rect.left+rect.width/2, y=rect.top+rect.height/2;
      return {x:frame.left+x,y:frame.top+y,visible:hot.contains(iframe.contentDocument.elementFromPoint(x,y)) &&
        document.elementFromPoint(frame.left+x,frame.top+y)===iframe};
    })()`);
    assert.equal(point.visible,true);
    for (const type of ["mousePressed","mouseReleased"]) await call("Input.dispatchMouseEvent",
      {type,x:point.x,y:point.y,button:"left",clickCount:1});
    await wait(insideDiary);
    verify("nightstand_verified", await run("!!" + insideDiary));
    await delay(250);
    await capture("df050-room-nightstand");
    // Diary error -> successful retry -> switching to clean mode must preserve recovered diary content.
    await run(`(() => {
      const w = document.querySelector('.vz-room iframe').contentWindow;
      const origFetch = w.fetch.bind(w);
      w.__origDiaryFetch = origFetch;
      w.fetch = async (url, init) => {
        if (String(url).includes('living-soul')) throw new Error('diary-temp-fail');
        return origFetch(url, init);
      };
      w.document.querySelector('#drawer button.primary').click();
      return true;
    })()`);
    await wait(roomDoc + ".querySelector('article.paper')?.dataset.roomError === '1'");
    await run(`(() => {
      const w = document.querySelector('.vz-room iframe').contentWindow;
      w.fetch = w.__origDiaryFetch;
      w.document.querySelector('#drawer button.primary').click();
      return true;
    })()`);
    await wait(roomDoc + ".querySelector('article.paper')?.dataset.roomError === undefined && " + roomDoc + ".querySelector('article.paper .signature')?.textContent.includes('大肥鱼')");
    await run("document.querySelector('.vz-room iframe').contentWindow.postMessage({type:'dafeiyu-room-mode',devMode:false}, location.origin); true");
    await delay(80);
    assert.equal(await run(roomDoc + ".querySelector('article.paper .signature')?.textContent.includes('大肥鱼') && !" + roomDoc + ".querySelector('article.paper')?.textContent.includes('小屋暂时没有回应')"), true);
    await run("document.querySelector('.vz-room iframe').contentWindow.postMessage({type:'dafeiyu-room-mode',devMode:true}, location.origin); true");
    await escape();
    await wait(roomDoc + ".querySelector('#drawer').hidden && document.querySelector('.vz-reply')");
    await waitMode("room");
    await click(".vz-companion button","继续深聊");
    await wait("document.querySelector('.vz-room-sync')?.innerText.includes('vizor-probe-reply')");
    await waitMode("chat");
    await wait("document.querySelector('.vizor-silk-background')");
    assert.equal(await run(nativeIdentity + ".every((el,i)=>el===nativeNodes[i])"),true);
    await backToHub();
    await click(".vizor-header nav button","小屋");
    await roomReady();
    // Hold the actual mock provider busy, then exercise the real queue and receipt endpoint.
    blockReply = Promise.withResolvers();
    const occupied = state.bridge.sendPanelMessage({ text:"测试排队占用", request_id:"busy-50" });
    try {
      await click(".vz-companion button","聊一句");
      await fill(".vz-companion input","排队后告诉我书桌的位置");
      await click(".vz-companion button","发送");
      await wait("document.querySelector('.vz-companion form')?.innerText.includes('排队中')");
      assert.equal(await run("!!document.querySelector('.vz-reply')"),false);
      const queuedId = await run("__df047State.roomPosts.at(-1).request_id");
      assert.equal(await run("__df047State.roomPosts.at(-1).source"),"room");
      assert.equal(state.db.runInTransaction(tx => tx.prepare("SELECT origin FROM plugin_owner_queue WHERE request_id=?").get(queuedId).origin),"room");
      await wait("__df047State.roomReads.includes('" + queuedId + "')");
      await capture("df050-room-queued");
      await click(".vizor-header nav button","空间");
      await waitMode("workspace");
      const beforeReads = await run("__df047State.roomReads.length");
      await click(".vizor-header nav button","小屋");
      await roomReady();
      await wait("__df047State.roomReads.length>" + beforeReads);
      assert.equal(await run("__df047State.roomReads.at(-1)"),queuedId);
      assert.equal(await run("__df047State.roomPosts.filter(p=>p.request_id==='" + queuedId + "').length"),1);
    } finally { blockReply.resolve(); blockReply = null; }
    await occupied;
    await click(".vz-companion button","聊一句");
    await wait("document.querySelector('.vz-reply')?.textContent.includes('vizor-probe-reply')",15000);
    const calls = mock.models.length;
    await fill(".vz-companion input","我的待办");
    await click(".vz-companion button","发送");
    await wait("document.querySelector('.vz-reply')?.textContent.includes('待办')");
    const fast = state.db.runInTransaction(tx => tx.prepare("SELECT fast_path,reply_text FROM plugin_panel_messages WHERE user_text='我的待办'").get());
    assert.equal(fast.fast_path,1);
    assert.equal(mock.models.length,calls);
    await click(".vz-companion button","继续深聊");
    await waitMode("chat");
    await wait("document.querySelector('.vz-room-sync span')");
    assert.equal(await run("document.querySelector('.vz-room-sync span').textContent"),"小屋回复 · " + fast.reply_text);
    verify("room_settings_and_chat_verified", fast.fast_path === 1 && savedBehavior.auto_sync !== originalBehavior.auto_sync);
    await delay(400);
    assert.equal(await run("document.querySelector('.vz-room-sync').getBoundingClientRect().bottom<=nativeNodes[0].getBoundingClientRect().top"),true);
    await capture("df050-fast-sync");
    await click(".vizor-header nav button","小屋");
    await roomReady();
    await run("window.roomFrame = document.querySelector('.vz-room iframe');true");
    await click(".vizor-header nav button","小屋");
    assert.equal(await run("!document.querySelector('#dafeiyu-room-transition') && roomFrame===document.querySelector('.vz-room iframe')"), true);
    await backToHub();
    await run("__df047State.keep=false");
    await call("Emulation.setEmulatedMedia", {features:[{name:"prefers-reduced-motion",value:"reduce"}]});
    await run("const b=document.querySelector('.vizor-header nav button:nth-child(3)'); b.click(); b.click()");
    await roomReady();
    assert.equal(await run("__df047State.selectedPanels.length"),priorPanels);
    await backToHub();
    await call("Emulation.setEmulatedMedia", {features:[]});

    // Exercise real proactive/draft endpoints in the temporary profile. Clipboard is a browser-local stub.
    const post = async (route, body) => {
      const response = await fetch(base + "/api/dafeiyu/" + route, {
        method:"POST", headers:{cookie,"content-type":"application/json"},body:JSON.stringify(body)
      });
      const data = await response.json();
      assert.equal(response.status,200,JSON.stringify(data));
      return data;
    };
    const baseTimers = await run("__df047State.fifteen()");
    await click(".vizor-header nav button","对话");
    await waitMode("chat");
    await wait("__df047State.trayPolls>=2");
    const addedTimers = (await run("__df047State.fifteen()")).filter(id => !baseTimers.includes(id));
    assert.equal(addedTimers.length,1);
    const firstTrayPoll = await run("__df047State.trayPolls");
    await run("__df047State.holdCards=true; window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await wait("__df047State.releaseCards");
    await run("window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await wait("__df047State.heldSignal.aborted && __df047State.trayPolls >= " + (firstTrayPoll + 4));
    await run("__df047State.releaseCards()");
    await delay(160);
    assert.equal(await run("!!document.querySelector('.vz-tray')"),false);
    await run("__df047State.releaseCards=null;__df047State.holdCards=true;window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await wait("__df047State.releaseCards && !__df047State.heldSignal.aborted");
    await backToHub();
    await wait("__df047State.heldSignal.aborted");
    verify("tray_cleanup_verified", await run("__df047State.heldSignal.aborted && !__df047State.fifteen().includes(" + addedTimers[0] + ")"));
    assert.deepEqual(await run("__df047State.fifteen()"),baseTimers);
    await run("__df047State.releaseCards()");
    await post("settings", {soul:{proactive:{enabled:true, morning_enabled:false, evening_enabled:false,
      followup_enabled:false, polish_enabled:false, clawbot_enabled:false}}});
    state.db.runInTransaction(tx => {
      const now = new Date().toISOString();
      for (const [id,kind,title] of [["pc_morning","morning","茶会安排"],["pc_evening","evening","今日回顾"]]) {
        tx.prepare(`INSERT INTO plugin_proactive_cards
          (card_id,dedup_key,kind,biz_date_bj,title,body,meta_json,status,snooze_until,expires_at,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'{}','active',NULL,?,?,?)`).run(id,id,kind,toBeijingDate(now),title,
            "明天下午一起核对茶会的物料清单。",new Date(Date.now()+86400000).toISOString(),now,now);
      }
    });
    const draft = (await post("drafts",{action:"create",platform:"qq",conversation_title:"茶会筹备组",body:"明天请带上清单。"})).draft;
    await run(`Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{__df047State.clip=text}}});true`);
    await click(".vz-agenda-panel footer button","主动提醒");
    await waitMode("chat");
    await wait("document.querySelectorAll('[data-proactive-card-id]').length===2 && document.querySelector('.vz-tray [data-draft-id]')");
    await click("[data-proactive-card-id=pc_morning] summary");
    await wait("document.querySelector('.vz-tray details[open]')");
    await delay(400);
    const checkTray = async () => {
      assert.equal(await run(`(() => {
        const rect = el=>el.getBoundingClientRect(), list = rect(document.querySelector('.vz-tray-items'));
        const [scroll,seat] = nativeNodes.map(rect);
        return rect(document.querySelector('.vz-tray')).bottom <= scroll.top && list.height <= Math.min(360, innerHeight*.46)+1 &&
          seat.bottom <= innerHeight && seat.top >= scroll.top && seat.height>0;
      })()`),true);
    };
    await checkTray();
    await capture("df050-chat-tray");
    await resize(800,600);
    await checkTray();
    await resize(1280,800);
    await click("[data-proactive-card-id=pc_morning] button","和她聊聊");
    await wait("document.activeElement===nativeNodes[2] && nativeNodes[2].value.includes('茶会安排')");
    await run("nativeNodes[2].value=''");
    await click("[data-proactive-card-id=pc_morning] button","查看待办");
    await wait("document.querySelector('[data-vizor-workspace=inbox] [data-inbox-tab=todos][aria-selected=true]')");
    await checkBack("← 返回收件与待办");
    await click(".vizor-entry > button:first-child");
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.module-browser h1')?.textContent==='收件与待办'");
    await backToHub();
    await click(".vz-agenda-panel footer button","主动提醒");
    await wait("document.querySelector('[data-proactive-card-id=pc_morning]')");
    await click("[data-proactive-card-id=pc_morning] button","稍后再看");
    await wait("!document.querySelector('[data-proactive-card-id=pc_morning]') && !document.querySelector('.vz-tray textarea')?.disabled");
    await click("[data-proactive-card-id=pc_evening] button","收起");
    await wait("!document.querySelector('[data-proactive-card-id=pc_evening]') && !document.querySelector('.vz-tray textarea')?.disabled");
    assert.deepEqual(state.db.runInTransaction(tx=>tx.prepare("SELECT status FROM plugin_proactive_cards WHERE card_id IN ('pc_morning','pc_evening') ORDER BY card_id").all().map(r=>r.status)),["dismissed","snoozed"]);
    await fill(".vz-tray textarea","清单已更新。");
    await run("window.trayEditInput=document.querySelector('.vz-tray textarea'); trayEditInput.focus(); true");
    await checkBack("← 返回空间");
    await click(".vz-tray-toggle");
    await click(".vz-tray-toggle");
    await run("window.trayEditInput=document.querySelector('.vz-tray textarea'); trayEditInput.focus(); true");
    await palette();
    assert.equal(await run(`(() => {
      const tray=document.querySelector('.vz-tray');
      return !!tray && tray.hidden && tray.inert && tray.getBoundingClientRect().height===0 && window.trayEditInput.isConnected;
    })()`),true);
    assert.deepEqual(await run("__df047State.fifteen()"),baseTimers);
    await escape();
    await wait("document.activeElement===window.trayEditInput && window.trayEditInput.isConnected && window.trayEditInput.value==='清单已更新。' && !document.querySelector('.vz-tray').hidden && !document.querySelector('.vz-tray').inert");
    await click(".vz-tray button","保存修改");
    await wait("!document.querySelector('.vz-tray textarea').disabled && document.querySelector('.vz-tray textarea').value==='清单已更新。'");
    await fill(".vz-tray textarea","  清单已更新，明天见。  ");
    await run("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw new Error('tray-clip-denied');}}});true");
    await click(".vz-tray button","复制正文");
    await wait("document.querySelector('.vz-tray [role=alert]')");
    const storedDraft = () => state.db.runInTransaction(tx=>tx.prepare("SELECT body,status FROM plugin_outbound_drafts WHERE draft_id=?").get(draft.draft_id));
    assert.equal(storedDraft().status,"draft");
    await run("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{__df047State.clip=text}}});true");
    await click(".vz-tray button","复制正文");
    await wait("document.querySelector('.vz-progress [aria-current]')?.textContent==='已复制'");
    assert.equal(await run("__df047State.clip"),"清单已更新，明天见。");
    assert.equal(storedDraft().body,"清单已更新，明天见。");
    assert.equal(storedDraft().status,"copied");
    assert.doesNotMatch(await run("document.querySelector('.vz-tray').innerText"),/确认发到绑定微信/);
    await click(".vz-tray button","作废");
    await wait("!document.querySelector('.vz-tray')");
    assert.equal(storedDraft().status,"discarded");
    await state.bridge.bindOwnerChannel({ account_id:"bot-50", owner_id:"owner-50" });
    const bound = (await post("drafts",{action:"create",platform:"clawbot",body:"待确认初稿"})).draft;
    await run("window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await wait("document.querySelector('.vz-tray-toggle')");
    if (!await run("!!document.querySelector('.vz-tray textarea')")) await click(".vz-tray-toggle");
    await fill(".vz-tray textarea","旧窗口编辑");
    const newer = (await post("drafts",{action:"update",draft_id:bound.draft_id,body:"另一处更新的正文"})).draft;
    await run("__df047State.draftPosts=[]");
    await click(".vz-tray button","确认发到绑定微信");
    await wait("document.querySelector('.vz-tray [role=alert]')?.textContent.includes('核对最新正文') && document.querySelector('.vz-tray textarea')?.value==='另一处更新的正文'");
    assert.equal(state.outbox.listOutboxStatus().filter(item=>item.event_id==='draft:'+bound.draft_id).length,0);
    await capture("df050-draft-conflict");
    await fill(".vz-tray textarea","主人核对后的最终正文");
    await click(".vz-tray button","确认发到绑定微信");
    await wait("document.querySelector('.vz-tray textarea')?.disabled && document.querySelector('.vz-progress [aria-current]')?.textContent==='已入队'");
    assert.deepEqual(await run("__df047State.draftPosts"), [
      {action:"send_clawbot",draft_id:bound.draft_id,expected_updated_at:bound.updated_at,body:"旧窗口编辑"},
      {action:"send_clawbot",draft_id:bound.draft_id,expected_updated_at:newer.updated_at,body:"主人核对后的最终正文"},
    ]);
    assert.deepEqual(state.outbox.listOutboxStatus().filter(item=>item.event_id==='draft:'+bound.draft_id).map(item=>item.body),["主人核对后的最终正文"]);
    assert.equal(await run("document.querySelector('.vz-tray textarea').value"),"主人核对后的最终正文");
    verify("tray_sqlite_verified", storedDraft().status === "discarded" && state.db.runInTransaction(tx =>
      tx.prepare("SELECT status FROM plugin_outbound_drafts WHERE draft_id=?").get(bound.draft_id).status) === "queued");
    await capture("df050-draft-queued");
    // Remove the synthetic queued item from the active-tray fixture before layout checks.
    state.db.runInTransaction(tx=>tx.prepare("DELETE FROM plugin_outbound_drafts WHERE draft_id=?").run(bound.draft_id));
    await run("window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await wait("!document.querySelector('.vz-tray')");
    await wait("document.querySelector('.vizor-entry button')?.textContent==='← 返回空间'");
    await backToHub();
    await post("settings",{soul:{proactive:{enabled:false}}});
    const afterTray = await run("__df047State.trayPolls");
    await run("window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await delay(250);
    assert.equal(await run("__df047State.trayPolls"),afterTray);
    // F. Exercise both host send paths and the blank hero without recreating the scroller or editor.
    await run("__df047State.running(false)");
    await wait("document.querySelector('iframe.vizor-silk-background')?.srcdoc.length > 100000");
    await wait("document.querySelector('iframe.vizor-silk-background')?.dataset.silkState === 'idle'");
    // Edge isolates the sandboxed srcdoc in its own process. Add a passive receipt probe
    // before recording node identity so that assertions observe the actual delivered message.
    await run(`(() => {
      const orb = document.querySelector('.vizor-silk-background');
      addEventListener('message', e => {
        if (e.data?.probeSilk && e.source === orb.contentWindow) window.silkMessage = e.data;
      });
      orb.srcdoc = orb.srcdoc.replace('</head>', '<script>addEventListener("message", e => {' +
        'if(e.source===parent && e.data?.type==="vizor-silk-layout")' +
        'parent.postMessage({probeSilk:e.data.state,paused:e.data.paused}, "*");' +
        '});</script></head>');
    })()`);
    await wait("window.silkMessage?.probeSilk==='idle' && !window.silkMessage.paused");
    await run(`window.stageNodes = () => ['.vizor-shell','.vizor-header','.home-stage','.vizor-silk-background',
      '[data-conversation-scroll]','[data-composer-seat]','[data-composer-input]'].map(s=>document.querySelector(s));
      window.initialNodes = stageNodes(); true`);
    const checkChat = async () => {
      await waitMode("chat");
      await checkBack("← 返回空间");
      await checkTabs(true);
      await run(`Promise.all(document.querySelector('[data-conversation-scroll]').getAnimations()
        .filter(a=>a.animationName==='vzChatStageIn').map(a=>a.finished)).then(()=>true)`);
      const result = await run(`(() => {
        const [shell,header,home,orb,scroll,seat,input] = stageNodes();
        const box=scroll.getBoundingClientRect(), composer=seat.getBoundingClientRect(), frame=scroll.closest('[data-conversation-content]').getBoundingClientRect();
        const style=getComputedStyle(scroll);
        const expectedWidth=Math.min(880,frame.width-(frame.width<=820 ? 20 : 40));
        const top=frame.width<940 ? 94 : 74;
        const active=header.querySelector('nav button.active[aria-current=page]');
        return {
          same: stageNodes().every((el,i)=>el && el===initialNodes[i]),
          tab: active?.textContent, skin: document.documentElement.dataset.dafeiyuSoulVizor,
          chrome: getComputedStyle(document.getElementById('dsh-desktop-window-chrome')).backgroundColor !== 'rgb(241, 243, 247)',
          floating: !!document.querySelector('.vizor-return-actions'),
          behind: getComputedStyle(orb).opacity==='0.34' && orb.offsetWidth>0 && home.querySelector('.scene').offsetHeight===0,
          card: style.backdropFilter==='blur(22px)' && style.borderRadius==='20px' && style.backgroundImage.includes('linear-gradient'),
          centered: Math.abs(box.width-expectedWidth)<1 && Math.abs(box.x+box.width/2-frame.x-frame.width/2)<1,
          left: header.querySelector('.vizor-entry button').getBoundingClientRect().left < 200,
          clear: box.top>=header.getBoundingClientRect().bottom && Math.abs(box.y-frame.y-top)<1 && Math.abs(frame.bottom-box.bottom-14)<1
            || {top:box.y-frame.y,bottom:frame.bottom-box.bottom,scroll:scroll.closest('[data-conversation-content]').scrollTop,transform:style.transform},
          inside: composer.top>=box.top && composer.bottom<=box.bottom && composer.left>=box.left && composer.right<=box.right &&
            getComputedStyle(seat).position==='sticky' && input.offsetWidth>100 && scroll.scrollWidth<=scroll.clientWidth+1,
          controls: [...header.querySelectorAll('button')].every(el=>{
            const r=el.getBoundingClientRect();
            return r.left>=0 && r.right<=innerWidth && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
          })
        };
      })()`);
      assert.deepEqual(result, {same:true, tab:"02对话", skin:"on", chrome:true, floating:false,
        behind:true, card:true, centered:true, left:true, clear:true, inside:true, controls:true});
    };
    // No timer-based jump when an input event is consumed or the editor still holds the draft.
    const signal = async (scenario, expected = "workspace") => {
      await run(`(() => {
        const input=document.querySelector('[data-composer-input]'), seat=input.closest('[data-composer-seat]');
        const button=seat.querySelector('[aria-label=发送消息]');
        const enter=opts=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...opts}));
        input.value="保留这份草稿";
        ${scenario}
      })()`);
      await delay(110);
      assert.equal(await run("document.querySelector('[data-dafeiyu-soul-frame]').dataset.vizorMode"),expected,scenario);
    };
    await signal("enter({shiftKey:true}); input.value=''");
    await signal("enter({isComposing:true}); input.value=''");
    await signal("input.value='  '; enter()");
    await signal("input.value='/to'; enter()");
    await signal("seat.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
    await signal("seat.addEventListener('submit',e=>e.preventDefault(),{once:true}); seat.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); input.value=''");
    await signal("button.dataset.sending='false'");
    await signal("button.dataset.sending='0'");
    await signal("delete button.dataset.sending; __df047State.passThrough=true; enter()");
    for (const attr of ["aria-expanded","aria-activedescendant"]) {
      await signal(`input.setAttribute('${attr}','true'); enter(); input.value=''; input.removeAttribute('${attr}')`);
    }
    for (const role of ["listbox","menu"]) {
      await signal(`const menu=document.createElement('div'); menu.role='${role}'; menu.textContent='候选';
        seat.append(menu); enter(); input.value=''; menu.remove()`);
    }
    await signal("const badge=document.createElement('div'); badge.dataset.messageBubble=''; seat.append(badge); badge.remove()");
    await signal("enter(); input.value=''", "chat");
    await checkChat();
    await backToHub();
    await signal("seat.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); input.value=''", "chat");
    await backToHub();
    await signal("__df047State.passThrough=false; input.value=''; button.dataset.sending='false'");
    // Non-send buttons, menus, intercepted /to Enter, and idle hydration must NEVER open intent window or hijack into chat!
    await signal(`const extra=document.createElement('button'); extra.type='button'; extra.textContent='模型菜单';
      extra.setAttribute('aria-haspopup','menu'); seat.append(extra); extra.click(); extra.remove();
      __df047State.append('点击非发送按钮后的历史消息')`, "workspace");
    for (const decoy of ["发送设置", "停止发送"]) {
      await signal(`const extra=document.createElement('button'); extra.type='button'; extra.textContent=${JSON.stringify(decoy)};
        seat.append(extra); extra.click(); extra.remove();
        __df047State.append('点击伪发送按钮后的历史消息')`, "workspace");
    }
    await signal(`const menu=document.createElement('div'); menu.role='menu';
      const item=document.createElement('button'); item.type='button'; item.textContent='发送模板';
      menu.append(item); seat.append(menu); item.click(); menu.remove();
      __df047State.append('点击菜单后的历史消息')`, "workspace");
    await signal("input.value='/to'; enter(); __df047State.append('拦截回车后的历史消息')", "workspace");
    await signal("__df047State.history(true); __df047State.append('后台历史同步消息')", "workspace");
    await run("__df047State.history(false)");
    // Real attachment-only submission (empty text + attachment chip + real Send button click, no manual data-sending!)
    await run("document.querySelector('[data-composer-input]').value=''; __df047State.setAttachment('会议议程.txt')");
    await wait("document.querySelector('[data-composer-chip=attachment]')");
    await click("[data-composer-card] button[aria-label=发送消息]");
    await checkChat();
    await wait("[...document.querySelectorAll('.msg.user')].at(-1)?.textContent.includes('[附件] 会议议程.txt')");
    await backToHub();
    // Direct data-sending transition (e.g. Lexical send button) also enters chat cleanly
    await signal("input.value=''; button.dataset.sending='true'", "chat");
    await checkChat();
    await run("delete document.querySelector('[aria-label=发送消息]').dataset.sending");
    await backToHub();
    assert.deepEqual(await run("__df047State.timers()"),[1000,2000,20000,...dockTimers]);
    await fill("[data-composer-input]", "帮我核对今天的会议和待办。");
    await run("document.querySelector('[data-composer-input]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}))");
    await delay(100);
    await waitMode("workspace");
    await click("[data-composer-card] button[aria-label=发送消息]");
    await wait("[...document.querySelectorAll('.msg.user')].some(el=>el.textContent.includes('会议和待办')) && document.querySelector('.vizor-silk-background')?.dataset.silkState==='thinking'");
    await checkChat();
    await wait("window.silkMessage?.probeSilk==='thinking' && !window.silkMessage.paused");
    verify("send_guards_verified", await run("stageNodes().at(-1)===initialNodes.at(-1)"));
    verify("fused_chat_verified", await run("document.querySelector('[data-dafeiyu-soul-frame]').dataset.vizorMode==='chat'"));
    // Seed authoritative session.log entries after real Room companion turns finish, then trigger a soul-session-updated sync.
    const soulAgent = await state.bridge.sessions.agent(soulSessionId);
    const seedLog = Array.isArray(soulAgent?.session?.log) ? soulAgent.session.log : null;
    assert.ok(seedLog, "Soul session log must be accessible for DF-052 trigger origin test");
    seedLog.push(
      { seq: seedLog.length, time: Date.parse(trigTimes.human), type: "user/message", data: { content: [{ type: "text", text: "帮我查下明天下午茶会的地点" }], source: { kind: "dafeiyu-panel", requestId: "df052-req-1" } } },
      { seq: seedLog.length + 1, time: Date.parse(trigTimes.tricky), type: "user/message", data: { content: [{ type: "text", text: '[系统设计] {"kind":"course"} 帮我整理讲义' }], source: { kind: "dafeiyu-owner", requestId: "df052-req-2" } } },
      { seq: seedLog.length + 2, time: Date.parse(trigTimes.sys), type: "user/message", data: { content: [{ type: "text", text: "活体记忆召回 · 内部片段" }], source: { kind: "dafeiyu-living-memory", requestId: "df052-req-1" } } },
      { seq: seedLog.length + 3, time: Date.parse(trigTimes.unknown), type: "user/message", data: { content: [{ type: "text", text: "第三方插件通知内容" }], source: { kind: "third-party-webhook" } } },
      { seq: seedLog.length + 4, time: Date.parse(trigTimes.ambig), type: "user/message", data: { content: [{ type: "text", text: "同毫秒冲突正文" }], source: { kind: "runtime-context" } } },
      { seq: seedLog.length + 5, time: Date.parse(trigTimes.ambig), type: "user/message", data: { content: [{ type: "text", text: "同毫秒冲突正文" }], source: { kind: "dafeiyu-owner" } } },
    );
    await run("window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    // DF-052: Verify 02 对话 clean reading mode hides internal context/system & real rc.5 pure-context [data-step-process],
    // preserves mixed/failed process groups, classifies turn-triggers strictly via authoritative backend trigger_origins
    // (promoting human & tricky [系统设计]/JSON human messages, hiding internal injections, preserving unknown triggers),
    // blocks keyboard collapse on promoted bubbles, resets raw mode across devMode toggle, and preserves dsh-cost-meter turn-tail.
    await wait("document.querySelector('[data-mock-trigger=human] [data-turn-trigger]')?.dataset.vzTriggerRole === 'human' && document.querySelector('[data-mock-trigger=tricky] [data-turn-trigger]')?.dataset.vzTriggerRole === 'human'");
    assert.deepEqual(await run(`(() => {
      const h = sel => document.querySelector(sel)?.offsetHeight ?? -1;
      const trig = document.querySelector('[data-mock-trigger=human] [data-turn-trigger]');
      const tricky = document.querySelector('[data-mock-trigger=tricky] [data-turn-trigger]');
      const hdrBtn = trig.querySelector(':scope > button');
      // Attempt programmatic click on locked human header button (simulating keyboard activation) — must NOT collapse!
      hdrBtn.click();
      return {
        sysHidden: h('[data-mock-sys]') === 0,
        ctxHidden: h('[data-mock-ctx]') === 0,
        stepCtxCollapsedHidden: h('[data-mock-step=ctx-collapsed]') === 0,
        stepCtxExpandedHidden: h('[data-mock-step=ctx-expanded]') === 0,
        stepFailedCtxVisible: h('[data-mock-step=failed-ctx-only]') > 0,
        stepMixedCollapsedVisible: h('[data-mock-step=mixed-collapsed]') > 0,
        stepMixedExpandedVisible: h('[data-mock-step=mixed-expanded]') > 0,
        procToolVisible: h('[data-mock-proc-tool]') > 0,
        procFailVisible: h('[data-mock-proc-fail]') > 0,
        sysTrigHidden: h('[data-mock-trigger=sys]') === 0,
        unknownTrigVisible: h('[data-mock-trigger=unknown]') > 0,
        ambigTrigVisible: h('[data-mock-trigger=ambig]') > 0,
        humanTrigVisible: trig.offsetHeight > 0 && trig.dataset.vzTriggerRole === 'human',
        humanHeaderLocked: hdrBtn.getAttribute('tabindex') === '-1' && hdrBtn.getAttribute('aria-expanded') === 'true',
        trickyHumanVisible: tricky.offsetHeight > 0 && tricky.dataset.vzTriggerRole === 'human' && tricky.textContent.includes('[系统设计]'),
        humanTrigDisplay: getComputedStyle(trig).display,
        humanTrigRightAligned: (() => {
          const b = trig.querySelector(':scope > div')?.getBoundingClientRect();
          const s = trig.getBoundingClientRect();
          return Boolean(b && s.width > 0 && Math.abs(s.right - b.right) <= 4 && b.left > s.left + 80);
        })(),
        humanTrigBodyVisible: trig.textContent.includes('明天下午茶会的地点'),
        costMeterVisible: h('[data-cost-meter-toggle]') > 0,
      };
    })()`), {
      sysHidden: true, ctxHidden: true,
      stepCtxCollapsedHidden: true, stepCtxExpandedHidden: true, stepFailedCtxVisible: true,
      stepMixedCollapsedVisible: true, stepMixedExpandedVisible: true,
      procToolVisible: true, procFailVisible: true,
      sysTrigHidden: true, unknownTrigVisible: true, ambigTrigVisible: true,
      humanTrigVisible: true, humanHeaderLocked: true, trickyHumanVisible: true,
      humanTrigDisplay: "flex", humanTrigRightAligned: true, humanTrigBodyVisible: true,
      costMeterVisible: true,
    });
    // Click native dsh-cost-meter expand button inside turn-tail to confirm full plugin interactivity.
    await run("document.querySelector('[data-cost-meter-toggle=\"1\"]')?.scrollIntoView({ block: 'center', behavior: 'instant' })");
    await click('[data-cost-meter-toggle="1"]');
    await wait("document.querySelector('[data-cost-meter-detail]')?.offsetHeight > 0");
    await capture("df052-02-chat-clean");
    // Dev raw-context toggle reveals internal context/system blocks and restores trigger header cleanly;
    // disabling & re-enabling devMode MUST reset raw mode back to clean OFF (P2-7).
    await click('[data-vizor-chat-raw-toggle="1"]');
    await wait("document.querySelector('[data-mock-ctx]')?.offsetHeight > 0 && document.querySelector('[data-mock-step=ctx-collapsed]')?.offsetHeight > 0 && document.querySelector('[data-mock-trigger=human] [data-turn-trigger] > button')?.getAttribute('tabindex') === null");
    await command("切换纯净预览");
    await wait("document.querySelector('[data-mock-ctx]')?.offsetHeight === 0 && !document.querySelector('[data-vizor-chat-raw-toggle]')");
    await command("开启开发者与诊断模式");
    await wait("document.querySelector('[data-vizor-chat-raw-toggle]')?.getAttribute('aria-pressed') === 'false' && document.querySelector('[data-mock-ctx]')?.offsetHeight === 0 && document.querySelector('[data-mock-trigger=human] [data-turn-trigger]')?.dataset.vzTriggerRole === 'human'");
    // P1-2 regression: same-ms staggered arrival (domCount > candidates.length) never mis-hides the new trigger,
    // does NOT poison cached unmatchedSig if removed while in-flight and the fetch fails, stays bounded (no endless
    // 800ms loop), and cleanly disambiguates once backend sync arrives.
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df052OrigFetch = orig;
      window.__df052SoulChatFetches = 0;
      window.__df052HoldFailOnce = true;
      window.__df052RejectHeld = null;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/soul-chat')) {
          window.__df052SoulChatFetches += 1;
          if (window.__df052HoldFailOnce) {
            window.__df052HoldFailOnce = false;
            return new Promise((_, reject) => {
              window.__df052RejectHeld = () => reject(new TypeError('Failed to fetch'));
            });
          }
        }
        return orig(input, init);
      };
      const row = document.createElement('div');
      row.dataset.chatFlowKind = 'turn-trigger';
      row.dataset.mockTrigger = 'staggered-same-ms';
      const sec = document.createElement('section');
      sec.setAttribute('data-turn-trigger', '');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('aria-expanded', 'false');
      const tm = document.createElement('time');
      tm.setAttribute('dateTime', ${JSON.stringify(trigTimes.sys)});
      tm.textContent = '10:02';
      btn.append('回合触发', tm);
      const body = document.createElement('div');
      body.innerHTML = '<div>头部元信息</div><div data-context-text="1">同毫秒迟到人话提问</div>';
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('aria-expanded') !== 'true';
        btn.setAttribute('aria-expanded', String(next));
        if (next && !body.parentNode) sec.append(body);
        else if (!next && body.parentNode) body.remove();
      });
      sec.append(btn);
      row.append(sec);
      window.__df052StaggerRow = row;
      document.querySelector('[data-mock-trigger=sys]').after(row);
    })()`);
    await wait("document.querySelector('[data-mock-trigger=staggered-same-ms]')?.offsetHeight > 0 && document.querySelector('[data-mock-trigger=sys]')?.offsetHeight > 0 && typeof window.__df052RejectHeld === 'function'");
    // Remove DOM node while fetch is in-flight -> all matched again -> then fail the in-flight fetch -> re-mount same node!
    await run("window.__df052StaggerRow.remove()");
    await wait("document.querySelector('[data-mock-trigger=sys]')?.offsetHeight === 0");
    await run("window.__df052RejectHeld(); window.__df052RejectHeld = null;");
    await delay(60);
    await run("document.querySelector('[data-mock-trigger=sys]').after(window.__df052StaggerRow)");
    await wait("document.querySelector('[data-mock-trigger=staggered-same-ms]')?.offsetHeight > 0 && document.querySelector('[data-mock-trigger=sys]')?.offsetHeight > 0 && window.__df052SoulChatFetches >= 2", 3000);
    await delay(1050);
    const sameMsCount1 = await run("window.__df052SoulChatFetches");
    assert.ok(sameMsCount1 >= 2 && sameMsCount1 <= 3, `P1-2: expected bounded sync fetch count after remount, got ${sameMsCount1}`);
    await delay(1050);
    assert.equal(await run("window.__df052SoulChatFetches"), sameMsCount1, "P1-2: unmatched same-ms trigger must NOT enter endless 800ms polling loop");
    seedLog.push({ seq: seedLog.length, time: Date.parse(trigTimes.sys), type: "user/message", data: { content: [{ type: "text", text: "同毫秒迟到人话提问" }], source: { kind: "dafeiyu-owner", requestId: "df052-req-stagger" } } });
    await run("window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await wait("document.querySelector('[data-mock-trigger=staggered-same-ms] [data-turn-trigger]')?.dataset.vzTriggerRole === 'human' && document.querySelector('[data-mock-trigger=sys]')?.offsetHeight === 0");
    await run("window.__df052StaggerRow?.remove(); delete window.__df052StaggerRow; window.fetch = window.__df052OrigFetch; delete window.__df052OrigFetch;");
    verify("chat_clean_and_plugins_verified", true);

    await capture("06-fused-chat");
    assert.deepEqual(await run("__df047State.timers()"),dockTimers);
    const pausedPolls = await run("__df047State.polls");
    await run("document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await delay(2100);
    const afterPause = await run("__df047State.polls");
    assert.deepEqual(afterPause,pausedPolls);
    verify("polling_paused_verified", afterPause.agenda === pausedPolls.agenda && afterPause.hardware === pausedPolls.hardware);
    assert.equal(await run("window.silkMessage.paused"),false);
    await run("window.dispatchEvent(new CustomEvent('vizor-silk-state',{detail:{state:'speaking'}}))");
    await wait("document.querySelector('.vizor-silk-background').dataset.silkState==='speaking' && window.silkMessage?.probeSilk==='speaking'");
    await run("__df047State.running(false); window.dispatchEvent(new CustomEvent('vizor-silk-state'))");
    await wait("document.querySelector('.vizor-silk-background').dataset.silkState==='idle' && window.silkMessage?.probeSilk==='idle'");
    await click("[data-composer-input]");
    await escape();
    await waitMode("workspace");
    await click(".vizor-header nav button", "对话");
    await waitMode("chat");
    for (const close of [".vizor-entry > button:first-child", ".ag-crumbs .crumb-back"]) {
      await click(".vizor-agents-toggle");
      await waitMode("branch");
      await checkBack("← 返回对话流");
      await wait("document.querySelector('.ag-crumbs .crumb-back')?.ariaLabel==='返回对话流'");
      await wait("document.querySelector('.ag-view')?.offsetHeight>0 && !document.querySelector('[data-conversation-scroll]').offsetHeight");
      if (close === ".vizor-entry > button:first-child") {
        await delay(700);
        await capture("06-chat-assistants");
      }
      await click(close);
      await checkChat();
    }
    await run("__df047State.embed('chat')");
    await wait("document.querySelector('#inline-conversation .vizor-frame-layer')");
    for (const id of ["embedded","nested-conversation","inline-conversation"]) {
      await checkTabs(false,id);
      assert.equal(await run(`document.querySelector('#${id} [data-embedded-ctx]')?.offsetHeight > 0`), true, id + " embedded context must stay visible");
      assert.equal(await run(`!!document.querySelector('#${id} :is(.vizor-shell,.vizor-return-actions,[data-vizor-mode])')`),false);
      assert.equal(await run(`getComputedStyle(document.querySelector('#${id} [data-conversation-scroll]')).getPropertyValue('--dsw-alias-bg-base').trim()`), "");
      assert.equal(await run(`getComputedStyle(document.querySelector('#${id} [data-conversation-scroll]')).colorScheme`), "normal");
    }
    await run("__df047State.embed(false)");
    await backToHub();
    await wait(`__df047State.polls.hardware > ${pausedPolls.hardware} && __df047State.polls.agenda > ${pausedPolls.agenda}`);
    assert.deepEqual(await run("__df047State.timers()"),[1000,2000,20000,...dockTimers]);
    await fill("[data-composer-input]", "也帮我整理附件。");
    await call("Input.dispatchKeyEvent", {type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
    await wait("document.querySelectorAll('.msg.user').length>=3");
    await checkChat();
    await backToHub();
    await fill("[data-composer-input]", "请给我一个简短的日程筛选示例。");
    await click("[data-composer-card] button[aria-label=发送消息]");
    await checkChat();
    await run("__df047State.history(true)");
    await wait("document.querySelector('.tool-card') && document.querySelector('[data-conversation-scroll]').scrollHeight>900");
    const checkPalette = async () => {
      assert.deepEqual(await run(`(() => {
        const style = selector=>getComputedStyle(document.querySelector('.chat-stream '+selector));
        const tool=style('.tool-card');
        return [style('.user').backgroundColor, style('.markdown pre').backgroundColor,
          style('.markdown > code').backgroundColor,tool.backgroundColor,tool.color,style('.tool-card b').color,
          style('.markdown').color, tool.borderTopColor,
          ...['interactive-bg-hover','code-diff-added','code-diff-deleted','markdown-tag'].map(name=>
            tool.getPropertyValue('--dsw-alias-'+name).trim())];
      })()`),["rgb(25, 52, 72)","rgb(6, 14, 23)","rgb(38, 59, 74)","rgb(32, 55, 70)",
        "rgb(230, 200, 140)","rgb(143, 218, 199)","rgb(230, 240, 245)","rgba(171, 217, 235, 0.22)",
        "#abd9eb1f","#56cd9826","#ff908026","#263546"]);
    };
    await checkPalette();
    // Reparent the original scrollport inside each host wrapper, without replacing the native editor.
    for (const wrapper of ["data-slot","data-slot-children","PixelWhale"]) {
      await run(`(() => {
        const scroll=stageNodes()[4], layer=document.createElement('div');
        layer.style.display='contents';
        if ('${wrapper}'==='PixelWhale') layer.className='Zuoq9q_layer';
        else layer.setAttribute('${wrapper}', 'conversation.hero.frame');
        scroll.before(layer);
        layer.append(scroll);
      })()`);
      await checkPalette();
      await checkChat();
      await run("stageNodes()[4].parentElement.replaceWith(stageNodes()[4])");
    }
    const scrollPoint = await run(`(() => {
      const scroll=stageNodes()[4], r=scroll.getBoundingClientRect();
      scroll.scrollTop=0;
      return {x:r.left+110,y:r.top+90};
    })()`);
    const atBottom = "Math.abs(stageNodes()[4].getBoundingClientRect().bottom-stageNodes()[5].getBoundingClientRect().bottom)";
    const inset = await run(atBottom);
    assert.ok(inset < 32);
    await call("Input.dispatchMouseEvent",{type:"mouseWheel", ...scrollPoint, deltaX:0, deltaY:260});
    await wait("stageNodes()[4].scrollTop>100");
    assert.ok(Math.abs(await run(atBottom)-inset)<1);
    await call("Input.dispatchMouseEvent",{type:"mouseWheel", ...scrollPoint, deltaX:0, deltaY:2400});
    await wait("stageNodes()[4].scrollHeight-stageNodes()[4].clientHeight-stageNodes()[4].scrollTop<2");
    await checkChat();
    assert.ok(Math.abs(await run(atBottom)-inset)<1);
    verify("sticky_and_tokens_verified", Math.abs(await run(atBottom)-inset)<1);
    await capture("06-long-chat-code");
    await run("__df047State.embed('chat')");
    await wait("document.querySelector('#inline-conversation .msg') && document.querySelector('#stream-sibling-conversation .msg') && document.querySelector('#in-bubble-conversation .msg')");
    for (const id of ['embedded','nested-conversation','inline-conversation','stream-sibling-conversation','in-bubble-conversation']) {
      await passThroughKeys('#' + id + ' textarea');
      await passThroughKeys('#' + id + ' header button');
      verified.nested_sessions_verified++;
    }
    await waitMode("chat");
    await checkPalette();
    assert.deepEqual(await run(`(() => {
      const parent = document.querySelector('#parent-wrapping-bubble');
      const copy = parent.querySelector('.parent-copy');
      const code = parent.querySelector('.parent-code');
      return [getComputedStyle(parent).backgroundColor, getComputedStyle(copy).color, getComputedStyle(code).backgroundColor];
    })()`), ["rgb(25, 52, 72)", "rgb(230, 240, 245)", "rgb(38, 59, 74)"]);
    for (const id of ["embedded","nested-conversation","inline-conversation","stream-sibling-conversation","in-bubble-conversation"]) {
      await checkTabs(false, id);
      assert.deepEqual(await run(`(() => {
        const bubble=document.querySelector('#${id} .msg');
        const css=getComputedStyle(bubble);
        return [css.backgroundColor,css.color,css.colorScheme,getComputedStyle(bubble.querySelector('code')).backgroundColor,
          css.getPropertyValue('--dsw-alias-markdown-tag'),css.getPropertyValue('--dsw-alias-state-warn-primary').trim(),
          css.getPropertyValue('--dsw-specific-sidebar-fill').trim(),css.getPropertyValue('--dsw-specific-sidebar-tint').trim()];
      })()`),["rgb(233, 240, 252)","rgb(24, 28, 36)","normal","rgb(232, 237, 244)","","#874607","",""], id);
    }
    await run("__df047State.embed(false); __df047State.history(false)");
    await backToHub();
    await run("__df047State.hero(true)");
    await wait("!!document.querySelector('[data-home-whale]')");
    await click(".vizor-header nav button", "对话");
    await checkChat();
    assert.deepEqual(await run("[...document.querySelectorAll('[data-home-whale],.HeroShell_headline')].map(e=>getComputedStyle(e).display)"),["none","none"]);
    await backToHub();
    // Unsolicited hero(true)->hero(false) without user send must stay in workspace.
    await run("__df047State.hero(false)");
    await delay(100);
    await waitMode("workspace");
    // Sending from a blank hero(true) Soul session cleanly enters chat.
    await run("__df047State.hero(true)");
    await wait("!!document.querySelector('[data-home-whale]')");
    await fill("[data-composer-input]", "首条空白会话消息");
    await click("[data-composer-card] button[aria-label=发送消息]");
    await checkChat();
    await call("Emulation.setDeviceMetricsOverride", {width:800,height:600,deviceScaleFactor:dpi,mobile:false});
    await checkChat();
    await capture("06-fused-chat-compact");
    await call("Emulation.setDeviceMetricsOverride", {width:1280,height:800,deviceScaleFactor:dpi,mobile:false});
    await click("[data-vizor-dev-trigger]");
    await click(".vz-modal button", "原生视图");
    await wait("!document.documentElement.hasAttribute('data-dafeiyu-soul-vizor')");
    await checkTabs(false);
    await checkBack("← 返回空间", ".vizor-return-pill");
    assert.ok(await run("document.querySelector('.vizor-return-pill').getBoundingClientRect().left < 200"));
    assert.equal(await run("document.querySelectorAll('.vizor-overlay-root,[data-vizor-mode],[data-dafeiyu-soul-frame]').length"), 0);
    assert.equal(await run("document.querySelector('[data-composer-input]')===initialNodes.at(-1)"), true);
    await capture("07-native-fallback-topleft");
    const checkNative = async name => {
      await resize(710,533);
      await run("document.querySelector('[data-conversation-scroll]').scrollTop=0");
      const bounds = await run(`(() => {
        const pill=document.querySelector('.vizor-return-pill'), r=pill.getBoundingClientRect();
        const first=document.querySelector('.chat-stream .msg'), msg=first.getBoundingClientRect();
        return [r.bottom<msg.top, r.left<50, msg.height>0, pill.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),
          getComputedStyle(first).getPropertyValue('--dsw-specific-bubble').trim(),getComputedStyle(first).colorScheme];
      })()`);
      assert.deepEqual(bounds,[true,true,true,true,"#e9f0fc","normal"]);
      verify("native_clearance_verified", bounds[0] && bounds[3]);
      await capture(name);
      await resize(1280,800);
    };
    await checkNative("07-narrow-native");
    await run("__df047State.embed(true)");
    await wait("document.querySelector('#nested-conversation [data-conversation-scroll]')");
    assert.deepEqual(await run(`(() => {
      const el=document.querySelector('#nested-conversation [data-conversation-content]');
      return [getComputedStyle(el).paddingTop,getComputedStyle(el.querySelector('[data-conversation-scroll]')).paddingTop];
    })()`),["0px","20px"]);
    await run("__df047State.embed(false)");
    await click("[data-dafeiyu-vizor-pill]");
    await waitMode("workspace");
    await checkTabs(true);
    // G. DF-053 native Level-3 Persona, Diary, Living Memory, History Session & Senses (ZERO old workbench jumps) + Settings jump check.
    const panelsBeforePersona = await run("__df047State.selectedPanels.length");
    await branch("concepts", "能力与扩展", "五感与外部插件");
    await click('.fan-item[data-item-id="concepts:senses"]');
    await wait("document.querySelector('[data-persona-panel=senses] [data-sense-row=see]') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
    await click('[data-persona-panel=senses] button', "重新探测");
    await wait("document.querySelector('[data-persona-feedback=\"1\"]')?.textContent.includes('重新探测')");
    await capture("df053-senses");
    // P2-4: Clean mode hides raw dsh-* extension package slugs in Senses!
    await command("切换纯净预览");
    await wait("!document.querySelector('[data-vizor-dev-trigger]')");
    assert.doesNotMatch(await run("document.querySelector('[data-persona-panel=senses]').textContent"), /dsh-see-world|dsh-camera-bridge|dsh-tts-bridge|dsh-fish-memory|dsh-living-memory/);
    await command("开启开发者与诊断模式");
    await wait("!!document.querySelector('[data-vizor-dev-trigger]')");
    await click(".vizor-entry > button:first-child");
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");

    await branch("ideas", "人格与日记", "大肥鱼人格与节律");
    // P2-6: Check actual .fan-item nodes (never .fan-track!) for excluded sessions.
    const ideasItemsText = await run("[...document.querySelectorAll('.fan-item')].map(el => el.textContent).join(' | ')");
    assert.match(ideasItemsText, /大肥鱼人格与节律.*日常代码开发/);
    assert.doesNotMatch(ideasItemsText, /禁入会话|隐藏槽位|隐藏投影|内部速记/);
    await capture("df053-ideas-level2");
    // P2-3: Immediately upon entering Level 3 (transition frame), exiting revolver controls must ALREADY be inert!
    await run("document.querySelector('.fan-item[data-item-id=\"ideas:persona\"]').click()");
    await wait("document.querySelector('[data-persona-panel=persona]')");
    assert.equal(await run("[...document.querySelectorAll('.home-stage .jelly, .home-stage .jelly-label[data-module]')].every(el => el.inert && getComputedStyle(el).pointerEvents === 'none')"), true, "P2-3: exiting revolver controls must become inert immediately on entering Level 3");
    await wait("document.querySelector('[data-persona-panel=persona] [data-persona-anchors-form]') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
    await fill('[data-persona-panel=persona] [name="anchor_name"]', "大肥鱼小满");
    await click('[data-persona-panel=persona] [data-persona-anchors-form] button[type=submit]');
    await wait("document.querySelector('[data-persona-feedback=\"1\"]')?.textContent.includes('人格锚点已保存')");
    await fill('[data-persona-panel=persona] [name="life_daily_token_budget"]', "6543");
    await click('[data-persona-panel=persona] [data-persona-rhythm-form] button[type=submit]');
    await wait("document.querySelector('[data-persona-feedback=\"1\"]')?.textContent.includes('生活节律设置已保存')");
    const savedLife = await (await fetch(base + "/api/dafeiyu/living-soul", authHeaders)).json();
    assert.equal(savedLife.anchors.core.name, "大肥鱼小满");
    const savedSettings = await (await fetch(base + "/api/dafeiyu/settings", authHeaders)).json();
    assert.equal(savedSettings.settings.soul.life_daily_token_budget, 6543);
    await capture("df053-persona");

    await click('.fan-item[data-item-id="ideas:diary"]');
    await wait("document.querySelector('[data-persona-panel=diary]')");
    // P1-A: Diary POST succeeds + follow-up GET genuinely aborts its OWN init.signal (12000ms shortened to 15ms) -> still confirms diary written!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      const origTimeout = AbortSignal.timeout.bind(AbortSignal);
      window.__df053DiaryTimeoutAborted = false;
      AbortSignal.timeout = ms => origTimeout(ms === 12000 ? 15 : ms);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/living-soul?view=diary') && (!init?.method || init.method === 'GET')) {
          AbortSignal.timeout = origTimeout;
          window.fetch = orig;
          return new Promise((_, reject) => {
            const onAbort = () => {
              window.__df053DiaryTimeoutAborted = init.signal?.aborted === true;
              reject(init.signal?.reason || new DOMException('Timed out', 'TimeoutError'));
            };
            if (init?.signal?.aborted) onAbort();
            else init?.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-persona-panel=diary] button', "记一页今天的手账");
    await wait("window.__df053DiaryTimeoutAborted === true && document.querySelector('[data-persona-feedback=\"1\"]')?.textContent.includes('今天的手账已写入，但刷新列表失败或超时') && document.querySelector('[data-persona-panel=diary] .vz-alert')");
    await click('[data-persona-panel=diary] .vz-alert button', "重试");
    await wait("!document.querySelector('[data-persona-panel=diary] .vz-alert') && document.querySelectorAll('[data-diary-page]').length >= 1");
    await capture("df053-diary");

    // P1-5 / P1-A / P1-B: Memory remember readback timeout + real-backend committed remember aborted under stale filter!
    await click('.fan-item[data-item-id="ideas:memory"]');
    await wait("document.querySelector('[data-persona-panel=memory] [data-memory-engine-form]')");
    await fill('[data-persona-panel=memory] [name="memory_text"]', "喝乌龙茶不喜欢加糖");
    await fill('[data-persona-panel=memory] [name="tags"]', "#茶饮");
    // P1-A: Simulate POST remember succeeds + follow-up GET TimeoutError -> must report written + refresh-failed (NOT generic timeout)!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df053OrigFetch = orig;
      window.__df053FailMemGetOnce = true;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (window.__df053FailMemGetOnce && url.includes('/api/dafeiyu/living-memory?') && (!init?.method || init.method === 'GET')) {
          window.__df053FailMemGetOnce = false;
          window.fetch = orig;
          return Promise.reject(new DOMException('Timed out', 'TimeoutError'));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-persona-panel=memory] [data-memory-add-form] button[type=submit]');
    await wait("document.querySelector('[data-persona-feedback=\"1\"]')?.textContent.includes('新记忆已写入，但刷新列表失败或超时') && document.querySelector('[data-persona-panel=memory] .vz-alert')");
    assert.equal(await run("document.querySelector('[data-persona-panel=memory] [name=\"memory_text\"]').value"), "");
    await click('[data-persona-panel=memory] .vz-alert button', "重试");
    await wait("!document.querySelector('[data-persona-panel=memory] .vz-alert') && [...document.querySelectorAll('[data-persona-panel=memory] [data-memory-id]')].some(el => el.textContent.includes('喝乌龙茶不喜欢加糖'))");
    await capture("df053-memory");
    // P1-B + P1-3: Filter by #旧标签A, submit real backend memory under #新标签B while delaying client response -> Ctrl+K aborts wait
    // -> fail first resume GET (stays locked) -> diary has zero leakage -> return to memory clears stale #旧标签A filter and shows committed #新标签B memory!
    await fill('[data-persona-panel=memory] [aria-label="按标签筛选记忆"]', "#旧标签A");
    await click('[data-persona-panel=memory] button', "查看记忆");
    await wait("document.querySelector('[data-persona-panel=memory] .vz-ws-empty')?.textContent.includes('清空筛选')");
    await fill('[data-persona-panel=memory] [name="memory_text"]', "跨筛选中断真落库记忆");
    await fill('[data-persona-panel=memory] [name="tags"]', "#新标签B");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df053OrigFetch = orig;
      window.__df053AbortedRemember = false;
      window.__df053RealWriteDone = false;
      window.__df053FailResumeGetOnce = true;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/living-memory') && init?.method === 'POST') {
          // Actually commit to the real backend without passing the abort signal, while keeping the client wait pending until Ctrl+K aborts it!
          orig(input, { method: init.method, headers: init.headers, body: init.body }).then(() => { window.__df053RealWriteDone = true; });
          return new Promise((_, reject) => {
            const onAbort = () => {
              window.__df053AbortedRemember = true;
              reject(new DOMException('Aborted', 'AbortError'));
            };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        if (window.__df053FailResumeGetOnce && url.includes('/api/dafeiyu/living-memory?') && (!init?.method || init.method === 'GET')) {
          window.__df053FailResumeGetOnce = false;
          window.fetch = orig;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-persona-panel=memory] [data-memory-add-form] button[type=submit]');
    await wait("window.__df053RealWriteDone === true && document.querySelector('[data-persona-panel=memory] [aria-label=\"刷新活体记忆与引擎插槽\"]')?.disabled === true");
    await palette("");
    await wait("window.__df053AbortedRemember === true");
    await key("Escape", "Escape", 27);
    await wait("!document.querySelector('.vz-palette') && document.querySelector('[data-remember-uncertain=\"1\"]') && document.querySelector('[data-memory-add-form] button[type=submit]')?.disabled === true");
    // P1-B: A second aborted action (memory_cfg) on 'memory' while rememberUncertain is active MUST NOT overwrite the remember latch!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df053AbortedCfg = false;
      window.__df053FailResumeGet2 = true;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings') && init?.method === 'POST') {
          return new Promise((_, reject) => {
            const onAbort = () => {
              window.__df053AbortedCfg = true;
              reject(new DOMException('Aborted', 'AbortError'));
            };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        if (window.__df053FailResumeGet2 && url.includes('/api/dafeiyu/living-memory?') && (!init?.method || init.method === 'GET')) {
          window.__df053FailResumeGet2 = false;
          window.fetch = orig;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-persona-panel=memory] [data-memory-engine-form] button[type=submit]');
    await wait("document.querySelector('[data-persona-panel=memory] [aria-label=\"刷新活体记忆与引擎插槽\"]')?.disabled === true");
    // Switching to diary aborts memory_cfg AND must NOT show memory's alert or reconcile banner!
    await click('.fan-item[data-item-id="ideas:diary"]');
    await wait("window.__df053AbortedCfg === true && document.querySelector('[data-persona-panel=diary]')");
    assert.equal(await run("Boolean(document.querySelector('[data-persona-panel=diary] .vz-alert, [data-persona-reconcile]'))"), false, "P1-3: memory errors/reconcile must NOT bleed into diary");
    // Return to memory while first GET fails -> rememberUncertain MUST STILL BE LOCKED (not overwritten by memory_cfg)!
    await click('.fan-item[data-item-id="ideas:memory"]');
    await wait("document.querySelector('[data-persona-panel=memory] .vz-alert') && document.querySelector('[data-remember-uncertain=\"1\"]') && document.querySelector('[data-memory-add-form] button[type=submit]')?.disabled === true");
    await click('[data-persona-panel=memory] .vz-alert button', "重试");
    await wait("document.querySelector('[data-persona-reconcile=\"1\"]') && !document.querySelector('[data-remember-uncertain]') && [...document.querySelectorAll('[data-persona-panel=memory] [data-memory-id]')].some(el => el.textContent.includes('跨筛选中断真落库记忆'))");
    assert.equal(await run("document.querySelector('[data-persona-panel=memory] [aria-label=\"按标签筛选记忆\"]').value"), "", "P1-B: recovery refresh must clear stale tag filter");
    await fill('[data-persona-panel=memory] [name="memory_text"]', "");
    await fill('[data-persona-panel=memory] [name="tags"]', "");
    // Retract committed test memory cleanly.
    await run("[...[...document.querySelectorAll('[data-persona-panel=memory] [data-memory-id]')].find(el => el.textContent.includes('跨筛选中断真落库记忆')).querySelectorAll('button')].at(-1).click()");
    await wait("![...document.querySelectorAll('[data-persona-panel=memory] [data-memory-id]')].some(el => el.textContent.includes('跨筛选中断真落库记忆'))");
    // Pin & retract verified memory.
    await run("[...document.querySelectorAll('[data-persona-panel=memory] [data-memory-id]')].find(el => el.textContent.includes('喝乌龙茶不喜欢加糖'))?.querySelector('button')?.click()");
    await wait("[...document.querySelectorAll('[data-persona-panel=memory] [data-memory-id]')].some(el => el.textContent.includes('喝乌龙茶不喜欢加糖') && el.textContent.includes('已钉住'))");
    await run("[...[...document.querySelectorAll('[data-persona-panel=memory] [data-memory-id]')].find(el => el.textContent.includes('喝乌龙茶不喜欢加糖')).querySelectorAll('button')].at(-1).click()");
    await wait("![...document.querySelectorAll('[data-persona-panel=memory] [data-memory-id]')].some(el => el.textContent.includes('喝乌龙茶不喜欢加糖'))");
    // P2-1 + P2-B: Both merge drafts open simultaneously: non-409 failure preserves mergeDraft, AND 409 on pending merge clears ONLY mergeDraft while keeping independent activeMergeDraft!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df053OrigMergeFetch = orig;
      window.__df053MergeMode = 'netfail';
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/living-memory?') && (!init?.method || init.method === 'GET')) {
          const res = await orig(input, init);
          const data = await res.json();
          data.pending = window.__df053MergeMode === 'after409' ? [] : [{
            id: 'mem_cand_p21', text: '旧候选偏好', origin: 'fish_inferred', tags: ['#偏好'],
            similar_items: [{ id: 'mem_old_p21', text: '已有旧偏好', mergeable: true }],
          }];
          data.maintenance = {
            ...(data.maintenance || {}),
            expired_promises: [],
            duplicate_pairs: [{
              reason: 'exact', similarity: 1,
              primary: { id: 'mem_pri_p21', text: '重复主条' },
              duplicate: { id: 'mem_dup_p21', text: '重复副条' },
            }],
          };
          return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes('/api/dafeiyu/living-memory') && init?.method === 'POST') {
          if (window.__df053MergeMode === '409') {
            window.__df053MergeMode = 'after409';
            return new Response(JSON.stringify({ error: '记忆状态已变化，请刷新' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
          }
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-persona-panel=memory] [aria-label="刷新活体记忆与引擎插槽"]');
    await wait("document.querySelector('[data-pending-memory-id=mem_cand_p21]') && document.querySelector('[data-dup-pair-id=mem_dup_p21]')");
    await click('[data-dup-pair-id=mem_dup_p21] button', "合并重复项");
    await wait("document.querySelector('[data-active-merge-form=mem_dup_p21] input')");
    await fill('[data-active-merge-form=mem_dup_p21] input', "独立活跃合并草稿");
    await click('[data-pending-memory-id=mem_cand_p21] button', "合并到旧项");
    await wait("document.querySelector('[data-merge-form=mem_cand_p21] input')");
    await fill('[data-merge-form=mem_cand_p21] input', "保留的合并草稿");
    await click('[data-merge-form=mem_cand_p21] button', "确认合并");
    await wait("document.querySelector('[data-persona-panel=memory] .vz-alert')");
    assert.equal(await run("document.querySelector('[data-merge-form=mem_cand_p21] input')?.value"), "保留的合并草稿", "P2-1: failed merge POST must preserve merge draft");
    // Now simulate 409 on pending merge -> clears mergeDraft, MUST preserve independent activeMergeDraft!
    await run("window.__df053MergeMode = '409'");
    await click('[data-merge-form=mem_cand_p21] button', "确认合并");
    await wait("!document.querySelector('[data-merge-form=mem_cand_p21]') && document.querySelector('[data-active-merge-form=mem_dup_p21] input')?.value === '独立活跃合并草稿'");
    await run("window.fetch = window.__df053OrigMergeFetch; delete window.__df053OrigMergeFetch; delete window.__df053MergeMode;");
    // P1-5: Remount soul-preset while settings GET fails -> shows '状态未知' (never fake '只读保护').
    await click('.vizor-entry > button:first-child');
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df053OrigFetch2 = orig;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings') && (!init?.method || init.method === 'GET')) {
          window.fetch = orig;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return orig(input, init);
      };
    })()`);
    await branch("concepts", "能力与扩展", "Soul 隔离预设");
    await click('.fan-item[data-item-id="concepts:soul-preset"]');
    await wait("document.querySelector('[data-persona-panel=soul-preset] .vz-alert') && document.querySelector('[data-preset-perm=manage_todos] b')?.textContent === '状态未知'");
    await click('.vizor-entry > button:first-child');
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");
    await branch("ideas", "人格与日记", "大肥鱼人格与节律");
    // P1-5 on memory: remount memory while settings GET fails -> engine save button stays disabled!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings') && (!init?.method || init.method === 'GET')) {
          window.fetch = orig;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return orig(input, init);
      };
    })()`);
    await click('.fan-item[data-item-id="ideas:memory"]');
    await wait("document.querySelector('[data-persona-panel=memory] .vz-alert') && document.querySelector('[data-memory-engine-form] button[type=submit]')?.disabled === true && document.querySelector('.scene[data-motion-settled=\"1\"]')");

    await click('.fan-item[data-item-id="ideas:work-session-001"]');
    await wait("document.querySelector('[data-session-detail=\"1\"]') && document.querySelector('.vz-analysis-foot .vizor-primary')?.textContent.includes('打开该会话')");
    await capture("df053-session-detail");
    assert.equal(await run("__df047State.selectedPanels.length"), panelsBeforePersona, "DF-053: Persona/Diary/Memory/Senses/Session MUST NOT jump to old workbench!");
    // P2-6: Actually click '打开该会话 →' and verify it opens work-session-001 natively, then re-enter Soul!
    await click('.vz-analysis-foot .vizor-primary');
    await wait("document.querySelector('[data-conversation-session=work-session-001]') && !document.documentElement.hasAttribute('data-dafeiyu-soul-vizor')");
    await run("window.__df047SetSession(__df047State.soulSessionId)");
    await wait("document.querySelector('.vizor-shell') && document.querySelector('.scene[data-motion-settled=\"1\"]') && document.querySelector('.jelly-label[data-module=ideas]')?.getBoundingClientRect().left > 300");
    verify("unified_three_level_verified", true);
    // Re-enter ideas:work-session-001 and verify Level 3 -> Level 2 -> Hub back chain!
    await branch("ideas", "人格与日记", "大肥鱼人格与节律");
    await click('.fan-item[data-item-id="ideas:work-session-001"]');
    await wait("document.querySelector('[data-session-detail=\"1\"]')");
    await checkBack("← 返回人格与日记");
    await click(".vizor-entry > button:first-child");
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.module-browser h1')?.textContent==='人格与日记'");
    await backToHub();

    // G2. DF-054 native Level-3 Settings & System Workspace (7 sections under drafts, ZERO dfy-tab:6/dfy-tab:4 jumps).
    const panelsBeforeSettings = await run("__df047State.selectedPanels.length");
    // 1) Verify concepts:soul-preset shortcut navigates natively to drafts:soul (no old workbench jump!).
    await branch("concepts", "能力与扩展", "Soul 隔离预设");
    await click('.fan-item[data-item-id="concepts:soul-preset"]');
    await wait("document.querySelector('[data-persona-panel=soul-preset]')");
    await click('[data-persona-panel=soul-preset] button', "前往 Soul 对话与工具权限设置");
    await wait("document.querySelector('[data-settings-panel=soul] [data-soul-save-bar]') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
    assert.equal(await run("__df047State.selectedPanels.length"), panelsBeforeSettings, "DF-054: soul-preset link must open native drafts:soul");
    // Verify differential save baseline on drafts:soul + zero-side-effect read-only morning preview!
    assert.equal(await run("document.querySelector('[data-soul-save-bar] button')?.disabled"), true);
    assert.match(await run("document.querySelector('[data-soul-save-bar] button').textContent"), /无未保存改动/);
    await click('[data-settings-panel=soul] input[name="dispatch_activities"]');
    await wait("document.querySelector('[data-soul-save-bar] button')?.textContent.includes('保存 Soul 改动（1 项）')");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054SoulPatchBody = null;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings') && init?.method === 'POST') {
          window.__df054SoulPatchBody = JSON.parse(String(init.body || '{}'));
          window.fetch = orig;
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-soul-save-bar] button');
    await wait("document.querySelector('[data-settings-feedback=\"1\"]')?.textContent.includes('已局部保存 1 项 Soul 设置')");
    assert.deepEqual(await run("window.__df054SoulPatchBody"), { soul: { tool_permissions: { dispatch_activities: false } } });
    await click('[data-proactive-settings="1"] button', "预览晨报（只读）");
    await wait("document.querySelector('[data-proactive-preview=morning]')");
    await capture("df054-soul");
    // P1-8: Proactive preview raw error generated in devMode MUST sanitize immediately upon switching to clean mode!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/proactive/preview')) {
          window.fetch = orig;
          return Promise.reject(new Error('synthetic-preview-raw-err-987'));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-proactive-settings="1"] button', "预览晚间复盘（只读）");
    await wait("document.querySelector('[data-proactive-preview-error=\"1\"]')?.textContent.includes('synthetic-preview-raw-err-987')");
    await command("切换纯净预览");
    await wait("!document.querySelector('[data-vizor-dev-trigger]') && !document.querySelector('[data-proactive-preview-error=\"1\"]')?.textContent.includes('synthetic-preview-raw-err-987')");
    await command("开启开发者与诊断模式");
    await wait("!!document.querySelector('[data-vizor-dev-trigger]')");
    // Restore dispatch_activities back to true, waiting for explicit success receipt AND GET readback!
    await click('[data-settings-panel=soul] input[name="dispatch_activities"]');
    await wait("document.querySelector('[data-soul-save-bar] button')?.textContent.includes('保存 Soul 改动（1 项）')");
    await click('[data-soul-save-bar] button');
    await wait("document.querySelector('[data-settings-feedback=\"1\"]')?.textContent.includes('已局部保存 1 项 Soul 设置') && document.querySelector('[data-soul-save-bar] button')?.disabled === true");
    const restoredSoul = await (await fetch(base + "/api/dafeiyu/settings", authHeaders)).json();
    assert.equal(restoredSoul.settings.soul.tool_permissions.dispatch_activities, true, "DF-054: dispatch_activities readback must be restored to true");

    // 2) Return to Level-2 drafts directory and screenshot it, then test drafts:models CRUD + P1-1/P1-2/P1-6/P1-7/P1-9/P2-6!
    await click(".vizor-entry > button:first-child");
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.module-browser h1')?.textContent==='偏好与系统' && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");
    await capture("df054-drafts-level2");
    await click('.fan-item[data-item-id="drafts:models"]');
    await wait("document.querySelector('[data-settings-panel=models] [data-provider-manager]') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
    // P1-A: Verify zero idle GET /api/dafeiyu/settings polling loop!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054OrigIdleFetch = orig;
      window.__df054IdleSettingsGets = 0;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings') && (!init?.method || init.method === 'GET')) {
          window.__df054IdleSettingsGets += 1;
        }
        return orig(input, init);
      };
    })()`);
    await delay(420);
    const idleGets = await run("(() => { const n = window.__df054IdleSettingsGets; window.fetch = window.__df054OrigIdleFetch; delete window.__df054OrigIdleFetch; return n; })()");
    assert.equal(idleGets, 0, "P1-A: SettingsWorkspace must NOT trigger idle GET loop (got " + idleGets + ")");
    // P1-1 + P2-6 + P2-C: Unsaved shared soul_default_model draft in models survives signal-verified manual refresh AND switching to drafts:system and back; reverting clears dirty badge!
    await run(`(() => {
      const sel = document.querySelector('[data-setting-slot=soul] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'probe-processor');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait("document.querySelector('[data-setting-slot=soul] select')?.value === 'probe-processor' && document.querySelector('[data-settings-panel=models]')?.textContent.includes('未保存改动')");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054RefreshDone = false;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings') && (!init?.method || init.method === 'GET')) {
          window.fetch = orig;
          const res = await orig(input, init);
          const text = await res.text();
          window.__df054RefreshDone = true;
          return new Response(text, { status: res.status, headers: res.headers });
        }
        return orig(input, init);
      };
    })()`);
    await click('[aria-label="刷新模型与路由"]');
    await wait("window.__df054RefreshDone === true");
    assert.equal(await run("document.querySelector('[data-setting-slot=soul] select')?.value"), "probe-processor", "P1-1: shared soul model draft must survive refresh");
    await click('.fan-item[data-item-id="drafts:system"]');
    await wait("document.querySelector('[data-vizor-workspace=system]')");
    await click('.fan-item[data-item-id="drafts:models"]');
    await wait("document.querySelector('[data-settings-panel=models] [data-setting-slot=soul]')");
    assert.equal(await run("document.querySelector('[data-setting-slot=soul] select')?.value"), "probe-processor", "P2-6: models draft must survive switch to drafts:system and back");
    // P2-C: Reverting soulModel back to original clears derived soulModelDirty badge!
    await run(`(() => {
      const sel = document.querySelector('[data-setting-slot=soul] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'probe-soul');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait("!document.querySelector('[data-settings-panel=models]')?.textContent.includes('未保存改动')");
    // P1-C + P2-1 + P2-2 + P1-2:
    // (a) Models save 503 with test-model result under changed route -> reconcile rolls route back AND clears stale B test result (P2-2) + locks Soul cross-section until reconciled (P1-C)!
    // (b) Soul-only model change 503 -> reconcile on models -> switch back to soul with GET blocked -> ZERO orphan persist:soul lock (P2-1)!
    // (c) Soul model B->A 503 (server applied A), user reverts draft back to B -> reconcile preserves draft B & updates baseline to A (P1-2)!
    await run(`(() => {
      const sel = document.querySelector('[data-setting-slot=soul] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'probe-processor');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    // P2-2: Run slot test under probe-processor so result exists before 503 + reconcile rollback.
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/test-model') && init?.method === 'POST') {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({
            ok: true, elapsed_ms: 33, model_id: 'probe-processor/processor', finish_reason: 'stop', json_ok: true, usage: { total_tokens: 11 },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-setting-slot=soul] button', "测试连通性");
    await wait("document.querySelector('[data-slot-test-result=soul]')?.textContent.includes('JSON 校验通过')");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054OrigP1CFetch = orig;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings')) {
          return Promise.resolve(new Response(JSON.stringify({ error: { message: '503 temp down' } }), {
            status: 503, headers: { 'Content-Type': 'application/json' },
          }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-settings-panel=models] button', "保存模型设置");
    await wait("document.querySelector('[data-settings-uncertain=\"1\"]')");
    await click('.fan-item[data-item-id="drafts:soul"]');
    await wait("document.querySelector('[data-settings-panel=soul] [data-settings-uncertain=\"1\"]') && document.querySelector('[data-soul-save-bar] button')?.disabled === true");
    await run("window.fetch = window.__df054OrigP1CFetch; delete window.__df054OrigP1CFetch;");
    await click('[data-settings-panel=soul] [data-settings-uncertain="1"] button', "立即核对");
    await wait("!document.querySelector('[data-settings-panel=soul] [data-settings-uncertain=\"1\"]') && document.querySelector('[data-setting-slot=soul_section] select')?.value === 'probe-soul'");
    // Reconcile models too and assert P2-2 cleared the stale probe-processor test result on soul slot!
    await click('.fan-item[data-item-id="drafts:models"]');
    await wait("document.querySelector('[data-settings-panel=models] [data-provider-manager]') && !document.querySelector('[data-settings-panel=models] [data-settings-uncertain=\"1\"]')");
    assert.equal(await run("!!document.querySelector('[data-slot-test-result=soul]')"), false, "P2-2: reconciling route back to probe-soul must invalidate stale probe-processor test result");

    // P2-1: Change ONLY soulModel on drafts:soul -> 503 -> reconcile on drafts:models -> return to drafts:soul with GET blocked -> NO orphan lock!
    await click('.fan-item[data-item-id="drafts:soul"]');
    await wait("document.querySelector('[data-settings-panel=soul] [data-setting-slot=soul_section]')");
    await run(`(() => {
      const sel = document.querySelector('[data-setting-slot=soul_section] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'probe-processor');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait("document.querySelector('[data-soul-save-bar] button')?.textContent.includes('保存 Soul 改动（1 项）')");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054OrigP21Fetch = orig;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings')) {
          return Promise.resolve(new Response(JSON.stringify({ error: { message: '503 soul-only' } }), {
            status: 503, headers: { 'Content-Type': 'application/json' },
          }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-soul-save-bar] button');
    await wait("document.querySelector('[data-settings-panel=soul] [data-settings-uncertain=\"1\"]')");
    await click('.fan-item[data-item-id="drafts:models"]');
    await wait("document.querySelector('[data-settings-panel=models] [data-settings-uncertain=\"1\"]')");
    await run("window.fetch = window.__df054OrigP21Fetch; delete window.__df054OrigP21Fetch;");
    await click('[data-settings-panel=models] [data-settings-uncertain="1"] button', "立即核对");
    await wait("!document.querySelector('[data-settings-panel=models] [data-settings-uncertain=\"1\"]')");
    // Block GET on returning to drafts:soul so any orphan persist:soul lock CANNOT be masked by auto-GET!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054OrigOrphanFetch = orig;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings') && (!init?.method || init.method === 'GET')) {
          return Promise.resolve(new Response(JSON.stringify({ error: { message: '503 hold orphan check' } }), {
            status: 503, headers: { 'Content-Type': 'application/json' },
          }));
        }
        return orig(input, init);
      };
    })()`);
    await click('.fan-item[data-item-id="drafts:soul"]');
    await wait("document.querySelector('[data-settings-panel=soul] [data-settings-stale=\"1\"]')");
    assert.equal(await run("!!document.querySelector('[data-settings-panel=soul] [data-settings-uncertain=\"1\"]')"), false, "P2-1: reconciling soul-only model save on models must leave ZERO orphan lock on soul");
    await run("window.fetch = window.__df054OrigOrphanFetch; delete window.__df054OrigOrphanFetch;");
    await click('[aria-label="刷新Soul 对话与工具"]');
    await wait("!document.querySelector('[data-settings-panel=soul] [data-settings-stale=\"1\"]')");

    // P1-2: Soul model probe-soul -> probe-processor save 503 (server actually saved probe-processor), user reverts draft back to probe-soul,
    // visits ANOTHER section (drafts:owner triggers ordinary GET returning probe-processor!), then returns to drafts:soul -> draft probe-soul MUST survive & baseline update to probe-processor!
    await run(`(() => {
      const sel = document.querySelector('[data-setting-slot=soul_section] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'probe-processor');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait("document.querySelector('[data-soul-save-bar] button')?.textContent.includes('保存 Soul 改动（1 项）')");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054OrigP12Fetch = orig;
      window.__df054OwnerDetourGets = 0;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings') && init?.method === 'POST') {
          return new Response(JSON.stringify({ error: { message: '503 lost receipt' } }), {
            status: 503, headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/dafeiyu/settings') && (!init?.method || init.method === 'GET')) {
          const res = await orig(input, init);
          const json = await res.json();
          json.soul_default_model = { provider: 'probe-processor', model: 'processor' };
          window.__df054OwnerDetourGets += 1;
          return new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-soul-save-bar] button');
    await wait("document.querySelector('[data-settings-panel=soul] [data-settings-uncertain=\"1\"]')");
    // User reverts back to original baseline probe-soul, then detours through drafts:owner (wait for owner's ordinary GET returning probe-processor!) before returning to drafts:soul!
    await run(`(() => {
      const sel = document.querySelector('[data-setting-slot=soul_section] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'probe-soul');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await click('.fan-item[data-item-id="drafts:owner"]');
    await wait("document.querySelector('[data-settings-panel=owner] [data-settings-owner-form]') && window.__df054OwnerDetourGets >= 1");
    await click('.fan-item[data-item-id="drafts:soul"]');
    await wait("document.querySelector('[data-settings-panel=soul] [data-settings-reconcile=\"1\"]')?.textContent.includes('保留你继续修改的新模型草稿')");
    assert.equal(await run("document.querySelector('[data-setting-slot=soul_section] select')?.value"), "probe-soul", "P1-2: reverting soulModel to old baseline after 503 must survive detour via owner section!");
    assert.match(await run("document.querySelector('[data-soul-save-bar] button').textContent"), /保存 Soul 改动（1 项）/, "P1-2: server baseline must update to probe-processor so diff against preserved probe-soul is 1");
    await run("window.fetch = window.__df054OrigP12Fetch; delete window.__df054OrigP12Fetch;");
    // Refresh from real backend (where soul_default_model is probe-soul) to restore clean baseline and return to drafts:models!
    await click('[aria-label="刷新Soul 对话与工具"]');
    await wait("document.querySelector('[data-soul-save-bar] button')?.disabled === true");
    await click('.fan-item[data-item-id="drafts:models"]');
    await wait("document.querySelector('[data-settings-panel=models] [data-provider-manager]')");
    // P2-2 extra: (a) Ordinary refresh changing group_notes aborts in-flight test-model; (b) Server slot_params.group_notes change invalidates Soul slot test result!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054OrigP22Extra = orig;
      window.__df054OrdTestAborted = false;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/test-model') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body || '{}'));
          if (body.provider === 'probe-processor') {
            return new Promise((_, reject) => {
              const onAbort = () => { window.__df054OrdTestAborted = true; reject(new DOMException('Aborted', 'AbortError')); };
              if (init.signal?.aborted) onAbort();
              else init.signal?.addEventListener('abort', onAbort, { once: true });
            });
          }
          return new Response(JSON.stringify({
            ok: true, elapsed_ms: 21, model_id: body.provider + '/' + body.model, finish_reason: 'stop', json_ok: true, usage: { total_tokens: 5 },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes('/api/dafeiyu/settings') && (!init?.method || init.method === 'GET')) {
          const res = await orig(input, init);
          const json = await res.json();
          json.settings.models.group_notes = { provider: 'probe-soul', model: 'soul' };
          json.settings.models.slot_params.group_notes = { ...(json.settings.models.slot_params.group_notes || {}), timeout_s: 55 };
          return new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return orig(input, init);
      };
    })()`);
    // First produce a Soul slot test result under default server slot_params, and start an in-flight test on group_notes.
    await click('[data-setting-slot=soul] button', "测试连通性");
    await wait("document.querySelector('[data-slot-test-result=soul]')?.textContent.includes('JSON 校验通过')");
    await click('[data-setting-slot=group_notes] button', "测试连通性");
    await wait("document.querySelector('[data-setting-slot=group_notes] button')?.textContent.includes('测速中')");
    // Trigger ordinary background sync returning changed group_notes & changed slot_params.group_notes.timeout_s=55!
    await run("window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await wait("window.__df054OrdTestAborted === true && !document.querySelector('[data-slot-test-result=soul]') && document.querySelector('[data-setting-slot=group_notes] button')?.textContent.includes('测试连通性')");
    await run("window.fetch = window.__df054OrigP22Extra; delete window.__df054OrigP22Extra;");
    await click('[aria-label="刷新模型与路由"]');
    await wait("document.querySelector('[data-setting-slot=group_notes] select')?.value === 'probe-processor'");
    // P2-2 round-5: (a) Provider save receipt goes through applySnapshot -> syncs clean Soul model AND aborts in-flight slot test when server slot_params change;
    // (b) Soul-only save (`scope === 'soul_model'`) returning changed server slot_params invalidates fallback slot test result permanently (even after params revert)!
    await click('[data-provider-manager="1"] button', "添加自定义供应商");
    await wait("document.querySelector('[data-provider-editor=\"1\"]')");
    await fill('[data-provider-editor="1"] [name="provider_id"]', "custom-snap-check");
    await fill('[data-provider-editor="1"] [name="provider_url"]', "http://127.0.0.1:18089/v1");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054ProvTestAborted = false;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/test-model') && init?.method === 'POST') {
          return new Promise((_, reject) => {
            const onAbort = () => { window.__df054ProvTestAborted = true; reject(new DOMException('Aborted', 'AbortError')); };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        if (url.includes('/api/dafeiyu/settings/provider') && init?.method === 'POST') {
          window.fetch = orig;
          const settingsUrl = url.replace(/\\/settings\\/provider.*$/, '/settings');
          const res = await orig(settingsUrl, { headers: init?.headers });
          const json = await res.json();
          json.soul_default_model = { provider: 'probe-processor', model: 'processor' };
          json.settings.models.slot_params.group_notes = { ...(json.settings.models.slot_params.group_notes || {}), timeout_s: 55 };
          return new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-setting-slot=group_notes] button', "测试连通性");
    await wait("document.querySelector('[data-setting-slot=group_notes] button')?.textContent.includes('测速中')");
    await click('[data-provider-editor="1"] button[type=submit]');
    await wait("!document.querySelector('[data-provider-editor=\"1\"]') && window.__df054ProvTestAborted === true && document.querySelector('[data-setting-slot=soul] select')?.value === 'probe-processor'");
    assert.equal(await run("document.querySelector('[data-settings-panel=models]')?.textContent.includes('未保存改动')"), false, "P1-2: provider receipt syncing clean Soul model must not leave fake dirty state");
    await click('[aria-label="刷新模型与路由"]');
    await wait("document.querySelector('[data-setting-slot=soul] select')?.value === 'probe-soul'");
    // (b) Fallback slot test result invalidated permanently by soul_model save when server slot_params change!
    await run(`(() => {
      const det = [...document.querySelectorAll('[data-settings-panel=models] details')].find(d => d.textContent.includes('失败自动回退备选模型'));
      if (det) det.open = true;
      const sel = document.querySelector('[data-setting-slot=fb_group_notes] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'probe-processor');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait("document.querySelector('[data-setting-slot=fb_group_notes] select')?.value === 'probe-processor'");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/test-model') && init?.method === 'POST') {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({
            ok: true, elapsed_ms: 19, model_id: 'probe-processor/processor', finish_reason: 'stop', json_ok: true, usage: { total_tokens: 7 },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-setting-slot=fb_group_notes] button', "测试连通性");
    await wait("document.querySelector('[data-slot-test-result=fb_group_notes]')?.textContent.includes('JSON 校验通过')");
    await click('.fan-item[data-item-id="drafts:soul"]');
    await wait("document.querySelector('[data-settings-panel=soul] [data-setting-slot=soul_section]')");
    await run(`(() => {
      const sel = document.querySelector('[data-setting-slot=soul_section] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'probe-processor');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054OrigSoulFbTest = orig;
      window.__df054SoulFbPost2Done = false;
      let postStep = 0;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings') && init?.method === 'POST') {
          postStep += 1;
          const res = await orig(url, { headers: init?.headers });
          const json = await res.json();
          if (postStep === 1) {
            json.soul_default_model = { provider: 'probe-processor', model: 'processor' };
            json.settings.models.slot_params.group_notes = { ...(json.settings.models.slot_params.group_notes || {}), timeout_s: 55 };
          } else {
            // Second soul_model save restores timeout_s=null BEFORE any ordinary GET runs on models!
            json.soul_default_model = { provider: 'probe-soul', model: 'soul' };
            json.settings.models.slot_params.group_notes = { ...(json.settings.models.slot_params.group_notes || {}), timeout_s: null };
            window.__df054SoulFbPost2Done = true;
          }
          return new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (postStep >= 2 && url.includes('/api/dafeiyu/settings') && (!init?.method || init.method === 'GET')) {
          // Block ordinary GET on returning to drafts:models so ONLY the earlier soul_model invalidation can clear the cache!
          return new Response(JSON.stringify({ error: { message: '503 hold models get' } }), {
            status: 503, headers: { 'Content-Type': 'application/json' },
          });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-soul-save-bar] button');
    await wait("document.querySelector('[data-settings-feedback=\"1\"]')?.textContent.includes('已局部保存 1 项 Soul 设置')");
    await run(`(() => {
      const sel = document.querySelector('[data-setting-slot=soul_section] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'probe-soul');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait("document.querySelector('[data-soul-save-bar] button')?.textContent.includes('保存 Soul 改动（1 项）')");
    await click('[data-soul-save-bar] button');
    await wait("window.__df054SoulFbPost2Done === true && document.querySelector('[data-soul-save-bar] button')?.textContent.includes('Soul 设置无未保存改动') && document.querySelector('[data-settings-feedback=\"1\"]')?.textContent.includes('已局部保存 1 项 Soul 设置')");
    await click('.fan-item[data-item-id="drafts:models"]');
    await wait("document.querySelector('[data-settings-panel=models] [data-settings-stale=\"1\"]') && document.querySelector('[data-setting-slot=fb_group_notes]')");
    assert.equal(await run("!!document.querySelector('[data-slot-test-result=fb_group_notes]')"), false, "P2-2: soul_model save with changed server slot_params must delete fallback test result from state even if params revert before any ordinary GET");
    await run("window.fetch = window.__df054OrigSoulFbTest; delete window.__df054OrigSoulFbTest;");
    await click('[aria-label="刷新模型与路由"]');
    await wait("!document.querySelector('[data-settings-panel=models] [data-settings-stale=\"1\"]')");
    // Reset fb_group_notes back to empty and save to clear modelsDirty cleanly.
    await run(`(() => {
      const sel = document.querySelector('[data-setting-slot=fb_group_notes] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, '');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await click('[data-settings-panel=models] button', "保存模型设置");
    await wait("document.querySelector('[data-settings-feedback=\"1\"]')?.textContent.includes('模型路由与推理参数已保存') && document.querySelector('[data-setting-slot=soul] select')?.value === 'probe-soul'");
    // Provider CRUD: Add + fetch-models body check + Edit cross-origin key guard + Same-origin keep key + Concurrent fetch/test + Interrupted save preserves route draft + Delete invalid-route guard!
    await click('[data-provider-manager="1"] button', "添加自定义供应商");
    await wait("document.querySelector('[data-provider-editor=\"1\"]')");
    await fill('[data-provider-editor="1"] [name="provider_id"]', "custom-local-test");
    await fill('[data-provider-editor="1"] [name="provider_name"]', "合成测试供应商");
    await fill('[data-provider-editor="1"] [name="provider_url"]', "http://127.0.0.1:18080/v1");
    await fill('[data-provider-editor="1"] [name="provider_key"]', "sk-test-99887766");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054FetchModelsReq = null;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/fetch-models') && init?.method === 'POST') {
          window.__df054FetchModelsReq = JSON.parse(String(init.body || '{}'));
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({ models: [{ id: 'mock-fast-1' }, { id: 'mock-deep-2' }] }), {
            status: 200, headers: { 'Content-Type': 'application/json' },
          }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-provider-editor="1"] button', "从接口拉取可用模型");
    await wait("document.querySelector('[data-provider-editor=\"1\"] textarea')?.value.includes('mock-fast-1')");
    assert.deepEqual(await run("window.__df054FetchModelsReq"), { base_url: "http://127.0.0.1:18080/v1", api_key: "sk-test-99887766" });
    await click('[data-provider-editor="1"] button[type=submit]');
    await wait("document.querySelector('[data-custom-provider=custom-local-test]') && !document.querySelector('[data-provider-editor=\"1\"]')");
    const providerRowText = await run("document.querySelector('[data-custom-provider=custom-local-test]').textContent");
    assert.match(providerRowText, /合成测试供应商/);
    assert.equal(providerRowText.includes("sk-test-99887766"), false, "Raw API key must never appear in UI");
    // P1-6 + P1-G + P2-A: Duplicate custom ID & host ID collision blocked, plaintext provKey cleared across section switch, and URL edit cancels in-flight fetch-models!
    await click('[data-provider-manager="1"] button', "添加自定义供应商");
    await wait("document.querySelector('[data-provider-editor=\"1\"]')");
    await fill('[data-provider-editor="1"] [name="provider_id"]', "custom-local-test");
    await fill('[data-provider-editor="1"] [name="provider_url"]', "http://127.0.0.1:18080/v1");
    await click('[data-provider-editor="1"] button[type=submit]');
    await wait("document.querySelector('[data-settings-panel=models] .vz-alert')?.textContent.includes('已存在')");
    await fill('[data-provider-editor="1"] [name="provider_id"]', "probe-soul");
    await click('[data-provider-editor="1"] button[type=submit]');
    await wait("document.querySelector('[data-settings-panel=models] .vz-alert')?.textContent.includes('宿主内置供应商重名')");
    await fill('[data-provider-editor="1"] [name="provider_key"]', "sk-ephemeral-secret");
    await click('.fan-item[data-item-id="drafts:owner"]');
    await wait("document.querySelector('[data-settings-panel=owner]')");
    await click('.fan-item[data-item-id="drafts:models"]');
    await wait("document.querySelector('[data-provider-editor=\"1\"] [name=\"provider_key\"]')");
    assert.equal(await run("document.querySelector('[data-provider-editor=\"1\"] [name=\"provider_key\"]').value"), "", "P1-6: plaintext provKey must be wiped when leaving models");
    // P2-A: Editing URL while fetch-models is in flight aborts stale fetch so old URL models never overwrite new form!
    await fill('[data-provider-editor="1"] [name="provider_url"]', "http://127.0.0.1:18081/v1");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054ReleaseStaleFetchModels = null;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/fetch-models') && init?.method === 'POST') {
          window.fetch = orig;
          return new Promise(resolve => {
            window.__df054ReleaseStaleFetchModels = () => resolve(new Response(JSON.stringify({ models: [{ id: 'stale-url-a-model' }] }), {
              status: 200, headers: { 'Content-Type': 'application/json' },
            }));
          });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-provider-editor="1"] button', "从接口拉取可用模型");
    await wait("typeof window.__df054ReleaseStaleFetchModels === 'function'");
    await fill('[data-provider-editor="1"] [name="provider_url"]', "http://127.0.0.1:18082/v1");
    await run("window.__df054ReleaseStaleFetchModels(); delete window.__df054ReleaseStaleFetchModels;");
    await delay(80);
    assert.equal(await run("document.querySelector('[data-provider-editor=\"1\"] textarea').value.includes('stale-url-a-model')"), false, "P2-A: stale fetch-models must NOT overwrite edited form");
    await click('[data-provider-editor="1"] button', "收起");
    await wait("!document.querySelector('[data-provider-editor=\"1\"]')");
    // P1-6: Edit custom-local-test -> changing origin blocks saving/fetching without new key or clear_api_key; same-origin blank key keeps stored key!
    await click('[data-custom-provider=custom-local-test] button', "编辑");
    await wait("document.querySelector('[data-provider-editor=\"1\"] [name=\"provider_url\"]')");
    await fill('[data-provider-editor="1"] [name="provider_url"]', "http://127.0.0.1:19999/v1");
    await wait("document.querySelector('[data-origin-change-warn=\"1\"]') && document.querySelector('[data-provider-editor=\"1\"] button[type=submit]')?.disabled === true");
    await fill('[data-provider-editor="1"] [name="provider_url"]', "http://127.0.0.1:18080/v1");
    await fill('[data-provider-editor="1"] [name="provider_name"]', "合成测试供应商·已改名");
    // P1-7: Concurrent fetch-models + slot test-model must NOT lock fetchingModels or clobber each other!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054ReleaseFetch = null;
      window.__df054TestModelReq = null;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/fetch-models') && init?.method === 'POST') {
          return new Promise(resolve => {
            window.__df054ReleaseFetch = () => resolve(new Response(JSON.stringify({ models: [{ id: 'mock-fast-1' }, { id: 'mock-deep-2' }] }), {
              status: 200, headers: { 'Content-Type': 'application/json' },
            }));
          });
        }
        if (url.includes('/api/dafeiyu/settings/test-model') && init?.method === 'POST') {
          window.__df054TestModelReq = JSON.parse(String(init.body || '{}'));
          return Promise.resolve(new Response(JSON.stringify({
            ok: true, elapsed_ms: 42, model_id: 'probe-processor/processor', finish_reason: 'stop', json_ok: true, usage: { total_tokens: 18 },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return orig(input, init);
      };
      window.__df054RestoreConcurrentFetch = () => { window.fetch = orig; };
    })()`);
    await click('[data-provider-editor="1"] button', "从接口拉取可用模型");
    await wait("typeof window.__df054ReleaseFetch === 'function'");
    await click('[data-setting-slot=group_notes] button', "测试连通性");
    await wait("document.querySelector('[data-slot-test-result=group_notes]')?.textContent.includes('JSON 校验通过')");
    assert.equal(await run("window.__df054TestModelReq?.provider"), "probe-processor");
    assert.equal(await run("window.__df054TestModelReq?.model"), "processor");
    await run("window.__df054ReleaseFetch(); window.__df054RestoreConcurrentFetch(); delete window.__df054ReleaseFetch; delete window.__df054RestoreConcurrentFetch;");
    await wait("!document.querySelector('[data-provider-editor=\"1\"] button')?.disabled && document.querySelector('[data-provider-editor=\"1\"]')?.textContent.includes('从接口拉取可用模型')");
    // P2-B + P1-8: Changing slot route while test-model is in flight aborts stale test result; raw test error sanitizes live in clean mode!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054ReleaseStaleSlotTest = null;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/test-model') && init?.method === 'POST') {
          window.fetch = orig;
          return new Promise(resolve => {
            window.__df054ReleaseStaleSlotTest = () => resolve(new Response(JSON.stringify({
              ok: true, elapsed_ms: 99, model_id: 'stale-model-a', finish_reason: 'stop', json_ok: true, usage: { total_tokens: 9 },
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
          });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-setting-slot=group_notes] button', "测试连通性");
    await wait("typeof window.__df054ReleaseStaleSlotTest === 'function'");
    await run(`(() => {
      const sel = document.querySelector('[data-setting-slot=group_notes] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'custom-local-test');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await run("window.__df054ReleaseStaleSlotTest(); delete window.__df054ReleaseStaleSlotTest;");
    await delay(80);
    assert.equal(await run("!!document.querySelector('[data-slot-test-result=group_notes]')"), false, "P2-B: late test-model response after route switch must be discarded");
    // P1-8: Slot test error live-sanitizes when switching to clean mode!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/test-model') && init?.method === 'POST') {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({
            ok: false, elapsed_ms: 12, model_id: 'custom-local-test/mock-fast-1', finish_reason: null, json_ok: false, usage: null, error: 'raw-slot-secret-err-456',
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-setting-slot=group_notes] button', "测试连通性");
    await wait("document.querySelector('[data-slot-test-result=group_notes]')?.textContent.includes('raw-slot-secret-err-456')");
    await command("切换纯净预览");
    await wait("!document.querySelector('[data-vizor-dev-trigger]') && !document.querySelector('[data-slot-test-result=group_notes]')?.textContent.includes('raw-slot-secret-err-456')");
    await command("开启开发者与诊断模式");
    await wait("!!document.querySelector('[data-vizor-dev-trigger]')");
    // P1-2: Unsaved route draft in group_notes survives interrupted provider save (Ctrl+K abort + reconcile)!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054ProvAborted = false;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/provider') && init?.method === 'POST') {
          window.fetch = orig;
          // Commit to real backend while keeping client wait pending until Ctrl+K aborts it.
          orig(input, { method: init.method, headers: init.headers, body: init.body });
          return new Promise((_, reject) => {
            const onAbort = () => { window.__df054ProvAborted = true; reject(new DOMException('Aborted', 'AbortError')); };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-provider-editor="1"] button[type=submit]');
    await palette("");
    await wait("window.__df054ProvAborted === true");
    await key("Escape", "Escape", 27);
    await wait("!document.querySelector('.vz-palette') && document.querySelector('[data-settings-reconcile=\"1\"]')?.textContent.includes('未保存路由草稿已保留')");
    assert.equal(await run("document.querySelector('[data-setting-slot=group_notes] select')?.value"), "custom-local-test", "P1-2: interrupted provider save must NOT clobber unsaved route draft");
    const editedProvText = await run("document.querySelector('[data-custom-provider=custom-local-test]').textContent");
    assert.match(editedProvText, /合成测试供应商·已改名/);
    assert.match(editedProvText, /Key sk-t\*\*\*\*7766/, "P1-6: same-origin blank-key edit must keep stored key");
    await capture("df054-models");
    // P1-6 clear_api_key + P1-9 persisted disabled custom provider route marked missing and blocked!
    await click('[data-settings-panel=models] button', "保存模型设置");
    await wait("document.querySelector('[data-settings-feedback=\"1\"]')?.textContent.includes('模型路由与推理参数已保存')");
    await click('[data-custom-provider=custom-local-test] button', "编辑");
    await wait("document.querySelector('[data-provider-editor=\"1\"] [name=\"clear_api_key\"]')");
    await click('[data-provider-editor="1"] [name="clear_api_key"]');
    await run(`(() => {
      const box = [...document.querySelectorAll('[data-provider-editor="1"] input[type=checkbox]')].find(el => el.name !== 'clear_api_key');
      if (box && box.checked) box.click();
    })()`);
    await click('[data-provider-editor="1"] button[type=submit]');
    await wait("!document.querySelector('[data-provider-editor=\"1\"]') && document.querySelector('[data-custom-provider=custom-local-test]')?.textContent.includes('无 Key') && document.querySelector('[data-invalid-provider=custom-local-test]')");
    await click('[data-settings-panel=models] button', "保存模型设置");
    await wait("document.querySelector('[data-settings-panel=models] .vz-alert')?.textContent.includes('选择有效供应商')");
    await click('[data-custom-provider=custom-local-test] button', "删除");
    await wait("!document.querySelector('[data-custom-provider=custom-local-test]') && document.querySelector('[data-invalid-provider=custom-local-test]')");
    await run(`(() => {
      const sel = document.querySelector('[data-setting-slot=group_notes] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'probe-processor');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait("!document.querySelector('[data-invalid-provider]')");
    await click('[data-settings-panel=models] button', "保存模型设置");
    await wait("document.querySelector('[data-settings-feedback=\"1\"]')?.textContent.includes('模型路由与推理参数已保存')");

    // 3) drafts:owner — P1-D (503 -> edit newer draft B -> reconcile preserves B!) + save owner identity and read back!
    await click('.fan-item[data-item-id="drafts:owner"]');
    await wait("document.querySelector('[data-settings-panel=owner] [data-settings-owner-form]')");
    await fill('[data-settings-owner-form="1"] [name="owner_display_name"]', "失败草稿A");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings') && init?.method === 'POST') {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({ error: { message: '503 owner temp' } }), {
            status: 503, headers: { 'Content-Type': 'application/json' },
          }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-settings-owner-form="1"] button[type=submit]');
    await wait("document.querySelector('[data-settings-panel=owner] [data-settings-uncertain=\"1\"]') && document.querySelector('[data-settings-owner-form=\"1\"] button[type=submit]')?.disabled === true");
    await fill('[data-settings-owner-form="1"] [name="owner_display_name"]', "测试主人");
    await click('[data-settings-panel=owner] [data-settings-uncertain="1"] button', "立即核对");
    await wait("!document.querySelector('[data-settings-panel=owner] [data-settings-uncertain=\"1\"]') && document.querySelector('[data-settings-reconcile=\"1\"]')?.textContent.includes('保留你失败后继续修改的新草稿')");
    assert.equal(await run("document.querySelector('[data-settings-owner-form=\"1\"] [name=\"owner_display_name\"]').value"), "测试主人", "P1-D: reconcile must preserve newer draft edited after 503");
    await fill('[data-settings-owner-form="1"] [name="owner_aliases"]', "小测，阿测");
    await fill('[data-settings-owner-form="1"] [name="owner_qq_extra"]', "123456789");
    await click('[data-settings-owner-form="1"] button[type=submit]');
    await wait("document.querySelector('[data-settings-feedback=\"1\"]')?.textContent.includes('主人身份已保存')");
    const savedOwner = await (await fetch(base + "/api/dafeiyu/settings", authHeaders)).json();
    assert.equal(savedOwner.settings.owner_profile.display_name, "测试主人");
    assert.deepEqual(savedOwner.settings.owner_profile.qq_accounts, ["123456789"]);
    await capture("df054-owner");

    // 4) drafts:urgent — paired quiet-hours validation + save + P1-B stale GET must NOT unlock urgent self-test + P1-8 live clean sanitize + 4-channel self-test!
    await click('.fan-item[data-item-id="drafts:urgent"]');
    await wait("document.querySelector('[data-settings-panel=urgent] [data-urgent-selftest-card]')");
    await fill('[data-settings-panel=urgent] [name="urgent_model_prompt_hint"]', "导师临时改期与当天截止任务必提醒");
    await run(`(() => {
      const inp = document.querySelector('[data-settings-panel=urgent] [aria-label="免打扰开始时间"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, '23:00');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('[data-settings-panel=urgent] button', "保存提醒规则");
    await wait("document.querySelector('[data-settings-panel=urgent] .vz-alert')?.textContent.includes('成对填写')");
    await run(`(() => {
      const inp = document.querySelector('[data-settings-panel=urgent] [aria-label="免打扰结束时间"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, '07:30');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('[data-settings-panel=urgent] button', "保存提醒规则");
    await wait("document.querySelector('[data-settings-feedback=\"1\"]')?.textContent.includes('要紧提醒规则已保存')");
    // P1-B: Delayed settings GET resolving after 500 urgent test + fresh manual refresh MUST keep urgent-test lock until explicit user unlock!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054OrigUrgFetch = orig;
      window.__df054ReleaseUrgGet = null;
      let heldGet = false;
      let failedPost = false;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (!heldGet && url.includes('/api/dafeiyu/settings') && !url.includes('test-urgent') && (!init?.method || init.method === 'GET')) {
          heldGet = true;
          return new Promise(resolve => {
            window.__df054ReleaseUrgGet = () => resolve(orig(input, { method: 'GET', headers: init?.headers }));
          });
        }
        if (!failedPost && url.includes('/api/dafeiyu/settings/test-urgent') && init?.method === 'POST') {
          failedPost = true;
          return Promise.resolve(new Response(JSON.stringify({ error: { message: '500 urgent temp' } }), {
            status: 500, headers: { 'Content-Type': 'application/json' },
          }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[aria-label="刷新要紧信息提醒"]');
    await wait("typeof window.__df054ReleaseUrgGet === 'function'");
    await click('[data-urgent-selftest-card="1"] button', "发送测试要紧提醒");
    await wait("document.querySelector('[data-urgent-test-uncertain=\"1\"]') && document.querySelector('[data-urgent-selftest-card=\"1\"] button')?.disabled === true");
    await run("window.__df054ReleaseUrgGet(); window.fetch = window.__df054OrigUrgFetch; delete window.__df054ReleaseUrgGet; delete window.__df054OrigUrgFetch;");
    await click('[aria-label="刷新要紧信息提醒"]');
    await delay(120);
    assert.equal(await run("!!document.querySelector('[data-urgent-test-uncertain=\"1\"]') && document.querySelector('[data-urgent-selftest-card=\"1\"] button')?.disabled === true"), true, "P1-B: ordinary settings GET must NOT clear urgent self-test lock");
    await click('[data-unlock-urgent-test="1"]');
    await wait("!document.querySelector('[data-urgent-test-uncertain=\"1\"]') && document.querySelector('[data-urgent-selftest-card=\"1\"] button')?.disabled === false");
    // P1-8: Urgent self-test raw desktop error live-sanitizes in clean mode!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/test-urgent') && init?.method === 'POST') {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({
            event_id: 'ev_mock_err', at: new Date().toISOString(), quiet_hours_active: false,
            board: { ok: true }, desktop: { ok: false, error: 'raw-toast-pipe-err-777' },
            soul: { ok: true, note: 'ok' }, clawbot: { ok: false, skipped: true, reason: '未绑定' },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-urgent-selftest-card="1"] button', "发送测试要紧提醒");
    await wait("document.querySelector('[data-urgent-test-result=\"1\"]')?.textContent.includes('raw-toast-pipe-err-777')");
    await command("切换纯净预览");
    await wait("!document.querySelector('[data-vizor-dev-trigger]') && !document.querySelector('[data-urgent-test-result=\"1\"]')?.textContent.includes('raw-toast-pipe-err-777')");
    await command("开启开发者与诊断模式");
    await wait("!!document.querySelector('[data-vizor-dev-trigger]')");
    // P2-3: Starting a new self-test that fails 500 clears the stale prior 4-channel report immediately!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/test-urgent') && init?.method === 'POST') {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({ error: { message: '500 clear old report' } }), {
            status: 500, headers: { 'Content-Type': 'application/json' },
          }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-urgent-selftest-card="1"] button', "发送测试要紧提醒");
    await wait("document.querySelector('[data-urgent-test-uncertain=\"1\"]') && !document.querySelector('[data-urgent-test-result=\"1\"]')");
    await click('[data-unlock-urgent-test="1"]');
    await wait("!document.querySelector('[data-urgent-test-uncertain=\"1\"]')");
    assert.equal(await run("document.querySelector('[data-urgent-selftest-card=\"1\"] input[type=checkbox]').checked"), false);
    const deskBeforeUrgent = state.db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM notify_desktop_items").get().n);
    const outboxBeforeUrgent = state.db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM notify_clawbot_outbox").get().n);
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054UrgentTestReq = null;
      window.__df054UrgentRealDone = false;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/test-urgent') && init?.method === 'POST') {
          window.__df054UrgentTestReq = JSON.parse(String(init.body || '{}'));
          window.fetch = orig;
          const res = await orig(input, init);
          const txt = await res.text();
          window.__df054UrgentRealDone = true;
          return new Response(txt, { status: res.status, headers: res.headers });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-urgent-selftest-card="1"] button', "发送测试要紧提醒");
    await wait("window.__df054UrgentRealDone === true && document.querySelectorAll('[data-urgent-test-result=\"1\"] .vz-ws-kv').length === 4 && !document.querySelector('[data-urgent-test-result=\"1\"]').textContent.includes('raw-toast-pipe-err-777')");
    assert.deepEqual(await run("window.__df054UrgentTestReq"), { include_clawbot: false, force: true });
    const urgentResultText = await run("document.querySelector('[data-urgent-test-result=\"1\"]').textContent");
    for (const chLabel of ["活动大黑板", "Windows 桌面弹窗", "大肥鱼主会话", "微信 ClawBot"]) {
      assert.ok(urgentResultText.includes(chLabel), "Missing channel in urgent self-test result: " + chLabel);
    }
    assert.equal(state.db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM notify_desktop_items").get().n), deskBeforeUrgent + 1);
    assert.equal(state.db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM notify_clawbot_outbox").get().n), outboxBeforeUrgent);
    await capture("df054-urgent");
    // Clean synthetic urgent test item so Inbox test baseline stays crisp.
    state.db.runInTransaction(tx => tx.prepare("DELETE FROM notify_desktop_items WHERE event_id LIKE 'test_urgent_%'").run());

    // 5) drafts:capture — P1-2 interrupted apply-budget preserves form draft + preset + numeric input + save + backend readback!
    await click('.fan-item[data-item-id="drafts:capture"]');
    await wait("document.querySelector('[data-settings-panel=capture] [name=\"normal_token_limit\"]')");
    await click('[data-settings-panel=capture] button', "重度活跃");
    await fill('[data-settings-panel=capture] [name="recent_context_count"]', "8");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054BudgetAborted = false;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/settings/apply-budget') && init?.method === 'POST') {
          window.fetch = orig;
          return new Promise((_, reject) => {
            const onAbort = () => { window.__df054BudgetAborted = true; reject(new DOMException('Aborted', 'AbortError')); };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-settings-panel=capture] button', "全部不设日上限");
    await palette("");
    await wait("window.__df054BudgetAborted === true");
    await key("Escape", "Escape", 27);
    await wait("!document.querySelector('.vz-palette') && document.querySelector('[data-settings-reconcile=\"1\"]')?.textContent.includes('表单草稿已保留')");
    assert.equal(await run("document.querySelector('[data-settings-panel=capture] [name=\"normal_token_limit\"]').value"), "150000", "P1-2: interrupted apply-budget must preserve capture draft");
    await click('[data-settings-panel=capture] button', "保存采集与预算设置");
    await wait("document.querySelector('[data-settings-feedback=\"1\"]')?.textContent.includes('采集与预算设置已保存')");
    const savedCapture = await (await fetch(base + "/api/dafeiyu/settings", authHeaders)).json();
    assert.equal(savedCapture.settings.defaults.normal_token_limit, 150000);
    assert.equal(savedCapture.settings.defaults.important_token_limit, 300000);
    assert.equal(savedCapture.settings.defaults.recent_context_count, 8);
    await capture("df054-capture");
    // Restore baseline default token limits (15000 / 30000) so downstream Channels budget preset test sees clean baseline.
    await patchSettings({ defaults: { normal_token_limit: 15000, important_token_limit: 30000, recent_context_count: 6 } });

    // 6) drafts:space — boot mode persistence + inline quick prompts CRUD + Voice Route A card!
    await click('.fan-item[data-item-id="drafts:space"]');
    await wait("document.querySelector('[data-settings-space=\"1\"]')");
    await run(`(() => {
      const sel = document.querySelector('[data-settings-space="1"] [aria-label="启动动画播放频率"]');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'once');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    assert.equal(await run("localStorage.getItem('dafeiyu.soul.boot.mode')"), "once");
    await run(`(() => {
      const sel = document.querySelector('[data-settings-space="1"] [aria-label="启动动画播放频率"]');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'always');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    assert.equal(await run("localStorage.getItem('dafeiyu.soul.boot.mode')"), "always");
    await run("localStorage.removeItem('dafeiyu.soul.boot.mode')");
    // Inline quick prompts CRUD verification
    await click('[data-space-prompts-card="1"] button', "添加提问");
    await wait("document.querySelector('[data-space-prompts-card=\"1\"] [aria-label=\"总览快捷提问 4\"]')");
    await fill('[data-space-prompts-card="1"] [aria-label="总览快捷提问 4"]', "空间内联测试");
    await click('[data-space-prompts-card="1"] button', "保存词条");
    await wait("document.querySelector('[data-settings-feedback=\"1\"]')?.textContent.includes('总览快捷提问已更新')");
    assert.equal(await run("JSON.parse(localStorage.getItem('dafeiyu.soul.spacePrefs')).quickPrompts.at(-1)"), "空间内联测试");
    await run("[...document.querySelectorAll('[data-space-prompts-card=\"1\"] .vz-ws-inline-form')].at(-1).querySelector('button').click()");
    await click('[data-space-prompts-card="1"] button', "保存词条");
    await wait("JSON.parse(localStorage.getItem('dafeiyu.soul.spacePrefs')).quickPrompts.length === 3");
    assert.match(await run("document.querySelector('[data-settings-space=\"1\"]').textContent"), /语音通话（路线 A 预留）/);
    await capture("df054-space");

    // 7) drafts:system — open natively from DevDrawer (ZERO dfy-tab:4!), P2-F initial warnings error card, P1-E alert Retry hidden while busy, P1-4 stale poll race, P1-8/P2-F service error live-sanitize & poll recovery, P2-1 clawbot_disabled badge, P2-E coord-reset post-POST Ctrl+K does NOT lock!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/usage-warnings') && (!init?.method || init.method === 'GET')) {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({ error: { message: 'warnings down' } }), {
            status: 500, headers: { 'Content-Type': 'application/json' },
          }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-space-dev-card="1"] button', "打开开发者诊断抽屉");
    await wait("document.querySelector('[aria-label=开发者与诊断]')");
    await click('[aria-label=开发者与诊断] button', "打开后台服务与用量");
    await wait("document.querySelector('[data-vizor-workspace=system] [data-service-row=wechat]') && document.querySelector('[data-usage-warnings-error=\"1\"]')");
    assert.equal(await run("__df047State.selectedPanels.length"), panelsBeforeSettings, "DF-054: DevDrawer diagnostics must open native drafts:system");
    // P1-E: While POST services/ensure-started is in flight (with existing InlineAlert visible), Retry button is suppressed so stale GET cannot race!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054ReleaseSvcStart = null;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/services/ensure-started') && init?.method === 'POST') {
          window.fetch = orig;
          return new Promise(resolve => {
            window.__df054ReleaseSvcStart = () => resolve(orig(input, init));
          });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-service-row=wechat] button', "启动");
    await wait("typeof window.__df054ReleaseSvcStart === 'function'");
    assert.equal(
      await run("[...document.querySelectorAll('[data-vizor-workspace=system] .vz-alert button')].some(b => b.textContent.trim() === '重试')"),
      false,
      "P1-E: InlineAlert Retry must be disabled/hidden while service write is in flight",
    );
    await run("window.__df054ReleaseSvcStart(); delete window.__df054ReleaseSvcStart;");
    await wait("document.querySelector('[data-service-row=wechat]')?.textContent.includes('运行中')");
    await click('[data-service-row=wechat] button', "关闭");
    await wait("document.querySelector('[data-service-row=wechat]')?.textContent.includes('未运行')");
    // P1-8 + P2-F: Service error live-sanitizes on clean-mode switch, and subsequent background poll showing running clears stale rowErrors!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/services/ensure-started') && init?.method === 'POST') {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({
            checked_at: new Date().toISOString(),
            services: [
              { id: 'gateway', name: 'DSH 兼容网关', running: true, controllable: false, pid: 43210, status: 'running', detail: 'ok', endpoint: 'http://127.0.0.1:47321' },
              { id: 'wechat', name: '微信采集器', running: false, controllable: true, pid: null, status: 'stopped', detail: 'stopped', endpoint: null },
            ],
            results: [{ id: 'wechat', status: 'failed', detail: 'raw-svc-spawn-err-333' }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-service-row=wechat] button', "启动");
    await wait("document.querySelector('[data-service-row=wechat]')?.textContent.includes('raw-svc-spawn-err-333')");
    await command("切换纯净预览");
    await wait("!document.querySelector('[data-vizor-dev-trigger]') && !document.querySelector('[data-service-row=wechat]')?.textContent.includes('raw-svc-spawn-err-333')");
    await command("开启开发者与诊断模式");
    await wait("!!document.querySelector('[data-vizor-dev-trigger]')");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/services/status') && (!init?.method || init.method === 'GET')) {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({
            checked_at: new Date().toISOString(),
            services: [
              { id: 'gateway', name: 'DSH 兼容网关', running: true, controllable: false, pid: 43210, status: 'running', detail: 'ok', endpoint: 'http://127.0.0.1:47321' },
              { id: 'wechat', name: '微信采集器', running: true, controllable: true, pid: 43211, status: 'running', detail: 'recovered', endpoint: null },
            ],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return orig(input, init);
      };
      window.dispatchEvent(new Event('dafeiyu:soul-session-updated'));
    })()`);
    await wait("document.querySelector('[data-service-row=wechat]')?.textContent.includes('运行中') && !document.querySelector('[data-service-row=wechat]')?.textContent.includes('raw-svc-spawn-err-333')");
    // Reset to real server snapshot (clears warnings error card too).
    await click('[aria-label="刷新后台服务与用量"]');
    await wait("!document.querySelector('[data-usage-warnings-error=\"1\"]') && document.querySelector('[data-service-row=wechat]')?.textContent.includes('未运行')");
    // P1-4: Stale background services/status GET resolving AFTER POST services/ensure-started MUST NOT revert running state!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054ReleaseStaleSvcGet = null;
      let intercepted = false;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (!intercepted && url.includes('/api/dafeiyu/services/status') && (!init?.method || init.method === 'GET')) {
          intercepted = true;
          window.fetch = orig;
          return new Promise(resolve => {
            window.__df054ReleaseStaleSvcGet = () => resolve(new Response(JSON.stringify({
              checked_at: new Date().toISOString(),
              services: [
                { id: 'gateway', name: 'DSH 兼容网关', running: true, controllable: false, pid: 43210, status: 'running', detail: 'ok', endpoint: 'http://127.0.0.1:47321' },
                { id: 'wechat', name: '微信采集器', running: false, controllable: true, pid: null, status: 'stopped', detail: 'stale stopped', endpoint: null },
              ],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
          });
        }
        return orig(input, init);
      };
    })()`);
    await click('[aria-label="刷新后台服务与用量"]');
    await wait("typeof window.__df054ReleaseStaleSvcGet === 'function'");
    await click('[data-service-row=wechat] button', "启动");
    await wait("document.querySelector('[data-service-row=wechat]')?.textContent.includes('运行中')");
    await run("window.__df054ReleaseStaleSvcGet(); delete window.__df054ReleaseStaleSvcGet;");
    await delay(120);
    assert.equal(await run("document.querySelector('[data-service-row=wechat]')?.textContent.includes('运行中')"), true, "P1-4: stale services GET must NOT overwrite newer POST receipt");
    // P1-8 + P2-1: Inject synthetic outbox (clawbot_disabled + raw event_id) and technical ledger scope_key -> verify clean mode sanitizes bare port 6200, PID, endpoint, event_id & shows 通道已关闭 without false 重试已耗尽!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054OrigSysFetch = orig;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/overview?scope=usage') && (!init?.method || init.method === 'GET')) {
          const res = await orig(input, init);
          const data = await res.json();
          data.policy_names = [{ scope_key: 'wechat|wx1|group|g_raw_sys', display_name: 'wechat-group-abcdef0123456789abcd' }];
          data.tokens = {
            ...(data.tokens || {}),
            group_notes: [{
              scope_key: 'wechat|wx1|group|g_raw_sys', settled_tokens: 120, prompt_tokens: 100, completion_tokens: 20,
              cache_hit_rate: 0.5, coverage_rate: 1, covered_count: 1, receipt_count: 1,
            }],
          };
          data.outbox = [{
            delivery_id: 'dlv_p21', event_id: 'ev_raw_999', version: 1, status: 'unknown',
            attempt: 2, last_error_code: 'clawbot_disabled', body: '已关闭测试正文', updated_at: new Date().toISOString(),
          }];
          return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return orig(input, init);
      };
    })()`);
    await click('[aria-label="刷新后台服务与用量"]');
    await wait("document.querySelector('[data-outbox-id=dlv_p21]')");
    const outboxText = await run("document.querySelector('[data-outbox-id=dlv_p21]').textContent");
    assert.match(outboxText, /通道已关闭/);
    assert.equal(outboxText.includes("重试已耗尽"), false, "P2-1: clawbot_disabled must NOT be mislabeled as 重试已耗尽");
    await command("切换纯净预览");
    await wait("!document.querySelector('[data-vizor-dev-trigger]')");
    const cleanSysAll = await run("document.querySelector('[data-vizor-workspace=system]').textContent");
    for (const forbidden of ["43210", "127.0.0.1:47321", "6200", "ev_raw_999", "wechat-group-abcdef0123456789abcd", "wechat|wx1|group|g_raw_sys"]) {
      assert.equal(cleanSysAll.includes(forbidden), false, "P1-8 clean mode leaked technical string: " + forbidden);
    }
    await run("window.fetch = window.__df054OrigSysFetch; delete window.__df054OrigSysFetch;");
    await command("开启开发者与诊断模式");
    await wait("!!document.querySelector('[data-vizor-dev-trigger]')");
    await click('[aria-label="刷新后台服务与用量"]');
    await wait("!document.querySelector('[data-outbox-id=dlv_p21]')");
    await click('[data-service-row=wechat] button', "关闭");
    await wait("document.querySelector('[data-service-row=wechat]')?.textContent.includes('未运行')");
    // Coord reset + post-POST genuine follow-up GET AbortSignal.timeout (armed ONLY after POST coord-reset!) -> immediate generation update + write receipt preserved + retry clears alert!
    const genBefore = await run("Number((document.querySelector('[data-system-coord=\"1\"]')?.textContent.match(/第\\s*(\\d+)\\s*代/) || [])[1])");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      const origTimeout = AbortSignal.timeout.bind(AbortSignal);
      window.__df054CoordTimeoutAborted = false;
      let armed = false;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/coord-reset') && init?.method === 'POST') {
          armed = true;
          AbortSignal.timeout = ms => origTimeout(ms === 12000 ? 15 : ms);
          return orig(input, init);
        }
        if (armed && url.includes('/api/dafeiyu/overview?scope=usage') && (!init?.method || init.method === 'GET')) {
          armed = false;
          AbortSignal.timeout = origTimeout;
          window.fetch = orig;
          return new Promise((_, reject) => {
            const onAbort = () => {
              window.__df054CoordTimeoutAborted = init.signal?.aborted === true;
              reject(init.signal?.reason || new DOMException('Timed out', 'TimeoutError'));
            };
            if (init?.signal?.aborted) onAbort();
            else init?.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-system-coord="1"] button', "重置统筹上下文");
    await wait(`window.__df054CoordTimeoutAborted === true && document.querySelector('[data-system-feedback="1"]')?.textContent.includes('刷新最新用量失败或超时') && document.querySelector('[data-vizor-workspace=system] .vz-alert') && Number((document.querySelector('[data-system-coord="1"]')?.textContent.match(/第\\s*(\\d+)\\s*代/) || [])[1]) === ${genBefore + 1}`);
    await click('[data-vizor-workspace=system] .vz-alert button', "重试");
    await wait(`!document.querySelector('[data-vizor-workspace=system] .vz-alert') && document.querySelector('[data-system-feedback="1"]')?.textContent.includes('最新用量已同步')`);
    // P2-E: Opening Ctrl+K AFTER POST coord-reset succeeded while only follow-up GET is pending must NOT trigger coordUncertain lock (hold recovery GET before asserting!)
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df054PostCoordGetPending = false;
      window.__df054ReleaseP2ERecovery = null;
      let phase = 0;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (phase === 0 && url.includes('/api/dafeiyu/coord-reset') && init?.method === 'POST') {
          phase = 1;
          return orig(input, init);
        }
        if (phase === 1 && url.includes('/api/dafeiyu/overview?scope=usage') && (!init?.method || init.method === 'GET')) {
          phase = 2;
          window.__df054PostCoordGetPending = true;
          return new Promise((_, reject) => {
            const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
            if (init?.signal?.aborted) onAbort();
            else init?.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        if (phase === 2 && url.includes('/api/dafeiyu/overview?scope=usage') && (!init?.method || init.method === 'GET')) {
          phase = 3;
          window.fetch = orig;
          return new Promise(resolve => {
            window.__df054ReleaseP2ERecovery = () => resolve(orig(input, init));
          });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-system-coord="1"] button', "重置统筹上下文");
    await wait("window.__df054PostCoordGetPending === true");
    await palette("");
    await key("Escape", "Escape", 27);
    await wait("!document.querySelector('.vz-palette') && typeof window.__df054ReleaseP2ERecovery === 'function'");
    assert.equal(await run("!!document.querySelector('[data-system-uncertain=\"1\"]')"), false, "P2-E: aborting post-POST usage GET must NOT set coordUncertain lock even BEFORE recovery GET resolves");
    await run("window.__df054ReleaseP2ERecovery(); delete window.__df054ReleaseP2ERecovery;");
    await wait(`Number((document.querySelector('[data-system-coord="1"]')?.textContent.match(/第\\s*(\\d+)\\s*代/) || [])[1]) === ${genBefore + 2}`);
    await capture("df054-system");
    // 853x500 short-viewport 9-item drafts directory return focus & visibility check!
    await resize(853, 500);
    await click(".vizor-entry > button:first-child");
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.module-browser h1')?.textContent === '偏好与系统'");
    assert.deepEqual(await run(`(() => {
      const el = document.activeElement;
      const r = el?.getBoundingClientRect();
      const hit = r ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null;
      return {
        id: el?.dataset?.itemId || null,
        inert: Boolean(el?.inert),
        inView: Boolean(r && r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth),
        unobstructed: Boolean(el && hit && el.contains(hit)),
      };
    })()`), { id: "drafts:system", inert: false, inView: true, unobstructed: true }, "DF-054: returning from drafts:system on 853x500 must scroll into view unobstructed & restore focus");
    await resize(1280, 800);
    await wait("document.querySelector('.vizor-shell').clientWidth >= 1000 && document.querySelector('.scene[data-motion-settled=\"1\"]')");
    assert.equal(await run("__df047State.selectedPanels.length"), panelsBeforeSettings, "DF-054: ZERO old workbench jumps across all 7 drafts sections!");
    verify("settings_and_system_verified", true);

    // G3. DF-055 native Level-3 Devices Workspace (Jellyfish 6 agents: notifications + activities — ZERO dfy-tab:* jumps!)
    state.db.runInTransaction(tx => {
      const at = new Date().toISOString();
      const olderAt = new Date(Date.now() - 120000).toISOString();
      tx.prepare(`INSERT OR REPLACE INTO plugin_activity_tasks
        (task_id, activity_type, goal, status, max_steps, steps_used, error_message, created_at, started_at, finished_at)
        VALUES('activity-failed-probe','phone','历史失败巡检样本','failed',10,2,'手机控制服务未启动或无法连接 (http://127.0.0.1:47325)：ECONNREFUSED',?,?,?)`).run(olderAt, olderAt, olderAt);
      tx.prepare(`INSERT OR REPLACE INTO plugin_activity_diaries
        (diary_id, biz_date_bj, activity_type, task_id, title, summary, highlights_json, reported_to_soul, created_at)
        VALUES('diary-df055-1','2026-12-26','phone','activity-failed-probe','手机巡检日记','确认了备用机电量充足并回到主屏。',?,1,?)`)
        .run(JSON.stringify(["电量 88% 处于插电状态", "已安全返回系统桌面"]), at);
    });
    const panelsBeforeDevices = await run("__df047State.selectedPanels.length");
    await branch("agents", "手机与行动", "备用机系统通知");
    assert.deepEqual(
      await run("[...document.querySelectorAll('.fan-item')].map(el => el.dataset.itemId)"),
      ["agents:notifications", "agents:activities"],
      "DF-055: agents module must have native notifications & activities entries only (ZERO dfy-tab:5)",
    );
    await capture("df055-agents-level2");

    // 1) CommandPalette: 'shouji' still ranks module:agents #1; 'beiyongji' reaches agents:notifications directly!
    await palette("shouji");
    assert.match(await run("document.querySelector('#vz-commands [aria-selected=true]')?.textContent || ''"), /手机与行动/);
    await key("Escape", "Escape", 27);
    await wait("!document.querySelector('.vz-palette')");
    await palette("beiyongji");
    await wait("document.querySelector('#vz-commands [aria-selected=true]')?.textContent.includes('备用机系统通知')");
    await key("Enter", "Enter", 13);
    await wait("document.querySelector('[data-devices-panel=notifications] [data-device-notif]') && document.querySelector('.scene[data-motion-settled=\"1\"]')");

    // 2) agents:notifications — monitor card, 2 receiver cards, 10-item pagination, filters, truncated+linked badge, independent error states, clean-mode masking!
    assert.match(await run("document.querySelector('[data-device-monitor=\"1\"]')?.textContent || ''"), /独立 ADB 管道在线/);
    assert.equal(await run("document.querySelectorAll('[data-device-receiver]').length"), 2);
    assert.equal(await run("document.querySelectorAll('[data-device-notif]').length"), 10);
    assert.match(await run("document.querySelector('[data-device-pager=\"1\"]')?.textContent || ''"), /第 1 页 · 共 12 条/);
    await click('[data-device-pager="1"] button', "下一页");
    await wait("document.querySelectorAll('[data-device-notif]').length === 2");
    assert.match(await run("document.querySelector('[data-device-pager=\"1\"]')?.textContent || ''"), /第 2 页 · 共 12 条/);
    await click('[data-device-pager="1"] button', "上一页");
    await wait("document.querySelectorAll('[data-device-notif]').length === 10");
    // Filter by status=linked -> resets to page 1, keeps truncated badge alongside linked badge & PC record link!
    await run(`(() => {
      const sel = document.querySelector('[data-devices-panel=notifications] [aria-label="按关联状态筛选"]');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'linked');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait("document.querySelectorAll('[data-device-notif]').length === 1");
    const linkedDevText = await run("document.querySelector('[data-device-notif=\"obs_df055_01\"]')?.textContent || ''");
    assert.match(linkedDevText, /已截断（仅前 150 字左右）/);
    assert.match(linkedDevText, /同号已关联 PC 原文/);
    assert.match(linkedDevText, /原文 99887766 · 修订 2/);
    assert.equal(await run("document.querySelector('[data-device-pc-link=\"1\"]')?.getAttribute('title')"), "rec_pc_secret_99887766");
    // Clean-mode masking on notifications (before clearing filter so we verify linked PC link & monitor & receiver labels!)
    await click('[data-vizor-dev-trigger]');
    await wait("document.querySelector('.vz-modal')");
    await click('.vz-modal button', "切换到最终纯净预览");
    await wait("!document.querySelector('.vz-modal')");
    const monClean = await run("document.querySelector('[data-device-monitor=\"1\"]')?.textContent || ''");
    assert.match(monClean, /通知监听运行中 · 连接正常/);
    assert.doesNotMatch(monClean, /ADB|250 ms/);
    const linkedClean = await run("document.querySelector('[data-device-notif=\"obs_df055_01\"]')?.textContent || ''");
    assert.match(linkedClean, /已关联 PC 原文 · 修订 2/);
    assert.match(linkedClean, /系统通知监听/);
    assert.doesNotMatch(linkedClean, /99887766|webhook/);
    assert.equal(await run("document.querySelector('[data-device-pc-link=\"1\"]')?.getAttribute('title')"), null, "clean mode must not expose raw PC record_id in title");
    const recvClean = await run("[...document.querySelectorAll('[data-device-receiver]')].map(e => e.textContent).join(' | ')");
    assert.match(recvClean, /接收号 #1/);
    assert.match(recvClean, /接收号 #2/);
    assert.doesNotMatch(recvClean, /· [0-9a-f]{6}/i);
    // Restore devMode via Ctrl+K and clear filter
    await palette("开启开发者");
    await key("Enter", "Enter", 13);
    await wait("document.querySelector('[data-vizor-dev-trigger]')");
    await click('[data-devices-panel=notifications] button', "清空筛选");
    await wait("document.querySelectorAll('[data-device-notif]').length === 10");
    // Receiver filter + genuinely delivered late HTTP 200 response for old query must NOT overwrite newer query!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      const sel = document.querySelector('[data-devices-panel=notifications] [aria-label="按接收号筛选"]');
      const opts = [...sel.options].map(o => o.value).filter(Boolean);
      window.__df055Recv1 = opts[0];
      window.__df055Recv2 = opts[1];
      window.__df055ReleaseStaleRecv = null;
      window.__df055SawStaleRecv = false;
      window.__df055StaleDelivered = false;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/phone/notifications?') && url.includes('receiver_account_ref=' + encodeURIComponent(window.__df055Recv2)) && !window.__df055SawStaleRecv) {
          window.__df055SawStaleRecv = true;
          // Fetch without caller's abort signal so releasing later delivers a genuine late HTTP 200 payload!
          const unAborted = orig(input, { cache: 'no-store' });
          return new Promise(resolve => {
            window.__df055ReleaseStaleRecv = async () => {
              const res = await unAborted;
              const payload = await res.clone().json().catch(() => null);
              window.__df055StaleMeta = { status: res.status, count: Array.isArray(payload?.items) ? payload.items.length : -1 };
              resolve(res);
              window.__df055StaleDelivered = true;
            };
          });
        }
        return orig(input, init);
      };
      const setVal = v => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, v);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setVal(window.__df055Recv2);
      setTimeout(() => { window.fetch = orig; setVal(window.__df055Recv1); }, 30);
    })()`);
    await wait("window.__df055SawStaleRecv && document.querySelectorAll('[data-device-notif]').length === 7");
    await run("window.__df055ReleaseStaleRecv?.()");
    await wait("window.__df055StaleDelivered === true");
    assert.deepEqual(await run("window.__df055StaleMeta"), { status: 200, count: 5 }, "late stale receiver response must genuinely be HTTP 200 with 5 items");
    await delay(80);
    assert.equal(await run("document.querySelectorAll('[data-device-notif]').length"), 7, "genuinely delivered late stale receiver HTTP 200 must NOT overwrite active receiver filter");
    await click('[data-devices-panel=notifications] button', "清空筛选");
    await wait("document.querySelectorAll('[data-device-notif]').length === 10");
    await capture("df055-notifications");

    // Independent error states: failing status keeps list; failing list keeps monitor!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df055OrigFetch = orig;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/phone/notifications/status')) {
          return Promise.resolve(new Response(JSON.stringify({ error: 'synthetic status 503' }), { status: 503, headers: { 'content-type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-devices-workspace="1"] > header button', "刷新");
    await wait("document.querySelector('[data-notif-status-error=\"1\"]')");
    assert.equal(await run("document.querySelectorAll('[data-device-notif]').length"), 10, "status failure must keep notification list visible");
    await run(`(() => {
      const orig = window.__df055OrigFetch;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/phone/notifications?')) {
          return Promise.resolve(new Response(JSON.stringify({ error: 'synthetic list 503' }), { status: 503, headers: { 'content-type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-devices-workspace="1"] > header button', "刷新");
    await wait("document.querySelector('[data-notif-list-error=\"1\"]') && !document.querySelector('[data-notif-status-error=\"1\"]')");
    assert.ok(await run("!!document.querySelector('[data-device-monitor=\"1\"]')"), "list failure must keep monitor card visible");
    await run("window.fetch = window.__df055OrigFetch; delete window.__df055OrigFetch");
    await click('[data-notif-list-error="1"] button', "重试");
    await wait("document.querySelectorAll('[data-device-notif]').length === 10 && !document.querySelector('[data-notif-list-error=\"1\"]')");

    // 3) agents:activities — offline shortcut to native drafts:system, then online live JPEG preview + revokeObjectURL + wake + dispatch validation + interrupted lock/draft + post-POST Ctrl+K non-lock + clean mode + real cancel + SQLite readback + diary!
    await click('.fan-item[data-item-id="agents:activities"]');
    await wait("document.querySelector('[data-device-offline-note=\"1\"]')");
    assert.match(await run("document.querySelector('[data-device-offline-note=\"1\"]')?.textContent || ''"), /127\.0\.0\.1:47325/);
    // Clean-mode offline error must hide localhost URL & ECONNREFUSED
    await click('[data-vizor-dev-trigger]');
    await wait("document.querySelector('.vz-modal')");
    await click('.vz-modal button', "切换到最终纯净预览");
    await wait("!document.querySelector('.vz-modal')");
    assert.doesNotMatch(await run("document.querySelector('[data-device-offline-note=\"1\"]')?.textContent || ''"), /127\.0\.0\.1|47325|ECONNREFUSED/);
    await palette("开启开发者");
    await key("Enter", "Enter", 13);
    await wait("document.querySelector('[data-vizor-dev-trigger]')");
    // Offline shortcut jumps natively to drafts:system (ZERO old workbench jump!)
    await click('[data-device-phone="1"] button', "前往后台服务启动手机适配器");
    await wait("document.querySelector('[data-system-panel=\"services-usage\"]')");
    assert.equal(await run("__df047State.selectedPanels.length"), panelsBeforeDevices, "offline shortcut must open native drafts:system");

    // Flip phone online and return to agents:activities; interrupt initial preview via Ctrl+K and verify auto-recovery on resume!
    state.phoneOnline = true;
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df055InitPrevAborted = false;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/phone/preview')) {
          window.fetch = orig;
          return new Promise((_, reject) => {
            const onAbort = () => { window.__df055InitPrevAborted = true; reject(new DOMException('Aborted', 'AbortError')); };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        return orig(input, init);
      };
    })()`);
    await palette("备用机画面");
    await wait("document.querySelector('#vz-commands [aria-selected=true]')?.textContent.includes('备用机画面与活动任务')");
    await key("Enter", "Enter", 13);
    await wait("document.querySelector('[data-device-phone=\"1\"]')?.textContent.includes('HW-SYNTH-SERIAL-99')");
    await palette("");
    await wait("window.__df055InitPrevAborted === true");
    await key("Escape", "Escape", 27);
    await wait("!document.querySelector('.vz-palette') && document.querySelector('.vz-phone-img')?.complete && document.querySelector('.vz-phone-img')?.naturalWidth > 0");
    assert.ok(state.freshPreviewCalls > 0, "preview requests must pass fresh=1");
    assert.match(await run("document.querySelector('[data-device-phone=\"1\"]')?.textContent || ''"), /在线 · HW-SYNTH-SERIAL-99/);
    assert.match(await run("document.querySelector('[data-device-frame-status=\"1\"]')?.textContent || ''"), /最新帧/);
    assert.match(await run("document.querySelector('[data-device-lease-line=\"1\"]')?.textContent || ''"), /1080×2400/);
    assert.match(await run("document.querySelector('[data-device-diaries=\"1\"]')?.textContent || ''"), /手机巡检日记/);

    // Verify URL.revokeObjectURL on manual preview refresh, corrupt HTTP 200 JPEG keep-valid-frame + candidate revoke, and tab-switch revoke!
    const firstBlobUrl = await run(`(() => {
      window.__df055Revoked = [];
      const origRevoke = URL.revokeObjectURL.bind(URL);
      window.__df055OrigRevoke = origRevoke;
      URL.revokeObjectURL = (u) => { window.__df055Revoked.push(u); return origRevoke(u); };
      return document.querySelector('.vz-phone-img')?.getAttribute('src') || '';
    })()`);
    assert.ok(firstBlobUrl.startsWith("blob:"), "preview img must use blob URL");
    const previewCallsBefore = state.previewCalls;
    const freshCallsBefore = state.freshPreviewCalls;
    await click('[data-device-phone="1"] button', "刷新画面");
    await wait(`document.querySelector('.vz-phone-img')?.getAttribute('src') && document.querySelector('.vz-phone-img')?.getAttribute('src') !== ${JSON.stringify(firstBlobUrl)}`);
    assert.ok(state.previewCalls > previewCallsBefore && state.freshPreviewCalls > freshCallsBefore, "manual refresh must hit preview?fresh=1");
    assert.ok(await run(`window.__df055Revoked.includes(${JSON.stringify(firstBlobUrl)})`), "previous blob URL must be revoked via URL.revokeObjectURL");

    // P1-3: Corrupt HTTP 200 JPEG must keep valid old frame intact, revoke failed candidate URL, and surface error + 旧帧!
    const validBlobBeforeCorrupt = await run("document.querySelector('.vz-phone-img')?.getAttribute('src') || ''");
    const revokedBeforeCorrupt = await run("window.__df055Revoked.length");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/phone/preview')) {
          window.fetch = orig;
          return Promise.resolve(new Response(new Uint8Array([0x00, 0x01, 0x02, 0x03]), { status: 200, headers: { 'content-type': 'image/jpeg' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-device-phone="1"] button', "刷新画面");
    await wait("document.querySelector('[data-device-preview-err=\"1\"]') && document.querySelector('[data-device-frame-status=\"1\"]')?.textContent.includes('旧帧')");
    assert.equal(await run("document.querySelector('.vz-phone-img')?.getAttribute('src')"), validBlobBeforeCorrupt, "corrupt 200 JPEG must NOT replace valid displayed frame");
    assert.equal(await run(`window.__df055Revoked.includes(${JSON.stringify(validBlobBeforeCorrupt)})`), false, "valid displayed frame URL must NOT be revoked on corrupt candidate");
    assert.ok(await run(`window.__df055Revoked.length > ${revokedBeforeCorrupt}`), "corrupt candidate blob URL must be revoked in finally");

    // P2-2: Switching from activities to notifications revokes active blob URL & clears preview error!
    await click('.fan-item[data-item-id="agents:notifications"]');
    await wait("document.querySelector('[data-devices-panel=notifications]')");
    assert.ok(await run(`window.__df055Revoked.includes(${JSON.stringify(validBlobBeforeCorrupt)})`), "leaving activities tab must revoke active preview blob URL");
    await click('.fan-item[data-item-id="agents:activities"]');
    await wait("document.querySelector('.vz-phone-img')?.complete && document.querySelector('.vz-phone-img')?.naturalWidth > 0 && !document.querySelector('[data-device-preview-err=\"1\"]')");
    await run("URL.revokeObjectURL = window.__df055OrigRevoke; delete window.__df055OrigRevoke; delete window.__df055Revoked");

    // Preview 503 error shows 旧帧 + live clean-mode sanitization
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df055OrigFetch = orig;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/phone/preview')) {
          return Promise.resolve(new Response(JSON.stringify({ error: { message: 'preview failed at http://127.0.0.1:47325/preview' } }), { status: 503, headers: { 'content-type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-device-phone="1"] button', "刷新画面");
    await wait("document.querySelector('[data-device-preview-err=\"1\"]') && document.querySelector('[data-device-frame-status=\"1\"]')?.textContent.includes('旧帧')");
    await click('[data-vizor-dev-trigger]');
    await wait("document.querySelector('.vz-modal')");
    await click('.vz-modal button', "切换到最终纯净预览");
    await wait("!document.querySelector('.vz-modal')");
    assert.doesNotMatch(await run("document.querySelector('[data-device-preview-err=\"1\"]')?.textContent || ''"), /127\.0\.0\.1|47325/, "clean mode must live-sanitize preview 503 error");
    await palette("开启开发者");
    await key("Enter", "Enter", 13);
    await wait("document.querySelector('[data-vizor-dev-trigger]')");
    await run("window.fetch = window.__df055OrigFetch; delete window.__df055OrigFetch");
    await click('[data-device-preview-err="1"] button', "重试");
    await wait("!document.querySelector('[data-device-preview-err=\"1\"]') && document.querySelector('[data-device-frame-status=\"1\"]')?.textContent.includes('最新帧')");

    // P1-4: Wake screen_on=false must NOT report success; real wake hits POST phone/wake + refreshes preview!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/phone/wake') && init?.method === 'POST') {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({ was_on: false, screen_on: false, stay_on_usb: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-device-phone="1"] button', "唤醒亮屏");
    await wait("document.querySelector('[data-devices-panel=activities] [role=alert]')?.textContent.includes('屏幕仍未亮起')");
    assert.equal(await run("!!document.querySelector('[data-devices-feedback=\"1\"]')"), false, "wake screen_on=false must NOT show success feedback");
    const wakesBefore = state.phoneWakes;
    const previewBeforeWake = state.previewCalls;
    await click('[data-device-phone="1"] button', "唤醒亮屏");
    await wait("document.querySelector('[data-devices-feedback=\"1\"]')?.textContent.includes('已唤醒手机并开启插电常亮')");
    assert.equal(state.phoneWakes, wakesBefore + 1);
    await until(() => state.previewCalls > previewBeforeWake);

    // P1-4 Step A: Wake 503 while an old preview is in flight -> sets wake lock; explicit 立即核对 when online MUST abort old preview and force fresh=1 preview!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df055Wake503Orig = orig;
      window.__df055HeldPrevStarted = false;
      window.__df055HeldPrevAborted = false;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/phone/preview') && !window.__df055HeldPrevStarted) {
          window.__df055HeldPrevStarted = true;
          return new Promise((_, reject) => {
            const onAbort = () => { window.__df055HeldPrevAborted = true; reject(new DOMException('Aborted', 'AbortError')); };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        if (url.includes('/api/dafeiyu/phone/wake') && init?.method === 'POST') {
          return Promise.resolve(new Response(JSON.stringify({ error: 'wake adapter 503' }), { status: 503, headers: { 'content-type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-device-phone="1"] button', "刷新画面");
    await wait("window.__df055HeldPrevStarted === true");
    await click('[data-device-phone="1"] button', "唤醒亮屏");
    await wait("document.querySelector('[data-devices-uncertain=\"1\"]')?.textContent.includes('唤醒亮屏')");
    await run("window.fetch = window.__df055Wake503Orig; delete window.__df055Wake503Orig");
    assert.equal(await run("document.querySelector('[data-device-phone=\"1\"] button')?.disabled"), true, "wake 503 must lock wake button");
    assert.equal(await run("document.querySelector('[data-device-dispatch=\"1\"] button[type=submit]')?.disabled"), false, "wake uncertain lock must remain independent of task dispatch");
    const freshBeforeWakeRec = state.freshPreviewCalls;
    await click('[data-devices-uncertain="1"] button', "立即核对");
    await wait("window.__df055HeldPrevAborted === true && !document.querySelector('[data-devices-uncertain=\"1\"]') && document.querySelector('[data-devices-reconcile=\"1\"]')");
    await until(() => state.freshPreviewCalls > freshBeforeWakeRec);
    await wait("document.querySelector('.vz-phone-img')?.complete && document.querySelector('.vz-phone-img')?.naturalWidth > 0");

    // P1-4 Step B: Wake 503 + explicit 立即核对 while phone adapter is unreachable (HTTP 200 activities with phone.ok=false) MUST KEEP wake lock!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/phone/wake') && init?.method === 'POST') {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({ error: 'wake adapter 503 offline' }), { status: 503, headers: { 'content-type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-device-phone="1"] button', "唤醒亮屏");
    await wait("document.querySelector('[data-devices-uncertain=\"1\"]')?.textContent.includes('唤醒亮屏')");
    state.phoneOnline = false;
    await click('[data-devices-uncertain="1"] button', "立即核对");
    await wait("document.querySelector('[data-device-offline-note=\"1\"]')");
    assert.ok(await run("!!document.querySelector('[data-devices-uncertain=\"1\"]')"), "P1-4: HTTP 200 activities with phone.ok=false must KEEP wake uncertain lock");
    assert.equal(await run("document.querySelector('[data-device-phone=\"1\"] button')?.disabled"), true, "wake button must stay locked when phone.ok=false");
    state.phoneOnline = true;
    await click('[data-devices-uncertain="1"] button', "立即核对");
    await wait("!document.querySelector('[data-devices-uncertain=\"1\"]') && document.querySelector('[data-devices-reconcile=\"1\"]') && document.querySelector('.vz-phone-img')?.complete && document.querySelector('.vz-phone-img')?.naturalWidth > 0");

    // Client-side validation: empty goal & out-of-range max_steps send ZERO POST
    const postsBeforeVal = await run("__df047State.posts.filter(p => p.endsWith('/activities/dispatch')).length");
    await click('[data-device-dispatch="1"] button[type=submit]');
    await wait("document.querySelector('[data-device-validation-err=\"1\"]')?.textContent.includes('请先填写活动目标')");
    assert.equal(await run("document.querySelector('[data-device-dispatch=\"1\"] [name=goal]')?.getAttribute('aria-invalid')"), "true");
    await fill('[data-device-dispatch="1"] [name=goal]', "测试步数校验");
    await fill('[data-device-dispatch="1"] [name=max_steps]', "99");
    await click('[data-device-dispatch="1"] button[type=submit]');
    await wait("document.querySelector('[data-device-validation-err=\"1\"]')?.textContent.includes('1 到 80')");
    assert.equal(await run("__df047State.posts.filter(p => p.endsWith('/activities/dispatch')).length"), postsBeforeVal);

    // P1-1 + P1-2 + P2-4: Old write's late follow-up GET settling after new dispatch starts must NOT clobber new write lock;
    // passive resume GET & failed explicit 立即核对 must NOT unlock; draft survives chat unmount/remount!
    await fill('[data-device-dispatch="1"] [name=goal]', "中断草稿保留验证");
    await fill('[data-device-dispatch="1"] [name=instructions]', "完成后回到主屏");
    await fill('[data-device-dispatch="1"] [name=max_steps]', "18");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df055Stage = 'wake';
      window.__df055ReleaseStaleWakeGet = null;
      window.__df055DispatchAborted = false;
      window.__df055ResumeGetsAfterDispatch = 0;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (window.__df055Stage === 'wake' && url.includes('/api/dafeiyu/phone/wake') && init?.method === 'POST') {
          window.__df055Stage = 'wake-get';
          return new Response(JSON.stringify({ was_on: false, screen_on: true, stay_on_usb: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (window.__df055Stage === 'wake-get' && url.includes('/api/dafeiyu/activities') && (!init?.method || init.method === 'GET')) {
          window.__df055Stage = 'hold-dispatch';
          return new Promise(resolve => {
            window.__df055ReleaseStaleWakeGet = () => resolve(new Response(JSON.stringify({ phone: { ok: true, online: true }, leases: [], tasks: [], diaries: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
          });
        }
        if (window.__df055Stage === 'hold-dispatch' && url.includes('/api/dafeiyu/activities/dispatch') && init?.method === 'POST') {
          window.__df055Stage = 'count-resume';
          return new Promise((_, reject) => {
            const onAbort = () => { window.__df055DispatchAborted = true; reject(new DOMException('Aborted', 'AbortError')); };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        if (window.__df055Stage === 'count-resume' && url.includes('/api/dafeiyu/activities') && (!init?.method || init.method === 'GET')) {
          const res = await orig(input, init);
          if (res.ok) {
            const data = await res.json();
            data.tasks = [
              { task_id: 'resume-marker-df055', goal: '恢复轮询可见标记-DF055', status: 'completed', steps_used: 1, max_steps: 5, urgent_flag: false },
              ...(data.tasks || []),
            ];
            return Response.json(data);
          }
          return res;
        }
        return orig(input, init);
      };
      window.__df055RestoreOrig = orig;
    })()`);
    await click('[data-device-phone="1"] button', "唤醒亮屏");
    await wait("typeof window.__df055ReleaseStaleWakeGet === 'function'");
    // Pause & resume while old wake's follow-up GET ignores abort and stays pending; start new dispatch, then resolve old wake GET!
    await palette("");
    await key("Escape", "Escape", 27);
    await wait("!document.querySelector('.vz-palette')");
    await click('[data-device-dispatch="1"] button[type=submit]');
    await wait("window.__df055Stage === 'count-resume'");
    await run("window.__df055ReleaseStaleWakeGet()");
    await delay(60);
    // Verify old wake's finally did NOT clear new dispatch's busy state or unlock inputs!
    assert.deepEqual(await run(`[
      document.querySelector('[data-device-dispatch="1"] button[type=submit]')?.textContent?.includes('派发中'),
      document.querySelector('[data-device-dispatch="1"] button[type=submit]')?.disabled,
      document.querySelector('[data-device-dispatch="1"] [name=goal]')?.disabled,
      document.querySelector('[data-device-dispatch="1"] [name=instructions]')?.disabled,
      document.querySelector('[data-device-dispatch="1"] [name=max_steps]')?.disabled,
    ]`), [true, true, true, true, true], "P1-1: stale wake finally must NOT clear new dispatch busy state or unlock dispatch inputs");
    // Interrupt new dispatch: if stale wake's finally had cleared writingRef/writePostPendingRef, uncertain lock would be missed!
    await palette("");
    await wait("window.__df055DispatchAborted === true");
    await key("Escape", "Escape", 27);
    // Wait for DevicesWorkspace DOM to render the injected marker task from the non-explicit resume GET!
    await wait("!document.querySelector('.vz-palette') && !!document.querySelector('[data-device-task=\"resume-marker-df055\"]')");
    await run("window.fetch = window.__df055RestoreOrig; delete window.__df055RestoreOrig");
    assert.ok(await run("!!document.querySelector('[data-devices-uncertain=\"1\"]')"), "P1-1+P2-4: uncertain lock must stay locked AFTER DevicesWorkspace applies non-explicit resume GET");
    assert.equal(await run("document.querySelector('[data-device-dispatch=\"1\"] button[type=submit]')?.disabled"), true, "dispatch button must stay locked after passive resume GET");
    assert.deepEqual(await run(`[
      document.querySelector('[data-device-dispatch="1"] [name=goal]')?.value,
      document.querySelector('[data-device-dispatch="1"] [name=instructions]')?.value,
      document.querySelector('[data-device-dispatch="1"] [name=max_steps]')?.value,
    ]`), ["中断草稿保留验证", "完成后回到主屏", "18"], "interrupted dispatch must preserve form draft");
    // P1-2 + unmount revoke: Unmount DevicesWorkspace via 02 对话 and return -> blob URL revoked on unmount, draft AND uncertain lock survive!
    const blobBeforeUnmount = await run(`(() => {
      window.__df055UnmountRevoked = [];
      const origRevoke = URL.revokeObjectURL.bind(URL);
      window.__df055UnmountOrigRevoke = origRevoke;
      URL.revokeObjectURL = (u) => { window.__df055UnmountRevoked.push(u); return origRevoke(u); };
      return document.querySelector('.vz-phone-img')?.getAttribute('src') || '';
    })()`);
    assert.ok(blobBeforeUnmount.startsWith("blob:"), "must have active blob preview before unmount");
    await click(".vizor-header nav button", "对话");
    await waitMode("chat");
    assert.equal(await run("!!document.querySelector('[data-devices-workspace=\"1\"]')"), false, "chat view must unmount DevicesWorkspace");
    assert.ok(await run(`window.__df055UnmountRevoked.includes(${JSON.stringify(blobBeforeUnmount)})`), "unmounting DevicesWorkspace must revoke active blob URL");
    await run("URL.revokeObjectURL = window.__df055UnmountOrigRevoke; delete window.__df055UnmountOrigRevoke; delete window.__df055UnmountRevoked");
    await palette("备用机画面");
    await wait("document.querySelector('#vz-commands [aria-selected=true]')?.textContent.includes('备用机画面与活动任务')");
    await key("Enter", "Enter", 13);
    await wait("document.querySelector('[data-devices-panel=activities]') && document.querySelector('.vz-phone-img')?.complete && document.querySelector('.vz-phone-img')?.naturalWidth > 0");
    assert.ok(await run("!!document.querySelector('[data-devices-uncertain=\"1\"]')"), "uncertain lock must survive chat unmount/remount");
    assert.deepEqual(await run(`[
      document.querySelector('[data-device-dispatch="1"] [name=goal]')?.value,
      document.querySelector('[data-device-dispatch="1"] [name=instructions]')?.value,
      document.querySelector('[data-device-dispatch="1"] [name=max_steps]')?.value,
    ]`), ["中断草稿保留验证", "完成后回到主屏", "18"], "P1-2: unsent dispatch draft must survive chat unmount/remount");
    // Failed explicit 立即核对 must KEEP lock (wait specifically for .vz-alert from 503, NOT uncertain banner's role=alert)!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df055FailRecOrig = orig;
      window.__df055Reconcile503Hits = 0;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/activities') && (!init?.method || init.method === 'GET')) {
          window.__df055Reconcile503Hits += 1;
          return Promise.resolve(new Response(JSON.stringify({ error: 'reconcile failed 503' }), { status: 503, headers: { 'content-type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-devices-uncertain="1"] button', "立即核对");
    await wait("window.__df055Reconcile503Hits >= 1 && !!document.querySelector('[data-devices-panel=activities] .vz-alert')");
    assert.ok(await run("!!document.querySelector('[data-devices-uncertain=\"1\"]')"), "failed explicit reconcile must KEEP uncertain lock");
    assert.equal(await run("document.querySelector('[data-device-dispatch=\"1\"] button[type=submit]')?.disabled"), true, "failed explicit reconcile must keep dispatch locked");
    await run("window.fetch = window.__df055FailRecOrig; delete window.__df055FailRecOrig");
    await click('[data-devices-uncertain="1"] button', "立即核对");
    await wait("!document.querySelector('[data-devices-uncertain=\"1\"]') && document.querySelector('[data-devices-reconcile=\"1\"]')");
    assert.equal(await run("document.querySelector('[data-device-dispatch=\"1\"] [name=goal]')?.value"), "中断草稿保留验证");

    // P2-1: Lease-only phone occupation (even with 0 running tasks) must disable dispatch!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/activities') && (!init?.method || init.method === 'GET')) {
          window.fetch = orig;
          const res = await orig(input, init);
          const data = await res.json();
          data.leases = [{ resource_key: 'device:phone', task_id: 'orphan-lease-01' }];
          return Response.json(data);
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-devices-workspace="1"] > header button', "刷新");
    await wait("document.querySelector('[data-device-lease-line=\"1\"]')?.textContent.includes('orphan-lease-01')");
    assert.equal(await run("document.querySelector('[data-device-dispatch=\"1\"] button[type=submit]')?.disabled"), true, "P2-1: active device:phone lease must disable dispatch");
    await click('[data-devices-workspace="1"] > header button', "刷新");
    await wait("document.querySelector('[data-device-lease-line=\"1\"]')?.textContent.includes('空闲') && !document.querySelector('[data-device-dispatch=\"1\"] button[type=submit]')?.disabled");

    // Real POST activities/dispatch (blocked on mock provider so task stays running with real lease) + Ctrl+K during post-POST GET must NOT falsely lock!
    let releaseActivityMock;
    blockReply = { promise: new Promise(resolve => { releaseActivityMock = resolve; }) };
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df055SawPostOk = false;
      window.__df055FollowAborted = false;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/activities/dispatch') && init?.method === 'POST') {
          const res = await orig(input, init);
          window.__df055SawPostOk = res.ok;
          return res;
        }
        if (window.__df055SawPostOk && url.includes('/api/dafeiyu/activities') && (!init?.method || init.method === 'GET')) {
          window.fetch = orig;
          return new Promise((_, reject) => {
            const onAbort = () => { window.__df055FollowAborted = true; reject(new DOMException('Aborted', 'AbortError')); };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-device-dispatch="1"] button[type=submit]');
    await wait("window.__df055SawPostOk === true");
    await palette("");
    await wait("window.__df055FollowAborted === true");
    await key("Escape", "Escape", 27);
    await wait("!document.querySelector('.vz-palette') && [...document.querySelectorAll('[data-device-task]')].some(el => el.textContent.includes('中断草稿保留验证') && el.textContent.includes('运行中'))");
    assert.equal(await run("!!document.querySelector('[data-devices-uncertain=\"1\"]')"), false, "Ctrl+K during post-POST refresh GET must NOT set uncertain lock");
    assert.equal(await run("document.querySelector('[data-device-dispatch=\"1\"] [name=goal]')?.value"), "", "confirmed dispatch must clear form draft");
    assert.equal(await run("document.querySelector('[data-device-dispatch=\"1\"] button[type=submit]')?.disabled"), true, "running task must disable new dispatch");
    assert.match(await run("document.querySelector('[data-device-lease-line=\"1\"]')?.textContent || ''"), /device:phone/);
    await capture("df055-activities");

    // Clean-mode masking on activities (hides serial, lease resource_key/task_id, dafeiyu_activity_dispatch, raw 127.0.0.1 task error)
    await click('[data-vizor-dev-trigger]');
    await wait("document.querySelector('.vz-modal')");
    await click('.vz-modal button', "切换到最终纯净预览");
    await wait("!document.querySelector('.vz-modal')");
    const actCleanText = await run("document.querySelector('[data-devices-panel=activities]')?.textContent || ''");
    assert.match(actCleanText, /设备在线/);
    assert.match(actCleanText, /占用中（1 项）/);
    assert.doesNotMatch(actCleanText, /HW-SYNTH-SERIAL-99|device:phone|dafeiyu_activity_dispatch|127\.0\.0\.1:47325|ECONNREFUSED/);
    const freshBeforeResume = state.freshPreviewCalls;
    const blobBeforeResume = await run("document.querySelector('.vz-phone-img')?.getAttribute('src') || ''");
    await palette("开启开发者");
    await key("Enter", "Enter", 13);
    await wait("document.querySelector('[data-vizor-dev-trigger]')");

    // P1-3 + P2-4: First let immediate post-Ctrl+K resume refresh + preview finish, THEN snapshot baseline and verify the NEXT 4s scheduled poll auto-refreshes preview (fresh=1 + new blob URL)!
    await until(() => state.freshPreviewCalls > freshBeforeResume, 5000);
    await wait(`document.querySelector('[data-device-phone="1"] button[aria-busy="false"]') && document.querySelector('.vz-phone-img')?.getAttribute('src') && document.querySelector('.vz-phone-img')?.getAttribute('src') !== ${JSON.stringify(blobBeforeResume)}`);
    const pollStartMs = Date.now();
    const runningFreshBefore = state.freshPreviewCalls;
    const runningBlobBefore = await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df055PollOrig = orig;
      window.__df055TimerPollGets = 0;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        const res = await orig(input, init);
        if (url.includes('/api/dafeiyu/activities') && (!init?.method || init.method === 'GET') && res.ok) {
          window.__df055TimerPollGets += 1;
        }
        return res;
      };
      return document.querySelector('.vz-phone-img')?.getAttribute('src') || '';
    })()`);
    assert.ok(runningBlobBefore.startsWith("blob:"), "must have valid blob URL before 4s running-task poll");
    await wait("window.__df055TimerPollGets >= 1", 7000);
    await until(() => state.freshPreviewCalls > runningFreshBefore, 7000);
    await wait(`document.querySelector('.vz-phone-img')?.getAttribute('src') && document.querySelector('.vz-phone-img')?.getAttribute('src') !== ${JSON.stringify(runningBlobBefore)}`);
    const pollElapsedMs = Date.now() - pollStartMs;
    assert.ok(pollElapsedMs >= 2500, "running-task auto-preview must come from the 4s scheduled timer (not immediate resume), got " + pollElapsedMs + "ms");
    await run("window.fetch = window.__df055PollOrig; delete window.__df055PollOrig");

    // P1-4 + P2-4: Wake uncertain lock while a task is running must NOT disable the running task's "停止任务" button!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/phone/wake') && init?.method === 'POST') {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({ error: 'wake 503 while running' }), { status: 503, headers: { 'content-type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-device-phone="1"] button', "唤醒亮屏");
    await wait("document.querySelector('[data-devices-uncertain=\"1\"]')?.textContent.includes('唤醒亮屏')");
    assert.equal(await run("document.querySelector('[data-device-phone=\"1\"] button')?.disabled"), true, "wake button locked on wake 503");
    assert.equal(await run("[...document.querySelectorAll('[data-device-tasks=\"1\"] button')].find(b => b.textContent.includes('停止任务'))?.disabled"), false, "P1-4: wake uncertain lock must NOT disable 停止任务 on a running task");
    await click('[data-devices-uncertain="1"] button', "立即核对");
    await wait("!document.querySelector('[data-devices-uncertain=\"1\"]') && document.querySelector('[data-devices-reconcile=\"1\"]')");

    // P2-1: cancel receipt with already-completed status must report error instead of "等待退出", then real POST cancel + SQLite readback!
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/activities/cancel') && init?.method === 'POST') {
          window.fetch = orig;
          const body = JSON.parse(init.body || '{}');
          return Promise.resolve(new Response(JSON.stringify({ task_id: body.task_id, status: 'completed' }), { status: 200, headers: { 'content-type': 'application/json' } }));
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-device-tasks="1"] button', "停止任务");
    await wait("document.querySelector('[data-devices-panel=activities] [role=alert]')?.textContent.includes('手机任务已结束，未执行取消')");
    assert.equal(await run("!!document.querySelector('[data-devices-feedback=\"1\"]')"), false, "terminal cancel status must not claim waiting to exit");

    // Real POST activities/cancel + SQLite readback (task cancelled & lease released!)
    await click('[data-device-tasks="1"] button', "停止任务");
    await wait("document.querySelector('[data-devices-feedback=\"1\"]')?.textContent.includes('已取消任务并释放手机锁')");
    await wait("document.querySelector('[data-device-lease-line=\"1\"]')?.textContent.includes('空闲')");
    assert.equal(await run("document.querySelector('[data-device-dispatch=\"1\"] button[type=submit]')?.disabled"), false, "cancelling task must re-enable dispatch");
    const dbLeaseCount = state.db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM plugin_activity_leases").get().n);
    const dbDispatchedStatus = state.db.runInTransaction(tx => tx.prepare("SELECT status FROM plugin_activity_tasks WHERE goal='中断草稿保留验证' ORDER BY created_at DESC LIMIT 1").get()?.status);
    assert.equal(dbLeaseCount, 0, "real SQLite phone lease must be released on cancel");
    assert.equal(dbDispatchedStatus, "cancelled", "real SQLite dispatched task must be marked cancelled");
    releaseActivityMock?.();
    blockReply = null;

    // Phone offline must revoke active blob URL and clear preview image!
    const blobBeforeOffline = await run(`(() => {
      window.__df055OfflineRevoked = [];
      const origRevoke = URL.revokeObjectURL.bind(URL);
      window.__df055OfflineOrigRevoke = origRevoke;
      URL.revokeObjectURL = (u) => { window.__df055OfflineRevoked.push(u); return origRevoke(u); };
      return document.querySelector('.vz-phone-img')?.getAttribute('src') || '';
    })()`);
    state.phoneOnline = false;
    await click('[data-devices-workspace="1"] > header button', "刷新");
    await wait("document.querySelector('[data-device-offline-note=\"1\"]') && !document.querySelector('.vz-phone-img')");
    assert.ok(await run(`window.__df055OfflineRevoked.includes(${JSON.stringify(blobBeforeOffline)})`), "phone going offline must revoke active blob URL");
    await run("URL.revokeObjectURL = window.__df055OfflineOrigRevoke; delete window.__df055OfflineOrigRevoke; delete window.__df055OfflineRevoked");

    // 853x500 narrow viewport return from agents:activities restores directory focus cleanly!
    await resize(853, 500);
    await wait("document.querySelector('.vizor-shell').clientWidth <= 860");
    await click(".vizor-entry > button:first-child");
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
    assert.deepEqual(await run(`(() => {
      const btn = document.querySelector('.fan-item[data-item-id="agents:activities"]');
      const r = btn?.getBoundingClientRect();
      const hit = r ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null;
      return {
        id: document.activeElement?.dataset?.itemId || null,
        inert: Boolean(btn?.closest('[inert]') || btn?.inert),
        inView: Boolean(r && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight),
        unobstructed: Boolean(btn && hit && (btn === hit || btn.contains(hit))),
      };
    })()`), { id: "agents:activities", inert: false, inView: true, unobstructed: true }, "DF-055: returning from agents:activities on 853x500 must scroll into view unobstructed & restore focus");
    await resize(1280, 800);
    await wait("document.querySelector('.vizor-shell').clientWidth >= 1000 && document.querySelector('.scene[data-motion-settled=\"1\"]')");
    assert.equal(await run("__df047State.selectedPanels.length"), panelsBeforeDevices, "DF-055: ZERO old workbench jumps across agents:notifications and agents:activities!");
    verify("devices_workspace_verified", true);
    verify("zero_old_workbench_jumps_verified", true);

    // G4. DF-056: Zero redundant .crumbs across all 6 jellyfish (Level 2 & Level 3, wide/compact/narrow) + symmetric smooth Level 2 <-> Level 3 camera pan + edge-case regressions!
    await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    try {
      const allSixMods = [
        ["agents", "备用机系统通知"],
        ["works", "待你处理"],
        ["concepts", "Soul 隔离预设"],
        ["methods", "QQ 频道与策略"],
        ["ideas", "大肥鱼人格与节律"],
        ["drafts", "模型与路由"],
      ];
      for (const [modId, firstItem] of allSixMods) {
        await click(`.jelly-label[data-module=${modId}]`);
        await wait(`document.querySelector('.scene[data-revolver-active="1"][data-motion-settled="1"]') && [...document.querySelectorAll('.fan-item')].some(b => b.textContent.includes(${JSON.stringify(firstItem)}))`);
        // Park cursor off the revolver column so hovering a rear label that rotated under the click point doesn't sharpen it.
        await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
        await run("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))");
        assert.equal(await run("document.querySelectorAll('.home-stage .crumbs').length"), 0, `DF-056: ${modId} Level 2 must have zero .crumbs`);
        // Verify all 12 jellyfish bodies + labels are interactive & depth-blurred properly in Level 2.
        const l2Revolver = await run(`(() => {
          const jellies = [...document.querySelectorAll('.scene .jelly')];
          const labels = [...document.querySelectorAll('.scene .jelly-label[data-module]')];
          const front = labels.filter(l => l.dataset.chamberFront === '1');
          const rear = labels.filter(l => l.dataset.chamberFront !== '1');
          return {
            counts: [jellies.length, labels.length],
            allInteractive: jellies.every(el => !el.inert && el.style.pointerEvents === 'auto') && labels.every(el => !el.inert && el.style.pointerEvents === 'auto'),
            frontSharp: front.length === 1 && !front[0].style.filter.includes('blur('),
            rearBlurred: rear.length === 5 && rear.every(l => l.style.filter.includes('blur(')),
          };
        })()`);
        assert.deepEqual(l2Revolver, { counts: [6, 6], allInteractive: true, frontSharp: true, rearBlurred: true }, `DF-056: ${modId} Level 2 revolver state invalid`);
        if (modId === "agents") await capture("df056-level2-no-crumbs");

        // Sample EVERY rAF frame during Level 2 -> Level 3 pan until motionSettled === '1'!
        const enterSample = await run(`new Promise(resolve => {
          const startItem = document.querySelector('.fan-item');
          const startRect = startItem.getBoundingClientRect();
          const targetBtn = [...document.querySelectorAll('.fan-item')].find(b => b.textContent.includes(${JSON.stringify(firstItem)}));
          const frames = [];
          const t0 = performance.now();
          targetBtn.click();
          let n = 0;
          const probeFrame = () => {
            n++;
            const stRect = document.querySelector('.home-stage')?.getBoundingClientRect();
            const allItems = [...document.querySelectorAll('.fan-item')];
            const firstIt = allItems[0];
            const visibleItems = allItems.filter(el => parseFloat(el.style.opacity || '0') > 0.5).map(el => el.getBoundingClientRect());
            const br = document.querySelector('.module-browser');
            const an = document.querySelector('.analysis-wrap');
            const sc = document.querySelector('.scene');
            const jellies = [...document.querySelectorAll('.scene .jelly')];
            const labels = [...document.querySelectorAll('.scene .jelly-label[data-module]')];
            const ir = firstIt?.getBoundingClientRect();
            const brr = br?.getBoundingClientRect();
            const anr = an?.getBoundingClientRect();
            const visibleRear = labels.filter(l => {
              if (l.dataset.module === ${JSON.stringify(modId)} || parseFloat(l.style.opacity || '0') <= 0.05) return false;
              const r = l.getBoundingClientRect();
              return Boolean(stRect && r.width > 0 && r.height > 0 && r.right > stRect.left && r.left < stRect.right && r.bottom > stRect.top && r.top < stRect.bottom);
            });
            frames.push({
              n,
              crumbs: document.querySelectorAll('.home-stage .crumbs').length,
              itemX: ir ? Math.round(ir.left) : null,
              itemW: ir ? Math.round(ir.width) : null,
              itemRight: ir ? Math.round(ir.right) : null,
              firstItemActive: Boolean(firstIt && !firstIt.inert && firstIt.style.pointerEvents === 'auto'),
              browserX: brr ? Math.round(brr.left) : null,
              browserW: brr ? Math.round(brr.width) : null,
              allItemsAligned: Boolean(brr && visibleItems.length > 0 && visibleItems.every(r => Math.abs(Math.round(r.left - brr.left)) <= 2 && Math.abs(Math.round(r.width - brr.width)) <= 2)),
              anLeft: anr ? Math.round(anr.left) : null,
              hasRevolverScene: Boolean(sc?.classList.contains('vz-revolver')),
              all12Inert: jellies.length === 6 && labels.length === 6 &&
                jellies.every(el => el.inert && el.style.pointerEvents === 'none') &&
                labels.every(el => el.inert && el.style.pointerEvents === 'none' && el.classList.contains('revolver')),
              visibleRearCount: visibleRear.length,
              rearBlurKept: visibleRear.every(l => l.style.filter.includes('blur(')),
              settled: sc?.dataset.motionSettled === '1',
            });
            if (sc?.dataset.motionSettled === '1' || performance.now() - t0 >= 4000 || n >= 1200) resolve({ startX: Math.round(startRect.left), frames });
            else requestAnimationFrame(probeFrame);
          };
          requestAnimationFrame(probeFrame);
        })`);
        await wait("document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
        assert.ok(enterSample.frames.length >= 4 && enterSample.frames.at(-1).settled, `DF-056: ${modId} Level 2->3 must animate and settle cleanly: ${enterSample.frames.length}`);
        assert.ok(enterSample.frames.some(f => f.visibleRearCount > 0) && enterSample.frames.every(f => f.crumbs === 0 && f.hasRevolverScene && f.all12Inert && f.rearBlurKept),
          `DF-056: ${modId} Level 2->3 must have 0 crumbs, observe visible in-viewport blurred rear labels, keep .revolver, and inert all 12 nodes on frame 1`);
        assert.ok(enterSample.frames.every(f => f.itemX != null && f.browserX != null && f.firstItemActive && f.allItemsAligned),
          `DF-056: ${modId} Level 2->3 first item must stay active and .module-browser & ALL visible .fan-item must stay pixel-locked in X and width`);
        const firstAnIdx = enterSample.frames.findIndex(f => f.anLeft != null);
        assert.ok(firstAnIdx >= 0 && firstAnIdx <= 1 && enterSample.frames.slice(firstAnIdx).every(f => f.anLeft != null && f.anLeft >= f.itemRight + 10),
          `DF-056: ${modId} Level 2->3 .analysis-wrap must appear by frame 2 (idx<=1) and never overlap gliding directory`);
        const enterEndX = enterSample.frames.at(-1).itemX;
        const enterSpan = enterSample.startX - enterEndX;
        const enterMidFrames = enterSample.frames.filter(f => f.itemX > enterEndX + 20 && f.itemX < enterSample.startX - 20).length;
        assert.ok(enterSpan > 200 && enterMidFrames >= 4, `DF-056: ${modId} Level 2->3 needs multi-frame smooth glide: span=${enterSpan}, mid=${enterMidFrames}`);
        let enterMaxStep = 0;
        let prevEX = enterSample.startX;
        for (const f of enterSample.frames) {
          enterMaxStep = Math.max(enterMaxStep, Math.abs(f.itemX - prevEX));
          prevEX = f.itemX;
        }
        assert.ok(enterMaxStep < enterSpan * 0.45, `DF-056: ${modId} Level 2->3 single-frame teleport detected: maxStep=${enterMaxStep}, span=${enterSpan}`);
        // Verify absolute 24±2px top alignment relative to .home-stage (no 48px gap left by removed .crumbs) & zero overlap!
        const settledGeom = await run(`(() => {
          const st = document.querySelector('.home-stage')?.getBoundingClientRect();
          const br = document.querySelector('.module-browser')?.getBoundingClientRect();
          const an = document.querySelector('.analysis-wrap')?.getBoundingClientRect();
          const fi = document.querySelector('.fan-item')?.getBoundingClientRect();
          return {
            brTop: st && br ? Math.round(br.top - st.top) : -1,
            anTop: st && an ? Math.round(an.top - st.top) : -1,
            topDiff: br && an ? Math.abs(br.top - an.top) : 999,
            noOverlap: Boolean(fi && an && fi.right <= an.left + 1),
            railLeft: fi ? Math.round(fi.left) : -1,
          };
        })()`);
        assert.ok(
          Math.abs(settledGeom.brTop - 24) <= 2 &&
          Math.abs(settledGeom.anTop - 24) <= 2 &&
          settledGeom.topDiff <= 2 &&
          settledGeom.noOverlap &&
          settledGeom.railLeft <= 24,
          `DF-056: ${modId} settled Level 3 geometry invalid (expected 24±2px relative to .home-stage): ` + JSON.stringify(settledGeom),
        );
        if (modId === "agents") await capture("df056-level3-no-crumbs");

        // Return Level 3 -> Level 2 and verify symmetric full-flight glide, exit ghost, and 12-node restore!
        const returnSample = await run(`new Promise(resolve => {
          const startRect = document.querySelector('.fan-item').getBoundingClientRect();
          const frames = [];
          const t0 = performance.now();
          document.querySelector('.vizor-entry > button:first-child').click();
          let n = 0;
          const probeFrame = () => {
            n++;
            const stRect = document.querySelector('.home-stage')?.getBoundingClientRect();
            const allItems = [...document.querySelectorAll('.fan-item')];
            const firstIt = allItems[0];
            const visibleItems = allItems.filter(el => parseFloat(el.style.opacity || '0') > 0.5);
            const br = document.querySelector('.module-browser');
            const gh = document.querySelector('.vz-detail-exit');
            const sc = document.querySelector('.scene');
            const ir = firstIt?.getBoundingClientRect();
            const brr = br?.getBoundingClientRect();
            const ghr = gh && getComputedStyle(gh).display !== 'none' ? gh.getBoundingClientRect() : null;
            const hit = ir ? document.elementFromPoint(ir.left + ir.width / 2, ir.top + ir.height / 2) : null;
            const jellies = [...document.querySelectorAll('.scene .jelly')];
            const labels = [...document.querySelectorAll('.scene .jelly-label[data-module]')];
            const offscreenJellies = stRect ? jellies.filter(el => {
              const r = el.getBoundingClientRect();
              return (r.left + r.width / 2) <= stRect.left;
            }) : [];
            const offscreenLabels = stRect ? labels.filter(el => el.getBoundingClientRect().left < stRect.left) : [];
            frames.push({
              n,
              itemX: ir ? Math.round(ir.left) : null,
              itemW: ir ? Math.round(ir.width) : null,
              itemRight: ir ? Math.round(ir.right) : null,
              firstItemActive: Boolean(firstIt && !firstIt.inert && firstIt.style.pointerEvents === 'auto'),
              browserX: brr ? Math.round(brr.left) : null,
              browserW: brr ? Math.round(brr.width) : null,
              allItemsAligned: Boolean(brr && visibleItems.length > 0 && visibleItems.every(el => {
                const r = el.getBoundingClientRect();
                return Math.abs(Math.round(r.left - brr.left)) <= 2 && Math.abs(Math.round(r.width - brr.width)) <= 2;
              })),
              belowBrowser: Boolean(ir && brr && ir.top >= brr.bottom - 1),
              itemHitOk: Boolean(firstIt && hit && (firstIt === hit || firstIt.contains(hit))),
              offscreenJellyCount: offscreenJellies.length,
              offscreenLabelCount: offscreenLabels.length,
              offscreenJelliesInert: offscreenJellies.every(el => el.inert && el.style.pointerEvents === 'none'),
              offscreenLabelsInert: offscreenLabels.every(el => el.inert && el.style.pointerEvents === 'none'),
              ghostVisible: Boolean(ghr),
              ghostInert: Boolean(gh?.inert),
              ghostClear: !ghr || (ir && ghr.left >= ir.right + 10),
              settled: sc?.dataset.motionSettled === '1',
            });
            if (sc?.dataset.motionSettled === '1' || performance.now() - t0 >= 4000 || n >= 1200) resolve({ startX: Math.round(startRect.left), frames });
            else requestAnimationFrame(probeFrame);
          };
          requestAnimationFrame(probeFrame);
        })`);
        await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");
        assert.ok(returnSample.frames.length >= 4 && returnSample.frames.at(-1).settled, `DF-056: ${modId} Level 3->2 must animate and settle cleanly`);
        assert.ok(returnSample.frames.every(f => f.itemX != null && f.browserX != null && f.firstItemActive && f.allItemsAligned),
          `DF-056: ${modId} Level 3->2 first item must stay active and .module-browser & ALL visible .fan-item must stay pixel-locked in X and width`);
        assert.ok(returnSample.frames.every(f => f.belowBrowser && f.itemHitOk),
          `DF-056 P2-1: ${modId} Level 3->2 first/mid frames must keep first .fan-item below .module-browser and unobstructed by elementFromPoint`);
        assert.ok(
          returnSample.frames.some(f => f.offscreenJellyCount > 0) &&
          returnSample.frames.some(f => f.offscreenLabelCount > 0) &&
          returnSample.frames.every(f => f.offscreenJelliesInert && f.offscreenLabelsInert),
          `DF-056 P2-3: ${modId} Level 3->2 must observe off-screen jellies & labels and keep them inert until entering viewport`,
        );
        assert.ok(returnSample.frames.some(f => f.ghostVisible && f.ghostInert) && returnSample.frames.every(f => f.ghostClear) && !returnSample.frames.at(-1).ghostVisible,
          `DF-056: ${modId} Level 3->2 must show inert non-overlapping exit ghost during glide and hide once settled`);
        const retEndX = returnSample.frames.at(-1).itemX;
        const retSpan = retEndX - returnSample.startX;
        const retMidFrames = returnSample.frames.filter(f => f.itemX > returnSample.startX + 20 && f.itemX < retEndX - 20).length;
        let retMaxStep = 0;
        let prevRX = returnSample.startX;
        for (const f of returnSample.frames) {
          retMaxStep = Math.max(retMaxStep, Math.abs(f.itemX - prevRX));
          prevRX = f.itemX;
        }
        assert.ok(retSpan > 200 && retMidFrames >= 4 && retMaxStep < retSpan * 0.45, `DF-056: ${modId} Level 3->2 must glide smoothly without teleport: span=${retSpan}, mid=${retMidFrames}, maxStep=${retMaxStep}`);
        const l2Restored = await run(`(() => {
          const jellies = [...document.querySelectorAll('.scene .jelly')];
          const labels = [...document.querySelectorAll('.scene .jelly-label[data-module]')];
          const rear = labels.filter(l => l.dataset.chamberFront !== '1');
          return {
            counts: [jellies.length, labels.length],
            allInteractive: jellies.every(el => !el.inert && el.style.pointerEvents === 'auto') &&
              labels.every(el => !el.inert && el.style.pointerEvents === 'auto'),
            rearBlurred: rear.length === 5 && rear.every(l => l.style.filter.includes('blur(')),
          };
        })()`);
        assert.deepEqual(l2Restored, { counts: [6, 6], allInteractive: true, rearBlurred: true }, `DF-056: ${modId} Level 3->2 must restore all 12 jellyfish/labels interactive & rear blurred`);
      }

      // G4.1 P1-1: Compact 853x500 short-list (agents, 2 items) return + 1280->853 return + narrow 533x720 zero .crumbs & scrollbar!
      await resize(853, 500);
      await wait("document.querySelector('.vizor-shell').clientWidth <= 860 && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      await click(".jelly-label[data-module=agents]");
      await wait("document.querySelector('.fan-item[data-item-id=\"agents:notifications\"]') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      await click('.fan-item[data-item-id="agents:notifications"]');
      await wait("document.querySelector('.home-stage.single-detail') && document.querySelector('[data-devices-panel=notifications]') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      assert.equal(await run("document.querySelectorAll('.home-stage .crumbs').length"), 0, "DF-056 P1-1: 853x500 single-detail must have zero .crumbs");
      const compactReturn = await run(`new Promise(resolve => {
        const t0 = performance.now();
        document.querySelector('.vizor-entry > button:first-child').click();
        const frames = [];
        let n = 0;
        const probe = () => {
          n++;
          const it = document.querySelector('.fan-item')?.getBoundingClientRect();
          const br = document.querySelector('.module-browser')?.getBoundingClientRect();
          const sc = document.querySelector('.scene');
          frames.push({
            n,
            dx: it && br ? Math.abs(Math.round(it.left - br.left)) : 999,
            dw: it && br ? Math.abs(Math.round(it.width - br.width)) : 999,
            settled: sc?.dataset.motionSettled === '1',
          });
          if (sc?.dataset.motionSettled === '1' || performance.now() - t0 >= 4000 || n >= 1200) resolve(frames);
          else requestAnimationFrame(probe);
        };
        requestAnimationFrame(probe);
      })`);
      assert.ok(compactReturn.every(f => f.dx <= 2 && f.dw <= 2) && compactReturn.at(-1).settled,
        "DF-056 P1-1: 853x500 short-list return must keep .module-browser & .fan-item aligned on frame 1 and settled: " + JSON.stringify(compactReturn.slice(0, 4)));

      // Wide 1280 Level 3 -> resize down to 853 single-detail -> return to Level 2!
      await resize(1280, 800);
      await wait("document.querySelector('.vizor-shell').clientWidth >= 1000 && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      await click('.fan-item[data-item-id="agents:notifications"]');
      await wait("document.querySelector('[data-devices-panel=notifications]') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      await resize(853, 500);
      await wait("document.querySelector('.home-stage.single-detail') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      const shrinkReturn = await run(`new Promise(resolve => {
        document.querySelector('.vizor-entry > button:first-child').click();
        requestAnimationFrame(() => {
          const it = document.querySelector('.fan-item')?.getBoundingClientRect();
          const br = document.querySelector('.module-browser')?.getBoundingClientRect();
          resolve({ dx: it && br ? Math.abs(Math.round(it.left - br.left)) : 999, dw: it && br ? Math.abs(Math.round(it.width - br.width)) : 999 });
        });
      })`);
      assert.ok(shrinkReturn.dx <= 2 && shrinkReturn.dw <= 2, "DF-056 P1-1: 1280->853 return must align browser & items on frame 1: " + JSON.stringify(shrinkReturn));
      await wait("document.querySelector('.scene[data-motion-settled=\"1\"]')");

      // Narrow 533x720: zero .crumbs in Level 2 & Level 3, AND drafts (9 items) MUST show a valid narrow scrollbar (never stale desktop coordinates)!
      await resize(533, 720);
      await wait("document.querySelector('.vizor-shell').clientWidth <= 560 && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      await click(".jelly-label[data-module=drafts]");
      await wait("document.querySelector('.fan-item[data-item-id=\"drafts:models\"]') && getComputedStyle(document.querySelector('.fan-track')).display === 'block' && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      const narrowCheck = await run(`(() => {
        const crumbs = document.querySelectorAll('.home-stage .crumbs').length;
        const tr = document.querySelector('.fan-track');
        const fi = document.querySelector('.fan-item')?.getBoundingClientRect();
        const trr = tr && getComputedStyle(tr).display === 'block' ? tr.getBoundingClientRect() : null;
        return {
          crumbs,
          trackShown: Boolean(trr),
          trackValid: Boolean(trr && fi && trr.left <= innerWidth && Math.abs(trr.left - (fi.right + 4)) <= 12),
        };
      })()`);
      assert.deepEqual(narrowCheck, { crumbs: 0, trackShown: true, trackValid: true }, "DF-056: narrow 533px drafts must have 0 crumbs and visible aligned scrollbar");
      await click('.fan-item[data-item-id="drafts:models"]');
      await wait("document.querySelector('[data-settings-panel=models]') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      assert.equal(await run("document.querySelectorAll('.home-stage .crumbs').length"), 0, "DF-056: narrow Level 3 must have 0 crumbs");
      await click('.vizor-entry > button:first-child');
      await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-motion-settled=\"1\"]')");

      // G4.2 P2-1: Long scrolled desktop list (drafts, 9 items at exact counterexample stage height ~browserBottom+222px)
      // -> open scrolled tail item drafts:system -> scroll Level 3 rail back to top (thumb verified at 0) -> return!
      await resize(1280, 500);
      await wait("document.querySelector('.vizor-shell').clientWidth >= 1000 && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      await click(".jelly-label[data-module=drafts]");
      await wait("document.querySelector('.fan-item[data-item-id=\"drafts:system\"]') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      const g42Target = await run(`(() => {
        const st = document.querySelector('.home-stage')?.getBoundingClientRect();
        const br = document.querySelector('.module-browser')?.getBoundingClientRect();
        const brBottomRel = st && br ? br.bottom - st.top : 186;
        const chromeDelta = Math.round(innerHeight - (st?.height || innerHeight));
        const targetStageH = Math.round(brBottomRel + 16 + 206);
        return { brBottomRel: Math.round(brBottomRel), targetStageH, targetViewportH: targetStageH + chromeDelta };
      })()`);
      await resize(1280, g42Target.targetViewportH);
      await wait(`Math.abs(document.querySelector('.home-stage').clientHeight - ${g42Target.targetStageH}) <= 2 && getComputedStyle(document.querySelector('.fan-track')).display === 'block' && document.querySelector('.scene[data-motion-settled="1"]')`);
      await run(`(() => {
        const stage = document.querySelector('.home-stage');
        for (let i = 0; i < 8; i++) stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 160, bubbles: true, cancelable: true }));
      })()`);
      await wait("!document.querySelector('.fan-item[data-item-id=\"drafts:system\"]')?.inert && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      await click('.fan-item[data-item-id="drafts:system"]');
      await wait("document.querySelector('[data-system-panel=\"services-usage\"]') && getComputedStyle(document.querySelector('.fan-track')).display === 'block' && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      // Scroll Level 3 left rail all the way back to top and confirm scrollbar thumb reaches top AND first item is active!
      await run(`(() => {
        const stage = document.querySelector('.home-stage');
        for (let i = 0; i < 12; i++) stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true, cancelable: true }));
      })()`);
      await wait(`(() => {
        const thumb = document.querySelector('.fan-track > i');
        const first = document.querySelector('.fan-item[data-item-id="drafts:models"]');
        const sc = document.querySelector('.scene');
        if (!thumb || !first || sc?.dataset.motionSettled !== '1') return false;
        const m = new DOMMatrixReadOnly(getComputedStyle(thumb).transform);
        return Math.abs(m.m42) <= 1 && !first.inert;
      })()`);
      const longReturnFrame1 = await run(`new Promise(resolve => {
        document.querySelector('.vizor-entry > button:first-child').click();
        requestAnimationFrame(() => {
          const stageH = document.querySelector('.home-stage')?.clientHeight || 0;
          const el = document.querySelector('.fan-item[data-item-id="drafts:system"]');
          const br = document.querySelector('.module-browser')?.getBoundingClientRect();
          const r = el?.getBoundingClientRect();
          const allItems = [...document.querySelectorAll('.fan-item')];
          const activeItems = allItems.filter(node => !node.inert);
          const allActiveBelowBrowser = Boolean(br && activeItems.length > 0 && activeItems.every(node => node.getBoundingClientRect().top >= br.bottom - 1));
          const overlappingBrowser = allItems.filter(node => {
            if (node === el) return false;
            const nr = node.getBoundingClientRect();
            return Boolean(br && nr.top < br.bottom - 1 && nr.bottom > br.top);
          });
          const straddlingBrowser = overlappingBrowser.filter(node => node.getBoundingClientRect().bottom > br.bottom + 1);
          const overlappingAllHiddenInert = overlappingBrowser.every(node => node.inert && parseFloat(getComputedStyle(node).opacity || '0') === 0);
          const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
          resolve({
            stageH,
            focusedId: document.activeElement?.dataset?.itemId || null,
            inert: Boolean(el?.inert),
            inViewY: Boolean(r && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight),
            allActiveBelowBrowser,
            overlappingCount: overlappingBrowser.length,
            straddlingCount: straddlingBrowser.length,
            overlappingAllHiddenInert,
            hitOk: Boolean(el && hit && (el === hit || el.contains(hit))),
            dx: r && br ? Math.abs(Math.round(r.left - br.left)) : 999,
          });
        });
      })`);
      assert.ok(
        Math.abs(longReturnFrame1.stageH - g42Target.targetStageH) <= 2 &&
        longReturnFrame1.focusedId === "drafts:system" &&
        !longReturnFrame1.inert &&
        longReturnFrame1.inViewY &&
        longReturnFrame1.allActiveBelowBrowser &&
        longReturnFrame1.overlappingCount > 0 &&
        longReturnFrame1.straddlingCount > 0 &&
        longReturnFrame1.overlappingAllHiddenInert &&
        longReturnFrame1.hitOk &&
        longReturnFrame1.dx <= 2,
        "DF-056 P2-1: scrolled long-list return at exact counterexample stage height must hide/inert browser-overlapping items (count>0), keep focused tail item in viewport, keep ALL active items below .module-browser, hit-testable, and locked in X: " + JSON.stringify({ g42Target, longReturnFrame1 }),
      );
      await wait("document.querySelector('.scene[data-motion-settled=\"1\"]')");
      await resize(1280, 800);
      await wait("document.querySelector('.scene[data-motion-settled=\"1\"]')");

      // G4.3 P1-2 Scenario A + Mid-flight reversal: from Hub click works, wait 2 frames (mid-entry), immediately click first item!
      await backToHub();
      const midHubExit = await run(`new Promise(resolve => {
        const t0 = performance.now();
        const jelly = document.querySelector('.jelly-label[data-module=works]');
        jelly.click();
        let f = 0;
        let clicked = false;
        let prevPos = null;
        let maxStep = 0;
        const stepProbe = () => {
          f++;
          if (f === 2 && !clicked) {
            const first = document.querySelector('.fan-item');
            if (first) { first.click(); clicked = true; }
          }
          const curPos = [...document.querySelectorAll('.scene .jelly')].map(el => {
            const r = el.getBoundingClientRect();
            return [Math.round(r.left), Math.round(r.top)];
          });
          if (clicked && prevPos) {
            for (let i = 0; i < curPos.length; i++) {
              maxStep = Math.max(maxStep, Math.hypot(curPos[i][0] - prevPos[i][0], curPos[i][1] - prevPos[i][1]));
            }
          }
          prevPos = curPos;
          const sc = document.querySelector('.scene');
          if ((clicked && sc?.dataset.motionSettled === '1') || performance.now() - t0 >= 4000 || f >= 1200) {
            resolve({ clicked, frames: f, maxStep: Math.round(maxStep), settled: sc?.dataset.motionSettled === '1' });
          } else {
            requestAnimationFrame(stepProbe);
          }
        };
        requestAnimationFrame(stepProbe);
      })`);
      assert.ok(midHubExit.clicked && midHubExit.settled && midHubExit.maxStep < 320,
        "DF-056 P1-2A: Hub->Level2->Level3 mid-entry click must not teleport jellyfish: " + JSON.stringify(midHubExit));
      // Mid-entry reversal (P2-2): start entering works:triage, reverse mid-flight while analysis-wrap opacity is in (0.15, 0.85),
      // verify continuous ghost opacity + continuous fan-thread opacity (no sudden jump/drop), then verify real hit-tested mid-return re-entry!
      await click('.vizor-entry > button:first-child');
      await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");
      await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
      const midEntryRev = await run(`new Promise(resolve => {
        const target = document.querySelector('.fan-item[data-item-id="works:triage"]');
        target.click();
        let reversed = false;
        let beforeAnOp = null;
        let beforeThreadBlend = null;
        let beforeStroke = null;
        let n = 0;
        const t0 = performance.now();
        const step = () => {
          n++;
          const an = document.querySelector('.analysis-wrap');
          const th = document.querySelector('.fan-thread');
          const anOp = an ? parseFloat(getComputedStyle(an).opacity || '1') : 0;
          const thOp = th ? parseFloat(getComputedStyle(th).opacity || '0') : 0;
          const strokeW = th ? parseFloat(th.style.strokeWidth || '0') : 0;
          if (!reversed && an && anOp >= 0.22 && anOp <= 0.82 && strokeW >= 1.3 && thOp > 0.08) {
            reversed = true;
            beforeAnOp = anOp;
            beforeStroke = strokeW;
            beforeThreadBlend = thOp / 0.70;
            document.querySelector('.vizor-entry > button:first-child').click();
            requestAnimationFrame(() => {
              const gh = document.querySelector('.vz-detail-exit');
              const ghOp = gh && getComputedStyle(gh).display !== 'none' ? parseFloat(getComputedStyle(gh).opacity || '0') : 0;
              const allThreads = [...document.querySelectorAll('.fan-thread')];
              const nextTh = allThreads[0];
              const nextStroke = nextTh ? parseFloat(nextTh.style.strokeWidth || '0') : 0;
              const anyFocused = allThreads.some(p => parseFloat(p.style.strokeWidth || '0') >= 1.3);
              const nextCoeff = nextStroke >= 1.3 ? 0.70 : anyFocused ? 0.035 : 0.13;
              const nextThBlend = nextTh ? parseFloat(getComputedStyle(nextTh).opacity || '0') / nextCoeff : 0;
              const it = document.querySelector('.fan-item[data-item-id="works:triage"]');
              const r = it?.getBoundingClientRect();
              const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
              resolve({
                reversed,
                focusedId: document.activeElement?.dataset?.itemId || null,
                beforeAnOp: +beforeAnOp.toFixed(3),
                ghOp: +ghOp.toFixed(3),
                beforeStroke,
                nextStroke,
                nextCoeff,
                beforeThreadBlend: +beforeThreadBlend.toFixed(3),
                nextThreadBlend: +nextThBlend.toFixed(3),
                hitOk: Boolean(it && hit && (it === hit || it.contains(hit))),
              });
            });
            return;
          }
          if (performance.now() - t0 >= 2000 || n >= 600) resolve({ reversed, beforeAnOp, beforeThreadBlend });
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      })`);
      assert.ok(
        midEntryRev.reversed &&
        midEntryRev.focusedId === "works:triage" &&
        midEntryRev.nextCoeff === 0.70 &&
        midEntryRev.ghOp > 0 &&
        Math.abs(midEntryRev.ghOp - midEntryRev.beforeAnOp) <= 0.16 &&
        midEntryRev.beforeThreadBlend > 0.1 &&
        midEntryRev.beforeThreadBlend <= 1.0 &&
        midEntryRev.nextThreadBlend >= midEntryRev.beforeThreadBlend - 0.04 &&
        midEntryRev.nextThreadBlend <= 1.0 &&
        Math.abs(midEntryRev.nextThreadBlend - midEntryRev.beforeThreadBlend) <= 0.25 &&
        midEntryRev.hitOk,
        "DF-056 P2-2: mid-entry reversal must verify focus coefficient (0.70), keep ghost & threadBlend continuous in valid range [0,1], and stay hit-testable: " + JSON.stringify(midEntryRev),
      );
      // Real CDP hit-tested click during active return glide to verify mid-return reversal settles cleanly!
      await click('.fan-item[data-item-id="works:triage"]');
      await wait("document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      await click('.vizor-entry > button:first-child');
      await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");

      // G4.4a P1-1 (Round 2): Continuous cross-module hop — works Level 2 -> Ctrl+K agents:notifications -> mid-exit (while jellies still visible, so pendingWheelAlign is NOT yet consumed!) Ctrl+K concepts Level 2!
      await palette("beiyongji");
      await wait("document.querySelector('#vz-commands [aria-selected=true]')?.textContent.includes('备用机系统通知')");
      await key("Enter", "Enter", 13);
      await wait("document.querySelector('.scene[data-motion-settled=\"0\"]') && document.querySelector('[data-devices-panel=notifications]') && [...document.querySelectorAll('.scene .jelly')].some(el => parseFloat(el.style.opacity || '0') > 0.05)");
      const midExitStillVisible = await run("[...document.querySelectorAll('.scene .jelly')].some(el => parseFloat(el.style.opacity || '0') > 0.05)");
      assert.equal(midExitStillVisible, true, "DF-056 P1-1 (R2): second Ctrl+K must happen while jellies are still visibly exiting (before pendingWheelAlign consumption)");
      await palette("nengliyukuozhan");
      await wait("document.querySelector('#vz-commands [aria-selected=true]')?.textContent.includes('能力与扩展')");
      await key("Enter", "Enter", 13);
      await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");
      const chainedCross = await run(`({
        frontMod: document.querySelector('.jelly-label[data-chamber-front="1"]')?.dataset.module || null,
        heading: document.querySelector('.module-browser h1')?.textContent || null,
      })`);
      assert.deepEqual(chainedCross, { frontMod: "concepts", heading: "能力与扩展" },
        "DF-056 P1-1 (R2): continuous cross-module hop must align revolver to final module concepts (not stale agents!)");
      await click(".jelly-label[data-module=works]");
      await wait("document.querySelector('.jelly-label[data-module=works][data-chamber-front=\"1\"]') && document.querySelector('.scene[data-motion-settled=\"1\"]')");

      // G4.4b P1-2 Scenario B + P1-3: From works Level 2, Ctrl+K directly into agents:notifications (cross-module Level 2 -> Level 3)!
      await palette("beiyongji");
      await wait("document.querySelector('#vz-commands [aria-selected=true]')?.textContent.includes('备用机系统通知')");
      const crossJump = await run(`new Promise(resolve => {
        const t0 = performance.now();
        const worksLabel = document.querySelector('.jelly-label[data-module=works]');
        const startY = Math.round(worksLabel.getBoundingClientRect().top);
        const frames = [];
        document.querySelector('#vz-commands [aria-selected=true]').click();
        let n = 0;
        const probe = () => {
          n++;
          const it = document.querySelector('.fan-item')?.getBoundingClientRect();
          const br = document.querySelector('.module-browser')?.getBoundingClientRect();
          const wl = document.querySelector('.jelly-label[data-module=works]');
          const sc = document.querySelector('.scene');
          frames.push({
            n,
            worksY: wl ? Math.round(wl.getBoundingClientRect().top) : null,
            dx: it && br ? Math.abs(Math.round(it.left - br.left)) : 999,
            dw: it && br ? Math.abs(Math.round(it.width - br.width)) : 999,
            settled: sc?.dataset.motionSettled === '1',
          });
          if (sc?.dataset.motionSettled === '1' || performance.now() - t0 >= 4000 || n >= 1200) resolve({ startY, frames });
          else requestAnimationFrame(probe);
        };
        requestAnimationFrame(probe);
      })`);
      assert.ok(
        crossJump.frames.length >= 2 &&
        Math.abs(crossJump.frames[0].worksY - crossJump.startY) <= 24 &&
        crossJump.frames.every(f => f.dx <= 2 && f.dw <= 2) &&
        crossJump.frames.at(-1).settled,
        "DF-056 P1-2B/P1-3: cross-module Ctrl+K Level 2->3 must not snap visible revolver wheel or detach items from browser: " +
        JSON.stringify({ startY: crossJump.startY, first: crossJump.frames[0], last: crossJump.frames.at(-1) }),
      );

      // G4.5 P1-3 + P2-3: Dynamic itemIds rebuild mid-glide (clearing filter during Level 2->3) & sub-item switch without replayed pan!
      await click('.vizor-entry > button:first-child');
      await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      await click(".jelly-label[data-module=concepts]");
      await wait("document.querySelector('.fan-item[data-item-id=\"concepts:soul-preset\"]') && document.querySelector('.scene[data-motion-settled=\"1\"]')");
      const rebuildGlide = await run(`new Promise(resolve => {
        const input = document.querySelector('.module-search input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Soul');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        requestAnimationFrame(() => {
          const filteredCount = document.querySelectorAll('.fan-item').length;
          const t0 = performance.now();
          document.querySelector('.fan-item[data-item-id="concepts:soul-preset"]')?.click();
          const frames = [];
          let n = 0;
          const probe = () => {
            n++;
            if (n === 2) document.querySelector('.module-search button[aria-label="清空搜索"]')?.click();
            const items = [...document.querySelectorAll('.fan-item')].filter(el => !el.inert && parseFloat(el.style.opacity || '0') > 0.5).map(el => el.getBoundingClientRect());
            const br = document.querySelector('.module-browser')?.getBoundingClientRect();
            const sc = document.querySelector('.scene');
            frames.push({
              n,
              count: document.querySelectorAll('.fan-item').length,
              allAligned: Boolean(br && items.length > 0 && items.every(r => Math.abs(Math.round(r.left - br.left)) <= 2 && Math.abs(Math.round(r.width - br.width)) <= 2)),
              settled: sc?.dataset.motionSettled === '1',
            });
            if (sc?.dataset.motionSettled === '1' || performance.now() - t0 >= 4000 || n >= 1200) resolve({ filteredCount, frames });
            else requestAnimationFrame(probe);
          };
          requestAnimationFrame(probe);
        });
      })`);
      assert.ok(
        rebuildGlide.filteredCount === 1 &&
        rebuildGlide.frames.at(-1).count > rebuildGlide.filteredCount &&
        rebuildGlide.frames.every(f => f.allAligned) &&
        rebuildGlide.frames.at(-1).settled,
        "DF-056 P1-3: itemIds shrink (1) -> rebuild mid-glide must keep ALL visible items pixel-locked to browser: " + JSON.stringify({ filtered: rebuildGlide.filteredCount, first: rebuildGlide.frames[0], last: rebuildGlide.frames.at(-1) }),
      );
      // P2-3: switching concepts:soul-preset -> concepts:senses in Level 3 must NOT replay horizontal pan or desync settled!
      const subSwitch = await run(`new Promise(resolve => {
        document.querySelector('.fan-item[data-item-id="concepts:senses"]').click();
        requestAnimationFrame(() => {
          const an = document.querySelector('.analysis-wrap');
          const sc = document.querySelector('.scene');
          resolve({
            panel: Boolean(document.querySelector('[data-persona-panel=senses]')),
            transform: an ? getComputedStyle(an).transform : null,
            anim: an ? getComputedStyle(an).animationName : null,
            settled: sc?.dataset.motionSettled === '1',
          });
        });
      })`);
      assert.deepEqual(subSwitch, { panel: true, transform: "none", anim: "none", settled: true },
        "DF-056 P2-3: switching sub-items inside Level 3 must not replay entrance pan or break settled");

      // G4.6 P2-4: Dynamic prefers-reduced-motion: reduce toggled MID-FLIGHT wakes scene to snap immediately + disables revolver transitions!
      await run("document.querySelector('.vizor-entry > button:first-child').click(); true");
      await wait("document.querySelector('.scene[data-motion-settled=\"0\"]')");
      await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      const reducedMidFlight = await run(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
        const sc = document.querySelector('.scene');
        const j = document.querySelector('.scene .jelly');
        const jl = document.querySelector('.scene .jelly-label.revolver[data-module]');
        resolve({
          settled: sc?.dataset.motionSettled === '1',
          jellyDur: j ? getComputedStyle(j).transitionDuration : null,
          labelDur: jl ? getComputedStyle(jl).transitionDuration : null,
        });
      })))`);
      assert.deepEqual(reducedMidFlight, { settled: true, jellyDur: "0s", labelDur: "0s" },
        "DF-056 P2-4: dynamic prefers-reduced-motion: reduce mid-flight must wake scene & snap settled immediately with 0s transitions");
      const reducedEnter = await run(`new Promise(resolve => {
        document.querySelector('.fan-item[data-item-id="concepts:soul-preset"]').click();
        requestAnimationFrame(() => {
          const sc = document.querySelector('.scene');
          const an = document.querySelector('.analysis-wrap');
          resolve({
            settled: sc?.dataset.motionSettled === '1',
            transform: an ? getComputedStyle(an).transform : null,
            opacity: an ? getComputedStyle(an).opacity : null,
          });
        });
      })`);
      assert.deepEqual(reducedEnter, { settled: true, transform: "none", opacity: "1" },
        "DF-056 P2-4: reduced-motion Level 2->3 must snap immediately with transform=none & opacity=1");
      await click('.vizor-entry > button:first-child');
      await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");
    } finally {
      await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    }
    verify("df056_pan_and_crumbs_verified", true);
    await backToHub();

    await openWorkbenchPanel();
    await checkPanel("settings");
    // Verify sticky ← 返回空间 button stays in viewport AND hit-testable AFTER genuinely scrolling down!
    const stickyCheck = await run(`(() => {
      const root = document.querySelector('.dfy-root[data-tab=settings]');
      const spacer = document.createElement('div');
      spacer.style.height = '1800px';
      root?.appendChild(spacer);
      let scroller = root;
      while (scroller && scroller !== document.documentElement) {
        if (scroller.scrollHeight > scroller.clientHeight + 20) break;
        scroller = scroller.parentElement;
      }
      if (scroller && scroller !== document.documentElement) scroller.scrollTop = 480;
      else window.scrollTo(0, 480);
      const scrolled = scroller && scroller !== document.documentElement ? scroller.scrollTop : window.scrollY;
      const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('返回空间'));
      const r = b?.getBoundingClientRect();
      const hit = r ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null;
      const res = {
        scrolled: scrolled > 100,
        inView: Boolean(r && r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight),
        unobstructed: Boolean(b && hit && (b === hit || b.contains(hit))),
      };
      spacer.remove();
      if (scroller && scroller !== document.documentElement) scroller.scrollTop = 0;
      else window.scrollTo(0, 0);
      return res;
    })()`);
    assert.deepEqual(stickyCheck, { scrolled: true, inView: true, unobstructed: true }, "tab=6 sticky 返回空间 button must remain visible and hit-testable after genuine scroll");
    verify("workbench_jump_verified", await run("!!document.querySelector('.dfy-root[data-tab=settings]')"));
    await backToHub(panelBack);

    // H. DF-051 native glass workspaces: Inbox (triage/todos/matters/notices) & Channels (policies/triage/health/roster) with real SQLite readback.
    const nowIso = new Date().toISOString();
    const skTea = encodeScopeKey({ platform: "qq", account_id: "acc1", conversation_type: "group", conversation_id: "g_tea" });
    const skNew = encodeScopeKey({ platform: "wechat", account_id: "wx1", conversation_type: "group", conversation_id: "g_new" });
    const skRawNew = encodeScopeKey({ platform: "wechat", account_id: "wx2", conversation_type: "group", conversation_id: "wechat-group-0123456789abcdef0123" });
    const skQqNew = encodeScopeKey({ platform: "qq", account_id: "acc1", conversation_type: "group", conversation_id: "g_qq_new" });
    const skDaily = encodeScopeKey({ platform: "qq", account_id: "acc1", conversation_type: "group", conversation_id: "g_daily" });
    const skFriend = encodeScopeKey({ platform: "wechat", account_id: "wx1", conversation_type: "private", conversation_id: "p_friend" });
    state.scheduler.upsertGroup({ group_id: "gp_tea", name: "茶艺活动组", topic_kind: "社团", board_enabled: true, description: null });
    state.scheduler.upsertPolicy({
      scope_key: skTea, platform: "qq", account_id: "acc1", conversation_type: "group", conversation_id: "g_tea",
      display_name: "茶艺活动群", alias_of_scope_key: null, tier: "30m", delay_s: 1800, daily_run_hhmm: null, daily_token_limit: 15000,
      allow_extract: true, allow_urgent_check: true, allow_memory_write: false, group_id: "gp_tea", group_ids: ["gp_tea"],
    }, { acknowledge: true });
    state.scheduler.upsertPolicy({
      scope_key: skDaily, platform: "qq", account_id: "acc1", conversation_type: "group", conversation_id: "g_daily",
      display_name: "每日滚动汇总群", alias_of_scope_key: null, tier: "daily", delay_s: 86400, daily_run_hhmm: null, daily_token_limit: 15000,
      allow_extract: false, allow_urgent_check: false, allow_memory_write: false, group_id: null, group_ids: [],
    }, { acknowledge: true });
    state.scheduler.upsertPolicy({
      scope_key: skNew, platform: "wechat", account_id: "wx1", conversation_type: "group", conversation_id: "g_new",
      display_name: "社团新通知群", alias_of_scope_key: null, tier: "archive_only", delay_s: 0, daily_run_hhmm: null, daily_token_limit: 15000,
      allow_extract: false, allow_urgent_check: false, allow_memory_write: false, group_id: null, group_ids: [],
    }, { acknowledge: false });
    state.scheduler.upsertPolicy({
      scope_key: skRawNew, platform: "wechat", account_id: "wx2", conversation_type: "group", conversation_id: "wechat-group-0123456789abcdef0123",
      display_name: "wechat-group-0123456789abcdef0123", alias_of_scope_key: null, tier: "archive_only", delay_s: 0, daily_run_hhmm: null, daily_token_limit: 15000,
      allow_extract: false, allow_urgent_check: false, allow_memory_write: false, group_id: null, group_ids: [],
    }, { acknowledge: false });
    state.scheduler.upsertPolicy({
      scope_key: skQqNew, platform: "qq", account_id: "acc1", conversation_type: "group", conversation_id: "g_qq_new",
      display_name: "QQ新发现群", alias_of_scope_key: null, tier: "archive_only", delay_s: 0, daily_run_hhmm: null, daily_token_limit: 15000,
      allow_extract: false, allow_urgent_check: false, allow_memory_write: false, group_id: null, group_ids: [],
    }, { acknowledge: false });
    state.scheduler.upsertPolicy({
      scope_key: skFriend, platform: "wechat", account_id: "wx1", conversation_type: "private", conversation_id: "p_friend",
      display_name: "小鱼朋友", alias_of_scope_key: null, tier: "archive_only", delay_s: 0, daily_run_hhmm: null, daily_token_limit: 15000,
      allow_extract: false, allow_urgent_check: false, allow_memory_write: false, group_id: null, group_ids: [],
    }, { acknowledge: true });
    state.ledger.importRoster("json", JSON.stringify([
      { person_id: "ps_lin", display_name: "林清", org_name: "茶艺社", is_owner: false,
        identities: [{ platform: "wechat", account_id: "wx1", external_sender_id: "wx" + "id_lin_8899", display_name: "林清", confirmed: false }] },
      { person_id: "ps_zhou", display_name: "周明", org_name: "茶艺社", is_owner: false,
        identities: [{ platform: "qq", account_id: "acc1", external_sender_id: "10088992", display_name: "周明", confirmed: true }] },
    ]));
    const df051Draft = (await post("drafts", {
      action: "create",
      platform: "wechat",
      conversation_title: "wechat-group-0123456789abcdef0123",
      body: "明天茶具已备齐，请放心。",
    })).draft;
    const df051PrivateDraft = (await post("drafts", {
      action: "create",
      platform: "wechat",
      conversation_title: "wechat-0123456789abcdef0123",
      body: "私聊哈希脱敏测试正文。",
    })).draft;
    const df051ScopeDraft = (await post("drafts", {
      action: "create",
      platform: "wechat",
      conversation_title: "wechat|wx1|group|g_new",
      body: "竖线作用域脱敏测试正文。",
    })).draft;
    state.db.runInTransaction(tx => {
      tx.prepare("UPDATE sched_conversation_policies SET discovery_acknowledged=0 WHERE scope_key IN (?,?,?)").run(skNew, skRawNew, skQqNew);
      tx.prepare(`INSERT OR REPLACE INTO brain_shared_todos
        (todo_id,matter_id,ownership,assignee_name,assignee_person_id,title,due_at,priority,status,source_namespace,source_record_id,source_ref,evidence_status)
        VALUES('td_tech_assignee','mt_today','team','wechat-member-0123456789abcdef0123',NULL,'核对设备编号',NULL,'normal','open',
        'owner.panel','tech-todo-1','{"namespace":"owner.panel","record_id":"tech-todo-1","revision":1}','present')`).run();
      tx.prepare(`INSERT OR REPLACE INTO notify_desktop_items(item_id,event_id,version,title,body,urgency,read_at,created_at)
        VALUES('ni_df051_1','ev_df051_1',1,'茶会提醒','请确认茶具到位','normal',NULL,?),
              ('ni_df051_2','ev_df051_2',1,'会议变更','地点改到第二活动室','normal',NULL,?)`).run(nowIso, nowIso);
    });

    const panelCountBeforeNative = await run("__df047State.selectedPanels.length");
    await command("桌面通知");
    await wait("document.querySelector('[data-vizor-workspace=inbox] [data-inbox-tab=notices][aria-selected=true]') && document.querySelector('[data-inbox-notice=ev_df051_1]')");
    const unreadBorder = await run(`(() => { const s = getComputedStyle(document.querySelector('[data-inbox-notice=ev_df051_1]')); return { w: parseFloat(s.borderLeftWidth), c: s.borderLeftColor }; })()`);
    assert.ok(unreadBorder.w >= 2.5 && unreadBorder.c === "rgb(126, 199, 230)", `P2-8: unread notice must show blue 3px left accent bar, got ${JSON.stringify(unreadBorder)}`);
    await capture("df051-inbox-notices");
    // P2-1 regression: pausing while markAllNoticesRead is in flight aborts the loop and never sends a 2nd desktop/read POST.
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df051OrigFetch = orig;
      window.__df051ReadCalls = 0;
      window.__df051ReadAborted = false;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/desktop/read') && init?.method === 'POST') {
          window.__df051ReadCalls += 1;
          return new Promise((_, reject) => {
            const onAbort = () => {
              window.__df051ReadAborted = true;
              reject(new DOMException('Aborted', 'AbortError'));
            };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        return orig(input, init);
      };
    })()`);
    await click('[data-inbox-read-all="1"]');
    await wait("window.__df051ReadCalls === 1");
    await palette("");
    await wait("window.__df051ReadAborted === true");
    await delay(100);
    assert.equal(await run("window.__df051ReadCalls"), 1);
    await run("window.fetch = window.__df051OrigFetch; delete window.__df051OrigFetch;");
    await key("Escape", "Escape", 27);
    await wait("!document.querySelector('.vz-palette') && document.querySelector('[data-inbox-read-all=\"1\"]')?.disabled === false");
    await click('[data-inbox-read-all="1"]');
    await wait("document.querySelectorAll('[data-inbox-notice][data-read=true]').length >= 2");
    assert.equal(state.db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM notify_desktop_items WHERE event_id IN ('ev_df051_1','ev_df051_2') AND read_at IS NOT NULL").get().n), 2);

    await click('.fan-item[data-item-id="works:triage"]');
    await wait(`document.querySelector('[data-inbox-panel=triage]') && document.querySelector('[data-draft-id=${JSON.stringify(df051Draft.draft_id)}]')`);
    // P2-3 regression: partial proactive/cards load failure surfaces InlineAlert rather than being swallowed.
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df051OrigFetch = orig;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/proactive/cards') && (!init?.method || init.method === 'GET')) {
          window.fetch = orig;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return orig(input, init);
      };
    })()`);
    await click("[aria-label='刷新收件与待办']");
    await wait("document.querySelector('[data-vizor-workspace=inbox] .vz-alert')?.textContent.includes('暂时连不上服务')");
    await click("[data-vizor-workspace=inbox] .vz-alert button", "重试");
    await wait("!document.querySelector('[data-vizor-workspace=inbox] .vz-alert')");

    // P1-1 regression: opening Ctrl+K while a draft POST is in-flight aborts it cleanly without locking busy=true.
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df051OrigFetch = orig;
      window.__df051DraftAborted = false;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/drafts') && init?.method === 'POST') {
          return new Promise((_, reject) => {
            const onAbort = () => {
              window.__df051DraftAborted = true;
              reject(new DOMException('Aborted', 'AbortError'));
            };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        return orig(input, init);
      };
    })()`);
    await click(`[data-draft-id=${JSON.stringify(df051Draft.draft_id)}] button`, "作废");
    await wait("document.querySelector('[aria-label=\"刷新收件与待办\"]')?.disabled === true");
    await palette("");
    await wait("window.__df051DraftAborted === true");
    await key("Escape", "Escape", 27);
    await wait("!document.querySelector('.vz-palette') && document.querySelector('[aria-label=\"刷新收件与待办\"]')?.disabled === false");
    await run("window.fetch = window.__df051OrigFetch; delete window.__df051OrigFetch;");
    // P1-3 / P1-A regression on DraftCard & TodoCard: clean mode hides real collector wechat-group-<hex>, wechat-<hex>, pipe scope_key and wechat-member-<hex>.
    await command("切换纯净预览");
    await wait(`!document.querySelector('[data-draft-id=${JSON.stringify(df051Draft.draft_id)}]')?.textContent.includes('wechat-group-0123456789abcdef0123')`);
    assert.equal(await run(`document.querySelector('[data-draft-id=${JSON.stringify(df051PrivateDraft.draft_id)}]').textContent.includes('wechat-0123456789abcdef0123')`), false);
    assert.equal(await run(`document.querySelector('[data-draft-id=${JSON.stringify(df051ScopeDraft.draft_id)}]').textContent.includes('wechat|wx1|group|g_new')`), false);
    await click('.fan-item[data-item-id="works:todos"]');
    await wait("document.querySelector('[data-inbox-todo=td_tech_assignee]')");
    assert.equal(await run("document.querySelector('[data-inbox-todo=td_tech_assignee]').textContent.includes('wechat-member-0123456789abcdef0123')"), false);
    assert.equal(await run("document.querySelector('[data-inbox-todo=td_tech_assignee]').textContent.includes('待确认')"), true);
    await command("开启开发者与诊断模式");
    await wait("document.querySelector('[data-inbox-todo=td_tech_assignee]')?.textContent.includes('wechat-member-0123456789abcdef0123')");
    await click('.fan-item[data-item-id="works:triage"]');
    await wait(`document.querySelector('[data-draft-id=${JSON.stringify(df051Draft.draft_id)}]')?.textContent.includes('wechat-group-0123456789abcdef0123')`);
    for (const d of [df051Draft, df051PrivateDraft, df051ScopeDraft]) {
      await click(`[data-draft-id=${JSON.stringify(d.draft_id)}] button`, "作废");
      await wait(`!document.querySelector('[data-draft-id=${JSON.stringify(d.draft_id)}]')`);
    }
    state.db.runInTransaction(tx => tx.prepare("DELETE FROM brain_shared_todos WHERE todo_id='td_tech_assignee'").run());

    reopen("cf_time");
    await click("[aria-label='刷新收件与待办']");
    await wait("document.querySelector('[data-inbox-conflict=cf_time]')");
    await capture("df051-inbox-triage");
    for (const value of ["17:00", "17:15"]) {
      if (value === "17:15") {
        reopen("cf_time");
        await click("[aria-label='刷新收件与待办']");
        await wait("document.querySelector('[data-inbox-conflict=cf_time]')");
      }
      await fill("[data-inbox-conflict=cf_time] input", value);
      await click("[data-inbox-conflict=cf_time] button", "确认决定");
      await wait("!document.querySelector('[data-inbox-conflict=cf_time]')");
      assert.equal(field("start_time").value, value);
    }

    await click('.fan-item[data-item-id="works:todos"]');
    await wait(`document.querySelector('[data-inbox-dismissed-group="1"] > summary')`);
    await click('[data-inbox-dismissed-group="1"] > summary');
    await wait(`document.querySelector('[data-inbox-dismissed-group="1"]')?.open === true`);
    await click("[data-inbox-todo=td_team] [data-inbox-todo-action=reopen]");
    await wait("document.querySelector('[data-inbox-panel=todos] > .vz-ws-stack [data-inbox-todo=td_team] [data-inbox-todo-action=complete]')");
    await capture("df051-inbox-todos");
    // P1-B & P1-2 regression: pausing during in-flight todo-action followed by failed resume refresh locks td_team in uncertainTodos;
    // passive background refresh(false) (even after UI commits & clears loadError alert) and unrelated desktop/read do NOT clear the lock;
    // only explicit manual refresh unlocks it.
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df051OrigFetch = orig;
      window.__df051TodoAborted = false;
      window.__df051FailNextBoard = false;
      window.__df051BoardFailDone = false;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/todo-action') && init?.method === 'POST') {
          return new Promise((_, reject) => {
            const onAbort = () => {
              window.__df051TodoAborted = true;
              window.__df051FailNextBoard = true;
              reject(new DOMException('Aborted', 'AbortError'));
            };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        if (window.__df051FailNextBoard && url.includes('/api/dafeiyu/overview?scope=board')) {
          window.__df051FailNextBoard = false;
          window.__df051BoardFailDone = true;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return orig(input, init);
      };
    })()`);
    await click("[data-inbox-todo=td_team] [data-inbox-todo-action=complete]");
    await wait("document.querySelector('[aria-label=\"刷新收件与待办\"]')?.disabled === true");
    await palette("");
    await wait("window.__df051TodoAborted === true");
    await key("Escape", "Escape", 27);
    await wait("!document.querySelector('.vz-palette') && window.__df051BoardFailDone === true && document.querySelector('[data-vizor-workspace=inbox] .vz-alert') && document.querySelector('[data-inbox-todo=td_team][data-uncertain=\"1\"]')");
    assert.equal(await run("document.querySelector('[data-inbox-todo=td_team] [data-inbox-todo-action=dismiss]').disabled"), true);
    await run("window.fetch = window.__df051OrigFetch; delete window.__df051OrigFetch;");
    // Seed an unread notice so we also verify passive refresh UI commit (clears loadError alert) and unrelated desktop/read keep td_team locked.
    state.db.runInTransaction(tx => {
      tx.prepare(`INSERT OR REPLACE INTO notify_desktop_items(item_id,event_id,version,title,body,urgency,read_at,created_at)
        VALUES('ni_df051_lock','ev_df051_lock',1,'锁测试通知','核对无关操作不解锁待办','normal',NULL,?)`).run(nowIso);
    });
    await run("window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    // Wait until passive refresh settles ALL 3 requests and commits UI (clearing loadError alert & showing unread notice badge).
    await wait("!document.querySelector('[data-vizor-workspace=inbox] .vz-alert') && document.querySelector('[data-inbox-tab=notices] .vz-tab-count')?.textContent === '1'");
    assert.equal(await run("!!document.querySelector('[data-inbox-todo=td_team][data-uncertain=\"1\"]')"), true);
    assert.equal(await run("document.querySelector('[data-inbox-todo=td_team] [data-inbox-todo-action=dismiss]').disabled"), true);
    // Unrelated desktop/read action refreshes board internally but MUST NOT unlock uncertain td_team.
    await click('.fan-item[data-item-id="works:notices"]');
    await wait("document.querySelector('[data-inbox-notice-read=ev_df051_lock]')");
    await click("[data-inbox-notice-read=ev_df051_lock]");
    await wait("document.querySelector('[data-inbox-notice=ev_df051_lock][data-read=true]')");
    await click('.fan-item[data-item-id="works:todos"]');
    await wait("document.querySelector('[data-inbox-todo=td_team][data-uncertain=\"1\"]')");
    assert.equal(await run("document.querySelector('[data-inbox-todo=td_team] [data-inbox-todo-action=dismiss]').disabled"), true);
    // Explicit manual refresh unlocks uncertain td_team cleanly.
    await click("[aria-label='刷新收件与待办']");
    await wait("document.querySelector('[data-inbox-todo=td_team]') && !document.querySelector('[data-inbox-todo=td_team][data-uncertain]')");
    await click("[data-inbox-todo=td_team] [data-inbox-todo-action=complete]");
    await wait("!document.querySelector('[data-inbox-panel=todos] > .vz-ws-stack [data-inbox-todo=td_team]')");

    await click('.fan-item[data-item-id="works:matters"]');
    await wait("document.querySelector('[data-inbox-matter=mt_today]')");
    await click("[data-inbox-matter=mt_today] > summary");
    await click("[data-inbox-matter=mt_today] button", "查看变更历史");
    await wait("document.querySelector('[data-inbox-matter=mt_today] .vz-ws-history')");
    // P1-4 & P2-7 regressions: no raw English intent or bare '—' in history; inline edit updates fields immediately & puts newest history first.
    const historyBefore = await run("document.querySelector('[data-inbox-matter=mt_today] .vz-ws-history').textContent");
    assert.doesNotMatch(historyBefore, /\b(old_notice|objection|reschedule|owner_override|list)\b/);
    assert.equal(await run("[...document.querySelectorAll('[data-inbox-matter=mt_today] .vz-ws-history-row small')].some(el => el.textContent.trim() === '—')"), false);
    await click("[data-inbox-matter=mt_today] button", "修正字段");
    await fill("[data-inbox-matter=mt_today] .vz-ws-edit-box input", "二楼茶室");
    await click("[data-inbox-matter=mt_today] .vz-ws-edit-box button", "保存修正");
    await wait("document.querySelector('[data-inbox-matter=mt_today] > summary')?.textContent.includes('二楼茶室') && document.querySelector('[data-inbox-matter=mt_today] .vz-ws-history-row')?.textContent.includes('二楼茶室')");
    verified.sqlite_decisions_verified = decisionCount();
    assert.equal(verified.sqlite_decisions_verified, 9);
    await capture("df051-inbox-matters");

    // P2-3 regression: GET matters returning null stops after 1 fetch (no reload loop), and >12 history rows show occurred_at prefix & expand toggle.
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df051OrigFetch = orig;
      window.__df051NullMatterFetches = 0;
      window.__df051MatterMode = 'null';
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/matters?matter_id=mt_today')) {
          if (window.__df051MatterMode === 'null') {
            window.__df051NullMatterFetches += 1;
            return new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          const res = await orig(input, init);
          const data = await res.json();
          data.field_history = Array.from({ length: 14 }, (_, i) => ({
            field_name: 'location',
            value: '测试地点 ' + (i + 1),
            intent: i % 2 === 0 ? 'update' : 'owner_override',
            source_ref: {
              namespace: i % 2 === 0 ? 'extract.msg' : 'owner.panel',
              record_id: 'hist-' + i,
              revision: 1,
              occurred_at: '2026-12-25T08:00:00.000Z',
            },
          }));
          return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return orig(input, init);
      };
    })()`);
    await click("[data-inbox-matter=mt_today] button", "刷新变更记录");
    await wait("document.querySelector('[data-inbox-matter=mt_today] .vz-ws-history')?.textContent.includes('暂不可用')");
    await delay(260);
    assert.equal(await run("window.__df051NullMatterFetches"), 1);
    await run("window.__df051MatterMode = 'long'");
    await click("[data-inbox-matter=mt_today] button", "刷新变更记录");
    await wait("document.querySelectorAll('[data-inbox-matter=mt_today] .vz-ws-history-row').length === 12");
    assert.equal(await run("document.querySelector('[data-inbox-matter=mt_today] .vz-ws-history-row').textContent.includes('测试地点 14')"), true);
    assert.match(await run("document.querySelector('[data-inbox-matter=mt_today] .vz-ws-history-row small').textContent"), /16:00 · /);
    await click("[data-inbox-matter=mt_today] .vz-ws-history button", "展开全部 14 条变更记录");
    await wait("document.querySelectorAll('[data-inbox-matter=mt_today] .vz-ws-history-row').length === 14");
    await run("window.fetch = window.__df051OrigFetch; delete window.__df051OrigFetch; delete window.__df051MatterMode;");
    await click("[data-inbox-matter=mt_today] button", "刷新变更记录");
    await wait("document.querySelector('[data-inbox-matter=mt_today] .vz-ws-history-row')?.textContent.includes('二楼茶室')");

    // P2-7 narrow 480x720 geometry check: zero overlap among jellyfish shortcuts and .vz-focused-pane.
    await resize(480, 720);
    await wait("document.querySelector('.vizor-shell').clientWidth <= 482");
    await delay(180);
    const narrow480Overlap = await run(`(() => {
      const stage = document.querySelector('.vz-focused-pane, .vz-module-stage')?.getBoundingClientRect();
      const boxes = [...document.querySelectorAll('.home-stage .jelly, .home-stage .jelly-label')].map(el => ({
        cls: el.className,
        mod: el.dataset.module || '',
        r: el.getBoundingClientRect(),
      }));
      const overlaps = [];
      for (let i = 0; i < boxes.length; i++) {
        const a = boxes[i].r;
        if (stage && a.right > stage.left + 1 && a.left < stage.right - 1 && a.bottom > stage.top + 1 && a.top < stage.bottom - 1) {
          overlaps.push(['stage', boxes[i].cls, boxes[i].mod]);
        }
        for (let j = i + 1; j < boxes.length; j++) {
          const b = boxes[j].r;
          if (a.right > b.left + 1 && a.left < b.right - 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1) {
            overlaps.push([boxes[i].cls + ':' + boxes[i].mod, boxes[j].cls + ':' + boxes[j].mod]);
          }
        }
      }
      return overlaps;
    })()`);
    assert.deepEqual(narrow480Overlap, []);
    // P2-6: At 480x720 narrow single-detail, internal .vz-ws-tabs MUST be clickable and switch sub-views cleanly!
    await click('[data-vizor-workspace=inbox] [data-inbox-tab=todos]');
    await wait("document.querySelector('[data-vizor-workspace=inbox] [data-inbox-tab=todos][aria-selected=true]') && document.querySelector('[data-vizor-workspace=inbox] h2')?.textContent === '待办清单'");
    await click('[data-vizor-workspace=inbox] [data-inbox-tab=matters]');
    await wait("document.querySelector('[data-vizor-workspace=inbox] [data-inbox-tab=matters][aria-selected=true]') && document.querySelector('[data-inbox-matter=mt_today]')");
    await capture("df051-inbox-narrow-480");
    await resize(1280, 800);
    await wait("document.querySelector('.vizor-shell').clientWidth >= 1000");

    await click("[data-inbox-matter=mt_today] > summary");
    await wait("document.querySelector('[data-inbox-matter=mt_today]')?.open === true");
    await click("[data-inbox-matter=mt_today] button", "和她聊聊");
    await waitMode("chat");
    await wait("document.querySelector('[data-composer-input]').value.includes('茶会筹备')");
    verify("inbox_workspace_verified", await run("__df047State.selectedPanels.length") === panelCountBeforeNative);

    await backToHub();
    // DF-052: Verify vertical 3D Y-Z Revolver Cylinder (plane perpendicular to screen: frontmost active crisp/0 blur,
    // upper/lower receded & softly defocused, smooth spring spin, idle sleep 0 rAF, unified left axis across
    // fan module vs glass workspace, NO mouse-wheel module switching, zero overlap, trimmed workspace width).
    await click('.jelly-label[data-module=concepts]');
    await wait("document.querySelector('.module-browser h1')?.textContent === '能力与扩展' && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");
    const skillsAxis = await run(`(() => {
      const scene = document.querySelector('.scene');
      const front = document.querySelector('.jelly-label[data-module=concepts]');
      const back = document.querySelector('.jelly-label[data-module=drafts]');
      const backJelly = back.previousElementSibling;
      return {
        axisX: Number(scene?.dataset.revolverAxisX),
        phase: Number(scene?.dataset.revolverPhase),
        frontBlur: getComputedStyle(front).filter,
        backBlur: getComputedStyle(back).filter,
        backJellyBlur: getComputedStyle(backJelly).filter,
        frontDepth: Number(front.dataset.chamberDepth),
        backDepth: Number(back.dataset.chamberDepth),
        frontRect: front.getBoundingClientRect().toJSON(),
        backRect: back.getBoundingClientRect().toJSON(),
      };
    })()`);
    assert.ok(skillsAxis.axisX > 160 && skillsAxis.axisX < 460, JSON.stringify(skillsAxis));
    assert.equal(skillsAxis.frontBlur, "none", "Front active chamber must be crisp (0 blur)");
    assert.match(skillsAxis.backBlur, /blur\(/, "Receded rear chamber label must have soft depth blur");
    assert.match(skillsAxis.backJellyBlur, /blur\(/, "P2-4: Receded rear jellyfish sprite itself must have soft depth blur");
    assert.ok(skillsAxis.frontDepth > 0.95 && skillsAxis.backDepth < 0, JSON.stringify(skillsAxis));
    assert.ok(skillsAxis.frontRect.left > skillsAxis.backRect.left, "Front chamber must protrude forward vs recessed rear chamber");
    await capture("df052-revolver-skills");
    // DF-053: Entering Level-3 detail pans the 3D revolver off-screen left (inert & hidden), slides the Level-2
    // directory cleanly to the leftmost rail (~212..260px), and expands .analysis-wrap to full ~75% width with zero overlap!
    await click(".fan-item", "Soul 隔离预设");
    await wait("document.querySelector('.analysis-wrap [data-persona-panel=soul-preset]') && document.querySelector('.scene[data-focused-stage=\"1\"][data-motion-settled=\"1\"]')");
    const detail1280 = await run(`(() => {
      const a = document.querySelector('.analysis-wrap').getBoundingClientRect();
      const fan = document.querySelector('.fan-item').getBoundingClientRect();
      const browser = document.querySelector('.module-browser').getBoundingClientRect();
      const jellies = [...document.querySelectorAll('.home-stage .jelly, .home-stage .jelly-label[data-module]')];
      const allOffscreenInert = jellies.every(el => el.inert && getComputedStyle(el).visibility === 'hidden');
      const hitFan = fan.right > a.left + 1 && fan.left < a.right - 1;
      const hitBrowser = browser.right > a.left + 1 && browser.left < a.right - 1;
      const hitBrowserFan = browser.bottom > fan.top + 1;
      return {
        allOffscreenInert,
        railLeft: Math.round(fan.left),
        railWidth: Math.round(fan.width),
        detailWidth: Math.round(a.width),
        hitFan,
        hitBrowser,
        hitBrowserFan,
      };
    })()`);
    assert.deepEqual(
      { allOffscreenInert: detail1280.allOffscreenInert, hitFan: detail1280.hitFan, hitBrowser: detail1280.hitBrowser, hitBrowserFan: detail1280.hitBrowserFan },
      { allOffscreenInert: true, hitFan: false, hitBrowser: false, hitBrowserFan: false },
      `DF-053 camera-pan layout failed at 1280px: ${JSON.stringify(detail1280)}`,
    );
    assert.ok(detail1280.railLeft <= 24 && detail1280.railWidth <= 264 && detail1280.detailWidth >= 900, JSON.stringify(detail1280));
    for (const w of [800, 760]) {
      await resize(w, 640);
      await wait("document.querySelector('.scene[data-motion-settled=\"1\"]')");
      const compactDetail = await run(`(() => {
        const a = document.querySelector('.analysis-wrap').getBoundingClientRect();
        const jellies = [...document.querySelectorAll('.home-stage .jelly, .home-stage .jelly-label[data-module]')];
        const fans = [...document.querySelectorAll('.fan-item')];
        return {
          single: document.querySelector('.home-stage').classList.contains('single-detail'),
          allOffscreenInert: jellies.every(el => el.inert && getComputedStyle(el).visibility === 'hidden'),
          detailWidth: Math.round(a.width),
          allFansHiddenAndInert: fans.length > 0 && fans.every(el => el.inert && getComputedStyle(el).display === 'none'),
        };
      })()`);
      assert.deepEqual(
        { single: compactDetail.single, allOffscreenInert: compactDetail.allOffscreenInert, allFansHiddenAndInert: compactDetail.allFansHiddenAndInert },
        { single: true, allOffscreenInert: true, allFansHiddenAndInert: true },
        `DF-053 compact detail failed at ${w}px: ${JSON.stringify(compactDetail)}`,
      );
      assert.ok(compactDetail.detailWidth >= w - 40, `Expected full-width detail at ${w}px: ${JSON.stringify(compactDetail)}`);
    }
    await resize(1280, 800);
    await wait("document.querySelector('.vizor-shell').clientWidth >= 1000 && document.querySelector('.scene[data-motion-settled=\"1\"]')");
    await click(".vizor-entry > button:first-child");
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");
    // Mouse wheel over the 3D revolver rail MUST NOT switch modules!
    await run(`(() => {
      const target = document.querySelector('.jelly-label[data-module=concepts]');
      target.dispatchEvent(new WheelEvent('wheel', { deltaY: 240, bubbles: true, cancelable: true }));
    })()`);
    await delay(120);
    assert.equal(await run("document.querySelector('.module-browser h1')?.textContent"), "能力与扩展");

    // Click 'methods' (人脉与频道) directly on the vertical 3D revolver: smooth spin into unified Level-2 directory,
    // ZERO horizontal axis snap, idle sleep (0 parent rAF) after settling!
    await run(`(() => {
      window.__df052Phases = [];
      const origRaf = window.requestAnimationFrame.bind(window);
      window.__df052OrigRaf = origRaf;
      window.__df052RafAfterSettle = 0;
      window.__df052SettledAt = 0;
      window.requestAnimationFrame = cb => origRaf(ts => {
        if (window.__df052SettledAt && ts > window.__df052SettledAt + 60) window.__df052RafAfterSettle++;
        cb(ts);
        const scene = document.querySelector('.scene');
        if (scene?.dataset.revolverPhase) window.__df052Phases.push(Number(scene.dataset.revolverPhase));
      });
    })()`);
    await click('.jelly-label[data-module=methods]');
    await wait("document.querySelector('.module-browser h1')?.textContent === '人脉与频道' && document.querySelector('.fan-item[data-item-id=\"methods:qq\"]') && document.querySelector('.scene[data-revolver-active=\"1\"][data-motion-settled=\"1\"]')");
    await run("window.__df052SettledAt = performance.now()");
    await delay(260);
    const revCheck = await run(`(() => {
      window.requestAnimationFrame = window.__df052OrigRaf;
      const axisX = Number(document.querySelector('.scene')?.dataset.revolverAxisX);
      const list = document.querySelector('.module-browser')?.getBoundingClientRect();
      const labels = [...document.querySelectorAll('.home-stage .jelly-label[data-module]')].map(el => ({
        mod: el.dataset.module,
        r: el.getBoundingClientRect(),
      }));
      const overlaps = [];
      for (let i = 0; i < labels.length; i++) {
        const a = labels[i].r;
        if (list && a.right > list.left + 1 && a.left < list.right - 1 && a.bottom > list.top + 1 && a.top < list.bottom - 1) {
          overlaps.push(['list', labels[i].mod]);
        }
        for (let j = i + 1; j < labels.length; j++) {
          const b = labels[j].r;
          if (a.right > b.left + 1 && a.left < b.right - 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1) {
            overlaps.push([labels[i].mod, labels[j].mod]);
          }
        }
      }
      const uniqPhases = [...new Set(window.__df052Phases.map(v => v.toFixed(2)))];
      const hasIntermediate = window.__df052Phases.some(v => v > 1.05 && v < 1.95);
      return {
        axisX,
        listWidth: Math.round(list.width),
        leftSpace: Math.round(list.left),
        overlaps,
        animatedSteps: uniqPhases.length,
        hasIntermediate,
        phases: uniqPhases.slice(0, 12),
        rafAfterSettle: window.__df052RafAfterSettle,
      };
    })()`);
    assert.ok(Math.abs(revCheck.axisX - skillsAxis.axisX) < 1, `Revolver axisX jumped horizontally: ${skillsAxis.axisX} -> ${revCheck.axisX}`);
    assert.ok(revCheck.listWidth <= 742 && revCheck.leftSpace >= 480, `Unified Level-2 geometry failed: ${JSON.stringify(revCheck)}`);
    assert.deepEqual(revCheck.overlaps, []);
    assert.ok(revCheck.animatedSteps >= 4 && revCheck.hasIntermediate, `Expected smooth intermediate rotation frames, got ${JSON.stringify(revCheck)}`);
    assert.equal(revCheck.rafAfterSettle, 0, `Expected 0 parent revolver rAF ticks after settle, got ${revCheck.rafAfterSettle}`);
    verify("revolver_and_compact_stage_verified", true);
    await capture("df053-channels-level2");
    // P2-C: On a short viewport (853x500) where 'methods' Level-2 directory scrolls, entering 'methods:roster'
    // and clicking top back MUST scroll 'methods:roster' back into view (non-inert) and restore focus to it!
    await resize(853, 500);
    await wait("document.querySelector('.fan-track')?.offsetHeight > 0 && document.querySelector('.fan-item[data-item-id=\"methods:roster\"]')?.inert === true");
    const wheelPt = await run("(() => { const r = document.querySelector('.fan-item').getBoundingClientRect(); return { x: r.x + 80, y: r.y + 18 }; })()");
    await call("Input.dispatchMouseEvent", { type: "mouseWheel", ...wheelPt, deltaX: 0, deltaY: 1200 });
    await wait("document.querySelector('.fan-item[data-item-id=\"methods:roster\"]')?.inert === false && document.querySelector('.fan-item[data-item-id=\"methods:roster\"]')?.style.opacity === '1'");
    await click('.fan-item[data-item-id="methods:roster"]');
    await wait("document.querySelector('[data-vizor-workspace=channels] [data-channels-panel=roster]')");
    await click(".vizor-entry > button:first-child");
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.module-browser h1')?.textContent === '人脉与频道'");
    assert.deepEqual(await run(`(() => {
      const el = document.activeElement;
      const r = el?.getBoundingClientRect();
      const hit = r ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null;
      return {
        id: el?.dataset?.itemId || null,
        inert: Boolean(el?.inert),
        inView: Boolean(r && r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth),
        unobstructed: Boolean(el && hit && el.contains(hit)),
      };
    })()`), { id: "methods:roster", inert: false, inView: true, unobstructed: true }, "P2-C: returning from scrolled Level-2 item must scroll it visibly into view unobstructed and restore focus");
    await resize(1280, 800);
    await wait("document.querySelector('.vizor-shell').clientWidth >= 1000 && document.querySelector('.scene[data-motion-settled=\"1\"]')");
    // DF-053 platform-split channels: QQ link shows ONLY QQ channels, WeChat link shows ONLY WeChat channels,
    // and All Sessions shows both with full platform filter pills.
    await click('.fan-item[data-item-id="methods:qq"]');
    await wait(`document.querySelector('[data-vizor-workspace=channels][data-platform-lock=qq]') && document.querySelector('[data-channel-scope=${JSON.stringify(skTea)}]') && document.querySelector('.scene[data-motion-settled="1"]')`);
    assert.equal(await run(`Boolean(document.querySelector('[data-channel-scope=${JSON.stringify(skFriend)}]'))`), false, "DF-053: QQ view must exclude WeChat channels");
    assert.equal(await run("Boolean(document.querySelector('[aria-label=\"平台筛选\"]'))"), false, "DF-053: QQ view must hide redundant platform filter pills");
    // P2-2: Action performed in QQ view must NOT leak its feedback receipt onto WeChat view!
    await click(`[data-policy-ack=${JSON.stringify(skQqNew)}]`);
    await wait("document.querySelector('[data-channels-feedback=\"1\"]')?.textContent.includes('已标记')");
    state.db.runInTransaction(tx => tx.prepare("UPDATE sched_conversation_policies SET discovery_acknowledged=0 WHERE scope_key=?").run(skQqNew));
    await capture("df053-channels-qq");
    await click('.fan-item[data-item-id="methods:wechat"]');
    await wait(`document.querySelector('[data-vizor-workspace=channels][data-platform-lock=wechat]') && document.querySelector('[data-channel-scope=${JSON.stringify(skFriend)}]')`);
    assert.equal(await run("Boolean(document.querySelector('[data-channels-feedback=\"1\"]'))"), false, "P2-2: QQ view receipt must NOT leak into WeChat view");
    assert.equal(await run(`Boolean(document.querySelector('[data-channel-scope=${JSON.stringify(skTea)}]'))`), false, "DF-053: WeChat view must exclude QQ channels");
    await click('.fan-item[data-item-id="methods:policies"]');
    await wait(`document.querySelector('[data-vizor-workspace=channels]:not([data-platform-lock])') && document.querySelector('[data-channel-scope=${JSON.stringify(skTea)}]')`);
    await capture("df051-channels-policies");

    // P1-4, P2-5 & P2-6 regressions inside Channel Detail Inspector & List:
    assert.ok(await run(`document.querySelector('[data-channel-scope=${JSON.stringify(skDaily)}] .vz-ch-state')?.textContent.includes('已暂停')`), "P1-4: paused daily schedule must show '已暂停' badge in list");
    await click(`[data-channel-configure=${JSON.stringify(skDaily)}]`);
    await wait(`document.querySelector('[data-channel-inspector=${JSON.stringify(skDaily)}]')`);
    await checkBack("← 返回人脉与频道");
    assert.deepEqual(await run(`(() => {
      const root = document.querySelector('[data-channel-inspector=${JSON.stringify(skDaily)}]');
      return {
        activePresets: root.querySelectorAll('.vz-preset-tile.active').length,
        pausedBadge: Boolean(root.querySelector('[data-paused-schedule="1"]')),
      };
    })()`), { activePresets: 0, pausedBadge: true });
    await capture("df052-channel-inspector");
    await fill(`[data-channel-inspector=${JSON.stringify(skDaily)}] [aria-label="显示名称或备注"]`, "未保存临时备注");
    await run(`(() => {
      const form = document.querySelector('[data-channel-inspector=${JSON.stringify(skDaily)}] .vz-ws-form-grid');
      const selects = form.querySelectorAll('select');
      const budgetSel = selects[selects.length - 1];
      budgetSel.value = '30000';
      budgetSel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await click(`[data-channel-inspector=${JSON.stringify(skDaily)}] button`, "保存策略");
    await wait("document.querySelector('.vz-ws-status')?.textContent.includes('会话策略已保存')");
    assert.equal(
      await run(`document.querySelector('[data-channel-inspector=${JSON.stringify(skDaily)}] [aria-label="显示名称或备注"]')?.value`),
      "未保存临时备注",
      "P2-6: unsaved alias input must survive policy save without remount wipe",
    );
    const savedDaily = state.db.runInTransaction(tx => tx.prepare("SELECT tier, delay_s, daily_run_hhmm, daily_token_limit, allow_extract FROM sched_conversation_policies WHERE scope_key=?").get(skDaily));
    assert.deepEqual({ ...savedDaily }, { tier: "daily", delay_s: 86400, daily_run_hhmm: null, daily_token_limit: 30000, allow_extract: 0 });
    // Escape closes the detail inspector cleanly back to list WITHOUT leaving 人脉与频道!
    await escape();
    await wait(`!document.querySelector('[data-channel-inspector]') && document.querySelector('[data-channel-scope=${JSON.stringify(skTea)}]')`);
    // P2-6 + P2-5: opening another target skTea has no leaked feedback from skDaily, and typing in search exits inspector to show live results!
    await click(`[data-channel-configure=${JSON.stringify(skTea)}]`);
    await wait(`document.querySelector('[data-channel-inspector=${JSON.stringify(skTea)}]')`);
    assert.equal(await run("Boolean(document.querySelector('.vz-ws-status'))"), false, "P2-6: previous target receipt must not leak into another channel inspector");
    await fill('[aria-label="搜索会话"]', '茶艺');
    await wait(`!document.querySelector('[data-channel-inspector]') && document.querySelector('[data-channel-scope=${JSON.stringify(skTea)}]')`);
    await click('[aria-label="清空搜索"]');
    await wait(`document.querySelector('[data-channel-scope=${JSON.stringify(skDaily)}]')`);
    // P2-6 regression: aborting skDaily save + failing auto-resume refresh -> saving skTea whose internal refresh ALSO fails
    // -> later Retry/manual refresh succeeds: MUST preserve skTea's newer receipt (never overwritten!), MUST NOT leak skDaily's
    // aborted-sync notice into skTea inspector, and MUST display skDaily's reconcile notice on returning to the list!
    await click(`[data-channel-configure=${JSON.stringify(skDaily)}]`);
    await wait(`document.querySelector('[data-channel-inspector=${JSON.stringify(skDaily)}]')`);
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df052OrigFetch = orig;
      window.__df052PolicyAborted = false;
      window.__df052AbortPolicyOnce = true;
      window.__df052FailOverviewCount = 0;
      window.__df052ResumeFailed = false;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (window.__df052AbortPolicyOnce && url.includes('/api/dafeiyu/policy') && !url.includes('policies-batch') && init?.method === 'POST') {
          window.__df052AbortPolicyOnce = false;
          return new Promise((_, reject) => {
            const onAbort = () => {
              window.__df052PolicyAborted = true;
              window.__df052FailOverviewCount = 2; // fail 1) auto-resume AND 2) skTea's post-save refresh
              reject(new DOMException('Aborted', 'AbortError'));
            };
            if (init.signal?.aborted) onAbort();
            else init.signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        if (window.__df052FailOverviewCount > 0 && url.includes('/api/dafeiyu/overview?scope=policies')) {
          window.__df052FailOverviewCount -= 1;
          window.__df052ResumeFailed = true;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return orig(input, init);
      };
    })()`);
    await click(`[data-channel-inspector=${JSON.stringify(skDaily)}] button`, "保存策略");
    await wait("document.querySelector('[aria-label=\"刷新人脉与频道\"]')?.disabled === true");
    await palette("");
    await wait("window.__df052PolicyAborted === true");
    await key("Escape", "Escape", 27);
    await wait("!document.querySelector('.vz-palette') && window.__df052ResumeFailed === true && document.querySelector('[data-vizor-workspace=channels] .vz-alert')");
    await click('[data-inspector-back="1"]');
    await wait(`!document.querySelector('[data-channel-inspector]') && document.querySelector('[data-channel-scope=${JSON.stringify(skTea)}]')`);
    await click(`[data-channel-configure=${JSON.stringify(skTea)}]`);
    await wait(`document.querySelector('[data-channel-inspector=${JSON.stringify(skTea)}]')`);
    await click(`[data-channel-inspector=${JSON.stringify(skTea)}] button`, "保存策略");
    await wait("document.querySelector('[data-channels-feedback=\"1\"]')?.textContent.includes('会话策略已保存') && window.__df052FailOverviewCount === 0 && document.querySelector('[data-vizor-workspace=channels] .vz-alert')");
    await run(`(() => {
      const orig = window.__df052OrigFetch;
      window.__df052RetryBaselineHealth = Number(document.querySelector('[data-channels-tab=health] .vz-tab-count')?.textContent || '0');
      window.__df052RetryOverviewDone = false;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/overview?scope=policies')) {
          window.fetch = orig;
          const res = await orig(input, init);
          const data = await res.json();
          data.backlog = [...(data.backlog || []), { scope_key: ${JSON.stringify(skTea)}, backlog_count: 7 }];
          window.__df052RetryOverviewDone = true;
          return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return orig(input, init);
      };
      delete window.__df052OrigFetch;
    })()`);
    await click("[data-vizor-workspace=channels] .vz-alert button", "重试");
    await wait("window.__df052RetryOverviewDone === true && !document.querySelector('[data-vizor-workspace=channels] .vz-alert') && Number(document.querySelector('[data-channels-tab=health] .vz-tab-count')?.textContent || '0') === window.__df052RetryBaselineHealth + 1");
    assert.deepEqual(await run(`({
      feedback: document.querySelector('[data-channels-feedback="1"]')?.textContent.includes('会话策略已保存') ?? false,
      reconcileLeaked: Boolean(document.querySelector('[data-channels-reconcile="1"]')),
    })`), { feedback: true, reconcileLeaked: false });
    await click('[data-inspector-back="1"]');
    await wait("document.querySelector('[data-channels-reconcile=\"1\"]')?.textContent.includes('上次提交在切换面板时已中断等待') && !document.querySelector('[data-channels-feedback=\"1\"]')");
    await click('[data-channels-reconcile="1"] button');
    await wait("!document.querySelector('.vz-ws-status')");
    // P2-6 single-target batchPatch scopes its receipt to skDaily so opening skTea inspector does not show it.
    await click(`[data-channel-scope=${JSON.stringify(skDaily)}] input[type=checkbox]`);
    await click('[data-channels-panel=policies] .vz-ws-batchbar button', "批量精细设置");
    await wait('document.querySelector(\'form[aria-label="批量编辑会话策略"]\')');
    await run(`(() => {
      const sel = [...document.querySelectorAll('form[aria-label="批量编辑会话策略"] select')].at(-1);
      sel.value = 'known';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await click('form[aria-label="批量编辑会话策略"] button[type=submit]');
    await wait("document.querySelector('.vz-ws-status')?.textContent.includes('已批量更新 1 个会话策略')");
    await click(`[data-channel-configure=${JSON.stringify(skTea)}]`);
    await wait(`document.querySelector('[data-channel-inspector=${JSON.stringify(skTea)}]')`);
    assert.equal(await run("Boolean(document.querySelector('.vz-ws-status'))"), false, "P2-6: single-target batchPatch receipt for skDaily must NOT leak into skTea inspector");
    await click('[data-inspector-back="1"]');
    await wait(`!document.querySelector('[data-channel-inspector]') && document.querySelector('[data-channel-scope=${JSON.stringify(skTea)}]')`);

    // P1-2, P2-1 & P2-6 regressions: target verification list shows out-of-filter items, Ctrl+K clears stale selection AND filters (so QQ discovery is visible), and triage sub syncs with focus.sub.
    await click(`[data-channel-scope=${JSON.stringify(skTea)}] input[type=checkbox]`);
    await click('[aria-label="平台筛选"] button', "微信");
    await wait(`document.querySelector('[data-batch-target-list="1"] [data-batch-target=${JSON.stringify(skTea)}] [data-out-of-filter="1"]')`);
    await command("待处理新发现");
    await wait(`document.querySelector('[data-channels-panel=discoveries]') && !document.querySelector('[data-batch-target-list="1"]') && document.querySelector('[data-channel-scope=${JSON.stringify(skQqNew)}]')`);
    await click('.fan-item[data-item-id="methods:trash"]');
    await wait("document.querySelector('[data-channels-panel=trash]')");
    await command("待处理新发现");
    await wait("document.querySelector('[data-channels-panel=discoveries]')");

    // P1-3, P1-A, P1-1 & P2-1 regression in Channels clean mode:
    // 1) In dev mode, dirtying the raw alias input (typing space & backspacing) then toggling clean mode still clears technical ID;
    // 2) Clean mode hides wechat-group-<hex>, wx1, wx2, acc1, synthetic WeChat external ID;
    // 3) Distinguishable clean account badges remain stable (no renumbering) even when a lexicographically earlier account appears in gaps.
    await click(`[data-channel-configure=${JSON.stringify(skRawNew)}]`);
    await wait(`document.querySelector('[data-channel-inspector=${JSON.stringify(skRawNew)}]')`);
    await fill(`[data-channel-inspector=${JSON.stringify(skRawNew)}] [aria-label="显示名称或备注"]`, "wechat-group-0123456789abcdef0123 ");
    await fill(`[data-channel-inspector=${JSON.stringify(skRawNew)}] [aria-label="显示名称或备注"]`, "wechat-group-0123456789abcdef0123");
    await command("切换纯净预览");
    await wait(`document.querySelector('[data-channel-inspector=${JSON.stringify(skRawNew)}]')?.textContent.includes('未命名微信群聊')`);
    const cleanDiscText = await run(`document.querySelector('[data-channel-inspector=${JSON.stringify(skRawNew)}]').textContent`);
    assert.equal(cleanDiscText.includes("wechat-group-0123456789abcdef0123"), false);
    assert.equal(cleanDiscText.includes("wx2"), false);
    assert.equal(await run(`document.querySelector('[data-channel-inspector=${JSON.stringify(skRawNew)}] [aria-label="显示名称或备注"]').value`), "");
    await click('[data-inspector-back="1"]');
    await wait(`document.querySelector('[data-channel-scope=${JSON.stringify(skNew)}]') && document.querySelector('[data-channel-scope=${JSON.stringify(skRawNew)}]')`);
    const cleanWxAccts = await run(`[
      document.querySelector('[data-channel-scope=${JSON.stringify(skNew)}] [data-channel-account="1"]')?.textContent?.trim(),
      document.querySelector('[data-channel-scope=${JSON.stringify(skRawNew)}] [data-channel-account="1"]')?.textContent?.trim(),
    ]`);
    assert.match(cleanWxAccts[0], /^微信账号 #\d+$/);
    assert.match(cleanWxAccts[1], /^微信账号 #\d+$/);
    assert.notEqual(cleanWxAccts[0], cleanWxAccts[1]);
    // Inject a lexicographically earlier account 'wx0' via gaps and confirm existing account labels do NOT renumber.
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df051OrigFetch = orig;
      window.__df051Wx0Done = false;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/overview?scope=policies')) {
          window.fetch = orig;
          const res = await orig(input, init);
          const data = await res.json();
          data.gaps = [...(data.gaps || []), {
            gap_id: 'gp_wx0', platform: 'wechat', account_id: 'wx0', scope_key: null,
            reason: 'disconnect', gap_start_at: '2026-12-25T07:00:00.000Z', gap_end_at: '2026-12-25T07:05:00.000Z',
          }];
          window.__df051Wx0Done = true;
          return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return orig(input, init);
      };
    })()`);
    await click("[aria-label='刷新人脉与频道']");
    await wait("window.__df051Wx0Done === true && Number(document.querySelector('[data-channels-tab=health] .vz-tab-count')?.textContent) >= 2");
    const cleanWxAcctsAfter = await run(`[
      document.querySelector('[data-channel-scope=${JSON.stringify(skNew)}] [data-channel-account="1"]')?.textContent?.trim(),
      document.querySelector('[data-channel-scope=${JSON.stringify(skRawNew)}] [data-channel-account="1"]')?.textContent?.trim(),
    ]`);
    assert.deepEqual(cleanWxAcctsAfter, cleanWxAccts);
    await capture("df051-channels-clean-discoveries");

    await click('.fan-item[data-item-id="methods:health"]');
    await wait(`!document.querySelector('[data-wechat-dev-diag="1"]') && !document.querySelector('[data-vizor-dev-trigger]')`);
    const cleanHealthText = await run("document.querySelector('[data-channels-panel=health]').textContent");
    assert.equal(cleanHealthText.includes("acc1"), false);
    assert.equal(cleanHealthText.includes("wx1"), false);
    assert.equal(cleanHealthText.includes("wx2"), false);

    await command("人员名册");
    await wait("document.querySelector('[data-vizor-workspace=channels] [data-channels-tab=roster][aria-selected=true]') && document.querySelector('[data-roster-person=ps_lin]')");
    await click("[data-roster-person=ps_lin] > summary");
    const cleanRosterText = await run("document.querySelector('[data-channels-panel=roster]').textContent");
    assert.equal(cleanRosterText.includes("wx" + "id_lin_8899"), false);
    assert.equal(cleanRosterText.includes("8899"), false);
    assert.equal(cleanRosterText.includes("10088992"), false);
    // Clean mode hides raw backend English 400 error strings from InlineAlert.
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df051OrigFetch = orig;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/roster-action') && init?.method === 'POST') {
          window.fetch = orig;
          return Promise.resolve(new Response(JSON.stringify({ error: 'Identity already assigned to a different person' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          }));
        }
        return orig(input, init);
      };
    })()`);
    await click("[data-roster-person=ps_lin] button", "设为本人");
    await wait("document.querySelector('[data-vizor-workspace=channels] .vz-alert')");
    const cleanAlertText = await run("document.querySelector('[data-vizor-workspace=channels] .vz-alert').textContent");
    assert.equal(cleanAlertText.includes("Identity already assigned"), false);
    assert.match(cleanAlertText, /提交的内容不符合要求/);
    await click("[data-vizor-workspace=channels] .vz-alert [aria-label=关闭提示]");

    await command("开启开发者与诊断模式");
    await wait("!!document.querySelector('[data-vizor-dev-trigger]')");

    // P2-2 regression: concurrent roster query clear during in-flight roster-action refreshes latest filter without getting stuck loading.
    await fill('[data-channels-panel=roster] input[type=search]', "周");
    await click('[data-channels-panel=roster] button', "查询名册");
    await wait("document.querySelectorAll('[data-roster-person]').length === 1 && document.querySelector('[data-roster-person=ps_zhou]')");
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df051OrigFetch = orig;
      window.__df051ReleaseRosterAct = null;
      window.fetch = function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/roster-action') && init?.method === 'POST') {
          window.fetch = orig;
          return new Promise(resolve => {
            window.__df051ReleaseRosterAct = () => resolve(orig(input, init));
          });
        }
        return orig(input, init);
      };
    })()`);
    await run("if (!document.querySelector('[data-roster-person=ps_zhou]').open) document.querySelector('[data-roster-person=ps_zhou] > summary').click()");
    await click("[data-roster-person=ps_zhou] button", "设为本人");
    await wait("typeof window.__df051ReleaseRosterAct === 'function'");
    await click('[data-channels-panel=roster] button', "清空搜索");
    await run("window.__df051ReleaseRosterAct(); delete window.__df051ReleaseRosterAct;");
    await wait("document.querySelectorAll('[data-roster-person]').length >= 2 && !document.querySelector('[data-channels-panel=roster] .vz-ws-empty')");
    // Reset ps_zhou owner flag so standard roster verification below runs cleanly.
    await run("if (!document.querySelector('[data-roster-person=ps_zhou]').open) document.querySelector('[data-roster-person=ps_zhou] > summary').click()");
    await wait("document.querySelector('[data-roster-person=ps_zhou]')?.open === true");
    await click("[data-roster-person=ps_zhou] button", "取消本人标记");
    await wait("!document.querySelector('[data-roster-person=ps_zhou] .vz-badge-ok')");

    // Resume normal full dev-mode Channels verification & SQLite readbacks.
    await click('.fan-item[data-item-id="methods:policies"]');
    await wait(`document.querySelector('[data-channel-scope=${JSON.stringify(skFriend)}]')`);
    await click(`[data-policy-monitor=${JSON.stringify(skFriend)}]`);
    await wait(`document.querySelector('[data-channel-scope=${JSON.stringify(skFriend)}] [data-policy-monitor]')?.textContent === '关闭监控'`);
    await click(`[data-channel-scope=${JSON.stringify(skFriend)}] input[type=checkbox]`);
    await click("[data-channels-panel=policies] .vz-ws-batchbar button", "批量扔进垃圾桶");
    await wait(`!document.querySelector('[data-channel-scope=${JSON.stringify(skFriend)}]') && document.querySelector('.vz-ws-status')?.textContent.includes('已触发微信黑名单同步')`);
    assert.equal(state.db.runInTransaction(tx => tx.prepare("SELECT trashed FROM sched_conversation_policies WHERE scope_key=?").get(skFriend).trashed), 1);

    // P2-5 regression: trashing a QQ-only policy does NOT claim WeChat blacklist sync.
    await click(`[data-policy-trash=${JSON.stringify(skDaily)}]`);
    await wait(`!document.querySelector('[data-channel-scope=${JSON.stringify(skDaily)}]') && document.querySelector('.vz-ws-status')?.textContent.includes('移入垃圾桶')`);
    assert.equal(await run("document.querySelector('.vz-ws-status').textContent.includes('微信黑名单')"), false);

    await click('.fan-item[data-item-id="methods:discoveries"]');
    await wait(`document.querySelector('[data-channel-scope=${JSON.stringify(skNew)}]')`);
    await capture("df051-channels-triage");
    await click(`[data-policy-ack=${JSON.stringify(skNew)}]`);
    await wait(`!document.querySelector('[data-channel-scope=${JSON.stringify(skNew)}]')`);
    assert.equal(state.db.runInTransaction(tx => tx.prepare("SELECT discovery_acknowledged FROM sched_conversation_policies WHERE scope_key=?").get(skNew).discovery_acknowledged), 1);
    await click('.fan-item[data-item-id="methods:trash"]');
    await wait(`document.querySelector('[data-channel-scope=${JSON.stringify(skFriend)}]')`);
    await click(`[data-policy-trash=${JSON.stringify(skFriend)}]`);
    await wait(`!document.querySelector('[data-channel-scope=${JSON.stringify(skFriend)}]')`);
    assert.equal(state.db.runInTransaction(tx => tx.prepare("SELECT trashed, allow_extract FROM sched_conversation_policies WHERE scope_key=?").get(skFriend)).trashed, 0);

    await click('.fan-item[data-item-id="methods:health"]');
    await wait(`document.querySelector('[data-channels-gaps="1"]') && document.querySelector('[data-wechat-dev-diag="1"]')`);
    // P1-5 & P2-2 regressions: unlimited backlog disables boost_budget & defaults to fast_forward; wechat-window set_taskbar_toggle with last_result='move_failed' raises error.
    await run(`(() => {
      const orig = window.fetch.bind(window);
      window.__df051OrigFetch = orig;
      window.fetch = async function(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        if (url.includes('/api/dafeiyu/overview?scope=policies')) {
          const res = await orig(input, init);
          const data = await res.json();
          const skUnlim = ${JSON.stringify(skTea)};
          data.policies = data.policies.map(p => p.scope_key === skUnlim ? { ...p, daily_token_limit: null } : p);
          data.backlog = [{ scope_key: skUnlim, backlog_count: 18 }];
          data.gaps = [...(data.gaps || []), {
            gap_id: 'gp_scoped_tea', platform: 'qq', account_id: 'acc1', scope_key: skUnlim,
            reason: 'disconnect', gap_start_at: '2026-12-25T07:10:00.000Z', gap_end_at: '2026-12-25T07:15:00.000Z',
          }];
          data.wechat_window = { ...(data.wechat_window || {}), available: true, mode: 'primary', taskbar_toggle_enabled: true };
          return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if ((url.includes('/api/dafeiyu/backlog-action') || url.includes('/api/dafeiyu/gaps-ack')) && init?.method === 'POST') {
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes('/api/dafeiyu/wechat-window') && init?.method === 'POST') {
          const reqBody = JSON.parse(String(init.body || '{}'));
          if (reqBody.action === 'to_primary') {
            return new Response(JSON.stringify({
              available: true, mode: 'missing', taskbar_toggle_enabled: true, last_result: 'window_missing',
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          return new Response(JSON.stringify({
            available: true, mode: 'primary', taskbar_toggle_enabled: false, last_result: 'move_failed',
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return orig(input, init);
      };
    })()`);
    await click("[aria-label='刷新人脉与频道']");
    await wait(`document.querySelector('[data-backlog-scope=${JSON.stringify(skTea)}]')`);
    assert.equal(await run(`document.querySelector('[data-backlog-scope=${JSON.stringify(skTea)}] select').value`), "fast_forward");
    assert.equal(await run(`document.querySelector('[data-backlog-scope=${JSON.stringify(skTea)}] option[value=boost_budget]').disabled`), true);
    // P2-6 cross-inspector isolation for single-scope backlog-action & single-scope gaps-ack (skTea -> skFriend inspector).
    await click(`[data-backlog-scope=${JSON.stringify(skTea)}] button`, "执行");
    await wait("document.querySelector('[data-channels-feedback=\"1\"]')?.textContent.includes('已快进跳过当前积压消息')");
    await click('.fan-item[data-item-id="methods:policies"]');
    await wait(`document.querySelector('[data-channel-configure=${JSON.stringify(skFriend)}]')`);
    await click(`[data-channel-configure=${JSON.stringify(skFriend)}]`);
    await wait(`document.querySelector('[data-channel-inspector=${JSON.stringify(skFriend)}]')`);
    assert.equal(await run("Boolean(document.querySelector('.vz-ws-status'))"), false, "P2-6: backlog-action receipt for skTea must NOT leak into skFriend inspector");
    await click('.fan-item[data-item-id="methods:health"]');
    await wait("document.querySelectorAll('[data-gap-group=\"1\"]').length >= 1");
    await run("[...document.querySelectorAll('[data-gap-group=\"1\"]')].find(el => el.textContent.includes('茶艺活动群'))?.querySelector('summary')?.click()");
    await wait("[...document.querySelectorAll('[data-gap-group=\"1\"]')].find(el => el.textContent.includes('茶艺活动群'))?.open === true");
    await run("[...document.querySelectorAll('[data-gap-group=\"1\"]')].find(el => el.textContent.includes('茶艺活动群'))?.querySelector('.vz-ws-history-row button')?.click()");
    await wait("document.querySelector('[data-channels-feedback=\"1\"]')?.textContent.includes('该条断档已标为已阅')");
    await click('.fan-item[data-item-id="methods:policies"]');
    await wait(`document.querySelector('[data-channel-configure=${JSON.stringify(skFriend)}]')`);
    await click(`[data-channel-configure=${JSON.stringify(skFriend)}]`);
    await wait(`document.querySelector('[data-channel-inspector=${JSON.stringify(skFriend)}]')`);
    assert.equal(await run("Boolean(document.querySelector('.vz-ws-status'))"), false, "P2-6: single-scope gaps-ack receipt for skTea must NOT leak into skFriend inspector");
    await click('.fan-item[data-item-id="methods:health"]');
    await wait(`document.querySelector('[data-wechat-dev-diag="1"]')`);
    await click('[data-wechat-dev-diag="1"] button', "拉到主屏");
    await wait("document.querySelector('[data-vizor-workspace=channels] .vz-alert')?.textContent.includes('未检测到接收号微信窗口')");
    await click("[data-vizor-workspace=channels] .vz-alert [aria-label=关闭提示]");
    await click('[data-wechat-dev-diag="1"] input[type=checkbox]');
    await wait("document.querySelector('[data-vizor-workspace=channels] .vz-alert')?.textContent.includes('任务栏切换设置未能生效')");
    await run("window.fetch = window.__df051OrigFetch; delete window.__df051OrigFetch;");
    await click("[data-vizor-workspace=channels] .vz-alert [aria-label=关闭提示]");
    await click("[aria-label='刷新人脉与频道']");
    await wait(`!document.querySelector('[data-backlog-scope=${JSON.stringify(skTea)}]')`);
    await capture("df051-channels-health");
    if (await run(`!!document.querySelector('[data-gaps-ack-all="1"]')`)) {
      await click('[data-gaps-ack-all="1"]');
      await wait(`!document.querySelector('[data-gaps-ack-all="1"]')`);
    }
    await fill('[data-channels-groups="1"] input[aria-label="新增主题域名称"]', "摄影社");
    await fill('[data-channels-groups="1"] input[aria-label="新增主题域类型"]', "社团");
    await click('[data-channels-groups="1"] button', "新增主题域");
    await wait("[...document.querySelectorAll('[data-topic-group]')].some(el => el.textContent.includes('摄影社'))");
    assert.equal(state.db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM sched_workspace_groups WHERE name='摄影社'").get().n), 1);

    await command("人员名册");
    await wait("document.querySelector('[data-vizor-workspace=channels] [data-channels-tab=roster][aria-selected=true]') && document.querySelector('[data-roster-person=ps_lin]')");
    await capture("df051-channels-roster");
    await click("[data-roster-person=ps_lin] > summary");
    await click("[data-roster-person=ps_lin] button", "确认");
    await wait("!document.querySelector('[data-roster-person=ps_lin]')?.textContent.includes('来源未确认')");
    await click("[data-roster-person=ps_lin] button", "设为本人");
    await wait("document.querySelector('[data-roster-person=ps_lin] .vz-badge-ok')?.textContent === '本人'");
    assert.equal(state.db.runInTransaction(tx => tx.prepare("SELECT is_owner FROM brain_roster_people WHERE person_id='ps_lin'").get().is_owner), 1);
    await click('[data-roster-import="1"] > summary');
    await fill('[data-roster-import="1"] textarea', "person_id,display_name,org_name,platform,account_id,external_sender_id\nps_chen,陈思,茶艺社,qq,acc1,99887766");
    await click('[data-roster-import="1"] button', "开始导入");
    await wait("[...document.querySelectorAll('[data-roster-person]')].some(el => el.textContent.includes('陈思'))");
    assert.equal(await run("!!document.querySelector('[data-channels-panel=roster] [aria-label*=\"标签\"]')"), false);
    verify("channels_workspace_verified", await run("__df047State.selectedPanels.length") === panelCountBeforeNative);

    await checkBack("← 返回人脉与频道");
    await click(".vizor-entry > button:first-child");
    await wait("!document.querySelector('.analysis-wrap') && document.querySelector('.module-browser h1')?.textContent==='人脉与频道'");
    await backToHub();
    const togglesBeforeReturn = await run("__df047State.toggles");
    assert.equal(togglesBeforeReturn, 3);
    await click(".vizor-entry button", "返回 DSH");
    const workVisible = "document.querySelector('[data-conversation-session=work-session-001]') && !document.querySelector('[data-sidebar-collapsed],.workbench-pane,.vizor-boot-layer,.vizor-shell,.vizor-return-actions,[data-vizor-mode]')";
    await wait(workVisible);
    await checkTabs(false);
    assert.equal(await run("__df047State.toggles"), togglesBeforeReturn + 1);
    verify("native_tabs_restored", await run("document.querySelector('[data-conversation-tabs]').offsetHeight>0"));
    await capture("11-return-native");
    const restoredWork = await run(`({
      htmlAttr: document.documentElement.getAttribute('data-dafeiyu-soul-vizor'),
      pillCount: document.querySelectorAll('.vizor-return-pill').length,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      chromeBg: getComputedStyle(document.getElementById('dsh-desktop-window-chrome')).backgroundColor,
    })`);
    assert.equal(restoredWork.htmlAttr, null);
    assert.equal(restoredWork.pillCount, 0);
    assert.equal(restoredWork.bodyBg, "rgb(248, 249, 251)");
    assert.equal(restoredWork.chromeBg, "rgb(241, 243, 247)");

    // After exit the native view persists until an explicit re-entry.
    await run("window.__df047SetSession(__df047State.soulSessionId)");
    await click(".vizor-return-pill", "开启 Soul 空间");
    await wait("document.querySelector('[data-sidebar-collapsed] .vizor-shell')");
    assert.equal(await run("!!document.querySelector('.vizor-boot-layer')"), false);
    await run("window.__df047Toggle()");
    await click(".vizor-header nav button", "对话");
    await backToHub();
    await click(".vizor-entry button", "返回 DSH");
    await wait(workVisible);
    assert.equal(await run("__df047State.toggles"), togglesBeforeReturn + 2);
    // A policy rejection retries muted without saving a new user preference.
    await run(`(() => {
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function() {
        if (this.src.endsWith('/soul-boot.mp4') && !this.muted) {
          __df047State.plays.push(this.muted);
          HTMLMediaElement.prototype.play = play;
          return Promise.reject(new DOMException('Requires gesture', 'NotAllowedError'));
        }
        return play.call(this);
      };
    })()`);
    await click("#enter-soul");
    await wait("document.querySelector('.vizor-boot-layer video')?.muted && document.querySelector('.vizor-boot-layer video').currentTime > 0");
    assert.deepEqual(await run("__df047State.plays.slice(-2)"), [false, true]);
    assert.equal(await run("localStorage.getItem('dafeiyu.soul.boot.muted')"), null);
    await click(".vizor-boot-controls button", "开启声音");
    assert.equal(await run("document.querySelector('.vizor-boot-layer video').muted"), false);
    await click(".vizor-boot-controls button", "静音");
    assert.equal(await run("localStorage.getItem('dafeiyu.soul.boot.muted')"), "1");
    const mode = async value => {
      await run(`(() => { const el = document.querySelector('.vizor-boot-controls select'); el.value='${value}'; el.dispatchEvent(new Event('change')); })()`);
      assert.equal(await run("localStorage.getItem('dafeiyu.soul.boot.mode')"), value);
    };
    await mode("once");
    await click(".vizor-boot-layer video");
    await wait("!document.querySelector('.vizor-boot-layer')");
    await click(".vizor-header button", "返回 DSH");
    await wait(workVisible);
    await click("#enter-soul");
    await wait("document.querySelector('.vizor-header')");
    assert.equal(await run("!!document.querySelector('.vizor-boot-layer')"), false);
    await click("[data-vizor-dev-trigger]");
    await click(".vz-modal button", "重播");
    await wait("document.querySelector('.vizor-boot-layer video')?.muted");
    await mode("off");
    await run("document.querySelector('.vizor-boot-layer').focus()");
    await call("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
    await wait("!document.querySelector('.vizor-boot-layer')");
    assert.equal(await run("document.activeElement.hasAttribute('data-vizor-dev-trigger')"), true);
    await click(".vizor-header button", "返回 DSH");
    await wait(workVisible);
    await click("#enter-soul");
    await wait("document.querySelector('.vizor-header')");
    assert.equal(await run("!!document.querySelector('.vizor-boot-layer')"), false);
    await click("[data-vizor-dev-trigger]");
    await click(".vz-modal button", "重播");
    await wait("document.querySelector('.vizor-boot-layer video')");
    await run("document.querySelector('.vizor-boot-layer video').dispatchEvent(new Event('error'))");
    await wait("!document.querySelector('.vizor-boot-layer')");
    await click(".vizor-header button", "返回 DSH");
    await wait(workVisible);
    // An explicitly collapsed native sidebar is not ours to restore.
    await run("window.__df047Toggle()");
    await wait("document.querySelector('[data-sidebar-collapsed]')");
    const original = await run("__df047State.toggles");
    await run("window.__df047SetSession(__df047State.soulSessionId)");
    await click(".vizor-return-pill", "开启 Soul 空间");
    await click("[data-vizor-dev-trigger]");
    await click(".vz-modal button", "原生视图");
    await wait("!document.documentElement.hasAttribute('data-dafeiyu-soul-vizor')");
    await click(".vizor-return-actions button", "返回空间");
    await click(".vizor-entry button", "返回 DSH");
    await wait("document.querySelector('[data-conversation-session=work-session-001]')");
    assert.equal(await run("__df047State.toggles"), original);
    await run("window.__df047Toggle()");
    await wait(workVisible);
    await click("#enter-soul");
    await wait("document.querySelector('.vizor-header')");
    await click(".vizor-header button", "返回 DSH");
    await wait(workVisible);
    // An unrelated panel has no conversation DOM at all. The host selection still remembers the work session.
    await run("__df047SetPanel('plugins')");
    await wait("!document.querySelector('[data-conversation-content]')");
    await click("#enter-soul");
    await wait("document.querySelector('.vizor-header')");
    await click(".vizor-header button", "返回 DSH");
    await wait(workVisible);

    // Even if the transport resolves late, selecting a different session supersedes entry.
    const beforeRace = await run("__df047State.openedSessions.length");
    await run("__df047State.delayEntry=true");
    await click("#enter-soul");
    await wait("__df047State.releaseEntry && document.querySelector('[data-sidebar-collapsed]')");
    await run("__df047SetSession('work-other')");
    await wait("__df047State.entrySignal.aborted && !document.querySelector('[data-sidebar-collapsed]')");
    await run("__df047State.delayEntry=false; __df047State.releaseEntry()");
    await delay(450);
    assert.equal(await run("__df047State.openedSessions.length"), beforeRace);
    assert.equal(await run("__df047State.session"), "work-other");

    // P0-02: work session titled with "统筹" is remembered, AND manual expand->re-collapse inside Soul is NOT overwritten on exit!
    await run("__df047SetSession('work-coord')");
    await wait("document.querySelector('[data-conversation-session=work-coord]')");
    await click("#enter-soul");
    await wait("document.querySelector('.vizor-header') && document.querySelector('[data-sidebar-collapsed]')");
    await run("__df047Toggle()");
    await wait("!document.querySelector('[data-sidebar-collapsed]')");
    await run("__df047Toggle()");
    await wait("document.querySelector('[data-sidebar-collapsed]')");
    const manualCollapseToggles = await run("__df047State.toggles");
    await click(".vizor-header button", "返回 DSH");
    await wait("document.querySelector('[data-conversation-session=work-coord]')");
    assert.equal(await run("__df047State.toggles"), manualCollapseToggles);
    assert.equal(await run("!!document.querySelector('[data-sidebar-collapsed]')"), true);
    await run("__df047Toggle()");
    await wait("!document.querySelector('[data-sidebar-collapsed]')");
    // P1-03: late failure during exit openSession must NOT clear a newly selected session!
    await run("__df047SetSession('work-session-001')");
    await wait(workVisible);
    await click("#enter-soul");
    await wait("document.querySelector('.vizor-header')");
    await run("__df047State.failExitOpen='work-session-001'; __df047State.clearMainCalls=0");
    await click(".vizor-header button", "返回 DSH");
    await wait("__df047State.rejectExitOpen");
    await run("__df047SetSession('work-other')");
    await wait("document.querySelector('[data-conversation-session=work-other]')");
    await run("__df047State.failExitOpen=null; __df047State.rejectExitOpen()");
    await delay(250);
    assert.equal(await run("__df047State.clearMainCalls"), 0);
    assert.equal(await run("__df047State.session"), "work-other");
    await run("__df047SetSession('work-session-001')");
    await wait(workVisible);

    // Switching the actual session before the transition peaks must not reopen the workbench.
    await click("#enter-soul");
    await waitMode("workspace");
    const beforeCancel = await run("__df047State.selectedPanels.length");
    await run(`document.querySelector('.vizor-header nav button:nth-child(3)').click();
      __df047SetSession('work-session-001')`);
    await wait(workVisible);
    await delay(230);
    verify("room_cancel_and_rollback_verified", await run("__df047State.selectedPanels.length") === beforeCancel);
    await click("#enter-soul");
    await waitMode("workspace");
    await call("Emulation.setEmulatedMedia", {features:[{name:"prefers-reduced-motion",value:"reduce"}]});
    await run("__df047State.failPanel=true");
    await openWorkbenchPanel();
    await wait("__df047State.panelErrors===2");
    await run("__df047State.failPanel=false; __df047State.failPanelAsync=true; __df047State.setHostSettings(true)");
    await wait("document.querySelector('#host-settings-entry button')");
    await click("#host-settings-entry button","模型与提醒设置");
    await wait("__df047State.panelErrors===3");
    await run("const btn=[...document.querySelectorAll('#host-settings-entry button')].find(b=>b.textContent.includes('模型与提醒设置')); btn.click(); btn.click()");
    await wait("__df047State.panelErrors===5");
    await delay(60);
    await run("__df047State.failPanelAsync=false; __df047State.setHostSettings(false)");
    await waitMode("workspace");
    await call("Emulation.setEmulatedMedia", {features:[]});
    await click(".vizor-entry button", "返回 DSH");
    await wait(workVisible);
    // No stale workbench intent may survive a rejected panel navigation.
    await click("#enter-soul");
    await waitMode("workspace");
    assert.equal(await run("!!document.querySelector('.dfy-room-frame,.dfy-root')"),false);
    await click(".vizor-entry button", "返回 DSH");
    await wait(workVisible);

    // No work candidates, an old Soul and an activity session. Management unmounts the whole HeroFrame.
    await run("__df047State.noWork=true; __df047SetPanel('plugins'); __df047Toggle()");
    await wait("!document.querySelector('[data-conversation-content]') && document.querySelector('[data-sidebar-collapsed]')");
    const beforeExit = await run("__df047State.toggles");
    await run("document.querySelector('#enter-soul').click()");
    await wait("document.querySelector('.vizor-header')");
    await openWorkbenchPanel();
    await wait("!document.querySelector('[data-conversation-content]') && !document.querySelector('#dafeiyu-room-transition') && document.querySelector('[data-soul-navigation]')");
    await backToHub(panelBack);
    await click(".vizor-entry button", "返回 DSH");
    await wait("document.querySelector('.vizor-return-pill')?.textContent.includes('开启 Soul 空间')");
    await run("window.dispatchEvent(new Event('dafeiyu:soul-session-updated'))");
    await delay(500);
    assert.equal(await run("__df047State.session"), soulSessionId);
    assert.equal(await run("__df047State.toggles"), beforeExit);
    assert.equal(await run("!!document.querySelector('[data-sidebar-collapsed]')"), true);
    assert.equal(await run("!!document.querySelector('.vizor-shell,[data-dafeiyu-soul-frame],[data-dafeiyu-soul-vizor]')"), false);
    await capture("12-no-work-native");
    await checkNative("12-narrow-no-work-native");
    await click(".vizor-return-pill", "开启 Soul 空间");
    await wait("document.querySelector('.vizor-header')");
    await click(".vizor-header button", "返回 DSH");
    await wait("!document.querySelector('.vizor-shell')");
    await run("__df047State.releaseEntry=null; __df047State.delayEntry=true; document.querySelector('#enter-soul').click()");
    await wait("__df047State.releaseEntry");
    const beforeUnload = await run("__df047State.openedSessions.length");
    await run("__df047State.dispose(); __df047State.releaseEntry()");
    await wait("__df047State.entrySignal.aborted");
    await delay(200);
    assert.equal(await run("__df047State.openedSessions.length"), beforeUnload);
    assert.equal(await run("!!document.querySelector('vite-error-overlay,nextjs-portal,[data-nextjs-dialog-overlay]')"),false);
    assert.deepEqual(errors, [
      [base + "/api/dafeiyu/feiyu-room/api/behaviors", 400],
      [base + "/api/dafeiyu/drafts", 409],
    ], "Only the asserted invalid rule and stale draft may fail in Edge: " + JSON.stringify(errors));
  }, { deviceScaleFactor: dpi });

  harnessRoute?.();
  await fiber.dispose();
  console.log(JSON.stringify({ ...verified, soul_session_id: soulSessionId, device_scale_factor: dpi }));
} finally {
  try { await root.fiber.dispose(); } finally { await close(mock.server); }
}
