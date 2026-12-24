import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { openStateDb } from "@dafeiyu/contracts";
import { createMemoryService } from "@dafeiyu/memory";
import { HindsightClient } from "../dist/client.js";

const liveOrigin = "http://127.0.0.1:18965";
const query = { q: "想参加茶艺社的复盘，该去哪里？", limit: 5 };
const source = { namespace: "m3-acceptance", record_id: "fixture-location", revision: 1 };

async function json(url, method = "GET", body, timeout = 10_000) {
  const res = await fetch(url, { method, redirect: "error", signal: AbortSignal.timeout(timeout),
    headers: body && { "content-type": "application/json" }, body: body && JSON.stringify(body) });
  assert.ok(res.ok, method + " " + new URL(url).pathname + " returned HTTP " + res.status);
  return res.json();
}

// Inspect every fact type from the single-document acceptance bank. An observation
// can carry the stale value even when it has no document_id to expose via CuratedHit.
async function rawRecall(path) {
  const response = await json(path + "/memories/recall", "POST", { query: query.q }, 180_000);
  assert.ok(Array.isArray(response.results) && response.results.every(f => typeof f.text === "string"));
  return response.results;
}

async function verifyMode(origin, name, mode, log) {
  const client = new HindsightClient(origin, name);
  const root = origin + "/v1/default/banks";
  const path = root + "/" + name;
  const found = await json(root + "?q=" + encodeURIComponent(name) + "&limit=1");
  assert.equal(found.total, 0, "Generated verification bank already exists");
  assert.deepEqual(found.banks, []);
  assert.equal((await json(path, "PUT", {})).bank_id, name);
  log({ bank: name, stage: "created", mode });
  const db = openStateDb(":memory:");
  try {
    const service = createMemoryService({ state_db: db, hindsight_url: origin, active_bank: name, extraction_mode: mode });
    await service.ensureActiveBankReady();
    const config = await json(path + "/config");
    assert.equal(config.bank_id, name);
    const effective = config.config.retain_extraction_mode;
    assert.equal(typeof effective, "string");
    if (mode === "chunks") assert.equal(effective, "chunks");
    else assert.notEqual(effective, "chunks", "Server default is already chunks; no extraction comparison is possible");
    const report = { bank: name, mode, effective_extraction_mode: effective, revisions: [] };
    const id = "m3-location";
    for (const [i, room] of ["302教室", "A101教室"].entries()) {
      const version = i + 1;
      const doc = { document_id: id, content_version: version, category: "confirmed_fact",
        content: "茶艺社活动总结会的地点定在" + room + "。",
        reason: "M3 合成验收，已确认活动地点", source_refs: [{ ...source, revision: version }] };
      const start = performance.now();
      const receipt = await service.upsertCuratedDocument(doc);
      const written = performance.now();
      assert.deepEqual(receipt, { bank_id: name, document_id: id, content_version: version, status: "upserted" });
      const hit = await service.getCuratedDocumentById(id);
      assert.equal(hit?.content, doc.content);
      assert.deepEqual(hit.source_refs, doc.source_refs);
      const remote = await client.document(id);
      assert.ok(Number.isInteger(remote?.memoryUnits) && remote.memoryUnits > 0, "No extracted memory units");
      const queryStart = performance.now();
      const facts = await rawRecall(path);
      const recallMs = Math.round(performance.now() - queryStart);
      const relevant = facts.filter(f => f.document_id === id);
      assert.ok(relevant.some(f => f.text.includes(room)), "Paraphrased query missed the expected fact");
      if (version === 2) assert.ok(facts.every(f => !f.text.includes("302")), "Old value still recalled");
      const curated = await service.recallReadOnlyForExternalBot(query);
      assert.ok(curated.some(d => d.document_id === id && d.content_version === version && d.content === doc.content));
      const sample = { version, retain_ms: Math.round(written - start), recall_ms: recallMs,
        memory_units: remote.memoryUnits, ext_hits: curated.length, recalled_facts: relevant.map(f => f.text), readback: true };
      report.revisions.push(sample);
      log({ bank: name, ...sample });
    }
    assert.equal((await service.deleteCuratedDocument(id)).status, "deleted");
    assert.equal(await client.document(id), null, "Physical document still exists");
    assert.deepEqual(await rawRecall(path), [], "Deleted facts remain in remote recall");
    assert.equal(service.getBankStatus().document_count, 0);
    return { ...report, physical_delete: true };
  } finally { db.close(); }
}

// Tests run the same flow against their loopback mock.
export async function verifyHindsight(origin = liveOrigin, log = value => console.log(JSON.stringify(value)), { compareDefault = false } = {}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/);
  assert.notEqual(Number(new URL(origin).port), 8888);
  const health = origin + "/health";
  try { await json(health); }
  catch (err) {
    if (err.cause?.code === "ECONNREFUSED")
      return { status: "NOT_RUN", probe: health, reason: "ECONNREFUSED", banks_created: 0 };
    throw err;
  }
  const version = (await json(origin + "/version")).api_version;
  assert.equal(version, "1.1.0", "Expected Hindsight API 1.1.0 before creating banks");
  const prefix = "bf65-verify-m3-" + Date.now() + "-" + randomUUID().slice(0, 8);
  const comparison = [];
  for (const mode of compareDefault ? ["chunks", "default"] : ["chunks"]) {
    const result = await verifyMode(origin, prefix + "-" + mode, mode, log);
    comparison.push(result);
    log({ bank: result.bank, mode, status: "PASS", physical_delete: result.physical_delete });
  }
  return { status: "PASS", version, comparison };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { "compare-default": { type: "boolean" } } });
  const report = await verifyHindsight(undefined, undefined, { compareDefault: values["compare-default"] });
  console.log(JSON.stringify(report, null, 2));
  if (report.status === "NOT_RUN") process.exitCode = 2;
}
