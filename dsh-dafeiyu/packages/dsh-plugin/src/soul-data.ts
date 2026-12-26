import { createHash } from "node:crypto";
import { invalid, nowUtcIso, type ArchiveService, type ConversationPolicy, type PolicySchedulerService, type SharedTodo } from "@dafeiyu/contracts";
import type { MeteredScheduler } from "@dafeiyu/scheduler";
import type { SoulServices } from "./tools.js";
import type { wechatWindowControl } from "./wechat-window.js";

export type SoulScheduler = PolicySchedulerService & Partial<Pick<MeteredScheduler, "listSoulChatSummary">>;
export function monitored(p: ConversationPolicy) {
  return !p.trashed && !p.alias_of_scope_key && p.allow_extract && p.tier !== "archive_only";
}

export function usageToday(scheduler: SoulScheduler | undefined, day: string) {
  const budget = scheduler?.listBudgetSummary?.(day) ?? [];
  const soul = scheduler?.listSoulChatSummary?.(day) ?? [];
  const rows = [...budget, ...soul];
  function sum(items: object[], field: string) {
    return items.reduce((n, item) => n + Number((item as Record<string, unknown>)[field] ?? 0), 0);
  }
  const prompt = sum(rows, "covered_prompt_tokens");
  return { biz_date_bj: day, total_tokens: sum(rows, "settled_tokens"), reserved_tokens: sum(budget, "reserved_tokens"),
    soul_chat_tokens: sum(soul, "settled_tokens"), cache_hit_rate: prompt ? sum(rows, "covered_hit_tokens") / prompt : null };
}

export function gapReview(s: Pick<SoulServices, "db" | "clock" | "archive">) {
  const ackedGapIds = () => new Set(s.db.runInTransaction(tx =>
    tx.prepare("SELECT gap_id FROM plugin_acked_gaps").all().map(r => String(r.gap_id))));
  const gaps = (all = s.archive.listCaptureGaps({})) => {
    const acked = ackedGapIds();
    return all.filter(g => !acked.has(g.gap_id)).map(g => ({ ...g, severity: "red" }));
  };
  function acknowledge(all: boolean, gapIds: unknown) {
    let ids: string[];
    if (all) {
      const acked = ackedGapIds();
      ids = s.archive.listCaptureGaps({}).map(g => g.gap_id).filter(id => !acked.has(id));
    } else if (Array.isArray(gapIds)) {
      ids = gapIds.map(v => {
        if (typeof v !== "string" || !v.trim()) invalid("Invalid gap_id");
        return v.trim();
      });
    } else {
      invalid("请指定要标记已读的断档编号，或明确选择全部已读");
    }
    const at = nowUtcIso(s.clock);
    const acked_count = s.db.runInTransaction(tx => {
      const stmt = tx.prepare("INSERT OR IGNORE INTO plugin_acked_gaps(gap_id, acked_at) VALUES(?, ?)");
      let n = 0;
      for (const id of ids) n += Number(stmt.run(id, at).changes);
      return n;
    });
    return { acked_count, remaining: gaps().length };
  }
  return { gaps, acknowledge };
}

