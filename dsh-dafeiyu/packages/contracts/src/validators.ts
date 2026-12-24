import { randomUUID } from "node:crypto";
import { invalid } from "./errors.js";
import { assertScopeIdentity, decodeScopeKey, encodeScopeKey } from "./scope.js";
import { assertUtcIso } from "./time.js";
import type { PhoneNotificationObservation } from "./types.js";
import type { CanonicalMessageInput, CaptureGapInput, ConversationMetadata, CuratedDocument, OutboxItem, OutboxServiceOptions, PolicyInput, SourceRef, UrgentOwnerEvent } from "./types.js";

export const ID_PREFIX = {
  matter: "mt_", todo: "td_", person: "ps_", conflict: "cf_", notification: "nt_",
  delivery: "dl_", usage: "us_", memory_candidate: "mc_", group: "gp_",
} as const;
export const newId = (kind: keyof typeof ID_PREFIX): string => ID_PREFIX[kind] + randomUUID();
export function assertId(kind: keyof typeof ID_PREFIX, id: unknown): asserts id is string {
  const prefix = ID_PREFIX[kind];
  if (typeof id !== "string" || !id.startsWith(prefix) || id.length === prefix.length) invalid("Expected ID with prefix " + prefix);
}
export function assertText(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !value.trim()) invalid("Expected nonempty " + field);
}
export function assertInteger(value: unknown, field: string, min = 0): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) invalid("Invalid " + field);
}
function object(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("Expected DTO object");
}
export function assertSourceRef(ref: unknown): asserts ref is SourceRef {
  object(ref);
  assertText(ref.namespace, "namespace");
  assertText(ref.record_id, "record_id");
  assertInteger(ref.revision, "revision", 1);
  if (ref.scope_key !== undefined) { assertText(ref.scope_key, "scope_key"); decodeScopeKey(ref.scope_key); }
  if (ref.occurred_at !== undefined) assertUtcIso(ref.occurred_at);
  if (ref.time_source !== undefined && !["platform", "observed"].includes(String(ref.time_source))) invalid("Invalid time_source");
}
export function isWechatScreenOcr(method: unknown): boolean {
  return method === "rapidocr-screen" || method === "wxocr-screen";
}

export function assertPhoneNotificationObservation(value: unknown): asserts value is PhoneNotificationObservation {
  object(value);
  for (const key of ["receiver_account_ref", "device_ref", "notification_key", "title", "text", "parsed_body"])
    assertText(value[key], key);
  assertUtcIso(value.observed_at);
  assertInteger(value.notification_updated_ms, "notification_updated_ms", 1);
  if (value.notification_updated_ms >= 253402300800000) invalid("Invalid notification update time");
  if (value.notification_when_ms !== null) assertInteger(value.notification_when_ms, "notification_when_ms");
  for (const key of ["notification_created_ms", "notification_ranking_ms"])
    if (value[key] != null) assertInteger(value[key], key);
  if (value.unread_count !== null) assertInteger(value.unread_count, "unread_count", 1);
  if (value.parsed_sender !== null) assertText(value.parsed_sender, "parsed_sender");
  if (typeof value.truncated !== "boolean") invalid("Invalid truncated flag");
  if (value.source !== "adb-notification" && value.source !== "webhook-notification") invalid("Invalid notification source");
  if (value.platform_message_id != null || value.platform_sent_at != null) invalid("Notification has no platform identity or send time");
}

// A JSON webhook can forward the original title and text without doing WeChat parsing on device.
export function normalizePhoneNotification(value: unknown): PhoneNotificationObservation {
  object(value);
  const input = { ...value };
  if (value.source === "webhook-notification" && value.parsed_body === undefined) {
    assertText(value.text, "text");
    const count = /^\[(\d+)条\]\s*/u.exec(value.text);
    const message = value.text.slice(count?.[0].length ?? 0);
    const sender = /^([^:\n：]{1,64})[:：]\s+/u.exec(message);
    const body = message.slice(sender?.[0].length ?? 0);
    const prefix = body.slice(0, -3);
    const truncated = body.endsWith("...") && (Array.from(prefix).length === 150 || prefix.length === 150);
    const author = sender?.[1].trim();
    Object.assign(input, { unread_count: count ? Number(count[1]) : null, parsed_sender: author === value.title ? null : author ?? null,
      parsed_body: truncated ? prefix : body, truncated });
  }
  assertPhoneNotificationObservation(input);
  return { ...input, platform_message_id: null, platform_sent_at: null };
}

