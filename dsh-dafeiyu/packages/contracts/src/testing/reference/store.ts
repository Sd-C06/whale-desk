import type { SqliteTx, StateDb } from "../../state-db.js";

// Keep fake writes on the caller's SQLite transaction so real consumers can
// roll back a fake and their own tables together during isolated seam tests.
export class FakeRows<T> {
  private readonly bucket: string;
  constructor(db: StateDb, bucket: string) {
    this.bucket = bucket;
    db.applyModuleMigrations("contracts_reference", [{ version: 1, sql:
      "CREATE TABLE contracts_reference_rows (bucket TEXT, id TEXT, body TEXT NOT NULL, PRIMARY KEY(bucket, id))" }]);
  }
  get(tx: SqliteTx, id: string): T | null {
    const row = tx.prepare("SELECT body FROM contracts_reference_rows WHERE bucket=? AND id=?").get(this.bucket, id);
    return row ? JSON.parse(String(row.body)) as T : null;
  }
  list(tx: SqliteTx): T[] {
    return tx.prepare("SELECT body FROM contracts_reference_rows WHERE bucket=? ORDER BY id").all(this.bucket)
      .map(row => JSON.parse(String(row.body)) as T);
  }
  put(tx: SqliteTx, id: string, value: T): void {
    tx.prepare("INSERT INTO contracts_reference_rows VALUES (?,?,?) ON CONFLICT(bucket,id) DO UPDATE SET body=excluded.body")
      .run(this.bucket, id, JSON.stringify(value));
  }
  delete(tx: SqliteTx, id: string): void {
    tx.prepare("DELETE FROM contracts_reference_rows WHERE bucket=? AND id=?").run(this.bucket, id);
  }
}
