import {
  assertInteger,
  assertUtcIso,
  DafeiyuError,
  systemClock,
  type ArchivedRecord,
  type DueConversationPlan,
  type GroupNotes,
  type LedgerQueryService,
  type ProcessingRunner,
  type ProcessingRunnerOptions,
  type RunnerTickReport,
} from "@dafeiyu/contracts";
import { setTimeout as delay } from "node:timers/promises";

const recordsPerPrompt = 128,
  messageBytesPerPrompt = 8192,
  concurrentClaims = 24;
type Chunk = { records: ArchivedRecord[]; count: number; through: number };
type Progress = { plan: DueConversationPlan; through: number; consumed: number; notes: GroupNotes[] };

// Keep the due snapshot fixed while paging. A busy group can finish multiple
// model-sized chunks in one tick without waiting another scheduling interval.
function* chunks(opts: ProcessingRunnerOptions, plan: DueConversationPlan, aliases: Map<string, string>) {
  let cursor = plan.after_seq,
    through = plan.after_seq,
    consumed = 0;
  let chunk: Chunk = { records: [], count: 0, through };
  let messageBytes = 0;
  while (cursor < plan.through_seq) {
    const page = opts.archive.pullChanges({ after_seq: cursor, limit: 256 });
    if (!page.items.length || page.next_after_seq <= cursor)
      throw Error("Archive ended before the claimed watermark");
    // An alias can bring a historical backfill and live pending work into the same sequence range.
    const pending = opts.scheduler.listPendingSequences?.(plan.scope_key, cursor, Math.min(page.next_after_seq, plan.through_seq));
    const scheduled = pending && new Set(pending);
    for (const item of page.items) {
      if (item.seq > plan.through_seq) break;
      if (item.op !== "created" && item.op !== "revised") continue;
      if (scheduled) {
        if (!scheduled.has(item.seq)) continue;
      } else {
        let key = aliases.get(item.scope_key);
        if (!key) {
          key = opts.scheduler.resolveCanonicalScopeKey(item.scope_key);
          aliases.set(item.scope_key, key);
        }
        if (key !== plan.scope_key) continue;
      }
      let r = opts.archive.getRecord(item.namespace, item.record_id);
      if (!r) {
        const check = opts.archive.verifyRecordById({
          namespace: item.namespace,
          record_id: item.record_id,
          expected_revision: item.revision,
        });
        if (check.status === "found_exact" || check.status === "found_revised") r = check.record;
        else if (check.status !== "deleted" && check.status !== "expired_after_retention")
          throw Error("Cannot read claimed archive record: " + check.status);
      }
      // Bound the variable payload of bulky messages while packing short chat more densely.
      const bytes = r ? Buffer.byteLength(JSON.stringify([r.sender_name, r.text])) : 0;
      if (chunk.count && (chunk.count >= recordsPerPrompt || messageBytes + bytes > messageBytesPerPrompt)) {
        yield chunk;
        chunk = { records: [], count: 0, through };
        messageBytes = 0;
      }
      if (r) chunk.records.push(r);
      messageBytes += bytes;
      chunk.count++;
      consumed++;
      through = chunk.through = item.seq;
    }
    cursor = page.next_after_seq;
  }
  if (consumed !== plan.policy.backlog_count || (!opts.scheduler.listPendingSequences && through !== plan.through_seq))
    throw Error("Claimed archive coverage is incomplete");
  if (chunk.count) {
    chunk.through = plan.through_seq;
    yield chunk;
  }
}
export function createProcessingRunner(opts: ProcessingRunnerOptions & { ledger?: LedgerQueryService }): ProcessingRunner {
  const { state_db: db, scheduler, archive, processor, memory } = opts;
  const window = opts.micro_batch_window_ms ?? 12_000;
  assertInteger(window, "micro_batch_window_ms");
  function sync() {
    let cursor = scheduler.getArchiveCursorSeq();
    for (;;) {
      const page = archive.pullChanges({ after_seq: cursor, limit: 256 });
      if (!page.items.length) return cursor;
      const next = db.runInTransaction((tx) => {
        const expired = page.items.filter(item => item.op === "purged");
        if (expired.length) {
          opts.ledger?.markSourcesExpiredInTx(tx, expired);
          memory.markSourcesExpiredInTx(tx, expired);
        }
        return scheduler.syncWatermarksInTx(tx, page.items);
      }).archive_cursor_seq;
      if (next <= cursor) throw Error("Archive change cursor stalled");
      cursor = next;
      if (!page.has_more) return cursor;
    }
  }
  async function tick(at: string): Promise<RunnerTickReport> {
    assertUtcIso(at);
    const report: RunnerTickReport = {
      archive_cursor_seq: sync(),
      claimed_count: 0,
      processed_count: 0,
      pending_event_ids: [],
    };
    const claimed = new Map<string, DueConversationPlan>(),
      pending: Progress[] = [];
    const aliases = new Map<string, string>();
    let firstNoteAt = 0;
    const failed = new Map<string, string>();
    let firstError: unknown;
    const endedAt = (start: string) => new Date(Math.max(Date.parse(start),
      (opts.clock ?? systemClock).now().getTime())).toISOString();
    function release(keys: Iterable<string>, fallback: string) {
      const policies = [...keys].map(key => scheduler.getPolicy(key));
      db.runInTransaction(tx => {
        for (const p of policies) if (p && p.status !== "idle")
          scheduler.commitProcessedSeqInTx(tx, p.scope_key, p.last_processed_seq, failed.get(p.scope_key) ?? fallback, p.backlog_count);
      });
      for (const p of policies) if (p) claimed.delete(p.scope_key);
    }
    function remainder(progress: Progress) {
      const current = scheduler.getPolicy(progress.plan.scope_key);
      if (!current || current.last_processed_seq !== progress.plan.after_seq)
        throw Error("Claimed bookmark changed during extraction");
      return current.backlog_count - progress.consumed;
    }
    // A panel edit can disable a claimed conversation while a model call is in flight.
    function stillMonitored({ plan }: Progress) {
      const policy = scheduler.getPolicy(plan.scope_key);
      if (policy && !policy.trashed && policy.allow_extract && policy.tier !== "archive_only") return true;
      if (policy && claimed.delete(plan.scope_key)) db.runInTransaction(tx =>
        scheduler.commitProcessedSeqInTx(tx, plan.scope_key, policy.last_processed_seq, at, policy.backlog_count));
      return false;
    }
    const recentContextLimit = db.runInTransaction(tx => {
      const has = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_settings'").get();
      if (!has) return 6;
      const row = tx.prepare("SELECT value_json FROM plugin_settings WHERE key='defaults'").get();
      if (!row) return 6;
      try {
        const parsed = JSON.parse(String(row.value_json)) as Record<string, unknown>;
        if (typeof parsed.recent_context_count === "number" && Number.isSafeInteger(parsed.recent_context_count) &&
            parsed.recent_context_count >= 0 && parsed.recent_context_count <= 12) {
          return parsed.recent_context_count;
        }
      } catch {}
      return 6;
    });
    async function collect(now: string) {
      const plans = scheduler.claimDueConversations(now, concurrentClaims);
      plans.forEach((p) => claimed.set(p.scope_key, p));
      report.claimed_count += plans.length;
      plansLoop: for (const plan of plans) {
        const progress: Progress = { plan, through: plan.after_seq, consumed: 0, notes: [] };
        if (!stillMonitored(progress)) continue;
        for (const chunk of chunks(opts, plan, aliases)) {
          let recentContext: ArchivedRecord[] = [];
          if (recentContextLimit > 0 && chunk.records.length && typeof archive.verifyRecordById === "function") {
            const first = chunk.records[0];
            const verified = archive.verifyRecordById({
              namespace: first.namespace,
              record_id: first.record_id,
              context_window: recentContextLimit,
            });
            if ((verified.status === "found_exact" || verified.status === "found_revised") && verified.context?.length) {
              const inChunk = new Set(chunk.records.map(r => r.namespace + "\0" + r.record_id));
              recentContext = verified.context.filter(c =>
                !inChunk.has(c.namespace + "\0" + c.record_id) &&
                (c.occurred_at < first.occurred_at || (c.occurred_at === first.occurred_at && c.record_id < first.record_id)),
              ).slice(-recentContextLimit);
            }
          }
          try {
            const note = await processor.extractGroupNotes(
              { ...plan, after_seq: progress.through, through_seq: chunk.through },
              chunk.records,
              scheduler,
              recentContext.length ? { recent_context: recentContext } : undefined,
            );
            if (!stillMonitored(progress)) continue plansLoop;
            if (note) {
              firstNoteAt ||= performance.now();
              progress.notes.push(note);
            }
          } catch (e) {
            if ((e as { code?: string } | null)?.code !== "BUDGET_EXCEEDED") {
              // Keep the claim until the micro-batch closes so a zero-delay policy cannot be billed twice.
              const failed_at = endedAt(now);
              failed.set(plan.scope_key, failed_at);
              const reason = e instanceof Error && e.message === "Incomplete model response" ? "速记输出达到上限"
                : e instanceof SyntaxError || e instanceof DafeiyuError ? "速记 JSON 或字段校验失败" : "速记调用失败";
              (report.extraction_failures ??= []).push({ through_seq: plan.through_seq, failed_at, reason });
              // SyntaxError excerpts and provider exceptions can include raw messages or credentials.
              firstError ??= e instanceof SyntaxError ? new SyntaxError(reason)
                : e instanceof DafeiyuError ? e : new Error(reason);
              continue plansLoop;
            }
            // M2 drops a rejected claim. Commit only the prefix that was already extracted.
            claimed.delete(plan.scope_key);
            break;
          }
          progress.consumed += chunk.count;
          progress.through = chunk.through;
        }
        if (progress.notes.length) pending.push(progress);
        else if (progress.consumed) {
          const remaining = remainder(progress);
          db.runInTransaction((tx) =>
            scheduler.commitProcessedSeqInTx(tx, plan.scope_key, progress.through, now, remaining),
          );
          claimed.delete(plan.scope_key);
          report.processed_count++;
        }
      }
    }
    try {
      await collect(at);
      let stamp = at;
      if (pending.length && window) {
        await delay(Math.max(0, window - (performance.now() - firstNoteAt)));
        stamp = new Date(
          Math.max(Date.parse(at) + window, (opts.clock ?? systemClock).now().getTime()),
        ).toISOString();
        report.archive_cursor_seq = sync();
        await collect(stamp);
      }
      if (failed.size) {
        release(failed.keys(), stamp);
        if (!pending.length && !report.processed_count) throw firstError;
      }
      if (pending.length) {
        let active = pending.filter(stillMonitored);
        while (active.length) {
          const changes = await processor.mergeGroupNotes(active.flatMap(p => p.notes), scheduler);
          const remaining = active.filter(stillMonitored);
          if (remaining.length !== active.length) {
            active = remaining;
            continue;
          }
          const checkpoints = active.map(p => ({ p, remaining: remainder(p) }));
          try {
            db.runInTransaction(tx => {
              processor.commitChangesInTx(tx, changes);
              for (const { p, remaining } of checkpoints)
                scheduler.commitProcessedSeqInTx(tx, p.plan.scope_key, p.through, stamp, remaining);
            });
          } catch (err) {
            if (err instanceof DafeiyuError && err.details?.coordinator_head_changed) continue;
            throw err;
          }
          report.pending_event_ids = changes.notifications.map(e => e.event_id);
          report.processed_count += active.length;
          break;
        }
        claimed.clear();
      }
    } catch (err) {
      // Return every outstanding claim through M2 without consuming a single change.
      // If the process actually terminates, M2 also resets abandoned claims on reopen.
      release(claimed.keys(), endedAt(at));
      throw err;
    }
    await processor.flushMarkdownViews();
    for (const doc of processor.listConfirmedMemoriesForDelivery(32)) {
      const receipt = await memory.upsertCuratedDocument(doc);
      if (
        receipt.status !== "upserted" ||
        receipt.document_id !== doc.document_id ||
        receipt.content_version !== doc.content_version
      )
        throw Error("Memory receipt does not match the confirmed document");
      db.runInTransaction((tx) => processor.markMemoryDeliveredInTx(tx, receipt));
    }
    return report;
  }
  let busy: Promise<RunnerTickReport> | undefined;
  return {
    tickOnce(at) {
      return (busy ??= tick(at).finally(() => {
        busy = undefined;
      }));
    },
  };
}
