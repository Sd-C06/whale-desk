import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withDesktopProfile } from "../../../tests/support/desktop-profile.mjs";
import {
  DEFAULT_SOUL_PRESET_ID,
  loadSoulPresetPlugins,
  registerSoulPreset,
  registerSoulSystemPrompt,
  registerSoulCommands,
  soulTimelineDetails,
} from "../dist/index.js";
import { recordOwnerStep } from "../dist/session-bridge.js";

test("DF-046: loadSoulPresetPlugins reads valid object rows and ignores missing/malformed files", () => {
  const dir = mkdtempSync(join(tmpdir(), "df046-preset-"));
  try {
    assert.deepEqual(loadSoulPresetPlugins(dir), []);
    writeFileSync(join(dir, "soul-preset-plugins.json"), "not-json");
    assert.deepEqual(loadSoulPresetPlugins(dir), []);
    writeFileSync(join(dir, "soul-preset-plugins.json"), JSON.stringify([
      { name: "example-soul-plugin", config: { enabled: true } },
      "bad-row",
      null,
      ["nested"],
    ]));
    assert.deepEqual(loadSoulPresetPlugins(dir), [{ name: "example-soul-plugin", config: { enabled: true } }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("DF-046: registerSoulPreset & registerSoulSystemPrompt isolate Soul preset and system prompt", async () => {
  const registeredPresets = [];
  const registeredSections = [];
  const mockCtx = {
    logger: { warn() {} },
    get(name) {
      if (name === "agentPresets") {
        return {
          async register(def) {
            registeredPresets.push(def);
            return () => {};
          },
        };
      }
      if (name === "systemPrompt") {
        return {
          getSectionOrder: () => 10,
          section(entry) {
            registeredSections.push(entry);
            return () => {};
          },
        };
      }
      return undefined;
    },
  };
  const disposePreset = await registerSoulPreset(mockCtx, undefined);
  assert.equal(typeof disposePreset, "function");
  assert.equal(registeredPresets.length, 1);
  assert.equal(registeredPresets[0].id, DEFAULT_SOUL_PRESET_ID);
  assert.deepEqual(registeredPresets[0].plugins, []);

  const mockSessions = { id: () => "soul-123", persona: { prompt: "我是大肥鱼 Soul" } };
  const disposePrompt = registerSoulSystemPrompt(mockCtx, mockSessions);
  assert.equal(typeof disposePrompt, "function");
  assert.equal(registeredSections.length, 1);
  assert.equal(registeredSections[0].name, "dafeiyu:soul-persona");
  assert.equal(registeredSections[0].text({ session: { id: "soul-123" } }), "我是大肥鱼 Soul");
  assert.equal(registeredSections[0].text({ session: { id: "work-999" } }), "");
});

test("DF-046: recordOwnerStep and soulTimelineDetails recognize DSH 0.3 native source.kind === 'user'", () => {
  const recorded = [];
  const scheduler = {
    recordSoulChat(sessionId, seq, at, model, usage) {
      recorded.push({ sessionId, seq, at, model, usage });
    },
  };
  const session = {
    id: "soul-native-1",
    log: [
      { type: "turn/start", seq: 0, time: 1735000000000, data: { turn: 1 } },
      { type: "user/message", seq: 1, time: 1735000001000, data: { source: { kind: "user", requestId: "u1" }, content: [{ type: "text", text: "早安大肥鱼" }] } },
      { type: "user/message", seq: 2, time: 1735000002000, data: { source: { kind: "dafeiyu-presence" }, content: [{ type: "text", text: "【此刻现场】" }] } },
      {
        type: "assistant/message",
        seq: 3,
        time: 1735000003000,
        data: {
          turn: 1,
          message: { content: [{ type: "text", text: "早安呀！" }], source: { provider: "deepseek", model: "deepseek-chat" } },
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        },
      },
    ],
  };
  recordOwnerStep(scheduler, session, session.log[3]);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].sessionId, "soul-native-1");
  assert.equal(recorded[0].usage.total_tokens, 15);

  const timeline = soulTimelineDetails(session, []);
  assert.equal(timeline.messages.length, 2);
  assert.equal(timeline.messages[0].source_label, "DSH 桌面会话");
  assert.equal(timeline.messages[0].text, "早安大肥鱼");
  assert.equal(timeline.messages[1].text, "早安呀！");
});

test("DF-046: registerSoulCommands registers /today /todo /health with 0-token quickReplyText", () => {
  const cmds = new Map();
  const ctx = {
    logger: { warn() {} },
    get(name) {
      if (name !== "commands") return undefined;
      return {
        register(def) {
          cmds.set(def.name, def);
          return () => cmds.delete(def.name);
        },
      };
    },
  };
  const bridge = { quickReplyText: q => `QUICK:${q}` };
  const disposers = registerSoulCommands(ctx, bridge);
  assert.equal(disposers.length, 3);
  assert.equal(cmds.get("today").handler({}).text, "QUICK:今天的安排");
  assert.equal(cmds.get("todo").handler({}).text, "QUICK:我的待办");
  assert.equal(cmds.get("health").handler({}).text, "QUICK:系统健康体检");
  for (const d of disposers) d();
  assert.equal(cmds.size, 0);
});

test("DF-046: isolated real DSH 0.3.0-rc.5 host — native Soul turn, memory recall/harvest, /commands, Work isolation", () => {
  withDesktopProfile("df046", ({ launch }) => {
    const child = launch(join(import.meta.dirname, "df046-native-soul-host.mjs"), "run", 70000);
    assert.equal(child.status, 0, child.stdout + child.stderr);
    console.log(child.stdout.trim());
  });
});
