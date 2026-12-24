import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  assertCanonicalMessage, assertCaptureGap, assertInteger, assertUtcIso, computeLegacyQqRecordId, computeLegacyWechatRecordId,
  DafeiyuError, encodeScopeKey, isWechatScreenOcr, nowUtcIso, systemClock,
  type ArchivedRecord, type ArchiveChangeItem, type ArchiveService, type ArchiveServiceOptions, type CanonicalMessageInput,
  type CaptureGapInput, type CaptureGapRecord, type Clock, type IngestResult, type SearchQuery, type VerifySourceResult,
} from "@dafeiyu/contracts";
import { appendChange, openArchive, readRecord, sourceRef, storage, transaction } from "./schema.js";
import { readConversationCatalog, recordName } from "./conversation-names.js";
import { SearchIndex } from "./search-index.js";
import { purge, setAttachmentRefs } from "./retention.js";
import { ingestPhone, listPhone, notificationAccounts, notificationPage, phoneStats, reconcilePhone } from "./phone-notifications.js";

export const OCR_RECENT_MS = 5 * 60_000;

function archiveIdentity(input: CanonicalMessageInput) {
  return {
    scope_key: encodeScopeKey(input), namespace: input.platform + "-inbox",
    record_id: input.platform === "qq" ? computeLegacyQqRecordId(input) : computeLegacyWechatRecordId(input)
  };
}

function ocrHash(record: ArchivedRecord) {
  if (record.platform !== "wechat" || !isWechatScreenOcr(record.capture_method) || !record.message_id.startsWith("observed-")) return null;
  const key: (string | number)[] = [record.sender_id ?? record.sender_name ?? "", record.text.normalize("NFC")];
  // Keep the original fingerprint for all ordinary observations and all old clients.
  if (record.ocr_occurrence && record.ocr_occurrence > 1) key.push(record.ocr_occurrence);
  return createHash("sha256").update(JSON.stringify(key)).digest("hex");
}

type Request<K extends keyof ArchiveService> = Parameters<NonNullable<ArchiveService[K]>>[0];

export class SqliteArchive implements ArchiveService {
  private db: DatabaseSync;
  private index: SearchIndex;
  private clock: Clock;
  private closed = false;
  constructor(private opts: ArchiveServiceOptions) {
    this.clock = opts.clock ?? systemClock;
    this.db = openArchive(opts);
    try { this.index = new SearchIndex(this.db, opts.fts5_enabled); }
    catch (error) { this.db.close(); throw error; }
  }

  private ensureOpen() {
    if (this.closed) throw new DafeiyuError("STORAGE_ERROR", "Archive is closed", false);
  }
  private find(ns: string, id: string) {
    return this.db.prepare("SELECT *,id AS record_id FROM records WHERE namespace=? AND id=?").get(ns, id);
  }
  private tombstone(ns: string, id: string) {
    return this.db.prepare("SELECT * FROM purge_tombstones WHERE namespace=? AND record_id=?").get(ns, id);
  }
  private save(r: ArchivedRecord, hash: string | null) {
    const result = this.db.prepare(`INSERT INTO records(namespace,id,scope_key,platform,account_id,conversation_type,conversation_id,
      message_id,sender_id,sender_name,occurred_at,observed_at,archived_at,time_source,capture_method,revision,text,body_json,
      ocr_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING rowid AS docid`)
      .get(r.namespace, r.record_id, r.scope_key, r.platform, r.account_id, r.conversation_type, r.conversation_id,
        r.message_id, r.sender_id ?? null, r.sender_name ?? null, r.occurred_at, r.observed_at ?? null, r.archived_at, r.time_source,
        r.capture_method ?? null, r.revision, r.text, JSON.stringify(r), hash)!;
    setAttachmentRefs(this.db, r.namespace, r.record_id, this.opts.attachments_root, (r as ArchivedRecord & { attachments?: unknown }).attachments);
    if (hash) {
      this.db.prepare(`INSERT INTO ocr_dedup_fingerprints(scope_key,content_hash,first_record_id,last_seen_at) VALUES(?,?,?,?)
        ON CONFLICT(scope_key,content_hash) DO UPDATE SET first_record_id=excluded.first_record_id,last_seen_at=excluded.last_seen_at
        WHERE purged=0 AND excluded.last_seen_at>=last_seen_at`).run(r.scope_key, hash, r.record_id, r.observed_at ?? r.occurred_at);
    }
    appendChange(this.db, Number(result.docid), "created", r.archived_at);
    if (r.platform === "wechat" && isWechatScreenOcr(r.capture_method)) reconcilePhone(this.db, r);
  }