export function todoSources(s: Pick<SoulServices, "db" | "archive">, scheduler: PolicySchedulerService | undefined, list: SharedTodo[]) {
  const policyMap = new Map<string, ConversationPolicy>();
  if (typeof scheduler?.listPolicies === "function") {
    for (const p of scheduler.listPolicies()) policyMap.set(p.scope_key, p);
  }
  const rosterLookup = (platform: string, accountId: string, senderId: string): string | null => {
    try {
      return s.db.runInTransaction(tx => {
        const has = tx.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='brain_roster_identities'").get();
        if (!has) return null;
        const row = tx.prepare(`SELECT p.display_name AS person_name, i.display_name AS id_name
          FROM brain_roster_identities i LEFT JOIN brain_roster_people p USING(person_id)
          WHERE i.platform=? AND i.account_id=? AND i.external_sender_id=? LIMIT 1`).get(platform, accountId, senderId);
        const name = row?.person_name || row?.id_name;
        return typeof name === "string" && name.trim() ? name.trim() : null;
      });
    } catch { return null; }
  };
  const rosterCache = new Map<string, string | null>();
  return list.map(t => {
    const ref = t.source_ref;
    if (ref?.namespace === "manual:soul") return { ...t, source_context: {
      platform: "soul", conversation_type: null, conversation_name: "大肥鱼对话（主人自建）",
      scope_key: null, sender_name: "主人", occurred_at: ref.occurred_at ?? null, excerpt: null,
    } };
    const rec = typeof s.archive?.getRecord === "function" && ref?.namespace && ref?.record_id
      ? s.archive.getRecord(ref.namespace, ref.record_id) : null;
    const rawScope = ref?.scope_key ?? rec?.scope_key ?? null;
    const canonical = rawScope && typeof scheduler?.resolveCanonicalScopeKey === "function"
      ? scheduler.resolveCanonicalScopeKey(rawScope) : rawScope;
    const policy = (canonical ? policyMap.get(canonical) : undefined) ?? (rawScope ? policyMap.get(rawScope) : undefined) ?? null;
    const platform = rec?.platform ?? policy?.platform
      ?? (ref?.namespace?.startsWith("qq") ? "qq" : ref?.namespace?.startsWith("wechat") ? "wechat" : "");
    const conversation_type = rec?.conversation_type ?? policy?.conversation_type ?? null;
    const conversation_name = policy?.display_name?.trim() || null;
    let sender_name = rec?.sender_name?.trim() || null;
    if (!sender_name && rec?.sender_id) {
      const key = `${rec.platform}\0${rec.account_id}\0${rec.sender_id}`;
      if (!rosterCache.has(key)) rosterCache.set(key, rosterLookup(rec.platform, rec.account_id, rec.sender_id));
      sender_name = rosterCache.get(key) || rec.sender_id;
    }
    const occurred_at = rec?.occurred_at ?? ref?.occurred_at ?? null;
    const rawText = rec?.text ? rec.text.replace(/\s+/g, " ").trim() : null;
    const excerpt = rawText ? (rawText.length > 400 ? rawText.slice(0, 400) + "…" : rawText) : null;
    const evidence_expired = t.evidence_status === "expired_after_retention" || (!rec && t.evidence_status !== "active");
    return {
      ...t,
      source_context: {
        platform,
        conversation_type,
        conversation_name,
        ...(conversation_name && conversation_name === (rec?.conversation_id ?? policy?.conversation_id) && { conversation_is_id: true }),
        scope_key: canonical ?? rawScope,
        sender_name,
        ...(sender_name && sender_name === rec?.sender_id && { sender_is_id: true }),
        occurred_at,
        excerpt,
        ...(evidence_expired ? { evidence_expired: true } : {}),
      },
    };
  });
}

// Use the same opaque reference for the selector and rows. Never send raw account IDs or notification text.
const receiverKey = (account: string) => createHash("sha256").update(account).digest("hex").slice(0, 16);
export async function notificationPage(archive: ArchiveService, windowControl: ReturnType<typeof wechatWindowControl>, a: Record<string, unknown>) {
  if (!archive.phoneNotificationAccounts || !archive.pagePhoneNotifications) return { available: false };
  const { account } = await windowControl.overview();
  const groups = archive.phoneNotificationAccounts();
  if (account && !groups.some(g => g.receiver_account_ref === account)) groups.unshift({
    receiver_account_ref: account, total: 0, linked: 0, truncated_pending: 0, unmatched: 0, last_archived_at: null,
  });
  const selected = groups.filter(g => receiverKey(g.receiver_account_ref) === a.receiver_account_ref);
  if (a.receiver_account_ref !== undefined && selected.length !== 1) invalid("未知的通知接收号");
  const status = a.status;
  if (status !== undefined && status !== "linked" && status !== "truncated_pending" && status !== "unmatched")
    invalid("未知的通知关联状态");
  const page = archive.pagePhoneNotifications({
    receiver_account_ref: selected[0]?.receiver_account_ref, status,
    limit: Number(a.limit ?? 10), offset: Number(a.offset ?? 0),
  });
  return {
    ...page, available: true,
    accounts: groups.map(g => ({ ...g, receiver_account_ref: receiverKey(g.receiver_account_ref),
      pc_receiver: account ? g.receiver_account_ref === account : null })),
    items: page.items.map(row => ({ ...row, receiver_account_ref: receiverKey(row.receiver_account_ref) })),
  };
}
