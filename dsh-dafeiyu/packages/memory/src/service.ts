import { assertCuratedDocument, assertInteger, assertText, DafeiyuError, invalid, type CuratedDocument,
  type CuratedHit, type MemoryService, type MemoryServiceOptions, type RecallQuery } from "@dafeiyu/contracts";
import { HindsightClient, segment } from "./client.js";
import { hashText, MemoryStore } from "./store.js";

export const createMemoryService = (opts: MemoryServiceOptions & { extraction_mode?: "chunks" | "default" }):
  MemoryService & { ensureActiveBankReady(): Promise<void> } => {
  const mode = opts.extraction_mode === undefined ? "chunks" : opts.extraction_mode;
  if (mode !== "chunks" && mode !== "default") invalid("Invalid extraction_mode");
  const client = new HindsightClient(opts.hindsight_url, opts.active_bank, opts.fetch_impl);
  const store = new MemoryStore({ ...opts }, mode);
  const writes = new Map<string, Promise<unknown>>();
  let configuring: Promise<void> | undefined;

  async function configureBank() {
    if (await client.canInitializeChunks()) {
      store.ensureActive();
      await client.configureChunks();
    }
    store.completeChunksSetup();
  }

  async function ensureActiveBankReady() {
    if (!store.needsChunksSetup()) return;
    configuring ??= configureBank().finally(() => { configuring = undefined; });
    await configuring;
  }

  async function write(id: string, doc?: CuratedDocument) {
    segment(id);
    const previous = writes.get(id);
    const result = (previous ?? Promise.resolve()).catch(() => {}).then(async () => {
      // Bank setup can span several HTTP deadlines. Start the document lease only when ready to deliver.
      if (doc) await ensureActiveBankReady();
      const claim = store.begin(id, doc);
      if (!claim.attempt) return claim.receipt;
      try {
        // On a lost acknowledgement, check the same bank and document before repeating extraction or deletion.
        const remote = claim.retry ? await client.document(id) : null;
        if (doc) {
          if (remote?.version !== String(doc.content_version) || remote?.content !== doc.content || remote?.category !== doc.category)
            await client.retain(doc, "replace");
        } else if (!claim.retry || remote) await client.delete(id);
      } catch (error) {
        store.finish(claim, error instanceof Error ? error.message : "Hindsight request failed");
        throw error;
      }
      store.finish(claim);
      return claim.receipt;
    });
    writes.set(id, result);
    try { return await result; }
    finally { if (writes.get(id) === result) writes.delete(id); }
  }

  async function read(id: string): Promise<CuratedHit | null> {
    segment(id);
    if (!store.current(id)) return null;
    const remote = await client.document(id);
    const latest = store.current(id);
    if (!remote || !latest) return null;
    const { content_hash, ...tracked } = latest;
    if (hashText(remote.content) !== content_hash)
      throw new DafeiyuError("UPSTREAM_UNAVAILABLE", "Hindsight document content differs from its tracked version", true);
    return { ...tracked, content: remote.content };
  }

  async function recall(query: RecallQuery) {
    assertText(query.q, "q");
    assertInteger(query.limit, "limit", 1);
    store.ensureActive();
    const facts = await client.recall(query);
    store.ensureActive();
    const seen = new Set<string>();
    const hits: CuratedHit[] = [];
    for (const fact of facts) {
      if (seen.has(fact.id)) continue;
      const current = store.current(fact.id);
      if (!current || (query.category && current.category !== query.category) ||
          (fact.version != null && String(current.content_version) !== fact.version)) continue;
      const hit = await read(fact.id);
      if (hit && hit.content_version === current.content_version) {
        seen.add(hit.document_id);
        hits.push(hit);
        if (hits.length >= query.limit) break;
      }
    }
    return hits;
  }

  return {
    ensureActiveBankReady,
    async upsertCuratedDocument(doc) {
      assertCuratedDocument(doc);
      if (typeof doc.category !== "string" || doc.source_refs.findIndex(ref => !ref) >= 0) invalid("Invalid curated document");
      return write(doc.document_id, structuredClone(doc));
    },
    deleteCuratedDocument: id => write(id),
    getCuratedDocumentById: read,
    recallCurated: recall,
    recallReadOnlyForExternalBot: recall,
    getBankStatus: () => store.status(),
    markSourcesExpiredInTx: (tx, refs) => store.expire(tx, refs),
  };
};