  ingestPhoneNotification(input: Request<"ingestPhoneNotification">) {
    this.ensureOpen();
    return transaction(this.db, true, () => ingestPhone(this.db, input, nowUtcIso(this.clock)));
  }
  listPhoneNotifications(opts: Request<"listPhoneNotifications"> = {}) {
    this.ensureOpen();
    return storage(() => listPhone(this.db, opts));
  }
  phoneNotificationStats(receiver_account_ref?: string) {
    this.ensureOpen();
    return storage(() => phoneStats(this.db, receiver_account_ref));
  }

  phoneNotificationAccounts() {
    this.ensureOpen();
    return storage(() => notificationAccounts(this.db));
  }
  pagePhoneNotifications(opts: Request<"pagePhoneNotifications"> = {}) {
    this.ensureOpen();
    return transaction(this.db, false, () => notificationPage(this.db, opts));
  }
  lastPhoneNotificationAt() {
    this.ensureOpen();
    return storage(() => this.db.prepare("SELECT max(archived_at) AS at FROM phone_notification_observations")
      .get()!.at as string | null);
  }
  lastWechatObservation(account_id: string) {
    this.ensureOpen();
    return storage(() => this.db.prepare(`SELECT observed_at FROM records
      WHERE platform='wechat' AND deleted_at IS NULL AND account_id=? AND observed_at IS NOT NULL
        AND capture_method IN ('rapidocr-screen','wxocr-screen')
      ORDER BY coalesce(observed_at,occurred_at) DESC LIMIT 1`).get(account_id)?.observed_at as string | undefined ?? null);
  }

  ingestMessage(input: CanonicalMessageInput): IngestResult {
    this.ensureOpen();
    assertCanonicalMessage(input);
    const id = archiveIdentity(input);
    const archived_at = nowUtcIso(this.clock);
    const time_source = input.time_source ?? "platform";
    const record: ArchivedRecord = {
      ...input, ...id, revision: 1, archived_at, time_source,
      ...(input.platform === "wechat" && isWechatScreenOcr(input.capture_method) && time_source === "observed"
        ? { needs_review: true } : {}),
      observed_at: input.observed_at ?? (time_source === "observed" ? input.occurred_at : null)
    };
    return transaction(this.db, true, (): IngestResult => {
      const purged = this.tombstone(id.namespace, id.record_id);
      if (purged) return { status: "ignored_purged", source_ref: sourceRef(purged) };
      const live = this.find(id.namespace, id.record_id);
      if (live) return { status: "duplicate", source_ref: sourceRef(live) };
      const hash = ocrHash(record);
      if (hash) {
        const previous = this.db.prepare("SELECT * FROM ocr_dedup_fingerprints WHERE scope_key=? AND content_hash=?").get(id.scope_key, hash);
        const seenAt = record.observed_at ?? record.occurred_at;
        const elapsed = previous ? Date.parse(seenAt) - Date.parse(String(previous.last_seen_at)) : Infinity;
        if (previous && (previous.purged || Math.abs(elapsed) <= OCR_RECENT_MS)) {
          const first = String(previous.first_record_id);
          const row = this.tombstone(id.namespace, first) ?? this.find(id.namespace, first);
          if (row) {
            this.db.prepare("UPDATE ocr_dedup_fingerprints SET last_seen_at=max(last_seen_at,?) WHERE scope_key=? AND content_hash=?")
              .run(seenAt, id.scope_key, hash);
            return { status: "ignored_ocr_duplicate", source_ref: sourceRef(row) };
          }
        }
        // A delayed adapter batch can contain older observations after a newer
        // window was opened. Check its capture time against the retained originals.
        if (elapsed < -OCR_RECENT_MS) {
          const time = Date.parse(seenAt);
          const prior = this.db.prepare(`SELECT *,id AS record_id FROM records WHERE scope_key=? AND ocr_hash=?
            AND coalesce(observed_at,occurred_at) BETWEEN ? AND ? ORDER BY coalesce(observed_at,occurred_at),id LIMIT 1`)
            .get(id.scope_key, hash, new Date(time - OCR_RECENT_MS).toISOString(), new Date(time + OCR_RECENT_MS).toISOString());
          if (prior) return { status: "ignored_ocr_duplicate", source_ref: sourceRef(prior) };
        }
      }
      this.save(record, hash);
      this.index.sync();
      return { status: "created", source_ref: sourceRef(this.find(id.namespace, id.record_id)!) };
    });
  }

