import { createHash } from "node:crypto";
import type { SourceRef, SqliteTx } from "@dafeiyu/contracts";

export type Row = NonNullable<ReturnType<ReturnType<SqliteTx["prepare"]>["get"]>>;
export function json<T>(value: unknown): T {
  return JSON.parse(String(value)) as T;
}
export function id(prefix: string, ...parts: unknown[]) {
  return prefix + createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}
export function refsUnique(refs: SourceRef[]) {
  return [...new Map(refs.map((r) => [JSON.stringify([r.namespace, r.record_id, r.revision]), r])).values()];
}
export function dirty(tx: SqliteTx) {
  tx.prepare(
    `INSERT INTO brain_markdown_dirty VALUES ('ledger',1)
    ON CONFLICT(view_key) DO UPDATE SET generation=generation+1`,
  ).run();
}
