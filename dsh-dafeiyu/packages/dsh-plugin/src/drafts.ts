import { randomUUID } from "node:crypto";
import {
  assertText,
  DafeiyuError,
  invalid,
  nowUtcIso,
  type Clock,
  type OutboxItem,
  type OutboxService,
  type SourceRef,
  type SqliteTx,
  type StateDb,
} from "@dafeiyu/contracts";
import { bindingInTx } from "./store.js";

export type DraftPlatform = "qq" | "wechat" | "clawbot";
export type DraftStatus = "draft" | "copied" | "queued" | "discarded";

export interface OutboundDraftDelivery {
  delivery_id: string;
  event_id: string;
  status: OutboxItem["status"];
  attempt: number;
  last_error_code?: string | null;
  last_error_msg?: string | null;
  owner_read_at: string | null;
}

export interface OutboundDraft {
  draft_id: string;
  platform: DraftPlatform;
  account_id: string | null;
  conversation_type: "group" | "private" | null;
  conversation_id: string | null;
  conversation_title: string;
  scope_key: string | null;
  reply_to_source_ref: SourceRef | null;
  body: string;
  reason: string | null;
  status: DraftStatus;
  delivery_event_id: string | null;
  delivery: OutboundDraftDelivery | null;
  copied_at: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateDraftInput {
  platform: DraftPlatform;
  conversation_title?: string;
  body: string;
  account_id?: string | null;
  conversation_type?: "group" | "private" | null;
  conversation_id?: string | null;
  scope_key?: string | null;
  reply_to_source_ref?: SourceRef | null;
  reason?: string | null;
}

const VALID_PLATFORMS = new Set<DraftPlatform>(["qq", "wechat", "clawbot"]);
const VALID_STATUSES = new Set<DraftStatus>(["draft", "copied", "queued", "discarded"]);
const MAX_BODY_CHARS = 2000;
const MAX_TITLE_CHARS = 120;
const MAX_REASON_CHARS = 240;

// updated_at is also the optimistic version, including edits within one clock tick.
function nextVersion(clock: Clock, previous: unknown): string {
  const now = nowUtcIso(clock);
  return now > String(previous) ? now : new Date(Date.parse(String(previous)) + 1).toISOString();
}

function clipTrim(raw: string, maxChars: number, field: string): string {
  const trimmed = raw.trim();
  if (!trimmed) invalid(field + " 不能为空");
  if ([...trimmed].length > maxChars) invalid(`${field} 不能超过 ${maxChars} 字`);
  return trimmed;
}

function optionalClean(raw: unknown, maxChars: number, field: string): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string") invalid(field + " 必须是字符串");
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if ([...trimmed].length > maxChars) invalid(`${field} 不能超过 ${maxChars} 字`);
  return trimmed;
}

function safeParseRef(raw: unknown): SourceRef | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as SourceRef : null;
  } catch {
    return null;
  }
}

