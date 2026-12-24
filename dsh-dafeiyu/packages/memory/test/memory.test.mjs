import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DafeiyuError, openStateDb } from "@dafeiyu/contracts";
import { FakeClock, runMemoryContractSuite } from "@dafeiyu/contracts/testing";
import { createMemoryService } from "@dafeiyu/memory";
import { HindsightClient } from "../dist/client.js";
import { mockHindsight } from "./mock-hindsight.mjs";
import { verifyHindsight } from "./live-hindsight.mjs";

const code = expected => e => e instanceof DafeiyuError && e.code === expected;
const ref = { namespace: "qq-inbox", record_id: "fixture-message", revision: 1 };
const doc = { document_id: "精选 #1", content_version: 1, category: "confirmed_fact",
  content: "蓝色柜子", reason: "主人确认的位置", source_refs: [ref] };
const options = (db, mock, bank = "current") => ({ state_db: db, active_bank: bank, hindsight_url: mock.url });
function database(t) {
  const db = openStateDb(":memory:");
  t.after(() => db.close());
  return db;
}
const rows = (db, table) => db.runInTransaction(tx => tx.prepare("SELECT * FROM " + table).all());

runMemoryContractSuite(async ctx => {
  const mock = await mockHindsight(ctx.test);
  const setup = { ...options(ctx.state_db, mock, ctx.active_bank), clock: ctx.clock };
  await createMemoryService({ ...setup, active_bank: ctx.legacy_banks[0] }).upsertCuratedDocument(ctx.legacy_document);
  return createMemoryService({ ...setup, legacy_banks: ctx.legacy_banks });
});

test("M3-AC2 rejects unsafe origins before migrations or network", t => {
  const state_db = database(t);
  for (const hindsight_url of ["http://127.0.0.1:8888", "https://127.0.0.1:18965", "http://example.com:18965",
    "http://127.1:18965", "http://127.0.0.1", "http://127.0.0.1:0", "http://127.0.0.1:70000",
    "http://127.0.0.1:18965/path", "http://127.0.0.1:18965@outside.invalid"]) {
    assert.throws(() => createMemoryService({ state_db, hindsight_url, active_bank: "fixture" }), code("INVALID_ARGUMENT"));
  }
  assert.equal(rows(state_db, "_module_migrations").length, 0);
});

test("new active bank shares one chunks setup across explicit initialization and parallel writes", async t => {
  const mock = await mockHindsight(t), db = database(t);
  const opts = options(db, mock);
  const memory = createMemoryService(opts);
  await Promise.all([memory.ensureActiveBankReady(), memory.ensureActiveBankReady(),
    memory.upsertCuratedDocument(doc), memory.upsertCuratedDocument({ ...doc, document_id: "other" })]);
  assert.deepEqual(mock.requests.map(r => r.method), ["GET", "PATCH", "POST", "POST"]);
  assert.deepEqual(mock.requests[1].body, { updates: { retain_extraction_mode: "chunks" } });
  await createMemoryService(opts).ensureActiveBankReady();
  assert.equal(mock.requests.length, 4);
});

test("default inherits the server setting, and reopening a pre-upgrade bank preserves it", async t => {
  const mock = await mockHindsight(t), db = database(t);
  const opts = options(db, mock);
  assert.throws(() => createMemoryService({ ...opts, extraction_mode: "concise" }), code("INVALID_ARGUMENT"));
  const memory = createMemoryService({ ...opts, extraction_mode: "default" });
  await memory.ensureActiveBankReady();
  await memory.upsertCuratedDocument(doc);
  assert.deepEqual(mock.requests.map(r => r.method), ["POST"]);
  db.runInTransaction(tx => tx.exec("DELETE FROM mem_bank_state WHERE key='chunks_setup_pending'"));
  await createMemoryService(opts).ensureActiveBankReady();
  assert.equal(mock.requests.length, 1);
  assert.deepEqual(mock.banks.get("current").overrides, {});
});

test("a new local selection preserves populated remote banks and explicit extraction overrides", async t => {
  const mock = await mockHindsight(t), db = database(t);
  mock.banks.set("used", { docs: new Map([["existing", {}]]), overrides: {} });
  mock.banks.set("configured", { docs: new Map(), overrides: { retain_extraction_mode: "verbose" } });
  for (const bank of ["used", "configured"])
    await createMemoryService(options(db, mock, bank)).ensureActiveBankReady();
  assert.ok(mock.requests.every(r => r.method === "GET"));
  assert.deepEqual(mock.banks.get("configured").overrides, { retain_extraction_mode: "verbose" });
});

