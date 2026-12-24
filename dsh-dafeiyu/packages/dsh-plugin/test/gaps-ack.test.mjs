import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStateDb } from "@dafeiyu/contracts";
import { createArchiveService } from "@dafeiyu/archive";
import { createSchedulerService, DEFAULT_TOKEN_LIMITS } from "@dafeiyu/scheduler";
import { createBrainService } from "@dafeiyu/brain";
import { createOutboxService } from "@dafeiyu/gateway";
import { registerPanel } from "../dist/panel-api.js";
import { migrate } from "../dist/store.js";

test("capture gaps support single and bulk acknowledgement without deleting archive records", async () => {
  const root = mkdtempSync(join(tmpdir(), "dfy-gaps-ack-"));
  const clock = { now: () => new Date("2026-12-10T15:50:00.000Z") };
  let db = openStateDb(join(root, "state.sqlite3"));
  const archive = createArchiveService({
    archive_db_path: join(root, "archive.sqlite3"),
    search_index_db_path: join(root, "search_index.sqlite3"),
    attachments_root: join(root, "attachments"),
    fts5_enabled: true,
    clock,
  });
  try {
    const scheduler = createSchedulerService({ state_db: db, clock, default_token_limits: DEFAULT_TOKEN_LIMITS });
    const { ledger } = createBrainService({
      state_db: db,
      markdown_root: join(root, "markdown"),
      llm: { async invoke() { throw new Error("unused"); } },
      clock,
    });
    const outbox = createOutboxService({ state_db: db, clock });
    migrate(db);

    const g1 = archive.recordCaptureGap({
      platform: "wechat",
      account_id: "acct",
      gap_start_at: "2026-12-10T10:00:00.000Z",
      gap_end_at: "2026-12-10T10:20:00.000Z",
      reason: "sleep_gap",
    });
    const g2 = archive.recordCaptureGap({
      platform: "wechat",
      account_id: "acct",
      gap_start_at: "2026-12-10T11:00:00.000Z",
      gap_end_at: "2026-12-10T11:15:00.000Z",
      reason: "window_unavailable",
    });
    const g3 = archive.recordCaptureGap({
      platform: "qq",
      account_id: "acct",
      gap_start_at: "2026-12-10T12:00:00.000Z",
      gap_end_at: "2026-12-10T12:05:00.000Z",
      reason: "disconnect",
    });

    const routes = new Map();
    const ctx = {
      connection: {
        fetch: {
          register(entry) {
            routes.set(entry.path, entry.fetch);
          },
        },
      },
    };
    const bridge = {
      sessions: { id: () => null },
      getBinding: () => null,
      openMainSession: () => { throw new Error("unused"); },
      getSoulChatSnapshot: () => ({}),
      sendPanelMessage: () => { throw new Error("unused"); },
    };
    const services = { db, archive, ledger, memory: { getBankStatus: () => ({ active_bank: "test" }), recallReadOnlyForExternalBot: () => [] }, clock };
    registerPanel(ctx, services, scheduler, outbox, bridge, DEFAULT_TOKEN_LIMITS, join(root, "wx"));

    const getGaps = async () => (await routes.get("/api/dafeiyu/gaps")(new Request("http://127.0.0.1/api/dafeiyu/gaps"))).json();
    const postAck = async (body) => (await routes.get("/api/dafeiyu/gaps-ack")(new Request("http://127.0.0.1/api/dafeiyu/gaps-ack", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }))).json();

    assert.equal((await getGaps()).length, 3);
    const overview = async scope => {
      const result = await routes.get("/api/dafeiyu/overview")(new Request("http://127.0.0.1/api/dafeiyu/overview?scope=" + scope));
      assert.equal(result.status, 200);
      return result.json();
    };
    scheduler.syncConversationMetadata([{ platform: "wechat", account_id: "acct", conversation_id: "group",
      conversation_type: "group", display_name: "合成群聊" }]);
    mkdirSync(join(root, "wx"));
    const stamp = new Date().toISOString();
    writeFileSync(join(root, "wx/config.status.json"), JSON.stringify({ at: stamp, pending_count: 3,
      account_id: "acct", ocr_engine: {active: "wxocr"}, pending_unverified_count: 1, window_control: { mode: "offscreen", updated_at: stamp },
      sessions: [{ account_id: "acct", conversation_id: "other", conversation_type: "private", unconfirmed_count: 4 },
        { account_id: "acct", conversation_id: "group", conversation_type: "group", unconfirmed_count: 2 }] }));
    const { inbox_health: health } = await overview("board");
    assert.deepEqual([health.review_count, health.review_scope, health.pending_count, health.heartbeat_at, health.mode],
      [6, "wechat|acct|group|group", 3, stamp, "offscreen"]);
    assert.deepEqual([health.main.online, health.receiver.online, health.unread_gaps, health.new_gaps, health.wechat_new_gaps],
      [null, null, 3, 3, 2]);
    const list = scheduler.listPolicies;
    scheduler.listPolicies = () => { throw new Error("heavy policy query"); };
    try {
      for (const page of ["chat", "board", "roster", "usage", "activities"]) {
        const response = await overview(page);
        assert.equal(response.policies, undefined);
        assert.equal(response.inbox_health.engine, "wxocr");
        assert.equal(response.inbox_health.last_notification_at, null);
        assert.equal(response.wechat_window.diagnostics, undefined);
        assert.equal(response.accounts, undefined);
        assert.equal(response.inbox_health.review_count, 6);
      }
    } finally { scheduler.listPolicies = list; }

    // Single ack
    const r1 = await postAck({ gap_id: g1.gap_id });
    assert.deepEqual(r1, { acked_count: 1, remaining: 2 });
    const after1 = await getGaps();
    assert.equal(after1.length, 2);
    assert.ok(!after1.some(g => g.gap_id === g1.gap_id));

    // Idempotent repeat single ack
    const r1Again = await postAck({ gap_id: g1.gap_id });
    assert.deepEqual(r1Again, { acked_count: 0, remaining: 2 });

    // Ack all remaining
    const rAll = await postAck({ all: true });
    assert.deepEqual(rAll, { acked_count: 2, remaining: 0 });
    assert.deepEqual(await getGaps(), []);
    const after = (await overview("activities")).inbox_health;
    assert.deepEqual([after.unread_gaps, after.new_gaps], [0, 3]);

    // Archive audit trail stays intact
    assert.equal(archive.listCaptureGaps({}).length, 3);

    // Persistence across state DB reopen
    db.close();
    db = openStateDb(join(root, "state.sqlite3"));
    createOutboxService({ state_db: db, clock });
    migrate(db);
    services.db = db;
    assert.deepEqual(await getGaps(), []);
    assert.ok(g2.gap_id && g3.gap_id);
  } finally {
    db.close();
    archive.close();
    rmSync(root, { recursive: true, force: true });
  }
});
