import {
  assertCanonicalMessage, assertCaptureGap, assertInteger, computeLegacyQqRecordId, computeLegacyWechatRecordId,
  DafeiyuError, encodeScopeKey, invalid, nowUtcIso, systemClock,
  type ArchiveChangeItem, type ArchivedRecord, type ArchiveService, type CanonicalMessageInput, type CaptureGapInput,
  type CaptureGapRecord, type Clock, type IngestResult, type SearchQuery, type SourceRef, type VerifySourceResult,
} from "../../index.js";
import { createHash, randomUUID } from "node:crypto";

function ref(r: ArchivedRecord): SourceRef {
  const { namespace, record_id, revision, scope_key, occurred_at, time_source } = r;
  return { namespace, record_id, revision, scope_key, occurred_at, time_source };
}
function key(namespace: string, id: string): string { return JSON.stringify([namespace, id]); }
function compare(a: string, b: string): number { return a === b ? 0 : a < b ? -1 : 1; }
function monthsBefore(date: Date, months: number): string {
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - months);
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, end));
  return date.toISOString();
}

export class InMemoryArchiveReferenceFake implements ArchiveService {
  private readonly records = new Map<string, ArchivedRecord>();
  private readonly tombstones = new Map<string, SourceRef>();
  private readonly deleted = new Set<string>();
  private readonly fingerprints = new Map<string, SourceRef>();
  private readonly changes: ArchiveChangeItem[] = [];
  private readonly gaps: CaptureGapRecord[] = [];
  private closed = false;
  private readonly clock: Clock;
  constructor(options: { clock?: Clock; deleted_refs?: SourceRef[]; records?: ArchivedRecord[] } = {}) {
    this.clock = options.clock ?? systemClock;
    for (const r of options.records ?? []) this.records.set(key(r.namespace, r.record_id), structuredClone(r));
    for (const r of options.deleted_refs ?? []) this.deleted.add(key(r.namespace, r.record_id));
  }
  private ensureOpen() {
    if (this.closed) throw new DafeiyuError("STORAGE_ERROR", "Archive closed", false);
  }
  private change(r: ArchivedRecord, op: ArchiveChangeItem["op"]) {
    const title = r.conversation_title?.trim();
    const display_name = (title !== r.conversation_id && title) ||
      (r.conversation_type === "private" && r.sender_id === r.conversation_id && r.sender_name?.trim());
    this.changes.push({ ...ref(r), ...(display_name ? {display_name} : {}), seq: this.changes.length + 1, op, scope_key: r.scope_key,
      occurred_at: r.occurred_at, archived_at: nowUtcIso(this.clock) });
  }
  ingestMessage(input: CanonicalMessageInput): IngestResult {
    this.ensureOpen();
    assertCanonicalMessage(input);
    const scope_key = encodeScopeKey(input);
    const namespace = input.platform + "-inbox";
    const record_id = input.platform === "qq" ? computeLegacyQqRecordId(input) : computeLegacyWechatRecordId(input);
    const id = key(namespace, record_id);
    const purged = this.tombstones.get(id);
    if (purged) return { status: "ignored_purged", source_ref: { ...purged } };
    const existing = this.records.get(id);
    if (existing) return { status: "duplicate", source_ref: ref(existing) };
    const observed = input.time_source === "observed";
    const ocr = input.platform === "wechat" && observed && /ocr/i.test(input.capture_method ?? "");
    const fingerprint = createHash("sha256").update(JSON.stringify([scope_key, input.sender_id ?? input.sender_name ?? "", input.text, input.ocr_occurrence ?? 1])).digest("hex");
    const previous = ocr && this.fingerprints.get(fingerprint);
    if (previous) return { status: "ignored_ocr_duplicate", source_ref: { ...previous } };
    const record: ArchivedRecord = { ...input, scope_key, namespace, record_id, revision: 1,
      time_source: input.time_source ?? "platform", archived_at: nowUtcIso(this.clock),
      observed_at: input.observed_at ?? (observed ? input.occurred_at : null) };
    this.records.set(id, record);
    if (ocr) this.fingerprints.set(fingerprint, ref(record));
    this.change(record, "created");
    return { status: "created", source_ref: ref(record) };
  }
  recordCaptureGap(input: CaptureGapInput): CaptureGapRecord {
    this.ensureOpen();
    assertCaptureGap(input);
    const gap = { ...input, gap_id: randomUUID(), created_at: nowUtcIso(this.clock) };
    this.gaps.push(gap);
    return { ...gap };
  }
  listCaptureGaps({ since_iso, scope_key, limit }: Parameters<ArchiveService["listCaptureGaps"]>[0]) {
    this.ensureOpen();
    return structuredClone(this.gaps.filter(g => (!scope_key || scope_key === g.scope_key)
      && (!since_iso || g.gap_end_at >= since_iso)).reverse().slice(0, limit));
  }
  pullChanges({ namespaces, after_seq, limit }: Parameters<ArchiveService["pullChanges"]>[0]) {
    this.ensureOpen();
    assertInteger(after_seq, "after_seq");
    assertInteger(limit, "limit", 1);
    const changes = this.changes.slice(after_seq).filter(c => !namespaces || namespaces.includes(c.namespace));
    const items = changes.slice(0, limit);
    return { items: structuredClone(items), next_after_seq: items.at(-1)?.seq ?? after_seq, has_more: changes.length > limit };
  }
  getRecord(namespace: string, record_id: string) {
    this.ensureOpen();
    return structuredClone(this.records.get(key(namespace, record_id)) ?? null);
  }
  verifyRecordById(req: Parameters<ArchiveService["verifyRecordById"]>[0]): VerifySourceResult {
    if (this.closed) return { status: "unavailable", record: null };
    const id = key(req.namespace, req.record_id);
    const record = this.records.get(id);
    if (!record) {
      const status = this.tombstones.has(id) ? "expired_after_retention" : this.deleted.has(id) ? "deleted" : "not_found";
      return { status, record: null };
    }
    const width = req.context_window ?? 0;
    assertInteger(width, "context_window");
    const ordered = this.sorted().filter(r => r.scope_key === record.scope_key);
    const index = ordered.indexOf(record);
    const context = width ? ordered.slice(Math.max(0, index - width), index + width + 1).filter(r => r !== record) : [];
    const revised = req.expected_revision !== undefined && req.expected_revision !== record.revision;
    return structuredClone({ status: revised ? "found_revised" : "found_exact", record, context });
  }
  private sorted() {
    return [...this.records.values()].sort((a, b) => compare(a.occurred_at, b.occurred_at) || compare(a.record_id, b.record_id));
  }
  searchRecords(query: SearchQuery) {
    this.ensureOpen();
    assertInteger(query.limit, "limit", 1);
    const matches = this.sorted().filter(r => query.scope_keys.includes(r.scope_key)
      && (!query.since_iso || r.occurred_at >= query.since_iso) && (!query.until_iso || r.occurred_at < query.until_iso)
      && (!query.q || r.text.includes(query.q)) && (!query.sender_id || r.sender_id === query.sender_id)
      && (!query.sender || [r.sender_id, r.sender_name].some(v => v?.toLowerCase().includes(query.sender!.toLowerCase()))
        || query.sender_identities?.some(i => i.platform === r.platform && i.account_id === r.account_id && i.external_sender_id === r.sender_id)));
    if (query.order === "desc") matches.reverse();
    let remaining = matches;
    if (query.cursor) {
      let tuple;
      try { tuple = JSON.parse(Buffer.from(query.cursor, "base64url").toString()); } catch { invalid("Invalid search cursor"); }
      if (!Array.isArray(tuple) || tuple.length !== 2 || !tuple.every(t => typeof t === "string")) invalid("Invalid search cursor");
      const direction = query.order === "desc" ? -1 : 1;
      remaining = matches.filter(r => direction * (compare(r.occurred_at, tuple[0]) || compare(r.record_id, tuple[1])) > 0);
    }
    const items = remaining.slice(0, query.limit);
    const last = items.at(-1);
    const next_cursor = last && remaining.length > items.length
      ? Buffer.from(JSON.stringify([last.occurred_at, last.record_id])).toString("base64url") : null;
    return { items: structuredClone(items), total_matched: matches.length, next_cursor };
  }
  runRetentionPurge({ older_than_months, dry_run }: Parameters<ArchiveService["runRetentionPurge"]>[0]) {
    this.ensureOpen();
    assertInteger(older_than_months, "older_than_months", 1);
    const cutoff = monthsBefore(new Date(this.clock.now()), older_than_months);
    const expired = [...this.records.values()].filter(r => r.archived_at <= cutoff);
    if (!dry_run) for (const record of expired) {
      const id = key(record.namespace, record.record_id);
      this.records.delete(id);
      this.tombstones.set(id, ref(record));
      this.change(record, "purged");
    }
    return { dry_run, record_count: expired.length, expired_refs: expired.map(ref) };
  }
  close() { this.closed = true; }
}