function rowToDraft(row: Record<string, unknown>, delivery: OutboundDraftDelivery | null): OutboundDraft {
  return {
    draft_id: String(row.draft_id),
    platform: String(row.platform) as DraftPlatform,
    account_id: row.account_id ? String(row.account_id) : null,
    conversation_type: row.conversation_type === "group" || row.conversation_type === "private" ? row.conversation_type : null,
    conversation_id: row.conversation_id ? String(row.conversation_id) : null,
    conversation_title: String(row.conversation_title),
    scope_key: row.scope_key ? String(row.scope_key) : null,
    reply_to_source_ref: safeParseRef(row.reply_to_source_ref_json),
    body: String(row.body),
    reason: row.reason ? String(row.reason) : null,
    status: String(row.status) as DraftStatus,
    delivery_event_id: row.delivery_event_id ? String(row.delivery_event_id) : null,
    delivery,
    copied_at: row.copied_at ? String(row.copied_at) : null,
    sent_at: row.sent_at ? String(row.sent_at) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export class OutboundDraftStore {
  constructor(
    private readonly db: StateDb,
    private readonly clock: Clock,
    private readonly outbox?: OutboxService,
  ) {}

  private hasTable(tx: SqliteTx): boolean {
    return Boolean(tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plugin_outbound_drafts'").get());
  }

  private enrichRows(rows: Record<string, unknown>[]): OutboundDraft[] {
    if (!rows.length) return [];
    const deliveryByEvent = new Map<string, OutboundDraftDelivery>();
    const eventIds = rows.map(r => r.delivery_event_id).filter((v): v is string => typeof v === "string" && v.length > 0);
    if (eventIds.length && this.outbox) {
      const readAtByEvent = this.db.runInTransaction(tx => {
        const map = new Map<string, string>();
        if (!tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='notify_owner_read_receipts'").get()) return map;
        const stmt = tx.prepare("SELECT read_at FROM notify_owner_read_receipts WHERE event_id=? AND version=1 ORDER BY read_at DESC LIMIT 1");
        for (const ev of eventIds) {
          const hit = stmt.get(ev);
          if (hit?.read_at) map.set(ev, String(hit.read_at));
        }
        return map;
      });
      for (const ev of eventIds) {
        const items = this.outbox.listOutboxStatus({ event_id: ev });
        const latest = items.at(-1);
        if (latest) {
          deliveryByEvent.set(ev, {
            delivery_id: latest.delivery_id,
            event_id: latest.event_id,
            status: latest.status,
            attempt: latest.attempt,
            last_error_code: latest.last_error_code ?? null,
            last_error_msg: latest.last_error_msg ?? null,
            owner_read_at: readAtByEvent.get(ev) ?? null,
          });
        }
      }
    }
    return rows.map(row => rowToDraft(row, row.delivery_event_id ? (deliveryByEvent.get(String(row.delivery_event_id)) ?? null) : null));
  }

  list(opts: { status?: DraftStatus | "active"; limit?: number } = {}): OutboundDraft[] {
    const limit = Math.max(1, Math.min(50, Math.floor(opts.limit ?? 30)));
    const rows = this.db.runInTransaction(tx => {
      if (!this.hasTable(tx)) return [];
      if (opts.status === "active") {
        return tx.prepare(`SELECT * FROM plugin_outbound_drafts WHERE status IN ('draft','copied','queued')
          ORDER BY updated_at DESC, rowid DESC LIMIT ?`).all(limit) as Record<string, unknown>[];
      }
      if (opts.status) {
        if (!VALID_STATUSES.has(opts.status)) invalid("无效的草稿状态");
        return tx.prepare(`SELECT * FROM plugin_outbound_drafts WHERE status=?
          ORDER BY updated_at DESC, rowid DESC LIMIT ?`).all(opts.status, limit) as Record<string, unknown>[];
      }
      return tx.prepare(`SELECT * FROM plugin_outbound_drafts ORDER BY updated_at DESC, rowid DESC LIMIT ?`).all(limit) as Record<string, unknown>[];
    });
    return this.enrichRows(rows);
  }

  get(draftId: string): OutboundDraft | null {
    assertText(draftId, "draft_id");
    const row = this.db.runInTransaction(tx => {
      if (!this.hasTable(tx)) return null;
      return (tx.prepare("SELECT * FROM plugin_outbound_drafts WHERE draft_id=?").get(draftId.trim()) as Record<string, unknown> | undefined) ?? null;
    });
    return row ? this.enrichRows([row])[0] : null;
  }

  create(input: CreateDraftInput): OutboundDraft {
    if (!VALID_PLATFORMS.has(input.platform)) invalid("平台仅支持 qq、wechat 或 clawbot");
    const body = clipTrim(String(input.body ?? ""), MAX_BODY_CHARS, "草稿正文");
    const scopeKey = optionalClean(input.scope_key, 240, "scope_key");
    let accountId = optionalClean(input.account_id, 120, "account_id");
    let conversationId = optionalClean(input.conversation_id, 160, "conversation_id");
    let conversationType: "group" | "private" | null = input.conversation_type === "group" || input.conversation_type === "private"
      ? input.conversation_type : null;
    if (input.conversation_type !== undefined && input.conversation_type !== null && !conversationType) {
      invalid("conversation_type 仅支持 group 或 private");
    }
    let conversationTitle = optionalClean(input.conversation_title, MAX_TITLE_CHARS, "conversation_title");
    const reason = optionalClean(input.reason, MAX_REASON_CHARS, "reason");
    const replyRefJson = input.reply_to_source_ref ? JSON.stringify(input.reply_to_source_ref) : null;
    const now = nowUtcIso(this.clock);
    const draftId = "dr_" + randomUUID().replace(/-/g, "").slice(0, 16);

    const row = this.db.runInTransaction(tx => {
      if (!this.hasTable(tx)) invalid("草稿存储表尚未初始化");
      if (scopeKey && tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sched_conversation_policies'").get()) {
        const policy = tx.prepare(`SELECT platform, account_id, conversation_type, conversation_id, display_name
          FROM sched_conversation_policies WHERE scope_key=? LIMIT 1`).get(scopeKey);
        if (policy) {
          if (String(policy.platform) !== input.platform) invalid("草稿平台与所选会话 scope_key 不匹配");
          accountId ??= policy.account_id ? String(policy.account_id) : null;
          conversationId ??= policy.conversation_id ? String(policy.conversation_id) : null;
          conversationType ??= (policy.conversation_type === "group" || policy.conversation_type === "private" ? policy.conversation_type : null);
          conversationTitle ??= policy.display_name ? String(policy.display_name) : null;
        }
      }
      if (input.platform === "clawbot") {
        conversationType ??= "private";
        const binding = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='notify_clawbot_bindings'").get()
          ? bindingInTx(tx) : null;
        if (binding) {
          accountId ??= binding.account_id;
          conversationId ??= binding.owner_id;
        }
        conversationTitle ??= "已绑定主人微信（ClawBot）";
      }
      if (!conversationTitle) invalid("请填写目标会话名称 conversation_title 或提供有效 scope_key");
      tx.prepare(`INSERT INTO plugin_outbound_drafts(
        draft_id,platform,account_id,conversation_type,conversation_id,conversation_title,scope_key,
        reply_to_source_ref_json,body,reason,status,delivery_event_id,copied_at,sent_at,created_at,updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,'draft',NULL,NULL,NULL,?,?)`).run(
        draftId, input.platform, accountId, conversationType, conversationId, conversationTitle, scopeKey,
        replyRefJson, body, reason, now, now,
      );
      return tx.prepare("SELECT * FROM plugin_outbound_drafts WHERE draft_id=?").get(draftId) as Record<string, unknown>;
    });
    return this.enrichRows([row])[0];
  }

  update(draftId: string, patch: { body: string }): OutboundDraft {
    assertText(draftId, "draft_id");
    const body = clipTrim(String(patch.body ?? ""), MAX_BODY_CHARS, "草稿正文");
    const row = this.db.runInTransaction(tx => {
      const existing = tx.prepare("SELECT * FROM plugin_outbound_drafts WHERE draft_id=?").get(draftId.trim());
      if (!existing) invalid("找不到对应的外发草稿");
      const version = nextVersion(this.clock, existing.updated_at);
      const status = String(existing.status) as DraftStatus;
      if (status !== "draft" && status !== "copied") {
        throw new DafeiyuError("SESSION_BUSY", "该草稿已入队或已作废，无法继续修改", false);
      }
      if (body !== existing.body) {
        tx.prepare("UPDATE plugin_outbound_drafts SET body=?, status='draft', copied_at=NULL, updated_at=? WHERE draft_id=?")
          .run(body, version, draftId.trim());
      }
      return tx.prepare("SELECT * FROM plugin_outbound_drafts WHERE draft_id=?").get(draftId.trim()) as Record<string, unknown>;
    });
    return this.enrichRows([row])[0];
  }

  markCopied(draftId: string, confirmation: { body?: string; expected_updated_at?: string } = {}): OutboundDraft {
    assertText(draftId, "draft_id");
    const row = this.db.runInTransaction(tx => {
      const existing = tx.prepare("SELECT * FROM plugin_outbound_drafts WHERE draft_id=?").get(draftId.trim()) as Record<string, unknown> | undefined;
      if (!existing) invalid("找不到对应的外发草稿");
      const version = nextVersion(this.clock, existing.updated_at);
      const status = String(existing.status) as DraftStatus;
      if (status === "discarded" || status === "queued") {
        throw new DafeiyuError("SESSION_BUSY", "当前状态的草稿不可标记为已复制", false);
      }
      const hasBody = confirmation.body !== undefined;
      const body = !hasBody ? String(existing.body) : clipTrim(confirmation.body!, MAX_BODY_CHARS, "草稿正文");
      if ((confirmation.expected_updated_at !== undefined && confirmation.expected_updated_at !== existing.updated_at) ||
          (hasBody && confirmation.expected_updated_at === undefined)) {
        throw new DafeiyuError("CONFLICT", "草稿已变更，请核对最新正文后再复制", false);
      }
      tx.prepare("UPDATE plugin_outbound_drafts SET body=?, status='copied', copied_at=?, updated_at=? WHERE draft_id=?")
        .run(body, nowUtcIso(this.clock), version, draftId.trim());
      return tx.prepare("SELECT * FROM plugin_outbound_drafts WHERE draft_id=?").get(draftId.trim()) as Record<string, unknown>;
    });
    return this.enrichRows([row])[0];
  }

  discard(draftId: string): OutboundDraft {
    assertText(draftId, "draft_id");
    const row = this.db.runInTransaction(tx => {
      const existing = tx.prepare("SELECT * FROM plugin_outbound_drafts WHERE draft_id=?").get(draftId.trim());
      if (!existing) invalid("找不到对应的外发草稿");
      const version = nextVersion(this.clock, existing.updated_at);
      const status = String(existing.status) as DraftStatus;
      if (status === "queued") {
        throw new DafeiyuError("SESSION_BUSY", "草稿已提交外发队列，不可直接作废", false);
      }
      if (status !== "discarded") {
        tx.prepare("UPDATE plugin_outbound_drafts SET status='discarded', updated_at=? WHERE draft_id=?").run(version, draftId.trim());
      }
      return tx.prepare("SELECT * FROM plugin_outbound_drafts WHERE draft_id=?").get(draftId.trim()) as Record<string, unknown>;
    });
    return this.enrichRows([row])[0];
  }

  /**
   * Explicit human-confirmed send ONLY for bound owner ClawBot DM.
   * QQ / WeChat group & private chats are strictly rejected and must be copied manually by the owner.
   */
  sendViaClawbot(draftId: string, confirmation: { body?: string; expected_updated_at?: string } = {}): OutboundDraft {
    assertText(draftId, "draft_id");
    if (!this.outbox) throw new DafeiyuError("UPSTREAM_UNAVAILABLE", "外发队列服务不可用", false);
    const row = this.db.runInTransaction(tx => {
      const existing = tx.prepare("SELECT * FROM plugin_outbound_drafts WHERE draft_id=?").get(draftId.trim()) as Record<string, unknown> | undefined;
      if (!existing) invalid("找不到对应的外发草稿");
      const platform = String(existing.platform) as DraftPlatform;
      if (platform !== "clawbot") {
        invalid("QQ 与微信聊天不支持自动代发，请核对后复制正文由你亲自发送");
      }
      const version = nextVersion(this.clock, existing.updated_at);
      const status = String(existing.status) as DraftStatus;
      if (status === "discarded") throw new DafeiyuError("SESSION_BUSY", "该草稿已作废，无法发送", false);
      const hasBody = confirmation.body !== undefined;
      const body = !hasBody ? String(existing.body) : clipTrim(confirmation.body!, MAX_BODY_CHARS, "草稿正文");
      if ((confirmation.expected_updated_at !== undefined && confirmation.expected_updated_at !== existing.updated_at) ||
          (hasBody && (confirmation.expected_updated_at === undefined || status === "queued"))) {
        throw new DafeiyuError("CONFLICT", "草稿已变更，请核对最新正文后重新确认", false);
      }
      if (status === "queued" && existing.delivery_event_id) return existing;
      if (status !== "draft" && status !== "copied") throw new DafeiyuError("SESSION_BUSY", "该草稿不能发送", false);
      const now = nowUtcIso(this.clock);
      const expiresAt = new Date(Date.parse(now) + 24 * 3_600_000).toISOString();
      const binding = bindingInTx(tx);
      if (!binding) throw new DafeiyuError("FORBIDDEN_BINDING", "尚未绑定微信 ClawBot，请先完成主人微信绑定", false);
      if (existing.account_id && String(existing.account_id) !== binding.account_id) {
        throw new DafeiyuError("FORBIDDEN_BINDING", "草稿目标账号与当前绑定微信不一致，已拦截发送", false);
      }
      if (existing.conversation_id && String(existing.conversation_id) !== binding.owner_id) {
        throw new DafeiyuError("FORBIDDEN_BINDING", "草稿目标收件人与当前绑定主人不一致，已拦截发送", false);
      }
      const eventId = `draft:${String(existing.draft_id)}`;
      this.outbox!.enqueueInTx(tx, {
        event_id: eventId,
        version: 1,
        route: "clawbot",
        binding_version: binding.binding_version,
        account_id: binding.account_id,
        owner_id: binding.owner_id,
        body,
        available_at: now,
        expires_at: expiresAt,
      });
      tx.prepare(`UPDATE plugin_outbound_drafts SET status='queued', copied_at=CASE WHEN body=? THEN copied_at END, body=?, delivery_event_id=?, sent_at=?, updated_at=?,
        account_id=?, conversation_id=? WHERE draft_id=?`)
        .run(body, body, eventId, now, version, binding.account_id, binding.owner_id, String(existing.draft_id));
      return tx.prepare("SELECT * FROM plugin_outbound_drafts WHERE draft_id=?").get(String(existing.draft_id)) as Record<string, unknown>;
    });
    return this.enrichRows([row])[0];
  }
}
