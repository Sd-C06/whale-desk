import { parentPort, workerData } from "node:worker_threads";
import { openStateDb } from "@dafeiyu/contracts";

const { file, gate, writer } = workerData;
const db = openStateDb(file);
const barrier = new Int32Array(gate);
try {
  // Both independently opened connections reach this point before either can write.
  Atomics.add(barrier, 0, 1);
  Atomics.notify(barrier, 0);
  while (Atomics.load(barrier, 0) < 2) {
    if (Atomics.wait(barrier, 0, 1, 5000) === "timed-out") throw Error("Missing second writer");
  }
  db.applyModuleMigrations("concurrent", [{ version: 1, sql: "CREATE TABLE writes(id INTEGER PRIMARY KEY, writer INTEGER)" }]);
  for (let i = 0; i < 8; i++) {
    db.runInTransaction(tx => {
      tx.prepare("INSERT INTO writes(writer) VALUES(?)").run(writer);
      if (i === 0) Atomics.wait(barrier, 1, 0, 80);
    });
  }
  parentPort.postMessage("committed");
} finally { db.close(); }
