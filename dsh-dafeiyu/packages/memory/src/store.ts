import { createHash, randomUUID } from "node:crypto";
import type { SQLOutputValue } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { assertSourceRef, DafeiyuError, invalid, nowUtcIso, type CuratedDocument, type CuratedHit,
  type MemoryReceipt, type MemoryServiceOptions, type SourceRef, type SqliteTx } from "@dafeiyu/contracts";
import { segment } from "./client.js";
import { migrations } from "./migrations.js";

export const hashText = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const busy = () => new DafeiyuError("SESSION_BUSY", "A document operation is still in progress", true);
type Operation = "upsert" | "delete";
type Row = Record<string, SQLOutputValue>;
interface Claim { receipt: MemoryReceipt; attempt: string | null; op: string; retry: boolean }

// A purged archive record loses every revision. Keep only its identity, including when
// the purge wins the race against first delivery of an already-confirmed conclusion.
const expiredEvidence = `EXISTS (SELECT 1 FROM json_each(source_refs_json) ref
  JOIN mem_expired_sources x ON x.namespace=json_extract(ref.value,'$.namespace')
    AND x.record_id=json_extract(ref.value,'$.record_id'))`;

export class MemoryStore {
  readonly bank: string;
  constructor(private readonly opts: MemoryServiceOptions, extractionMode: "chunks" | "default") {
    const { state_db, active_bank, legacy_banks = [] } = opts;
    this.bank = active_bank;
    if (!Array.isArray(legacy_banks)) invalid("Expected legacy_banks array");
    legacy_banks.forEach(segment);
    state_db.applyModuleMigrations("memory", migrations);
    state_db.runInTransaction(tx => {
      const read = tx.prepare("SELECT value FROM mem_bank_state WHERE key=?");
      const previous = read.get("active_bank")?.value;
      const legacy = new Set<string>([...JSON.parse(String(read.get("legacy_banks_json")?.value ?? "[]")), ...legacy_banks]);
      if (typeof previous === "string" && active_bank !== previous) {
        if (tx.prepare("SELECT 1 FROM mem_hindsight_operations WHERE bank_id=? AND status='running' AND lease_until>?")
          .get(previous, this.now())) throw busy();
        legacy.add(previous);
      }
      if (legacy.has(active_bank)) invalid("Active bank must be separate from legacy banks");
      const write = tx.prepare(`INSERT INTO mem_bank_state(key,value,updated_at) VALUES (?,?,?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
        WHERE value<>excluded.value`);
      write.run("active_bank", active_bank, this.now());
      write.run("legacy_banks_json", JSON.stringify([...legacy]), this.now());
      if (previous !== active_bank) write.run("chunks_setup_pending", extractionMode === "chunks" ? "1" : "0", this.now());
    });
  }
  private now() { return nowUtcIso(this.opts.clock); }
  private checkBank(tx: SqliteTx) {
    if (tx.prepare("SELECT value FROM mem_bank_state WHERE key='active_bank'").get()?.value !== this.bank)
      invalid("Memory service refers to a retired bank");
  }
  private active<T>(fn: (tx: SqliteTx) => T) {
    return this.opts.state_db.runInTransaction(tx => { this.checkBank(tx); return fn(tx); });
  }
  ensureActive() { this.active(() => {}); }
  needsChunksSetup() {
    return this.active(tx => tx.prepare("SELECT value FROM mem_bank_state WHERE key='chunks_setup_pending'").get()?.value === "1");
  }
  completeChunksSetup() {
    this.active(tx => tx.prepare("UPDATE mem_bank_state SET value='0',updated_at=? WHERE key='chunks_setup_pending'").run(this.now()));
  }
  status() {
    return this.active(tx => ({
      active_bank: this.bank,
      legacy_banks: JSON.parse(String(tx.prepare("SELECT value FROM mem_bank_state WHERE key='legacy_banks_json'").get()!.value)) as string[],
      document_count: Number(tx.prepare("SELECT count(*) AS n FROM mem_hindsight_documents WHERE bank_id=? AND remote_status='upserted'").get(this.bank)!.n),
    }));
  }
  private row(tx: SqliteTx, id: string) {
    return tx.prepare("SELECT * FROM mem_hindsight_documents WHERE bank_id=? AND document_id=?").get(this.bank, id);
  }
  current(id: string) {
    return this.active(tx => {
      const row = this.row(tx, id);
      if (row?.remote_status !== "upserted") return null;
      return {
        bank_id: this.bank, document_id: id, content_version: Number(row.content_version),
        category: row.category as CuratedHit["category"], reason: String(row.reason),
        source_refs: JSON.parse(String(row.source_refs_json)) as SourceRef[],
        evidence_status: row.evidence_status as CuratedHit["evidence_status"], content_hash: String(row.content_hash),
      };
    });
  }
  private checkVersion(doc: CuratedDocument, row: Row) {
    if (doc.content_version < Number(row.content_version)) invalid("Stale document version");
    if (doc.content_version !== row.content_version) return;
    if (["deleted", "pending_delete", "failed_delete"].includes(String(row.remote_status)))
      invalid("Deleted document version cannot be replayed");
    if (row.content_hash !== hashText(doc.content) || row.category !== doc.category || row.reason !== doc.reason ||
        !isDeepStrictEqual(JSON.parse(String(row.source_refs_json)), doc.source_refs)) invalid("Conflicting document version");
  }