  recordCaptureGap(input: CaptureGapInput): CaptureGapRecord {
    this.ensureOpen(); assertCaptureGap(input);
    return transaction(this.db, true, () => {
      // The adapter retries the same closed interval if the gateway receipt was lost.
      if (input.platform === "qq" && input.reason === "onebot_6201_disconnected" && input.scope_key === undefined) {
        const prior = this.db.prepare(`SELECT gap_id,created_at FROM capture_gaps WHERE platform='qq' AND scope_key IS NULL
          AND account_id=? AND reason=? AND gap_start_at=? AND gap_end_at=? AND detail IS ? LIMIT 1`)
          .get(input.account_id, input.reason, input.gap_start_at, input.gap_end_at, input.detail ?? null);
        if (prior) return { ...input, gap_id: String(prior.gap_id), created_at: String(prior.created_at) };
      }
      const gap = { ...input, gap_id: randomUUID(), created_at: nowUtcIso(this.clock) };
      this.db.prepare("INSERT INTO capture_gaps VALUES(?,?,?,?,?,?,?,?,?)").run(gap.gap_id, gap.scope_key ?? null,
        gap.platform, gap.account_id, gap.gap_start_at, gap.gap_end_at, gap.reason, gap.detail ?? null, gap.created_at);
      return gap;
    });
  }
  listCaptureGaps({ scope_key, since_iso, limit }: Request<"listCaptureGaps">): CaptureGapRecord[] {
    this.ensureOpen();
    if (limit !== undefined) assertInteger(limit, "limit");
    if (since_iso !== undefined) assertUtcIso(since_iso);
    const rows = storage(() => this.db.prepare(`SELECT * FROM capture_gaps WHERE (? IS NULL OR scope_key=?) AND (? IS NULL OR gap_end_at>=?)
      ORDER BY created_at DESC,rowid DESC LIMIT ?`).all(scope_key ?? null, scope_key ?? null, since_iso ?? null, since_iso ?? null, limit ?? -1));
    return rows.map(row => {
      const gap = { ...row };
      if (gap.scope_key === null) delete gap.scope_key;
      if (gap.detail === null) delete gap.detail;
      return gap as unknown as CaptureGapRecord;
    });
  }
  listConversationNames(keys: string[]) {
    this.ensureOpen();
    return storage(() => readConversationCatalog(this.db, keys));
  }
  pullChanges({ namespaces, after_seq, limit }: Request<"pullChanges">) {
    this.ensureOpen(); assertInteger(after_seq, "after_seq"); assertInteger(limit, "limit", 1);
    const args: SQLInputValue[] = [after_seq];
    let where = "c.seq>?";
    if (namespaces !== undefined) { where += " AND c.namespace IN (SELECT value FROM json_each(?))"; args.push(JSON.stringify(namespaces)); }
    const rows = storage(() => this.db.prepare(`SELECT c.seq,c.namespace,c.record_id,c.revision,c.scope_key,c.op,c.occurred_at,c.archived_at,c.time_source,
      ${recordName} AS name FROM record_changes c LEFT JOIN records r ON r.namespace=c.namespace AND r.id=c.record_id
      AND r.deleted_at IS NULL WHERE ` + where + " ORDER BY seq LIMIT ?").all(...args, limit + 1));
    const items = rows.slice(0, limit).map(({ name, ...row }) => ({ ...row, ...(name ? { display_name: name } : {}) }) as unknown as ArchiveChangeItem);
    return { items, next_after_seq: items.at(-1)?.seq ?? after_seq, has_more: rows.length > limit };
  }
  getRecord(namespace: string, record_id: string) {
    this.ensureOpen();
    return storage(() => {
      const row = this.find(namespace, record_id);
      return row && row.deleted_at === null ? readRecord(row) : null;
    });
  }

  verifyRecordById({ namespace, record_id, expected_revision, context_window = 0 }: Request<"verifyRecordById">): VerifySourceResult {
    if (this.closed) return { status: "unavailable", record: null };
    assertInteger(context_window, "context_window");
    try {
      return transaction(this.db, false, (): VerifySourceResult => {
        const row = this.find(namespace, record_id);
        if (!row) return { status: this.tombstone(namespace, record_id) ? "expired_after_retention" : "not_found", record: null };
        if (row.deleted_at !== null) return { status: "deleted", record: null };
        const record = readRecord(row);
        const adjacent = (before: boolean) => {
          const order = before ? "DESC" : "ASC";
          return this.db.prepare(`SELECT body_json FROM records WHERE deleted_at IS NULL AND scope_key=?
            AND (occurred_at,id) ` + (before ? "<" : ">") + ` (?,?) ORDER BY occurred_at ${order},id ${order} LIMIT ?`)
            .all(record.scope_key, record.occurred_at, record.record_id, context_window).map(readRecord);
        };
        return {
          status: expected_revision !== undefined && expected_revision !== record.revision ? "found_revised" : "found_exact",
          record, context: context_window ? [...adjacent(true).reverse(), ...adjacent(false)] : []
        };
      });
    } catch { return { status: "unavailable", record: null }; }
  }
  searchRecords(query: SearchQuery) { this.ensureOpen(); return this.index.search(query); }
  runRetentionPurge(opts: Request<"runRetentionPurge">) {
    this.ensureOpen();
    return storage(() => purge(this.db, this.index, this.opts.attachments_root, this.clock, opts));
  }
  close() { if (!this.closed) storage(() => this.db.close()); this.closed = true; }
}
