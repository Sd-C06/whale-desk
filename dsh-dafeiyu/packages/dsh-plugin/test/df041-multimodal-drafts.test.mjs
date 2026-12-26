import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openStateDb } from "@dafeiyu/contracts";
import { FakeClock, InMemoryLedgerReferenceFake, fixture_six_groups_tea_party as tea } from "@dafeiyu/contracts/testing";
import { createOutboxService } from "@dafeiyu/gateway";
import { createSchedulerService } from "@dafeiyu/scheduler";
import {
  migrate,
  OutboundDraftStore,
  OwnerSessions,
  readRuntimeSettings,
  registerPanel,
  registerTools,
  saveRuntimeSettings,
  SessionBridge,
} from "../dist/index.js";

const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function makeFixture(t, { withAttachments = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "dfy-df041-"));
  const clock = new FakeClock("2026-12-24T12:00:00.000Z");
  const db = openStateDb(join(root, "state.sqlite3"));
  const scheduler = createSchedulerService({ state_db: db, clock });
  tea.groups.forEach(g => scheduler.upsertGroup(g));
  tea.policies.forEach(p => scheduler.upsertPolicy(p));
  const ledger = new InMemoryLedgerReferenceFake({ state_db: db, seed: { matters: [], todos: [] } });
  const outbox = createOutboxService({ state_db: db, clock });
  migrate(db);

  const savedImages = [];
  const sentBlocks = [];
  const tools = new Map();
  const routes = new Map();
  const log = [];
  const agent = {
    id: "main-41",
    status: "idle",
    session: { id: "main-41", log },
    turn: 0,
    inject(m) { log.push({ type: "agent/inbox/spliced", data: { inserted: [m] } }); },
    followup(m) {
      sentBlocks.push(m.content);
      const turn = ++this.turn;
      log.push(
        { type: "turn/start", data: { turn } },
        { type: "user/message", data: m },
        { type: "assistant/message", data: { turn, message: { content: [{ type: "text", text: "收到附件啦，共看到 " + m.content.length + " 个内容块。" }] } } },
        { type: "turn/end", data: { turn, reason: { kind: "completed" } } },
      );
    },
    whenIdle: async () => {},
  };
  const ctx = {
    tools: { register: def => tools.set(def.name, def) },
    connection: { fetch: { register: r => routes.set(r.path, r) } },
    sessions: { flush: async () => true },
    agentDefaultModel: { currentSelection: () => ({ provider: "mock", model: "vision" }) },
    sessionController: {
      create: async () => ({ sessionId: "main-41" }),
      resolveAgent: async () => ({ agent }),
    },
    get: name => name === "attachments" && withAttachments ? {
      async saveImage({ data, mediaType, name }) {
        const ref = { attachmentId: "att_" + (savedImages.length + 1), mediaType, bytes: data.byteLength, width: 1, height: 1, name };
        savedImages.push(ref);
        return ref;
      },
    } : undefined,
  };
  const api = { defineTool: def => def, createUserMessage: m => ({ ...m, id: randomUUID() }) };
  const services = { db, archive: { listCaptureGaps: () => [] }, clock, ledger, memory: {} };
  const getSoulSettings = () => readRuntimeSettings(db).soul;
  const sessions = new OwnerSessions(ctx, api, db, root);
  const bridge = new SessionBridge(sessions, ledger, outbox, clock, 5000, { getSoulSettings, scheduler });
  registerTools(ctx, api, services, () => "main-41", { scheduler, outbox, getSoulSettings });
  registerPanel(ctx, services, scheduler, outbox, bridge);

  const req = async (suffix, method = "GET", body) => {
    const path = "/api/dafeiyu/" + suffix;
    const res = await routes.get(path.split("?")[0]).fetch(new Request("http://fixture" + path, {
      method,
      ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    }));
    return { status: res.status, json: await res.json() };
  };
  const callTool = (name, args) => tools.get("dafeiyu_" + name).execute(args, { agent: { id: "main-41" } });

  t.after(async () => {
    await bridge.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { db, clock, scheduler, outbox, bridge, savedImages, sentBlocks, tools, req, callTool };
}

test("DF-041 · multimodal image/text chat attachments: validation, native image blocks, reload timeline and missing-service guard", async t => {
  // 1. Missing attachments service rejects image cleanly BEFORE writing DB
  const noAtt = makeFixture(t, { withAttachments: false });
  const missRes = await noAtt.req("soul-chat", "POST", {
    text: "帮我看这张图",
    attachments: [{ kind: "image", name: "shot.png", media_type: "image/png", data_base64: TINY_PNG_B64 }],
  });
  assert.equal(missRes.status, 503);
  assert.match(missRes.json.error.message, /未启用图片附件服务/);
  assert.equal(noAtt.db.runInTransaction(tx => tx.prepare("SELECT count(*) AS n FROM plugin_panel_messages").get().n), 0);

  // 2. Validation limits
  const fx = makeFixture(t, { withAttachments: true });
  assert.equal((await fx.req("soul-chat", "POST", { text: "   ", attachments: [] })).status, 400);
  assert.equal((await fx.req("soul-chat", "POST", {
    text: "坏格式",
    attachments: [{ kind: "image", name: "a.gif", media_type: "image/gif", data_base64: TINY_PNG_B64 }],
  })).status, 400);
  assert.equal((await fx.req("soul-chat", "POST", {
    text: "太多图",
    attachments: Array.from({ length: 5 }, (_, i) => ({ kind: "image", name: `i${i}.png`, media_type: "image/png", data_base64: TINY_PNG_B64 })),
  })).status, 400);
  assert.equal((await fx.req("soul-chat", "POST", {
    text: "文本过大",
    attachments: [{ kind: "text", name: "big.txt", content: "a".repeat(33 * 1024) }],
  })).status, 400);

  // 3. Happy path: image + text attachment bypasses fastReply ("我的待办") and sends native multimodal blocks
  const ok = await fx.req("soul-chat", "POST", {
    text: "我的待办",
    request_id: "mm-req-1",
    attachments: [
      { kind: "image", name: "screen.png", media_type: "image/png", data_base64: `data:image/png;base64,${TINY_PNG_B64}` },
      { kind: "text", name: "notes.md", content: "周四下午三点汇报" },
    ],
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.fast_path, false, "attachments must bypass fastReply so the model sees them");
  assert.equal(fx.savedImages.length, 1);
  assert.equal(fx.sentBlocks.length, 1);
  assert.equal(fx.sentBlocks[0].length, 2);
  assert.equal(fx.sentBlocks[0][0].type, "text");
  assert.match(fx.sentBlocks[0][0].text, /\[附件文本：notes\.md\]/);
  assert.match(fx.sentBlocks[0][0].text, /周四下午三点汇报/);
  assert.equal(fx.sentBlocks[0][1].type, "image");
  assert.equal(fx.sentBlocks[0][1].attachment.attachmentId, "att_1");

  // 4. Snapshot / timeline preserves clean user display text & attachment chips
  const snap = await fx.req("soul-chat", "GET");
  assert.equal(snap.status, 200);
  const userMsg = snap.json.messages.find(m => m.role === "user");
  assert.equal(userMsg.text, "我的待办");
  assert.equal(userMsg.attachments.length, 2);
  assert.equal(userMsg.attachments[0].kind, "text");
  assert.equal(userMsg.attachments[1].kind, "image");
  assert.equal(userMsg.attachments[1].attachment_id, "att_1");

  // 5. Image-only message (empty text) works cleanly
  const imgOnly = await fx.req("soul-chat", "POST", {
    text: "",
    attachments: [{ kind: "image", name: "only.png", media_type: "image/png", data_base64: TINY_PNG_B64 }],
  });
  assert.equal(imgOnly.status, 200);
  assert.equal(fx.savedImages.length, 2);
});

test("DF-041 · controlled outbound drafts (dafeiyu_draft_reply, QQ/WeChat copy-only guard, ClawBot owner-confirmed Outbox + receipt) & TTS settings", async t => {
  const fx = makeFixture(t);

  // 1. TTS settings default muted + validation
  const def = readRuntimeSettings(fx.db).soul;
  assert.equal(def.tts_auto_read, false);
  assert.equal(def.tts_rate, 1.0);
  assert.throws(() => saveRuntimeSettings(fx.db, { soul: { tts_rate: 2.5 } }, {}, fx.clock));
  assert.throws(() => saveRuntimeSettings(fx.db, { soul: { tts_auto_read: "on" } }, {}, fx.clock));
  const updatedSoul = saveRuntimeSettings(fx.db, { soul: { tts_auto_read: true, tts_rate: 1.25 } }, {}, fx.clock).soul;
  assert.equal(updatedSoul.tts_auto_read, true);
  assert.equal(updatedSoul.tts_rate, 1.3);

  // 2. dafeiyu_draft_reply NEVER exposes send action; respects confirm_decisions permission
  const draftTool = fx.tools.get("dafeiyu_draft_reply");
  assert.ok(draftTool);
  assert.deepEqual(draftTool.parameters.action.enum, ["list", "create", "update", "discard"]);
  saveRuntimeSettings(fx.db, { soul: { tool_permissions: { confirm_decisions: false } } }, {}, fx.clock);
  assert.throws(() => fx.callTool("draft_reply", { action: "create", platform: "qq", conversation_title: "项目群", body: "好的收到" }), { code: "FORBIDDEN_BINDING" });
  assert.deepEqual(fx.callTool("draft_reply", { action: "list" }).drafts, []);
  saveRuntimeSettings(fx.db, { soul: { tool_permissions: { confirm_decisions: true } } }, {}, fx.clock);

  // 3. Create QQ draft via scope_key -> auto-resolves metadata -> edit -> copy -> send_clawbot strictly rejected
  const qqPolicy = tea.policies.find(p => p.platform === "qq");
  const created = fx.callTool("draft_reply", {
    action: "create",
    platform: "qq",
    scope_key: qqPolicy.scope_key,
    body: "收到，下午三点我准时到。",
    reason: "回复群内会议通知",
  });
  assert.equal(created.draft.status, "draft");
  assert.equal(created.draft.conversation_title, qqPolicy.display_name);
  assert.equal(created.draft.account_id, qqPolicy.account_id);
  assert.equal(fx.outbox.listOutboxStatus({}).length, 0, "creating a draft must NEVER enqueue Outbox");

  const edited = await fx.req("drafts", "POST", { action: "update", draft_id: created.draft.draft_id, body: "收到，下午三点准时参加。" });
  assert.equal(edited.status, 200);
  assert.equal(edited.json.draft.body, "收到，下午三点准时参加。");

  const blocked = await fx.req("drafts", "POST", { action: "send_clawbot", draft_id: created.draft.draft_id });
  assert.equal(blocked.status, 400);
  assert.match(blocked.json.error.message, /不支持自动代发/);

  const copied = await fx.req("drafts", "POST", { action: "copy", draft_id: created.draft.draft_id });
  assert.equal(copied.status, 200);
  assert.equal(copied.json.draft.status, "copied");
  assert.ok(copied.json.draft.copied_at);

  const discarded = await fx.req("drafts", "POST", { action: "discard", draft_id: created.draft.draft_id });
  assert.equal(discarded.status, 200);
  assert.equal(discarded.json.draft.status, "discarded");

  // 4. ClawBot draft: unbound fails -> bind -> explicit owner send enqueues idempotently & survives passive urgent channel off
  const cbDraft = fx.callTool("draft_reply", {
    action: "create",
    platform: "clawbot",
    body: "主人的备忘：记得带门禁卡。",
  }).draft;
  assert.equal((await fx.req("drafts", "POST", { action: "send_clawbot", draft_id: cbDraft.draft_id })).status, 403);

  await fx.bridge.bindOwnerChannel({ account_id: "bot-41", owner_id: "owner-41" });
  // Even when passive urgent_rules.channels.clawbot is OFF, explicit owner-confirmed draft send still succeeds!
  saveRuntimeSettings(fx.db, { urgent_rules: { channels: { clawbot: false } } }, {}, fx.clock);
  const sent1 = await fx.req("drafts", "POST", { action: "send_clawbot", draft_id: cbDraft.draft_id });
  assert.equal(sent1.status, 200);
  assert.equal(sent1.json.draft.status, "queued");
  assert.equal(sent1.json.draft.delivery.status, "pending");
  // Idempotent replay does NOT duplicate outbox rows
  const sent2 = await fx.req("drafts", "POST", { action: "send_clawbot", draft_id: cbDraft.draft_id });
  assert.equal(sent2.status, 200);
  assert.equal(fx.outbox.listOutboxStatus({ event_id: `draft:${cbDraft.draft_id}` }).length, 1);

  // Claim -> platform_accepted -> markOwnerRead separately recorded and reflected on GET /api/dafeiyu/drafts
  const claimed = fx.outbox.claimOutbox({ account_id: "bot-41", owner_id: "owner-41", limit: 5 });
  assert.equal(claimed.length, 1);
  fx.outbox.reportOutboxResult({ delivery_id: claimed[0].delivery_id, lease_token: claimed[0].lease_token, status: "platform_accepted" });
  fx.outbox.markOwnerRead(`draft:${cbDraft.draft_id}`, 1, "clawbot");
  const listed = await fx.req("drafts?status=active", "GET");
  const live = listed.json.drafts.find(d => d.draft_id === cbDraft.draft_id);
  assert.equal(live.delivery.status, "platform_accepted");
  assert.ok(live.delivery.owner_read_at);

  // Target mismatch guard: draft created for owner-41 cannot be sent after rebinding to owner-99
  const store = new OutboundDraftStore(fx.db, fx.clock, fx.outbox);
  const oldOwnerDraft = store.create({ platform: "clawbot", body: "旧绑定草稿" });
  await fx.bridge.bindOwnerChannel({ account_id: "bot-41", owner_id: "owner-99" });
  assert.throws(() => store.sendViaClawbot(oldOwnerDraft.draft_id), { code: "FORBIDDEN_BINDING" });
});

test("DF-050: versioned ClawBot confirmation is atomic even during a single clock tick", async t => {
  const fx = makeFixture(t);
  await fx.bridge.bindOwnerChannel({ account_id: "bot-50", owner_id: "owner-50" });
  const store = new OutboundDraftStore(fx.db, fx.clock, fx.outbox);
  const { draft_id } = store.create({ platform: "clawbot", body: "原文" });
  const copied = store.markCopied(draft_id);
  const changed = store.update(draft_id, { body: "另一端的修改" });
  assert.equal(changed.status, "draft");
  assert.equal(changed.copied_at, null);
  assert.notEqual(changed.updated_at, copied.updated_at);
  // Same body (exact or whitespace-padded) without expected_updated_at must still be rejected with 409.
  assert.equal((await fx.req("drafts", "POST", { action: "send_clawbot", draft_id, body: changed.body })).status, 409);
  assert.equal((await fx.req("drafts", "POST", { action: "send_clawbot", draft_id, body: "  " + changed.body + "  " })).status, 409);
  // Concurrent edit before copy mark must also be rejected with 409 so clipboard body cannot mismatch stored body.
  assert.equal((await fx.req("drafts", "POST", { action: "copy", draft_id, body: "原文", expected_updated_at: copied.updated_at })).status, 409);
  assert.equal((await fx.req("drafts", "POST", { action: "copy", draft_id, body: changed.body })).status, 409);
  assert.equal(store.get(draft_id).status, "draft");
  const send = { action: "send_clawbot", draft_id, body: "这次核对的正文", expected_updated_at: copied.updated_at };
  const conflict = await fx.req("drafts", "POST", send);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.error.code, "CONFLICT");
  assert.deepEqual(store.get(draft_id), changed);
  const event_id = "draft:" + draft_id;
  const failing = new OutboundDraftStore(fx.db, fx.clock, {
    enqueueInTx(tx, item) { fx.outbox.enqueueInTx(tx, item); throw Error("rollback"); },
  });
  send.expected_updated_at = changed.updated_at;
  assert.throws(() => failing.sendViaClawbot(draft_id, send), /rollback/);
  assert.deepEqual(store.get(draft_id), changed);
  assert.equal(fx.outbox.listOutboxStatus({ event_id }).length, 0);
  const success = await fx.req("drafts", "POST", send);
  assert.equal(success.status, 200);
  assert.equal(store.get(draft_id).body, send.body);
  assert.equal(store.get(draft_id).status, "queued");
  assert.equal((await fx.req("drafts", "POST", { ...send, body: "过期确认" })).status, 409);
  assert.equal(store.sendViaClawbot(draft_id).delivery_event_id, event_id);
  const claimed = fx.outbox.claimOutbox({ account_id: "bot-50", owner_id: "owner-50", limit: 5 });
  assert.deepEqual(claimed.map(item => item.body), [send.body]);

  // Cross-session companion retry guard: stale expected_session_id must be rejected with 409.
  const staleSession = await fx.req("soul-chat", "POST", {
    text: "旧会话重发检查",
    request_id: "room-stale-session-check",
    source: "room",
    expected_session_id: "session-does-not-match",
  });
  assert.equal(staleSession.status, 409);
  assert.equal(staleSession.json.error.code, "CONFLICT");
});