  begin(id: string, doc?: CuratedDocument): Claim {
    const type: Operation = doc ? "upsert" : "delete";
    return this.active(tx => {
      const now = this.now();
      const running = tx.prepare(`SELECT op_id, lease_until FROM mem_hindsight_operations
        WHERE bank_id=? AND document_id=? AND status='running'`).get(this.bank, id);
      if (running) {
        if (String(running.lease_until) > now) throw busy();
        tx.prepare(`UPDATE mem_hindsight_operations SET status='failed', last_error='Interrupted operation',
          attempt_id=NULL, lease_until=NULL, updated_at=? WHERE op_id=?`).run(now, running.op_id);
      }
      const row = this.row(tx, id);
      if (doc && row) this.checkVersion(doc, row);
      const version = doc?.content_version ?? Number(row?.content_version ?? 0);
      const receipt: MemoryReceipt = { bank_id: this.bank, document_id: id, content_version: version, status: doc ? "upserted" : "deleted" };
      const op = hashText(JSON.stringify([this.bank, id, version, type]));
      const previous = tx.prepare("SELECT status FROM mem_hindsight_operations WHERE op_id=?").get(op);
      if ((row?.remote_status === receipt.status && row.content_version === version) ||
          (!row && !doc && previous?.status === "succeeded")) {
        return { receipt, op, attempt: null, retry: false };
      }
      if (doc) {
        tx.prepare(`INSERT INTO mem_hindsight_documents
          (bank_id,document_id,content_version,category,content_hash,reason,source_refs_json,remote_status,updated_at)
          VALUES (?,?,?,?,?,?,?,'pending_upsert',?)
          ON CONFLICT(bank_id,document_id) DO UPDATE SET content_version=excluded.content_version,
          category=excluded.category,content_hash=excluded.content_hash,reason=excluded.reason,source_refs_json=excluded.source_refs_json,
          remote_status=excluded.remote_status,updated_at=excluded.updated_at`)
          .run(this.bank, id, version, doc.category, hashText(doc.content), doc.reason, JSON.stringify(doc.source_refs), now);
        tx.prepare(`UPDATE mem_hindsight_documents SET evidence_status=CASE WHEN ${expiredEvidence}
          THEN 'expired_after_retention' ELSE 'active' END WHERE bank_id=? AND document_id=?`).run(this.bank, id);
      } else {
        tx.prepare("UPDATE mem_hindsight_documents SET remote_status='pending_delete',updated_at=? WHERE bank_id=? AND document_id=?")
          .run(now, this.bank, id);
      }
      const attempt = randomUUID();
      // Outlives the client's 180-second HTTP deadline. A replacement process can recover an abandoned claim.
      const lease = new Date(Date.parse(now) + 240_000).toISOString();
      tx.prepare(`INSERT INTO mem_hindsight_operations
        (op_id,bank_id,document_id,content_version,op_type,status,created_at,updated_at,attempt_id,lease_until)
        VALUES (?,?,?,?,?,'running',?,?,?,?) ON CONFLICT(op_id) DO UPDATE SET status='running',
        updated_at=excluded.updated_at,attempt_id=excluded.attempt_id,lease_until=excluded.lease_until`)
        .run(op, this.bank, id, version, type, now, now, attempt, lease);
      return { receipt, op, attempt, retry: Boolean(previous) };
    });
  }

  finish({ receipt, attempt, op }: Claim, failure?: string) {
    this.opts.state_db.runInTransaction(tx => {
      const now = this.now();
      const result = tx.prepare(`UPDATE mem_hindsight_operations SET status=?,last_error=?,updated_at=?,attempt_id=NULL,lease_until=NULL
        WHERE op_id=? AND status='running' AND attempt_id=?`).run(failure ? "failed" : "succeeded", failure ?? null, now, op, attempt);
      if (!result.changes) throw busy();
      const state = failure ? (receipt.status === "upserted" ? "failed_upsert" : "failed_delete") : receipt.status;
      tx.prepare(`UPDATE mem_hindsight_documents SET remote_status=?,updated_at=?
        WHERE bank_id=? AND document_id=? AND content_version=?`)
        .run(state, now, receipt.bank_id, receipt.document_id, receipt.content_version);
    });
  }

  expire(tx: SqliteTx, refs: SourceRef[]) {
    this.checkBank(tx);
    if (!refs.length) return;
    const insert = tx.prepare("INSERT OR IGNORE INTO mem_expired_sources(namespace,record_id) VALUES (?,?)");
    for (const ref of refs) { assertSourceRef(ref); insert.run(ref.namespace, ref.record_id); }
    tx.prepare(`UPDATE mem_hindsight_documents SET evidence_status='expired_after_retention',updated_at=?
      WHERE bank_id=? AND evidence_status='active' AND ${expiredEvidence}`).run(this.now(), this.bank);
  }
}