test("failed setup blocks retain; a reopened service reads a lost PATCH receipt before retry", async t => {
  const mock = await mockHindsight(t), db = database(t);
  const opts = options(db, mock);
  const memory = createMemoryService({ ...opts, fetch_impl: async (url, init) => {
    const res = await fetch(url, init);
    if (init.method === "PATCH") { await res.text(); throw Error("lost config response"); }
    return res;
  } });
  await assert.rejects(memory.upsertCuratedDocument(doc), code("UPSTREAM_UNAVAILABLE"));
  assert.equal(mock.banks.get("current").docs.size, 0);
  assert.equal(rows(db, "mem_hindsight_operations").length, 0);
  const retry = createMemoryService(opts);
  assert.equal((await retry.upsertCuratedDocument(doc)).status, "upserted");
  assert.deepEqual(mock.requests.map(r => r.method), ["GET", "PATCH", "GET", "POST"]);
});

test("M3-AC3 both reads target only the active bank and reject uncurated writes", async t => {
  const mock = await mockHindsight(t), db = database(t);
  const old = createMemoryService(options(db, mock, "legacy"));
  await old.upsertCuratedDocument({ ...doc, content: "legacy-only", content_version: 8 });
  const memory = createMemoryService({ ...options(db, mock), legacy_banks: ["legacy"] });
  mock.requests.length = 0;
  for (const bad of [{ source_refs: [] }, { source_refs: undefined }, { source_refs: [{}] },
    { reason: undefined }, { reason: "   " }, { category: "raw_chat" }, { category: ["confirmed_fact"] }]) {
    await assert.rejects(memory.upsertCuratedDocument({ ...doc, ...bad }), code("INVALID_ARGUMENT"));
  }
  assert.equal(mock.requests.length, 0);
  for (const fn of [memory.recallCurated, memory.recallReadOnlyForExternalBot]) {
    assert.deepEqual(await fn({ q: "legacy-only", limit: 5, bank_id: "legacy" }), []);
  }
  assert.deepEqual(mock.requests.map(r => [r.method, r.path]),
    Array(2).fill(["POST", "/v1/default/banks/current/memories/recall"]));
  await memory.upsertCuratedDocument(doc);
  assert.deepEqual(rows(db, "mem_hindsight_documents").map(r => [r.bank_id, r.document_id, r.content_version]),
    [["legacy", doc.document_id, 8], ["current", doc.document_id, 1]]);
  assert.equal((await memory.getCuratedDocumentById(doc.document_id)).content, doc.content);
  assert.deepEqual(await memory.recallCurated({ q: doc.content, category: "owner_preference", limit: 1 }), []);
  await assert.rejects(old.recallCurated({ q: "legacy-only", limit: 5 }), code("INVALID_ARGUMENT"));
  assert.throws(() => createMemoryService(options(db, mock, "legacy")), code("INVALID_ARGUMENT"));
  assert.ok(mock.requests.every(r => r.bank === "current"));
});

