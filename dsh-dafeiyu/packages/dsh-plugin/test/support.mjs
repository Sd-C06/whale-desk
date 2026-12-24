import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { openStateDb } from "@dafeiyu/contracts";
import { createOutboxService } from "@dafeiyu/gateway";
import { InMemoryArchiveReferenceFake, InMemoryLedgerReferenceFake, InMemoryMemoryReferenceFake,
  InMemorySchedulerReferenceFake } from "@dafeiyu/contracts/testing";

export const ref = { namespace: "synthetic", record_id: "r-1", revision: 1 };
export const matter = (id, group) => ({ matter_id: id, group_id: group, title: "茶会", aliases: [], category: "活动",
  status: "active", summary: "茶会筹备", board_visible: true, updated_at: new Date().toISOString(), fields: [] });
export const todo = (id, at, overrides = {}) => ({ todo_id: id, matter_id: null, ownership: "mine", assignee_person_id: null,
  title: "提交预算", due_at: at, priority: "normal", status: "open", source_ref: ref, evidence_status: "active", ...overrides });

export function testOutbox(db) {
  // Gateway owns notify_* migrations. Only delivery is replaced by the test double.
  const real = createOutboxService({ state_db: db });
  db.applyModuleMigrations("test-outbox", [{ version: 1, sql: "CREATE TABLE test_outbox (id INTEGER PRIMARY KEY, item TEXT, UNIQUE(item))" }]);
  return { enqueueInTx(tx, item) {
    tx.prepare("INSERT INTO test_outbox(item) VALUES(?)").run(JSON.stringify(item));
    return item;
  }, listOutboxStatus() {
    return db.runInTransaction(tx => tx.prepare("SELECT item FROM test_outbox ORDER BY id").all().map(r => JSON.parse(r.item)));
  }, markOwnerRead(event_id, version, channel) {
    return real.markOwnerRead(event_id, version, channel);
  } };
}
export async function until(predicate, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await predicate()) return; await delay(10); }
  assert.fail("Timed out waiting for " + predicate);
}
export function factories(state) {
  return {
    openStateDb(path) { return state.db = openStateDb(path); },
    createArchiveService() {
      const archive = new InMemoryArchiveReferenceFake({ records: [{ ...ref, scope_key: "scope", platform: "qq",
        account_id: "bot", conversation_type: "group", conversation_id: "group", message_id: "m1", text: "茶会原定三点",
        occurred_at: new Date().toISOString(), archived_at: new Date().toISOString(), time_source: "platform" }] });
      archive.recordCaptureGap({ platform: "wechat", account_id: "fixture", gap_start_at: "2026-12-01T01:00:00.000Z",
        gap_end_at: "2026-12-01T02:00:00.000Z", reason: "fixture gap" });
      const close = archive.close.bind(archive);
      archive.close = () => { state.archiveClosed = true; close(); };
      return archive;
    },
    createSchedulerService: opts => state.scheduler = new InMemorySchedulerReferenceFake(opts),
    createMemoryService: opts => state.memory = new InMemoryMemoryReferenceFake(opts),
    createBrainService(opts) {
      state.llm = opts.llm;
      const seed = { matters: [matter("mt_a", "gp_a"), matter("mt_b", "gp_b")],
        pending_memories: [{ candidate_id: "mc_a", category: "activity_review", content: "复盘", reason: "确认后保留", source_refs: [ref],
          matter_id: "mt_a", status: "pending", created_at: new Date().toISOString(), decided_at: null }] };
      state.ledger = new InMemoryLedgerReferenceFake({ ...opts, seed });
      return { ledger: state.ledger, processor: {} };
    },
    createOutboxService: opts => state.outbox = testOutbox(opts.state_db),
    createProcessingRunner: () => ({ async tickOnce() {
      state.ticks++;
      if (state.tickGate) {
        await state.tickGate.promise;
        // A late runner commit still owns a live SQLite handle during unload.
        state.db.runInTransaction(tx => tx.prepare("SELECT 1").get());
        state.tickDrained = true;
      }
      const processed_count = state.processed ?? 0;
      state.processed = 0;
      return { archive_cursor_seq: 0, claimed_count: processed_count, processed_count, pending_event_ids: [] };
    } }),
    createGatewayServer(opts) {
      state.bridge = opts.owner_chat_bridge;
      const server = createServer((_req, res) => res.end("fixture gateway"));
      return { start: () => new Promise((resolve, reject) => {
        server.once("error", reject).listen(opts.port, opts.host, () => { state.port = server.address().port; resolve(); });
      }), close: () => new Promise(resolve => { state.gatewayClosing = true; server.close(resolve); }), address: () => server.address() };
    },
    notifyWindows: async item => state.windows.push(item)
  };
}
