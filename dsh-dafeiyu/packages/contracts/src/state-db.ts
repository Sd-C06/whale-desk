import { DatabaseSync, constants, type SQLInputValue, type SQLOutputValue, type StatementResultingChanges } from "node:sqlite";
import { DafeiyuError, invalid } from "./errors.js";
import { nowUtcIso } from "./time.js";

type Row = Record<string, SQLOutputValue>;
export interface SqliteStatement {
  run(...params: SQLInputValue[]): StatementResultingChanges;
  get(...params: SQLInputValue[]): Row | undefined;
  all(...params: SQLInputValue[]): Row[];
}
export interface SqliteTx {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}
export interface ModuleMigration { version: number; sql: string; rebuildTable?: string }
export interface StateDb {
  runInTransaction<T>(fn: (tx: SqliteTx) => T): T;
  applyModuleMigrations(moduleName: string, migrations: readonly ModuleMigration[]): void;
  close(): void;
}

function sqlite<T>(operation: () => T): T {
  try { return operation(); }
  catch (err) {
    if (err instanceof DafeiyuError) throw err;
    const cause = err as Error & { errcode?: number };
    throw new DafeiyuError("STORAGE_ERROR", cause.message, [5, 6].includes((cause.errcode ?? 0) & 255),
      { sqlite_code: cause.errcode });
  }
}

export function openStateDb(filePath: string): StateDb {
  const db = sqlite(() => new DatabaseSync(filePath));
  let owner: symbol | undefined;
  let closed = false;
  try {
    sqlite(() => db.exec(`PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS _module_migrations (
        module_name TEXT NOT NULL, version INTEGER NOT NULL, applied_at TEXT NOT NULL,
        PRIMARY KEY (module_name, version)
      )`));
    db.setAuthorizer((action, name) => {
      if (action === constants.SQLITE_PRAGMA && name?.toLowerCase() === "user_version") return constants.SQLITE_DENY;
      if (owner && (action === constants.SQLITE_TRANSACTION || action === constants.SQLITE_SAVEPOINT)) return constants.SQLITE_DENY;
      return constants.SQLITE_OK;
    });
  } catch (error) { db.close(); throw error; }

  function runInTransaction<T>(fn: (tx: SqliteTx) => T): T {
    if (closed || owner) throw new DafeiyuError("STORAGE_ERROR", closed ? "StateDb closed" : "Nested transaction", false);
    const id = Symbol();
    function scoped<R>(operation: () => R): R {
      if (owner !== id || !db.isTransaction) throw new DafeiyuError("STORAGE_ERROR", "Transaction handle expired", false);
      return sqlite(operation);
    }
    const tx: SqliteTx = {
      exec: sql => scoped(() => db.exec(sql)),
      prepare: sql => {
        const stmt = scoped(() => db.prepare(sql));
        return {
          run: (...args) => scoped(() => stmt.run(...args)),
          all: (...args) => scoped(() => stmt.all(...args)),
          get: (...args) => scoped(() => stmt.get(...args)),
        };
      },
    };
    sqlite(() => db.exec("BEGIN IMMEDIATE"));
    owner = id;
    try {
      const value = fn(tx);
      if (value && typeof (value as { then?: unknown }).then === "function") {
        void Promise.resolve(value).catch(() => {});
        invalid("Transaction callback must be synchronous");
      }
      owner = undefined;
      sqlite(() => db.exec("COMMIT"));
      return value;
    } catch (err) {
      owner = undefined;
      if (db.isTransaction) sqlite(() => db.exec("ROLLBACK"));
      throw err;
    }
  }

  return {
    runInTransaction,
    applyModuleMigrations(moduleName, migrations) {
      if (!moduleName.trim()) invalid("Missing module name");
      const rebuild = migrations.some(m => m.rebuildTable && !sqlite(() => db.prepare(
        "SELECT 1 FROM _module_migrations WHERE module_name=? AND version=?").get(moduleName, m.version)));
      if (rebuild && owner) invalid("Cannot rebuild a table inside another transaction");
      // SQLite requires foreign_keys to be set before BEGIN. Check the replacement before committing.
      if (rebuild) sqlite(() => db.exec("PRAGMA foreign_keys=OFF"));
      try {
        runInTransaction(tx => {
          const seen = new Set<number>();
          const lookup = tx.prepare("SELECT 1 FROM _module_migrations WHERE module_name = ? AND version = ?");
          const record = tx.prepare("INSERT INTO _module_migrations VALUES (?, ?, ?)");
          for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
            const { version, sql } = migration;
            if (!Number.isSafeInteger(version) || version < 1 || seen.has(version)) invalid("Invalid or repeated migration version");
            seen.add(version);
            if (lookup.get(moduleName, version)) continue;
            const dependents = migration.rebuildTable ? tx.prepare(
              "SELECT sql FROM sqlite_schema WHERE tbl_name=? AND type IN ('index','trigger') AND sql IS NOT NULL"
            ).all(migration.rebuildTable) : [];
            tx.exec(sql);
            for (const row of dependents) tx.exec(String(row.sql));
            record.run(moduleName, version, nowUtcIso());
          }
          if (rebuild && tx.prepare("PRAGMA foreign_key_check").get()) invalid("Foreign key violation after table rebuild");
        });
      } finally {
        if (rebuild) sqlite(() => db.exec("PRAGMA foreign_keys=ON"));
      }
    },
    close() {
      if (owner) throw new DafeiyuError("STORAGE_ERROR", "Cannot close an active transaction", false);
      if (!closed) sqlite(() => db.close());
      closed = true;
    },
  };
}