export function assertCanonicalMessage(input: unknown): asserts input is CanonicalMessageInput {
  object(input);
  assertScopeIdentity(input);
  if (input.platform === "clawbot") invalid("Expected archive platform");
  assertText(input.message_id, "message_id");
  assertText(input.text, "text");
  assertUtcIso(input.occurred_at);
  for (const key of ["observed_at", "platform_sent_at"]) if (input[key] != null) assertUtcIso(input[key]);
  if (input.time_source !== undefined && input.time_source !== "platform" && input.time_source !== "observed") invalid("Invalid time_source");
  for (const key of ["sender_id", "sender_name", "platform_message_id"]) {
    if (input[key] != null && typeof input[key] !== "string") invalid("Invalid " + key);
  }
  for (const key of ["conversation_title", "capture_method"]) {
    if (input[key] !== undefined && typeof input[key] !== "string") invalid("Invalid " + key);
  }
  if (input.ocr_occurrence !== undefined) {
    assertInteger(input.ocr_occurrence, "ocr_occurrence", 1);
    if (input.platform !== "wechat" || input.time_source !== "observed" ||
        !isWechatScreenOcr(input.capture_method)) invalid("Expected WeChat OCR observation");
  }
  if (input.needs_review !== undefined && typeof input.needs_review !== "boolean") invalid("Invalid needs_review");
}

