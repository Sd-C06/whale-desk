import assert from "node:assert/strict";
import test from "node:test";
import { createLlmCaller, tokenUsage } from "../dist/llm-bridge.js";
import { recordOwnerStep } from "../dist/session-bridge.js";
import { openStateDb } from "@dafeiyu/contracts";
import { createSchedulerService } from "@dafeiyu/scheduler";

const host = { inputTokens: 80, outputTokens: 2, totalTokens: 82 };
const base = { prompt_tokens: 80, completion_tokens: 2, total_tokens: 82 };
const measured = (hit, miss) => ({ ...base, cache_hit_tokens: hit, cache_miss_tokens: miss,
  ...(hit !== null && { prompt_cache_hit_tokens: hit }), ...(miss !== null && { prompt_cache_miss_tokens: miss }) });

test("Messages full hit restores the entire input and a measured zero miss", () => {
  assert.deepEqual(tokenUsage({ ...host, inputTokens: 0, cacheReadTokens: 80 }), measured(80, 0));
});
test("π partial hit includes fresh cache writes in the full input and the miss count", () => {
  assert.deepEqual(tokenUsage({ ...host, inputTokens: 13, cacheReadTokens: 64, cacheWriteTokens: 3 }), measured(64, 16));
  assert.deepEqual(tokenUsage({ ...host, inputTokens: 77, cacheWriteTokens: 3 }), measured(null, 80));
});
test("An explicit zero is counted for Chat and Messages", () => {
  assert.deepEqual(tokenUsage({ ...base, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 80 }), measured(0, 80));
  assert.deepEqual(tokenUsage({ ...host, cacheReadTokens: 0 }), measured(0, 80));
});
test("Unknown and invalid telemetry remains null, including a one-sided inclusive report", () => {
  assert.equal(tokenUsage(), null);
  assert.deepEqual(tokenUsage(host), measured(null, null));
  assert.deepEqual(tokenUsage({ ...host, cacheWriteTokens: 0 }), measured(null, null));
  assert.deepEqual(tokenUsage({ ...host, cacheReadTokens: -1, prompt_cache_miss_tokens: "0" }), measured(null, null));
  assert.deepEqual(tokenUsage({ ...host, cacheReadTokens: 64 }), measured(64, null));
});
test("Chat Completions, inclusive DSH and exclusive Messages/π normalize to the same receipt", () => {
  const details = { prompt_cache_hit_tokens: 64, prompt_cache_miss_tokens: 16 };
  for (const raw of [{ ...base, ...details }, { ...host, ...details, cacheReadTokens: 64 },
    { ...host, inputTokens: 16, cacheReadTokens: 64 }]) assert.deepEqual(tokenUsage(raw), measured(64, 16));
});

test("Desktop and channel owner steps meter once per session event, including tool followups", t => {
  const db = openStateDb(":memory:");
  t.after(() => db.close());
  const scheduler = createSchedulerService({ state_db: db });
  const session = { id: "test-session", log: [] };
  const time = Date.parse("2026-12-09T18:00:00Z");
  const emit = (type, data) => {
    const event = { type, data, time, seq: session.log.length };
    session.log.push(event);
    recordOwnerStep(scheduler, session, event);
    recordOwnerStep(scheduler, session, event);
  };
  for (const kind of ["user-rpc", "dafeiyu-owner", "dafeiyu-urgent", "schedule"]) {
    emit("turn/start", {});
    emit("user/message", { source: { kind } });
    emit("assistant/message", { usage: { ...host, inputTokens: 16, cacheReadTokens: 64 } });
    emit("assistant/message", {}); // A tool continuation without a receipt.
  }
  const [summary] = scheduler.listSoulChatSummary("2026-12-10");
  assert.equal(summary.receipt_count, 4);
  assert.equal(summary.coverage_rate, 0.5);
  assert.equal(summary.settled_tokens, 164);
  assert.equal(summary.cache_hit_rate, 0.8);
  assert.equal(summary.cache_hit_tokens, 128);
  assert.deepEqual(scheduler.listBudgetSummary("2026-12-10"), []);
});

test("Embedded panel tool steps retain cache receipts when silent Soul context precedes the question", t => {
  const db = openStateDb(":memory:");
  t.after(() => db.close());
  const scheduler = createSchedulerService({ state_db: db });
  const session = { id: "embedded", log: [{ type: "turn/start", data: {} }] };
  for (const kind of ["dafeiyu-soul-persona", "dafeiyu-ledger", "dafeiyu-urgent", "dafeiyu-panel"]) {
    session.log.push({ type: "user/message", data: { source: { kind } } });
  }
  for (let i = 0; i < 2; i++) {
    const event = { type: "assistant/message", time: Date.parse("2026-12-09T00:30:00Z"), seq: session.log.length,
      data: { usage: { ...host, inputTokens: 16, cacheReadTokens: 64 } } };
    session.log.push(event);
    recordOwnerStep(scheduler, session, event);
    recordOwnerStep(scheduler, session, event);
  }
  const [result] = scheduler.listSoulChatSummary("2026-12-09");
  assert.equal(result.receipt_count, 2);
  assert.equal(result.settled_tokens, 164);
  assert.equal(result.cache_hit_tokens, 128);
  assert.equal(result.cache_miss_tokens, 32);
  assert.equal(result.cache_hit_rate, 0.8);
  assert.equal(result.coverage_rate, 1);
});

test("DSH max-tokens is an incomplete response even if a JSON prefix looks complete", async () => {
  const ctx = { llm: { prepareCall: async () => ({ config: {}, async *stream() { yield { type:"finish" }; } }) } };
  const api = { createUserMessage: m => m, BlockAssembler: class {
    push() {} blocks() { return [{ type:"text", text:'{"projects":[]}' }]; } finish = { kind:"max-tokens" };
  } };
  const caller = createLlmCaller(ctx, api, { group_notes: { provider:"fixture", model:"small" } });
  assert.equal((await caller.invoke("group_notes", "合成消息")).finish_reason, "length");
});