test("M3-AC4 replace, stale replay, transactional expiry and physical deletion", async t => {
  const mock = await mockHindsight(t), db = database(t);
  const memory = createMemoryService(options(db, mock));
  const next = { ...doc, content: "橙色防水箱", content_version: 2 };
  await Promise.all([memory.upsertCuratedDocument(doc), memory.upsertCuratedDocument(next), memory.upsertCuratedDocument(next)]);
  assert.deepEqual(mock.requests.filter(r => r.resource === "memories").map(r => [r.body.items[0].update_mode, r.body.items[0].content]),
    [["replace", doc.content], ["replace", next.content]]);
  await assert.rejects(memory.upsertCuratedDocument(doc), code("INVALID_ARGUMENT"));
  await assert.rejects(memory.upsertCuratedDocument({ ...next, reason: "conflict" }), code("INVALID_ARGUMENT"));
  assert.deepEqual(await memory.recallCurated({ q: doc.content, limit: 5 }), []);
  assert.throws(() => db.runInTransaction(tx => { memory.markSourcesExpiredInTx(tx, [ref]); throw Error("rollback"); }), /rollback/);
  assert.equal((await memory.getCuratedDocumentById(doc.document_id)).evidence_status, "active");
  db.runInTransaction(tx => memory.markSourcesExpiredInTx(tx, [{ ...ref, revision: 5 }]));
  const [hit] = await memory.recallReadOnlyForExternalBot({ q: next.content, limit: 1 });
  assert.equal(hit.content, next.content);
  assert.equal(hit.evidence_status, "expired_after_retention");
  assert.deepEqual(hit.source_refs, doc.source_refs);
  const receipt = await memory.deleteCuratedDocument(doc.document_id);
  assert.deepEqual(receipt, { bank_id: "current", document_id: doc.document_id, content_version: 2, status: "deleted" });
  assert.deepEqual(await memory.deleteCuratedDocument(doc.document_id), receipt);
  assert.deepEqual(mock.requests.filter(r => r.method === "DELETE").map(r => r.path),
    ["/v1/default/banks/current/documents/" + encodeURIComponent(doc.document_id)]);
  assert.equal(mock.banks.get("current").docs.size, 0);
  assert.equal(rows(db, "mem_hindsight_documents")[0].remote_status, "deleted");
  await assert.rejects(memory.upsertCuratedDocument(next), code("INVALID_ARGUMENT"));
});

test("M3-AC4 retry after reopen reuses the operation and reads back a lost acknowledgement", async t => {
  const mock = await mockHindsight(t);
  const dir = mkdtempSync(join(tmpdir(), "m3-retry-")), path = join(dir, "state.sqlite3");
  let db = openStateDb(path);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const getOps = () => rows(db, "mem_hindsight_operations");
  let memory = createMemoryService(options(db, mock));
  mock.intercept = (r, reply) => { if (r.resource === "memories") { reply(503, {}); return true; } };
  await assert.rejects(memory.upsertCuratedDocument(doc), code("UPSTREAM_UNAVAILABLE"));
  const original = getOps()[0];
  assert.equal(original.status, "failed");
  assert.match(original.last_error, /503/);
  assert.equal(memory.getBankStatus().document_count, 0);
  db.close();
  db = openStateDb(path);
  mock.intercept = null;
  let lose = true;
  memory = createMemoryService({ ...options(db, mock), fetch_impl: async (url, init) => {
    const res = await fetch(url, init);
    if (lose && init.method === "POST") { lose = false; await res.text(); throw Error("lost response"); }
    return res;
  } });
  await assert.rejects(memory.upsertCuratedDocument(doc), code("UPSTREAM_UNAVAILABLE"));
  assert.equal(mock.banks.get("current").docs.size, 1);
  const start = mock.requests.length;
  assert.equal((await memory.upsertCuratedDocument(doc)).status, "upserted");
  assert.deepEqual(mock.requests.slice(start).map(r => r.method), ["GET"]);
  assert.deepEqual(getOps().map(r => [r.op_id, r.status, r.last_error]), [[original.op_id, "succeeded", null]]);
  mock.intercept = (r, reply) => { if (r.method === "DELETE") { reply(503, {}); return true; } };
  await assert.rejects(memory.deleteCuratedDocument(doc.document_id), code("UPSTREAM_UNAVAILABLE"));
  mock.intercept = null;
  assert.equal((await memory.deleteCuratedDocument(doc.document_id)).status, "deleted");
  assert.deepEqual(getOps().map(r => [r.op_type, r.status]), [["upsert", "succeeded"], ["delete", "succeeded"]]);
});

