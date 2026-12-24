import { createHash } from "node:crypto";
import {
  newId, nowUtcIso, type ArchiveService, type ArchivedRecord, type Clock,
  type PolicySchedulerService, type StateDb,
} from "@dafeiyu/contracts";
import { beijingMinute } from "./reminders.js";
import { readRuntimeSettings, type OwnerProfileSettings, type SettingsFallback, type UrgentRuleSettings } from "./settings.js";

const CURSOR_KEY = "urgent_watch_seq";
const ACTION_CUE = /请|麻烦|尽快|需要|负责|提交|确认|回复|交一下|发一下|看一下|开会|签到|集合|截止|改到|取消|核对|参加|到场|上台|值班|安排/;
const PURE_NOISE = /^(?:https?:\/\/\S+|\[(?:图片|动画表情|表情|语音|视频|链接)[^\]]*\]|\s|[哈嘿呵嗯好收到谢谢辛苦早晚安ok呀啊啦呢哦~！!。.？?])+$/iu;

export interface UrgentMatch {
  tag: string;
  label: string;
}

function escapeRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isFromOwner(record: ArchivedRecord, owner: OwnerProfileSettings): boolean {
  if (record.platform === "qq" && record.sender_id && owner.qq_accounts.includes(record.sender_id)) return true;
  if (record.platform === "wechat" && record.sender_id && owner.wechat_accounts.includes(record.sender_id)) return true;
  if (owner.display_name && record.sender_name && record.sender_name.trim() === owner.display_name) return true;
  return false;
}

export function detectUrgentMessage(
  record: ArchivedRecord,
  rules: UrgentRuleSettings,
  owner: OwnerProfileSettings,
): UrgentMatch | null {
  if (!rules.enabled) return null;
  const raw = (record.text ?? "").trim();
  if (!raw || raw.length < 2 || PURE_NOISE.test(raw)) return null;
  if (isFromOwner(record, owner)) return null;

  const names = [...new Set([owner.display_name, ...owner.aliases].map(s => s.trim()).filter(s => s.length >= 2))];

  if (rules.notify_at_me) {
    for (const qq of owner.qq_accounts) {
      if (raw.includes(`[CQ:at,qq=${qq}]`) || new RegExp(`@${escapeRegex(qq)}(?:\\b|\\s|$)`).test(raw)) {
        return { tag: "at_me", label: "@了你" };
      }
    }
    for (const name of names) {
      if (new RegExp(`[@＠]\\s*${escapeRegex(name)}`, "i").test(raw)) {
        return { tag: "at_me", label: `@${name}` };
      }
    }
    if ((/\[CQ:at,qq=all\]|[@＠]\s*全体成员/.test(raw)) && (ACTION_CUE.test(raw) || rules.keywords.some(k => raw.includes(k)))) {
      return { tag: "at_all_urgent", label: "@全体成员要紧通知" };
    }
  }

  if (rules.notify_owner_name && names.length) {
    for (const name of names) {
      if (raw.includes(name) && (ACTION_CUE.test(raw) || rules.keywords.some(k => raw.includes(k)))) {
        return { tag: "owner_named", label: `提及「${name}」` };
      }
    }
  }

  // Avoid firing on huge pasted newsletters unless @-mentioned above.
  // Raw keyword matching is opt-in (notify_keywords) since semantic model judgment is the primary filter.
  if (rules.notify_keywords && raw.length <= 600) {
    for (const kw of rules.keywords) {
      if (!kw) continue;
      if (raw.includes(kw)) {
        const cleaned = raw.replace(/[\s\p{P}\p{S}]/gu, "");
        if (cleaned.length >= 4) return { tag: "keyword", label: `命中关键词「${kw}」` };
      }
    }
  }

  return null;
}

export function scanFastUrgentMessages(
  db: StateDb,
  archive: ArchiveService,
  scheduler: PolicySchedulerService,
  fallback: SettingsFallback,
  clock: Clock,
): string[] {
  const settings = readRuntimeSettings(db, fallback);
  const currentCursor = db.runInTransaction(tx => {
    const has = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_settings'").get();
    if (!has) return null;
    const row = tx.prepare("SELECT value_json FROM plugin_settings WHERE key=?").get(CURSOR_KEY);
    if (!row) return undefined;
    try {
      const n = Number(JSON.parse(String(row.value_json)));
      return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
    } catch { return undefined; }
  });
  if (currentCursor === null) return [];

  const at = nowUtcIso(clock);
  if (currentCursor === undefined) {
    // Initialize watermark to the current archive head on first boot so historical messages never spam.
    const head = scheduler.getArchiveCursorSeq();
    db.runInTransaction(tx => tx.prepare(`INSERT INTO plugin_settings(key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`)
      .run(CURSOR_KEY, JSON.stringify(head), at));
    return [];
  }

  let cursor = currentCursor;
  const enqueued: string[] = [];
  for (let pages = 0; pages < 8; pages++) {
    const page = archive.pullChanges({ after_seq: cursor, limit: 128 });
    if (!page.items.length || page.next_after_seq <= cursor) break;
    for (const item of page.items) {
      if (item.op !== "created") continue;
      const canonical = scheduler.resolveCanonicalScopeKey(item.scope_key);
      const policy = scheduler.getPolicy(canonical);
      if (!policy || policy.trashed || !policy.allow_urgent_check) continue;
      const record = archive.getRecord(item.namespace, item.record_id);
      if (!record) continue;
      const match = detectUrgentMessage(record, settings.urgent_rules, settings.owner_profile);
      if (!match) continue;
      const eventId = "nt_fast_" + createHash("sha256").update(JSON.stringify([record.namespace, record.record_id])).digest("hex").slice(0, 24);
      const platform = record.platform === "qq" ? "QQ" : record.platform === "wechat" ? "微信" : record.platform;
      const sender = record.sender_name || record.sender_id || "未知发送人";
      const snippet = record.text.replace(/\s+/g, " ").trim().slice(0, 120);
      const timeLabel = beijingMinute(record.occurred_at);
      const body = `【要紧消息 · ${match.label}】${platform}「${policy.display_name}」${sender}：${snippet}（北京时间 ${timeLabel}）`;
      const expiresAt = new Date(Date.parse(at) + 86_400_000).toISOString();
      const inserted = db.runInTransaction(tx => {
        const res = tx.prepare(`INSERT INTO notify_owner_notifications
          (notification_id,event_id,version,urgency,matter_id,reason,summary_json,fallback_body,dispatch_status,expires_at,created_at)
          VALUES(?,?,1,'urgent',NULL,'urgent_change',?,?,'pending',?,?) ON CONFLICT(event_id,version) DO NOTHING`)
          .run(newId("notification"), eventId, JSON.stringify({
            summary: body,
            trigger: match.tag,
            scope_key: canonical,
            source_refs: [{ namespace: record.namespace, record_id: record.record_id, revision: record.revision }],
          }), body, expiresAt, at);
        return Number(res.changes) > 0;
      });
      if (inserted) enqueued.push(eventId);
    }
    cursor = page.next_after_seq;
    if (!page.has_more) break;
  }

  if (cursor > currentCursor) {
    db.runInTransaction(tx => tx.prepare(`INSERT INTO plugin_settings(key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`)
      .run(CURSOR_KEY, JSON.stringify(cursor), at));
  }
  return enqueued;
}
