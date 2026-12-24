import { isDeepStrictEqual } from "node:util";
import { assertCuratedDocument, assertInteger, assertText, invalid,
  type CuratedDocument, type CuratedHit, type MemoryReceipt, type MemoryService, type RecallQuery,
  type SourceRef, type SqliteTx, type StateDb } from "../../index.js";
import { FakeRows } from "./store.js";

export function referencesAny(source: SourceRef, expired: SourceRef[]): boolean {
  return expired.some(r => r.namespace === source.namespace && r.record_id === source.record_id);
}
export class InMemoryMemoryReferenceFake implements MemoryService {
  private readonly db: StateDb;
  private readonly bank: string;
  private readonly legacy: string[];
  private readonly docs: FakeRows<CuratedHit>;
  constructor(opts: { state_db: StateDb; active_bank: string; legacy_banks?: string[] }) {
    this.db = opts.state_db;
    this.bank = opts.active_bank;
    this.legacy = [...(opts.legacy_banks ?? [])];
    assertText(this.bank, "active_bank");
    if (this.legacy.includes(this.bank)) invalid("Active bank must be separate from legacy banks");
    this.docs = new FakeRows(this.db, "memory:" + this.bank);
  }
  async upsertCuratedDocument(doc: CuratedDocument): Promise<MemoryReceipt> {
    assertCuratedDocument(doc);
    return this.db.runInTransaction(tx => {
      const previous = this.docs.get(tx, doc.document_id);
      const hit: CuratedHit = { ...doc, bank_id: this.bank, evidence_status: "active" };
      if (previous && doc.content_version < previous.content_version) invalid("Stale document version");
      if (previous && doc.content_version === previous.content_version) {
        const { bank_id: _bank, evidence_status: _status, ...content } = previous;
        if (!isDeepStrictEqual(doc, content)) invalid("Conflicting document version");
      } else this.docs.put(tx, doc.document_id, hit);
      return { bank_id: this.bank, document_id: doc.document_id, content_version: doc.content_version, status: "upserted" };
    });
  }
  async deleteCuratedDocument(id: string): Promise<MemoryReceipt> {
    return this.db.runInTransaction(tx => {
      const previous = this.docs.get(tx, id);
      this.docs.delete(tx, id);
      return { bank_id: this.bank, document_id: id, content_version: previous?.content_version ?? 0, status: "deleted" };
    });
  }
  async recallCurated(query: RecallQuery) {
    assertText(query.q, "q");
    assertInteger(query.limit, "limit", 1);
    return this.db.runInTransaction(tx => this.docs.list(tx).filter(d =>
      (!query.category || d.category === query.category) && d.content.includes(query.q)).slice(0, query.limit));
  }
  async getCuratedDocumentById(id: string) { return this.db.runInTransaction(tx => this.docs.get(tx, id)); }
  recallReadOnlyForExternalBot(query: RecallQuery) { return this.recallCurated(query); }
  getBankStatus() {
    return { active_bank: this.bank, legacy_banks: [...this.legacy],
      document_count: this.db.runInTransaction(tx => this.docs.list(tx).length) };
  }
  markSourcesExpiredInTx(tx: SqliteTx, refs: SourceRef[]) {
    for (const d of this.docs.list(tx)) {
      if (d.source_refs.some(s => referencesAny(s, refs))) this.docs.put(tx, d.document_id, { ...d, evidence_status: "expired_after_retention" });
    }
  }
}
