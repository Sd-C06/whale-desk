import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  assertInteger, assertPhoneNotificationObservation, assertText, invalid,
  type NotificationAccount, type NotificationFilter, type NotificationSummary,
  type ArchivedRecord, type PhoneNotificationObservation, type PhoneNotificationReceipt, type StoredPhoneNotification,
} from "@dafeiyu/contracts";
import { sourceRef, type Row } from "./schema.js";

// Compare the Android update time, not the time an old notification was rediscovered after reconnect.
const windowMs = 5 * 60_000;
const name = (value: unknown) => String(value ?? "").normalize("NFC").trim();
const body = (value: unknown) => name(value).replace(/\s+/gu, " ");

function matchesText(n: Row, text: string) {
  if (!n.truncated) return body(n.parsed_body) === body(text);
  let prefix = String(n.parsed_body);
  if (prefix.endsWith("...") && (Array.from(prefix).length === 153 || prefix.length === 153)) prefix = prefix.slice(0, -3);
  if (Array.from(prefix).length !== 150 && prefix.length !== 150) return false;
  const start = body(prefix), full = body(text);
  return full.length > start.length && full.startsWith(start);
}

function match(db: DatabaseSync, n: Row) {
  const time = Number(n.notification_updated_ms);
  const rows = db.prepare(`SELECT namespace,id,revision,scope_key,conversation_type,sender_name,text,
      json_extract(body_json,'$.conversation_title') AS title
    FROM records WHERE platform='wechat' AND deleted_at IS NULL AND account_id=?
      AND coalesce(observed_at,occurred_at) BETWEEN ? AND ?
      AND capture_method IN ('rapidocr-screen','wxocr-screen') AND sender_id IS NOT account_id`)
    .all(n.receiver_account_ref, new Date(time - windowMs).toISOString(), new Date(time + windowMs).toISOString());
  const candidates = rows.filter(r => name(r.title) === name(n.title)
    && r.conversation_type === (n.parsed_sender ? "group" : "private"));
  if (new Set(candidates.map(r => r.scope_key)).size !== 1) return;
  const hits = candidates.filter(r => (!n.parsed_sender || name(n.parsed_sender) === name(r.sender_name))
    && matchesText(n, String(r.text)));
  return hits.length === 1 ? hits[0] : undefined;
}

// Both arrival orders use the same candidate set. A later collision also retracts a premature link.
function link(db: DatabaseSync, n: Row, now: string) {
  const hit = match(db, n);
  if (!hit) {
    db.prepare("DELETE FROM observation_source_links WHERE observation_id=?").run(n.observation_id);
    return "unmatched";
  }
  db.prepare(`INSERT INTO observation_source_links(observation_id,namespace,record_id,revision,linked_at)
    VALUES(?,?,?,?,?) ON CONFLICT(observation_id) DO UPDATE SET namespace=excluded.namespace,
    record_id=excluded.record_id, revision=excluded.revision, linked_at=excluded.linked_at
    WHERE namespace<>excluded.namespace OR record_id<>excluded.record_id OR revision<>excluded.revision`)
    .run(n.observation_id, hit.namespace, hit.id, hit.revision, now);
  return "linked_full";
}

export function reconcilePhone(db: DatabaseSync, record: ArchivedRecord) {
  const time = Date.parse(record.observed_at ?? record.occurred_at);
  for (const row of db.prepare(`SELECT * FROM phone_notification_observations
    WHERE receiver_account_ref=? AND notification_updated_ms BETWEEN ? AND ?`)
    .all(record.account_id, time - windowMs, time + windowMs)) {
    if (name(row.title) === name(record.conversation_title)) link(db, row, record.archived_at);
  }
}

