import { randomUUID } from "node:crypto";
import {
  assertId, assertInteger, assertOutboxItem, assertOutboxOptions, assertText, assertUtcIso,
  DafeiyuError, invalid, MAX_UNKNOWN_RETRIES, newId, nowUtcIso, systemClock,
  type NotificationChannel, type OutboxClaimRequest, type OutboxInput, type OutboxItem, type OutboxResultRequest,
  type OutboxService, type OutboxServiceOptions, type OutboxStatus, type SqliteTx,
} from "@dafeiyu/contracts";
import { migrations } from "./migrations.js";
import { OwnerChannelStore } from "./owner-channel.js";

const fields = `delivery_id,event_id,version,route,binding_version,account_id,owner_id,body,status,
                available_at,expires_at,lease_token,lease_until,attempt,unknown_retry_count`;
const table = "notify_clawbot_outbox";
const leaseMs = 60_000;

function item(row: unknown): OutboxItem {
  assertOutboxItem(row);
  return { ...row };
}

export class SqliteOutbox implements OutboxService {
  readonly channels;
  private readonly db;
  private readonly clock;
  private readonly retries;
  constructor(opts: OutboxServiceOptions) {
    assertOutboxOptions(opts);
    this.db = opts.state_db;
    this.clock = opts.clock ?? systemClock;
    this.retries = opts.max_unknown_retries ?? MAX_UNKNOWN_RETRIES;
    this.db.applyModuleMigrations("gateway_notify", migrations);
    this.channels = new OwnerChannelStore(this.db, this.clock);
  }

  private clawbotNotificationsAllowed(tx: SqliteTx): boolean {
    const hasSettings = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_settings'").get();
    if (!hasSettings) return true;
    const row = tx.prepare("SELECT value_json FROM plugin_settings WHERE key='urgent_rules'").get();
    if (!row?.value_json) return true;
    try {
      const parsed = JSON.parse(String(row.value_json)) as { enabled?: boolean; channels?: { clawbot?: boolean } };
      if (parsed.enabled === false) return false;
      if (parsed.channels?.clawbot === false) return false;
      return true;
    } catch {
      return true;
    }
  }

  private proactiveClawbotAllowed(tx: SqliteTx): boolean {
    if (!this.clawbotNotificationsAllowed(tx)) return false;
    const hasSettings = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_settings'").get();
    if (!hasSettings) return true;
    const row = tx.prepare("SELECT value_json FROM plugin_settings WHERE key='soul'").get();
    if (!row?.value_json) return true;
    try {
      const parsed = JSON.parse(String(row.value_json)) as { proactive?: { enabled?: boolean; clawbot_enabled?: boolean } };
      if (!parsed.proactive) return false;
      return parsed.proactive.enabled === true && parsed.proactive.clawbot_enabled === true;
    } catch {
      return false;
    }
  }