test("shared state fences in-flight operations, preserves purge during HTTP and recovers abandoned claims", async t => {
  const mock = await mockHindsight(t), db = database(t), clock = new FakeClock();
  const opts = { ...options(db, mock), clock };
  const a = createMemoryService(opts), b = createMemoryService(opts);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  mock.intercept = async r => { if (r.method === "POST") { started.resolve(); await release.promise; } };
  const pending = a.upsertCuratedDocument(doc);
  await started.promise;
  try {
    await assert.rejects(b.deleteCuratedDocument(doc.document_id), code("SESSION_BUSY"));
    assert.throws(() => createMemoryService({ ...opts, active_bank: "rotated" }), code("SESSION_BUSY"));
    db.runInTransaction(tx => b.markSourcesExpiredInTx(tx, [ref]));
  } finally { release.resolve(); }
  await pending;
  assert.equal((await a.getCuratedDocumentById(doc.document_id)).evidence_status, "expired_after_retention");
  // Simulate a process exit after remote success but before the local transaction commits.
  db.runInTransaction(tx => {
    tx.exec("UPDATE mem_hindsight_operations SET status='running', attempt_id='dead', lease_until='2026-12-12T00:04:00.000Z'");
    tx.exec("UPDATE mem_hindsight_documents SET remote_status='pending_upsert'");
  });
  await assert.rejects(b.upsertCuratedDocument(doc), code("SESSION_BUSY"));
  clock.advance(240000);
  await b.upsertCuratedDocument(doc);
  assert.equal(rows(db, "mem_hindsight_operations")[0].status, "succeeded");
  const later = { ...doc, document_id: "later" };
  await a.upsertCuratedDocument(later);
  assert.equal((await a.getCuratedDocumentById("later")).evidence_status, "expired_after_retention");
});

test("Hindsight wire supports append and verifies config and protocol receipts", async t => {
  const mock = await mockHindsight(t);
  const client = new HindsightClient(mock.url, "wire");
  await client.configureChunks();
  await client.retain(doc, "replace");
  await client.retain({ ...doc, content: "更多" }, "append");
  assert.equal((await client.document(doc.document_id)).content, doc.content + "\n更多");
  mock.intercept = (_r, reply) => { reply(200, { bank_id: "wire", config: { retain_extraction_mode: "concise" } }); return true; };
  await assert.rejects(client.configureChunks(), code("UPSTREAM_UNAVAILABLE"));
  await assert.rejects(client.retain(doc, "replace"), code("UPSTREAM_UNAVAILABLE"));
});

test("recall resolves current tracked documents and detects differing remote text", async t => {
  const mock = await mockHindsight(t), db = database(t);
  const memory = createMemoryService(options(db, mock));
  await memory.upsertCuratedDocument({ ...doc, content_version: 2 });
  const fact = { id: "f", document_id: doc.document_id, text: "extracted fact", metadata: { content_version: "2" } };
  mock.intercept = (r, reply) => {
    if (r.id !== "recall") return;
    reply(200, { results: [{ ...fact, document_id: "untracked" }, { ...fact, document_id: null },
      { ...fact, metadata: { content_version: "1" } }, fact, fact] });
    return true;
  };
  const start = mock.requests.length;
  assert.deepEqual((await memory.recallReadOnlyForExternalBot({ q: "合成提问", limit: 5 })).map(h => h.content), [doc.content]);
  assert.deepEqual(mock.requests.slice(start).map(r => r.method), ["POST", "GET"]);
  mock.banks.get("current").docs.get(doc.document_id).original_text = "another version";
  await assert.rejects(memory.getCuratedDocumentById(doc.document_id), code("UPSTREAM_UNAVAILABLE"));
});

test("AC5 runs only chunks by default and adds the inherited extraction mode on request", async t => {
  const mock = await mockHindsight(t);
  const report = await verifyHindsight(mock.url, () => {});
  assert.equal(report.status, "PASS");
  assert.deepEqual(report.comparison.map(r => r.effective_extraction_mode), ["chunks"]);
  assert.equal(mock.banks.size, 1);
  const compared = await verifyHindsight(mock.url, () => {}, { compareDefault: true });
  assert.deepEqual(compared.comparison.map(r => [r.effective_extraction_mode, r.revisions.length, r.physical_delete]),
    [["chunks", 2, true], ["concise", 2, true]]);
  assert.equal(mock.banks.size, 3);
  for (const [name, bank] of mock.banks) {
    assert.match(name, /^bf65-verify-m3-/);
    assert.equal(bank.docs.size, 0);
  }
});

test("AC5 comparison detects stale remote observations even without a document ID", async t => {
  const mock = await mockHindsight(t);
  mock.intercept = (r, reply) => {
    if (r.id !== "recall" || r.body.types) return;
    const remote = mock.banks.get(r.bank)?.docs.get("m3-location");
    if (remote?.document_metadata.content_version !== "2") return;
    reply(200, { results: [{ document_id: remote.id, text: remote.original_text }, { text: "活动原定在302教室。" }] });
    return true;
  };
  await assert.rejects(verifyHindsight(mock.url, () => {}), /Old value still recalled/);
});
