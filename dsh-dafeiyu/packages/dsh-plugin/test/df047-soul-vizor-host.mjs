import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { mountDesktopServices, exchangeAuthCookie } from "../../../tests/support/native-services.mjs";
import { mockProvider, close } from "../../../tests/support/mock-provider.mjs";
import { createSchedulerService } from "@dafeiyu/scheduler";
import { withEdge } from "./native-room.mjs";
import { factories } from "./support.mjs";

const home = process.env.DSH_HOME;
assert.match(home, /[\\/]dafeiyu-df047-[^\\/]+[\\/]dsh-home$/);
const runtime = join(dirname(process.execPath), "resources", "app.asar", "dsh");
const installed = createRequire(join(runtime, "package.json"));
const pkg = name => import(pathToFileURL(installed.resolve("@deepseek-ai/" + name)));
const local = createRequire(join(process.cwd(), "profile.cjs"));
const plugin = await import(pathToFileURL(local.resolve("@dafeiyu/dsh-plugin")));
const root = new (await pkg("cordis")).Context();

const mock = await mockProvider(() => "vizor-probe-reply", () => ({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }));
const coordination = { provider: "probe-soul", model: "soul" };
const group_notes = { provider: "probe-processor", model: "processor" };

try {
  await mountDesktopServices(root, pkg, home, mock, coordination);
  const state = { ticks: 0, windows: [] };
  const implementation = plugin.createDafeiyuPlugin(() => ({
    ...factories(state),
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

  const traversalRes = await fetch(base + "/api/dsh-skin-vizor/media/../../package.json", authHeaders);
  assert.equal(traversalRes.status, 404, "path traversal must return 404");

  const skillsRes = await fetch(base + "/api/dsh-skin-vizor/skills", authHeaders);
  assert.equal(skillsRes.status, 200);
  const skillsData = await skillsRes.json();
  assert.ok(Array.isArray(skillsData.groups));

  const pluginsRes = await fetch(base + "/api/dsh-skin-vizor/plugins", authHeaders);
  assert.equal(pluginsRes.status, 200);
  const pluginsData = await pluginsRes.json();
  assert.ok(Array.isArray(pluginsData.plugins));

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
  [data-conversation-content] { position: relative; flex: 1 1 auto; height: 100%; display: flex; flex-direction: column; min-height: 0; overflow: hidden; background: rgb(252, 253, 255); }
  [data-conversation-scroll] { flex: 1; display: flex; flex-direction: column; justify-content: space-between; padding: 20px 28px; min-height: 0; overflow: auto; }
  .chat-stream { display: flex; flex-direction: column; gap: 12px; max-width: 760px; margin: 0 auto; width: 100%; }
  .msg { padding: 10px 14px; border-radius: 12px; background: rgba(127,127,127,0.12); }
  [data-composer-seat] { max-width: 760px; width: 100%; margin: 12px auto 0; padding: 12px; border-radius: 16px; border: 1px solid rgba(127,127,127,0.22); background: rgba(255,255,255,0.92); box-sizing: border-box; }
  [data-composer-seat] textarea { width: 100%; min-height: 44px; border: 0; background: transparent; color: inherit; font: inherit; resize: none; outline: none; }
  .composer-footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 6px; }
  .workbench-pane { padding: 24px; }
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
  const ctx = {
    effect(fn) {
      const stop = fn();
      if (typeof stop === "function") disposers.push(stop);
    },
    layout: {
      selectPanel(id) {
        window.__df047State.selectedPanels.push(id);
        window.__df047SetPanel?.(id);
      },
      toggleSidebar() {},
    },
    uiWorkspace: {
      openSession(id) {
        window.__df047State.openedSessions.push(id);
        window.__df047SetSession?.(id);
      },
    },
    sessions: {
      list: {
        getSnapshot: () => ({
          phase: "ready",
          byId: {
            "work-session-001": { id: "work-session-001", title: "日常代码开发（工作会话）", cwd: "C:/workspace/app" },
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

  function App() {
    const [sessionId, setSessionId] = useState("work-session-001");
    const [panel, setPanel] = useState("conversation");
    const [, bump] = useState(0);
    useEffect(() => {
      window.__df047SetSession = sid => { setPanel("conversation"); setSessionId(sid); };
      window.__df047SetPanel = p => setPanel(p);
      return ctx.slots.subscribe("conversation.hero.frame", () => bump(n => n + 1));
    }, []);

    const heroEntry = ctx.slots.entriesOfSlot("conversation.hero.frame")[0];
    const dockEntry = ctx.slots.entriesOfSlot("conversation.composer.dock")[0];

    const scrollBody = h("div", { "data-conversation-scroll": "1" },
      h("div", { className: "chat-stream" },
        h("div", { className: "msg" }, sessionId === "work-session-001"
          ? "【工作会话】请帮我重构一个 TypeScript 排序模块（此处应 100% 保持 DSH 原生亮色主题，零 VIZOR 泄漏）。"
          : "【大肥鱼 Soul 原生对话流】早安主人！今天台账已经对齐好啦，有什么安排随时告诉我~")),
      h("div", { "data-composer-seat": "1" },
        h("textarea", { placeholder: sessionId === "work-session-001" ? "在工作会话输入任务…" : "和大肥鱼 Soul 说点什么… (支持 /today /todo /health)" }),
        h("div", { className: "composer-footer" },
          dockEntry ? h(dockEntry.view, null) : null,
          h("button", { type: "button", className: "side-btn" }, "发送"))));

    const conversationContent = h("div", {
      "data-conversation-content": "1",
      "data-conversation-session": sessionId,
      style: panel === "conversation" ? undefined : { display: "none" },
    }, heroEntry ? h(heroEntry.view, { hero: false }, scrollBody) : scrollBody);

    return h("div", { className: "shell" },
      h("header", { id: "dsh-desktop-window-chrome" },
        h("strong", null, "DeepSeek Harness Desktop 0.3.0-rc.5"),
        h("span", null, panel === "conversation" ? ("会话：" + sessionId) : ("面板：" + panel))),
      h("div", { className: "body" },
        h("aside", { className: "pI_x6G_sidebarCol" },
          h("button", { type: "button", className: "side-btn" + (panel === "conversation" && sessionId === "work-session-001" ? " active" : ""),
            onClick: () => { setPanel("conversation"); setSessionId("work-session-001"); } }, "工作会话 · 代码开发"),
          h("button", { type: "button", className: "side-btn" + (panel === "conversation" && sessionId !== "work-session-001" ? " active" : ""),
            onClick: () => { setPanel("conversation"); setSessionId(${JSON.stringify(soulSessionId)}); } }, "大肥鱼 Soul 空间"),
          h("button", { type: "button", className: "side-btn" + (panel === "dafeiyu" ? " active" : ""),
            onClick: () => setPanel("dafeiyu") }, "大肥鱼工作台面板")),
        h("main", { style: { position: "relative", minHeight: 0, display: "flex", flexDirection: "column" } },
          conversationContent,
          panel === "dafeiyu" && h("div", { className: "workbench-pane", "data-workbench-visible": "1" },
            h("h2", null, "大肥鱼工作台（非 Soul 聊天页，应还原原生亮色皮肤）")))));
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
  await withEdge("df047", async ({ call, run, wait, errors }) => {
    const capture = async name => {
      if (!shotDir) return;
      mkdirSync(shotDir, { recursive: true });
      const image = Buffer.from((await call("Page.captureScreenshot", { format: "png" })).data, "base64");
      writeFileSync(join(shotDir, name + ".png"), image);
    };
    await call("Page.enable");
    await call("Network.enable");
    await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    // Set authenticated DSH session cookie cleanly via CDP before opening harness
    const eq = cookie.indexOf("=");
    await call("Network.setCookie", {
      name: cookie.slice(0, eq),
      value: cookie.slice(eq + 1),
      url: base + "/",
      httpOnly: true,
    });
    await call("Page.navigate", { url: base + "/__df047_harness/" });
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
    assert.equal(workCheck.overlayCount, 0, "Work session must NOT render Vizor overlay");
    assert.equal(workCheck.pillCount, 0, "Work session must NOT render any floating Vizor pill");
    assert.equal(workCheck.bodyBg, "rgb(248, 249, 251)", "Work session body background must stay 100% original light DSH");
    assert.equal(workCheck.chromeBg, "rgb(241, 243, 247)", "Work session titlebar must stay 100% original light DSH");
    assert.equal(workCheck.soulDock, null, "Work session dock must stay minimal");
    assert.ok(workCheck.dockText.includes("打开大肥鱼台账"));
    await capture("01-work-session-native");

    // SCENE B: SWITCH TO SOUL SESSION — VIZOR 3D Hub + fused dark chrome + 6 custom jellyfish + native composer!
    await run(`window.__df047SetSession(${JSON.stringify(soulSessionId)})`);
    await wait(`document.documentElement.getAttribute('data-dafeiyu-soul-vizor') === 'on' && document.querySelectorAll('.vizor-shell[data-dafeiyu-vizor-shell="1"]').length === 1`, 10000);
    await wait(`document.querySelectorAll('.vizor-shell .jelly-label[data-module]').length === 6`, 10000);
    await delay(1400); // Allow telemetry + jellyfish/silk frame settle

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
    assert.equal(soulHubCheck.htmlAttr, "on");
    assert.equal(soulHubCheck.vizorMode, "workspace");
    for (const expected of ["活动大黑板", "插件与技能", "消息采集", "活体记忆", "设置中心", "2K 卧室"]) {
      assert.ok(soulHubCheck.labels.includes(expected), `Expected customized jellyfish module "${expected}", got: ${JSON.stringify(soulHubCheck.labels)}`);
    }
    assert.notEqual(soulHubCheck.chromeBg, "rgb(241, 243, 247)", "Soul session titlebar must fuse into dark VIZOR theme");
    assert.equal(soulHubCheck.composerVisible, true, "Native DSH composer must float visibly at bottom-center: " + JSON.stringify(soulHubCheck));
    assert.equal(soulHubCheck.soulDock, "active", "Soul session dock must show Soul quick actions");
    assert.equal(soulHubCheck.hasTelemetry, true, "Left SYSTEM NODE telemetry panel must render");
    assert.equal(soulHubCheck.hasWeather, true, "Right LOCAL NODE weather/clock panel must render");
    await capture("02-soul-vizor-hub");

    // SCENE C: CLICK "对话流" IN VIZOR HEADER -> Soul native chat stream with fused dark chrome + return pill!
    await run(`([...document.querySelectorAll('.vizor-header nav button')].find(b => b.textContent.includes('对话流'))).click()`);
    await wait(`document.querySelectorAll('.vizor-overlay-root').length === 0 && document.querySelectorAll('[data-dafeiyu-vizor-pill="1"]').length === 1`, 8000);
    await delay(400);
    const soulChatCheck = await run(`({
      htmlAttr: document.documentElement.getAttribute('data-dafeiyu-soul-vizor'),
      vizorMode: document.querySelector('[data-conversation-content]').getAttribute('data-vizor-mode'),
      pillText: document.querySelector('[data-dafeiyu-vizor-pill="1"]')?.textContent?.trim(),
      chromeBg: getComputedStyle(document.getElementById('dsh-desktop-window-chrome')).backgroundColor,
    })`);
    assert.equal(soulChatCheck.htmlAttr, "on", "Soul native chat stream must keep fused dark titlebar/sidebar");
    assert.equal(soulChatCheck.vizorMode, null);
    assert.ok(soulChatCheck.pillText?.includes("Soul 空间"));
    assert.notEqual(soulChatCheck.chromeBg, "rgb(241, 243, 247)");
    await capture("03-soul-native-chat");

    // SCENE D: SWITCH BACK TO WORK SESSION -> instant 100% native restoration!
    await run(`window.__df047SetSession('work-session-001')`);
    await wait(`document.documentElement.getAttribute('data-dafeiyu-soul-vizor') === null`, 8000);
    await delay(250);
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

    // SCENE E: Re-enter Soul -> click "大黑板" in Vizor nav -> switches to Dafeiyu panel & clears html dark gate!
    await run(`window.__df047SetSession(${JSON.stringify(soulSessionId)})`);
    await wait(`document.documentElement.getAttribute('data-dafeiyu-soul-vizor') === 'on' && document.querySelectorAll('.vizor-shell').length === 1`, 8000);
    await run(`([...document.querySelectorAll('.vizor-header nav button')].find(b => b.textContent.includes('大黑板'))).click()`);
    await wait(`document.querySelector('[data-workbench-visible="1"]') !== null && document.documentElement.getAttribute('data-dafeiyu-soul-vizor') === null`, 8000);
    const workbenchCheck = await run(`({
      selectedPanels: window.__df047State.selectedPanels,
      htmlAttr: document.documentElement.getAttribute('data-dafeiyu-soul-vizor'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
    })`);
    assert.ok(workbenchCheck.selectedPanels.includes("dafeiyu"), "Clicking 大黑板 must open dafeiyu panel");
    assert.equal(workbenchCheck.htmlAttr, null, "Switching to workbench panel must clear data-dafeiyu-soul-vizor");
    assert.equal(workbenchCheck.bodyBg, "rgb(248, 249, 251)", "Workbench panel must restore native theme");

    // Ignore harmless offline Open-Meteo/geo errors if sandbox blocks internet; fail on any JS runtime exception
    const fatalErrors = errors.filter(e => !/open-meteo|geojs|ipapi|ipwho|nominatim|Failed to fetch|net::ERR/i.test(String(e)));
    assert.deepEqual(fatalErrors, [], "Unexpected runtime errors in headless Edge: " + JSON.stringify(fatalErrors));
  });

  harnessRoute?.();
  await fiber.dispose();
  console.log(JSON.stringify({
    ok: true,
    soul_session_id: soulSessionId,
    work_isolated: true,
    six_jellyfish_verified: true,
    workbench_jump_verified: true,
    telemetry_routes_verified: true,
  }));
} finally {
  try { await root.fiber.dispose(); } finally { await close(mock.server); }
}