  private refresh(tx: SqliteTx, now: string) {
    // Check both generations. A delayed enqueue of an older version must never
    // revive it, even if the newer version has already been delivered.
    tx.prepare(`UPDATE ${table} AS o SET status='expired', lease_token=NULL, lease_until=NULL, updated_at=?
      WHERE (status IN ('pending','sending','waiting_context') OR (status='unknown' AND unknown_retry_count<?)) AND (
        expires_at<=? OR EXISTS (SELECT 1 FROM notify_clawbot_bindings b WHERE b.active=1 AND
          (o.binding_version<>b.binding_version OR o.account_id<>b.account_id OR o.owner_id<>b.owner_id))
        OR EXISTS (SELECT 1 FROM ${table} newer WHERE newer.event_id=o.event_id AND newer.route=o.route
          AND newer.binding_version=o.binding_version AND newer.version>o.version))`).run(now, this.retries, now);
    tx.prepare(`UPDATE ${table} SET status='unknown', lease_token=NULL, lease_until=NULL,
      last_error_code=CASE WHEN last_error_code='clawbot_disabled' THEN 'clawbot_disabled' WHEN unknown_retry_count>=? THEN 'unknown_retry_exhausted' ELSE 'lease_expired' END,
      last_error_msg=CASE WHEN last_error_code='clawbot_disabled' THEN last_error_msg ELSE '发送租约到期，平台结果待核对' END, updated_at=?
      WHERE status='sending' AND lease_until<=?`).run(this.retries, now, now);
    // Cancel queued proactive/urgent notifications when ClawBot notification channel or urgent master switch is disabled,
    // while keeping normal owner Q&A replies ('owner-reply:%'), in-flight leased ('sending') deliveries,
    // and the ability to record a late deterministic receipt for an already-attempted lease intact.
    if (!this.clawbotNotificationsAllowed(tx)) {
      tx.prepare(`UPDATE ${table} SET status='expired', lease_token=NULL, lease_until=NULL, updated_at=?
        WHERE event_id NOT LIKE 'owner-reply:%' AND event_id NOT LIKE 'draft:%'
          AND status IN ('pending','waiting_context')`)
        .run(now);
      // Tag BOTH in-flight 'sending' AND retryable/unreported 'unknown' leases with 'clawbot_disabled' and exhaust
      // retry eligibility WITHOUT clearing lease_token/status='sending', so even if ClawBot is re-enabled before lease
      // expiry, the expired lease can NEVER be re-claimed nor resurrected via late 'waiting_context', while a late
      // deterministic 'platform_accepted'/'failed' receipt still succeeds (P1-B).
      tx.prepare(`UPDATE ${table} SET unknown_retry_count=MAX(unknown_retry_count,?),
        last_error_code='clawbot_disabled',
        last_error_msg='已关闭 ClawBot 推送，停止自动补发',
        updated_at=?
        WHERE event_id NOT LIKE 'owner-reply:%' AND event_id NOT LIKE 'draft:%'
          AND (status='sending' OR (status='unknown' AND (unknown_retry_count<? OR (last_lease IS NOT NULL AND instr(reported_leases,last_lease)=0))))`)
        .run(this.retries, now, this.retries);
    } else if (!this.proactiveClawbotAllowed(tx)) {
      tx.prepare(`UPDATE ${table} SET status='expired', lease_token=NULL, lease_until=NULL, updated_at=?
        WHERE event_id LIKE 'proactive:%'
          AND status IN ('pending','waiting_context')`)
        .run(now);
      tx.prepare(`UPDATE ${table} SET unknown_retry_count=MAX(unknown_retry_count,?),
        last_error_code='clawbot_disabled',
        last_error_msg='已关闭主动脉搏微信推送，停止自动补发',
        updated_at=?
        WHERE event_id LIKE 'proactive:%'
          AND (status='sending' OR (status='unknown' AND (unknown_retry_count<? OR (last_lease IS NOT NULL AND instr(reported_leases,last_lease)=0))))`)
        .run(this.retries, now, this.retries);
    }
  }

  enqueueInTx(tx: SqliteTx, input: OutboxInput): OutboxItem {
    const initial = { ...input, delivery_id: newId("delivery"), status: "pending", attempt: 0,
      lease_token: null, lease_until: null, unknown_retry_count: 0 };
    assertOutboxItem(initial);
    const now = nowUtcIso(this.clock);
    const { event_id, version, route, binding_version, account_id, owner_id, body, available_at, expires_at } = input;
    tx.prepare(`INSERT INTO ${table}(delivery_id,event_id,version,route,binding_version,account_id,owner_id,
      body,available_at,expires_at,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,'pending',?,?)
      ON CONFLICT(event_id,version,route,binding_version) DO NOTHING`)
      .run(initial.delivery_id,event_id,version,route,binding_version,account_id,owner_id,body,available_at,expires_at,now,now);
    this.refresh(tx, now);
    return item(tx.prepare(`SELECT ${fields} FROM ${table} WHERE event_id=? AND version=? AND route=? AND binding_version=?`)
      .get(event_id,version,route,binding_version));
  }

  claimOutbox(req: OutboxClaimRequest): OutboxItem[] {
    assertText(req.account_id, "account_id");
    assertText(req.owner_id, "owner_id");
    assertInteger(req.limit, "limit", 1);
    const now = nowUtcIso(this.clock);
    const until = new Date(Date.parse(now) + leaseMs).toISOString();
    return this.db.runInTransaction(tx => {
      this.refresh(tx, now);
      const candidates = tx.prepare(`SELECT delivery_id FROM ${table} WHERE account_id=? AND owner_id=? AND available_at<=?
        AND (status='pending' OR (status='unknown' AND unknown_retry_count<? AND COALESCE(last_error_code,'')<>'clawbot_disabled'))
        ORDER BY available_at,created_at,rowid LIMIT ?`).all(req.account_id,req.owner_id,now,this.retries,req.limit);
      const claim = tx.prepare(`UPDATE ${table} SET attempt=attempt+1, unknown_retry_count=unknown_retry_count+(status='unknown'),
        status='sending', lease_token=?, last_lease=?, lease_until=?, updated_at=? WHERE delivery_id=? RETURNING ${fields}`);
      return candidates.map(({ delivery_id }) => {
        const token = randomUUID();
        return item(claim.get(token, token, until, now, delivery_id));
      });
    });
  }

