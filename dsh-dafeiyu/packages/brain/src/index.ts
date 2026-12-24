import { nowUtcIso, systemClock, type BrainServiceOptions, type LedgerQueryService, type BrainProcessor } from "@dafeiyu/contracts";
import { createLedger } from "./ledger.js";
import { migrations } from "./migrations.js";
import { extract } from "./extractor.js";
import { merge, commit } from "./merger.js";
import { flushMarkdown } from "./markdown-projector.js";
import { limits, resetThread, threadStatus } from "./coord-thread.js";
import { candidate } from "./store.js";
export { createProcessingRunner } from "./runner.js";
export { processingSystemPrompts } from "./prompts.js";

export function createBrainService(opts: BrainServiceOptions): {
  ledger: LedgerQueryService & Required<Pick<LedgerQueryService, "getCoordThreadStatus" | "resetCoordThread">>;
  processor: BrainProcessor;
} {
  const { state_db: db, llm } = opts,
    clock = opts.clock ?? systemClock;
  db.applyModuleMigrations("brain", migrations);
  const baseThresholds = limits(opts);
  const readThresholdsInTx = (tx: Parameters<Parameters<typeof db.runInTransaction>[0]>[0]) => {
    const has = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_settings'").get();
    if (!has) return baseThresholds;
    const row = tx.prepare("SELECT value_json FROM plugin_settings WHERE key='defaults'").get();
    if (!row) return baseThresholds;
    try {
      const parsed = JSON.parse(String(row.value_json)) as Record<string, unknown>;
      const max_turns = typeof parsed.coord_max_turns === "number" && Number.isSafeInteger(parsed.coord_max_turns) && parsed.coord_max_turns >= 1
        ? parsed.coord_max_turns : baseThresholds.max_turns;
      const max_prompt_tokens = typeof parsed.coord_max_prompt_tokens === "number" && Number.isSafeInteger(parsed.coord_max_prompt_tokens) && parsed.coord_max_prompt_tokens >= 2000
        ? parsed.coord_max_prompt_tokens : baseThresholds.max_prompt_tokens;
      return { max_turns, max_prompt_tokens };
    } catch { return baseThresholds; }
  };
  const at = nowUtcIso(clock);
  db.runInTransaction(tx => tx.prepare("INSERT OR IGNORE INTO brain_coord_thread_state(id,rolled_at,updated_at) VALUES(1,?,?)").run(at, at));
  return {
    ledger: { ...createLedger(db, clock),
      getCoordThreadStatus: () => db.runInTransaction(tx => threadStatus(tx, readThresholdsInTx(tx))),
      resetCoordThread: () => db.runInTransaction(tx => { resetThread(tx, nowUtcIso(clock)); return threadStatus(tx, readThresholdsInTx(tx)); }),
    },
    processor: {
      extractGroupNotes: (plan, records, budget, options) => extract(db, llm, plan, records, budget, options),
      mergeGroupNotes: (notes, budget) => merge(db, llm, notes, budget, nowUtcIso(clock), db.runInTransaction(readThresholdsInTx)),
      commitChangesInTx: (tx, changes) => commit(tx, changes, nowUtcIso(clock)),
      flushMarkdownViews: () => flushMarkdown(db, opts.markdown_root),
      listConfirmedMemoriesForDelivery: (limit) =>
        db.runInTransaction((tx) =>
          tx
            .prepare(
              `SELECT * FROM brain_pending_memories
      WHERE status='confirmed' AND delivered_bank IS NULL ORDER BY decided_at,candidate_id LIMIT ?`,
            )
            .all(limit)
            .map((r) => {
              const m = candidate(r);
              return {
                document_id: m.candidate_id,
                content_version: 1,
                category: m.category,
                content: m.content,
                reason: m.reason,
                source_refs: m.source_refs,
              };
            }),
        ),
      markMemoryDeliveredInTx: (tx, r) => {
        if (r.status === "upserted" && r.content_version === 1)
          tx.prepare(
            "UPDATE brain_pending_memories SET delivered_bank=? WHERE status='confirmed' AND candidate_id=? AND delivered_bank IS NULL",
          ).run(r.bank_id, r.document_id);
      },
    },
  };
}
