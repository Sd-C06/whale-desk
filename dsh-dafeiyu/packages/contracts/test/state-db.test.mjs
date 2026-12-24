import assert from "node:assert/strict";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DafeiyuError, openStateDb } from "@dafeiyu/contracts";

function fileDb(t) {
  const dir = mkdtempSync(join(tmpdir(), "m0c-state-"));
  const file = join(dir, "state.sqlite3");
  const db = openStateDb(file);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  return { db, file };
}
test("M0C-AC4: WAL, commit, exception rollback, nested and expired transaction handles", async t => {
  const { db } = fileDb(t);
  db.runInTransaction(tx => {
    assert.equal(tx.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
    assert.equal(tx.prepare("PRAGMA busy_timeout").get().timeout, 5000);
    assert.equal(tx.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
    tx.exec("CREATE TABLE items(id INTEGER PRIMARY KEY); INSERT INTO items VALUES(1)");
  });
  const ids = () => db.runInTransaction(tx => tx.prepare("SELECT id FROM items ORDER BY id").all().map(r => r.id));
  const insert = tx => tx.exec("INSERT INTO items VALUES(2)");
  assert.throws(() => db.runInTransaction(tx => { insert(tx); throw Error("abort"); }), /abort/);
  assert.throws(() => db.runInTransaction(tx => { insert(tx); db.runInTransaction(() => {}); }), /Nested/);
  assert.throws(() => db.runInTransaction(tx => { insert(tx); tx.exec("COMMIT"); }), { code: "STORAGE_ERROR" });
  assert.throws(() => db.runInTransaction(tx => {
    insert(tx);
    assert.throws(() => tx.exec("INSERT OR ROLLBACK INTO items VALUES(1)"));
    tx.exec("INSERT INTO items VALUES(3)");
  }), { code: "STORAGE_ERROR" });
  assert.deepEqual(ids(), [1]);
  let expired;
  db.runInTransaction(tx => { expired = tx.prepare("INSERT INTO items VALUES(2)"); });
  assert.throws(() => expired.run(), { code: "STORAGE_ERROR" });
  let late;
  assert.throws(() => db.runInTransaction(async tx => {
    insert(tx);
    await Promise.resolve();
    try { insert(tx); } catch (error) { late = error; }
  }), { code: "INVALID_ARGUMENT" });
  await Promise.resolve();
  assert.ok(late instanceof DafeiyuError);
  assert.deepEqual(ids(), [1]);
});
test("M0C-AC4: module migrations are atomic and idempotent across reopen", t => {
  const { db, file } = fileDb(t);
  const v1 = { version: 1, sql: "CREATE TABLE sched_probe(id INTEGER PRIMARY KEY)" };
  const v2 = { version: 2, sql: "INSERT INTO sched_probe VALUES(2)" };
  db.applyModuleMigrations("scheduler", [v2, v1]);
  db.applyModuleMigrations("memory", [{ version: 1, sql: "CREATE TABLE mem_probe(id INTEGER)" }]);
  assert.throws(() => db.applyModuleMigrations("scheduler", [
    { version: 3, sql: "INSERT INTO sched_probe VALUES(3)" }, { version: 4, sql: "INSERT INTO missing VALUES(4)" },
  ]), { code: "STORAGE_ERROR" });
  assert.throws(() => db.applyModuleMigrations("bad", [{ version: 1, sql: 'PRAGMA main."user_version" = 7' }]), { code: "STORAGE_ERROR" });
  db.close();
  const reopened = openStateDb(file);
  try {
    reopened.applyModuleMigrations("scheduler", [v1, v2]);
    reopened.runInTransaction(tx => {
      assert.deepEqual(tx.prepare("SELECT id FROM sched_probe").all().map(r => r.id), [2]);
      const rows = tx.prepare("SELECT * FROM _module_migrations ORDER BY module_name,version").all();
      assert.deepEqual(rows.map(r => [r.module_name, r.version]), [["memory", 1], ["scheduler", 1], ["scheduler", 2]]);
      assert.ok(rows.every(r => new Date(r.applied_at).toISOString() === r.applied_at));
    });
  } finally { reopened.close(); }
});
test("M0C-AC4: two worker connections race the same migration and commit all 16 writes", async t => {
  const { db, file } = fileDb(t);
  const gate = new SharedArrayBuffer(8);
  function run(writer) {
    const w = new Worker(new URL("../test-support/state-writer.mjs", import.meta.url), { workerData: { file, gate, writer } });
    return new Promise((resolve, reject) => {
      let receipt;
      w.once("message", msg => { receipt = msg; });
      w.once("error", reject);
      w.once("exit", code => code === 0 && receipt === "committed" ? resolve() : reject(Error("worker exit " + code)));
    });
  }
  const outcomes = await Promise.allSettled([run(1), run(2)]);
  for (const result of outcomes) if (result.status === "rejected") throw result.reason;
  db.runInTransaction(tx => {
    assert.deepEqual(tx.prepare("SELECT writer, count(*) AS n FROM writes GROUP BY writer ORDER BY writer").all()
      .map(r => [r.writer, r.n]), [[1, 8], [2, 8]]);
    assert.equal(tx.prepare("SELECT count(*) AS n FROM _module_migrations WHERE module_name='concurrent'").get().n, 1);
  });
});