  reportOutboxResult(req: OutboxResultRequest): OutboxItem {
    assertId("delivery", req.delivery_id);
    assertText(req.lease_token, "lease_token");
    if (!["platform_accepted","waiting_context","failed","unknown"].includes(req.status)) invalid("Invalid result status");
    for (const key of ["error_code", "error_message"] as const)
      if (req[key] !== undefined && typeof req[key] !== "string") invalid("Invalid " + key);
    return this.db.runInTransaction(tx => {
      const now = nowUtcIso(this.clock);
      this.refresh(tx, now);
      const row = tx.prepare(`SELECT ${fields},reported_leases,last_lease,last_error_code FROM ${table} WHERE delivery_id=?`).get(req.delivery_id);
      if (!row) throw new DafeiyuError("SESSION_BUSY", "Delivery lease is obsolete", false);
      const { reported_leases, last_lease, last_error_code, ...publicRow } = row;
      const history = JSON.parse(String(reported_leases)) as Record<string,string>;
      if (Object.hasOwn(history, req.lease_token) && history[req.lease_token] === req.status) return item(publicRow);
      if (last_lease !== req.lease_token || Object.hasOwn(history, req.lease_token)
        || (row.status !== "sending" && row.status !== "unknown"))
        throw new DafeiyuError("SESSION_BUSY", "Delivery lease is obsolete", false);
      history[req.lease_token] = req.status;
      const exhausted = req.status === "unknown" && Number(row.unknown_retry_count) >= this.retries;
      const code = exhausted ? "unknown_retry_exhausted" : req.error_code ?? null;
      const message = exhausted
        ? ["自动补发已停止，请核对平台送达状态", req.error_code, req.error_message].filter(Boolean).join("。")
        : req.error_message ?? null;
      const eventId = String(row.event_id);
      const proactiveDisabled = eventId.startsWith("proactive:") && !this.proactiveClawbotAllowed(tx);
      const disabledNotif = (!this.clawbotNotificationsAllowed(tx) || proactiveDisabled || last_error_code === "clawbot_disabled")
        && !eventId.startsWith("owner-reply:")
        && !eventId.startsWith("draft:");
      const effectiveStatus = disabledNotif && req.status === "waiting_context" ? "expired" : req.status;
      const nextRetryCount = disabledNotif && req.status === "unknown"
        ? Math.max(this.retries, Number(row.unknown_retry_count))
        : Number(row.unknown_retry_count);
      const nextCode = disabledNotif && (req.status === "unknown" || req.status === "waiting_context")
        ? "clawbot_disabled"
        : code;
      const nextMessage = disabledNotif && (req.status === "unknown" || req.status === "waiting_context")
        ? "已关闭 ClawBot 推送，停止自动补发"
        : message;
      return item(tx.prepare(`UPDATE ${table} SET status=?,unknown_retry_count=?,lease_token=NULL,lease_until=NULL,reported_leases=?,
        receipt_json=?,last_error_code=?,last_error_msg=?,updated_at=? WHERE delivery_id=? RETURNING ${fields}`)
        .get(effectiveStatus, nextRetryCount, JSON.stringify(history), JSON.stringify(req.receipt ?? null), nextCode, nextMessage, now, req.delivery_id));
    });
  }

  wakeWaitingContextForOwner(account_id: string, owner_id: string, now_iso: string) {
    assertUtcIso(now_iso);
    return this.db.runInTransaction(tx => {
      this.refresh(tx, now_iso);
      return Number(tx.prepare(`UPDATE ${table} SET status='pending',updated_at=?
        WHERE status='waiting_context' AND account_id=? AND owner_id=?`).run(now_iso, account_id, owner_id).changes);
    });
  }

  listOutboxStatus(filter: { event_id?: string; status?: OutboxStatus }) {
    return this.db.runInTransaction(tx => {
      this.refresh(tx, nowUtcIso(this.clock));
      return tx.prepare(`SELECT ${fields},last_error_code,last_error_msg FROM ${table} WHERE (? IS NULL OR event_id=?) AND (? IS NULL OR status=?)
        ORDER BY created_at,rowid`).all(filter.event_id ?? null, filter.event_id ?? null, filter.status ?? null, filter.status ?? null).map(item);
    });
  }

  markOwnerRead(event_id: string, version: number, channel: NotificationChannel) {
    assertText(event_id, "event_id");
    assertInteger(version, "version", 1);
    if (!["windows","desktop","clawbot"].includes(channel)) invalid("Invalid read channel");
    const now = nowUtcIso(this.clock);
    this.db.runInTransaction(tx => {
      tx.prepare("INSERT INTO notify_owner_read_receipts VALUES(?,?,?,?) ON CONFLICT DO NOTHING").run(event_id, version, channel, now);
      if (channel === "desktop") tx.prepare(`UPDATE notify_desktop_items SET read_at=? WHERE event_id=? AND version=? AND read_at IS NULL`)
        .run(now, event_id, version);
    });
  }
}

export function createOutboxService(opts: OutboxServiceOptions): OutboxService { return new SqliteOutbox(opts); }