export function ingestPhone(db: DatabaseSync, input: PhoneNotificationObservation, now: string): PhoneNotificationReceipt {
  assertPhoneNotificationObservation(input);
  const hash = createHash("sha256").update(JSON.stringify([input.title, input.text])).digest("hex");
  const key = [input.receiver_account_ref, input.notification_key, input.notification_updated_ms, hash];
  const existing = db.prepare(`SELECT n.observation_id, l.record_id FROM phone_notification_observations n
    LEFT JOIN observation_source_links l USING(observation_id)
    WHERE receiver_account_ref=? AND notification_key=? AND notification_updated_ms=? AND content_hash=?`).get(...key);
  if (existing) return { status: "duplicate", observation_id: String(existing.observation_id),
    match_status: existing.record_id ? "linked_full" : "unmatched" };
  const observation_id = randomUUID();
  const row = db.prepare(`INSERT INTO phone_notification_observations
    (receiver_account_ref,notification_key,notification_updated_ms,content_hash,observation_id,device_ref,
     observed_at,archived_at,notification_when_ms,notification_created_ms,notification_ranking_ms,
     title,text,parsed_sender,parsed_body,unread_count,truncated,source)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
    .get(...key, observation_id, input.device_ref, input.observed_at, now, input.notification_when_ms,
      input.notification_created_ms ?? null, input.notification_ranking_ms ?? null, input.title, input.text,
      input.parsed_sender, input.parsed_body, input.unread_count, Number(input.truncated), input.source)!;
  return { status: "created", observation_id, match_status: link(db, row, now) };
}

export function listPhone(db: DatabaseSync, { receiver_account_ref, limit = 25 }: { receiver_account_ref?: string; limit?: number }) {
  assertInteger(limit, "limit");
  if (receiver_account_ref !== undefined) assertText(receiver_account_ref, "receiver_account_ref");
  const filter = receiver_account_ref === undefined ? "" : "WHERE n.receiver_account_ref=?";
  return db.prepare(`SELECT n.*,l.namespace,l.record_id,l.revision,r.scope_key,r.occurred_at,r.time_source
    FROM phone_notification_observations n LEFT JOIN observation_source_links l USING(observation_id)
    LEFT JOIN records r ON r.namespace=l.namespace AND r.id=l.record_id
    ${filter} ORDER BY n.notification_updated_ms DESC,n.rowid DESC LIMIT ?`)
    .all(...(receiver_account_ref ? [receiver_account_ref] : []), limit).map(row => {
      const { namespace, record_id, revision, scope_key, occurred_at, time_source, content_hash, ...fields } = row;
      return { ...fields, truncated: Boolean(fields.truncated), platform_message_id: null, platform_sent_at: null,
        match_status: record_id ? "linked_full" : "unmatched", source_ref: record_id ? sourceRef(row) : null } as StoredPhoneNotification;
    });
}

export function phoneStats(db: DatabaseSync, account?: string) {
  if (account !== undefined) assertText(account, "receiver_account_ref");
  const row = db.prepare(`SELECT count(*) AS total,count(l.record_id) AS linked,
    coalesce(sum(n.truncated),0) AS truncated,max(n.notification_updated_ms) AS latest_updated_ms
    FROM phone_notification_observations n LEFT JOIN observation_source_links l USING(observation_id)
    ${account ? "WHERE n.receiver_account_ref=?" : ""}`).get(...(account ? [account] : []))!;
  return { total: Number(row.total), linked: Number(row.linked), truncated: Number(row.truncated),
    unmatched: Number(row.total) - Number(row.linked), latest_updated_ms: row.latest_updated_ms as number | null };
}

// The workbench partitions observations. A truncated preview stays marked even after a match.
// Recheck the exact PC receiver and revision before counting or displaying a reference.
const observations = `FROM phone_notification_observations n
  LEFT JOIN observation_source_links l USING(observation_id)
  LEFT JOIN records r ON r.namespace=l.namespace AND r.id=l.record_id AND r.revision=l.revision
    AND r.platform='wechat' AND r.account_id=n.receiver_account_ref AND r.deleted_at IS NULL`;
const category = `CASE WHEN r.id IS NOT NULL THEN 'linked'
  WHEN n.truncated=1 THEN 'truncated_pending' ELSE 'unmatched' END`;

export function notificationAccounts(db: DatabaseSync): NotificationAccount[] {
  return db.prepare(`SELECT receiver_account_ref, count(*) AS total, max(archived_at) AS last_archived_at,
    sum(status='linked') AS linked, sum(status='truncated_pending') AS truncated_pending,
    sum(status='unmatched') AS unmatched
    FROM (SELECT n.receiver_account_ref, n.archived_at, ${category} AS status ${observations})
    GROUP BY receiver_account_ref ORDER BY receiver_account_ref`).all().map(row => ({
      receiver_account_ref: String(row.receiver_account_ref), last_archived_at: String(row.last_archived_at),
      total: Number(row.total), linked: Number(row.linked), truncated_pending: Number(row.truncated_pending),
      unmatched: Number(row.unmatched),
    }));
}

export function notificationPage(db: DatabaseSync, { receiver_account_ref, status, limit = 10, offset = 0 }:
    { receiver_account_ref?: string; status?: NotificationFilter; limit?: number; offset?: number }) {
  assertInteger(limit, "limit", 1);
  if (limit > 50) invalid("limit must be at most 50");
  assertInteger(offset, "offset");
  const clauses: string[] = [], args: string[] = [];
  if (receiver_account_ref !== undefined) {
    assertText(receiver_account_ref, "receiver_account_ref");
    clauses.push("n.receiver_account_ref=?");
    args.push(receiver_account_ref);
  }
  if (status !== undefined) {
    if (!["linked", "truncated_pending", "unmatched"].includes(status)) invalid("Invalid notification status");
    clauses.push(category + "=?");
    args.push(status);
  }
  const query = observations + (clauses.length ? " WHERE " + clauses.join(" AND ") : "");
  const total = Number(db.prepare("SELECT count(*) AS total " + query).get(...args)!.total);
  const items = db.prepare(`SELECT n.observation_id,n.receiver_account_ref,n.observed_at,n.source,n.truncated,
    length(n.parsed_body) AS characters,n.parsed_sender IS NOT NULL AS has_sender,n.unread_count,
    ${category} AS status,r.id,r.revision ${query}
    ORDER BY n.notification_updated_ms DESC,n.rowid DESC LIMIT ? OFFSET ?`).all(...args, limit, offset)
    .map((row): NotificationSummary => ({
      observation_id: String(row.observation_id), receiver_account_ref: String(row.receiver_account_ref),
      observed_at: String(row.observed_at), source: row.source as NotificationSummary["source"],
      truncated: Boolean(row.truncated), characters: Number(row.characters), has_sender: Boolean(row.has_sender),
      unread_count: row.unread_count as number | null, status: row.status as NotificationFilter,
      pc: row.id == null ? null : { record_id: String(row.id), revision: Number(row.revision) },
    }));
  return { items, total, limit, offset };
}