// Legacy QQ emits whole seconds and the HTTP API also accepts +00:00.
// Preserve the original text and IDs. Only normalize the adapter's UTC timestamps.
export function normalizeAdapterMessage(input: unknown): CanonicalMessageInput {
  object(input);
  const normalized = { ...input };
  for (const key of ["occurred_at", "observed_at", "platform_sent_at"]) {
    const stamp = normalized[key];
    if (stamp == null) continue;
    if (typeof stamp !== "string") invalid("Invalid " + key);
    const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(?:Z|\+00:00)$/.exec(stamp);
    if (!m) invalid("Expected UTC " + key);
    normalized[key] = m[1] + "." + (m[2] ?? "").padEnd(3, "0").slice(0, 3) + "Z";
  }
  if (normalized.time_source === "observed") normalized.observed_at ??= normalized.occurred_at;
  assertCanonicalMessage(normalized);
  return normalized;
}
export function assertCaptureGap(gap: unknown): asserts gap is CaptureGapInput {
  object(gap);
  if (!["qq", "wechat", "clawbot"].includes(String(gap.platform))) invalid("Invalid gap platform");
  assertText(gap.account_id, "account_id");
  assertText(gap.reason, "reason");
  assertUtcIso(gap.gap_start_at);
  assertUtcIso(gap.gap_end_at);
  if (gap.gap_start_at > gap.gap_end_at) invalid("Gap ends before it starts");
  if (gap.scope_key !== undefined) {
    assertText(gap.scope_key, "scope_key");
    const id = decodeScopeKey(gap.scope_key);
    if (id.account_id !== gap.account_id || id.platform !== gap.platform) invalid("Gap scope mismatch");
  }
}
export function assertConversationMetadata(item: unknown): asserts item is ConversationMetadata {
  object(item);
  assertScopeIdentity(item);
  if (item.platform === "clawbot") invalid("Expected an archive platform");
  assertText(item.display_name, "display_name");
}
export function assertPolicy(p: PolicyInput): void {
  if (p.trashed !== undefined && typeof p.trashed !== "boolean") invalid("Invalid trashed switch");
  if (p.trashed_at != null) assertUtcIso(p.trashed_at);
  if (encodeScopeKey(p) !== p.scope_key) invalid("Policy scope mismatch");
  if (p.alias_of_scope_key) decodeScopeKey(p.alias_of_scope_key);
  if (p.group_id !== null) assertId("group", p.group_id);
  if (p.group_ids !== undefined) {
    if (!Array.isArray(p.group_ids)) invalid("Expected group_ids array");
    for (const id of p.group_ids) assertId("group", id);
    if (p.group_id !== (p.group_ids[0] ?? null)) invalid("Primary group does not match hints");
  }
  if (!["5m", "10m", "30m", "3h", "daily", "archive_only", "custom"].includes(p.tier)) invalid("Invalid policy tier");
  for (const flag of [p.allow_extract, p.allow_memory_write, p.allow_urgent_check])
    if (typeof flag !== "boolean") invalid("Invalid policy switch");
  if (p.daily_token_limit !== null) assertInteger(p.daily_token_limit, "daily_token_limit");
  assertInteger(p.delay_s, "delay_s", p.tier === "custom" ? 60 : 0);
  if (p.daily_run_hhmm != null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(p.daily_run_hhmm)) invalid("Invalid daily_run_hhmm");
}
export function assertCuratedDocument(doc: unknown): asserts doc is CuratedDocument {
  object(doc);
  for (const key of ["document_id", "reason", "content"]) assertText(doc[key], key);
  assertInteger(doc.content_version, "content_version", 1);
  if (!["activity_review", "confirmed_fact", "owner_preference", "member_profile"].includes(String(doc.category))) invalid("Invalid curated category");
  if (!Array.isArray(doc.source_refs) || !doc.source_refs.length) invalid("Curated document needs evidence");
  doc.source_refs.forEach(assertSourceRef);
}
export function assertUrgentOwnerEvent(event: unknown): asserts event is UrgentOwnerEvent {
  object(event);
  assertText(event.event_id, "event_id");
  assertInteger(event.version, "version", 1);
  if (event.urgency !== "attention" && event.urgency !== "urgent") invalid("Invalid urgency");
  if (!["old_notice_conflict", "matter_conflict", "todo_due", "urgent_change"].includes(String(event.reason))) invalid("Invalid event reason");
  if (event.matter_id !== null) assertId("matter", event.matter_id);
  assertText(event.summary, "summary");
  assertText(event.fallback_body, "fallback_body");
  assertUtcIso(event.expires_at);
  if (!Array.isArray(event.source_refs)) invalid("Expected event source_refs");
  event.source_refs.forEach(assertSourceRef);
}
export function assertOutboxItem(item: unknown): asserts item is OutboxItem {
  object(item);
  assertId("delivery", item.delivery_id);
  for (const field of ["event_id", "account_id", "owner_id", "body"]) assertText(item[field], field);
  assertInteger(item.version, "version", 1);
  assertInteger(item.binding_version, "binding_version", 1);
  assertInteger(item.attempt, "attempt");
  if (item.route !== "clawbot") invalid("Invalid outbox route");
  if (!["pending", "sending", "waiting_context", "platform_accepted", "failed", "unknown", "expired"].includes(String(item.status)))
    invalid("Invalid outbox status");
  if (item.unknown_retry_count !== 0 && item.unknown_retry_count !== 1) invalid("Invalid unknown_retry_count");
  assertUtcIso(item.available_at);
  assertUtcIso(item.expires_at);
  if (item.lease_token !== null || item.status === "sending") assertText(item.lease_token, "lease_token");
  if (item.lease_until !== null || item.status === "sending") assertUtcIso(item.lease_until);
}
export function assertOutboxOptions(opts: OutboxServiceOptions): void {
  if (opts.max_unknown_retries !== undefined && opts.max_unknown_retries !== 0 && opts.max_unknown_retries !== 1)
    invalid("max_unknown_retries must be 0 or 1");
}
