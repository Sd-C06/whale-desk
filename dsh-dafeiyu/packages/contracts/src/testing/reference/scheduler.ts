import {
  assertId, assertInteger, assertPolicy, assertText, assertUtcIso, DafeiyuError, encodeScopeKey, decodeScopeKey, invalid, newId, nowUtcIso,
  systemClock, TOKEN_RESERVATION_TTL_MS, toBeijingDate,
  type ArchiveChangeItem, type BacklogAction, type BacklogAlert, type BudgetReservation, type BudgetSummary,
  type Clock, type ConversationMetadata, type ConversationPolicy, type DueConversationPlan, type PolicyInput, type PolicySchedulerService,
  type ReserveTokensRequest, type SchedulerServiceOptions, type SqliteTx, type StateDb, type TokenUsage,
  type WorkspaceGroup, type WorkspaceGroupInput,
} from "../../index.js";
import { FakeRows } from "./store.js";

type Entry = BudgetReservation & { state: "reserved" | "expired" | "settled"; actual?: TokenUsage };
function deadline(p: ConversationPolicy, start: string): string {
  if (p.tier === "daily" && p.daily_run_hhmm) {
    const daily = Date.parse(toBeijingDate(start) + "T" + p.daily_run_hhmm + ":00+08:00");
    return new Date(daily < Date.parse(start) ? daily + 86400000 : daily).toISOString();
  }
  return new Date(Date.parse(start) + p.delay_s * 1000).toISOString();
}

export class InMemorySchedulerReferenceFake implements PolicySchedulerService {
  private readonly db: StateDb;
  private readonly clock: Clock;
  private readonly groups: FakeRows<WorkspaceGroup>;
  private readonly policies: FakeRows<ConversationPolicy>;
  private readonly cursors: FakeRows<number>;
  private readonly entries: FakeRows<Entry>;
  private readonly pending: FakeRows<ArchiveChangeItem>;
  private readonly soulLimit: number;
  private readonly normalLimit: number;
  constructor(opts: SchedulerServiceOptions) {
    this.db = opts.state_db;
    this.clock = opts.clock ?? systemClock;
    this.normalLimit = opts.default_token_limits?.normal ?? 10000;
    this.soulLimit = opts.default_token_limits?.soul_wakeup ?? Infinity;
    this.groups = new FakeRows(this.db, "groups");
    this.policies = new FakeRows(this.db, "policies");
    this.cursors = new FakeRows(this.db, "cursors");
    this.entries = new FakeRows(this.db, "tokens");
    this.pending = new FakeRows(this.db, "pending_changes");
    // Reopening the scheduler after runner shutdown requeues unfinished claims.
    this.db.runInTransaction(tx => {
      for (const p of this.policies.list(tx)) {
        if (p.status === "processing" || !p.group_ids) this.policies.put(tx, p.scope_key, {
          ...p, group_ids: p.group_ids ?? (p.group_id ? [p.group_id] : []), status: p.status === "processing" ? "scheduled" : p.status,
        });
      }
    });
  }
  upsertGroup(g: WorkspaceGroupInput) {
    assertId("group", g.group_id);
    assertText(g.name, "name");
    assertText(g.topic_kind, "topic_kind");
    return this.db.runInTransaction(tx => {
      const now = nowUtcIso(this.clock);
      const row = { ...g, created_at: this.groups.get(tx, g.group_id)?.created_at ?? now, updated_at: now };
      this.groups.put(tx, g.group_id, row);
      return row;
    });
  }
  listGroups() { return this.db.runInTransaction(tx => this.groups.list(tx)); }
  acknowledgeConversation(key: string) {
    const p = this.getPolicy(key) ?? invalid("Unknown policy");
    return this.upsertPolicy(p, { acknowledge: true });
  }
  syncConversationMetadata(items: ConversationMetadata[], _now?: string, unnamedOnly = false) {
    for (const item of items) {
      const key = encodeScopeKey(item);
      const old = this.getPolicy(key);
      if (old && !old.display_name_custom && ((!unnamedOnly && item.display_name !== item.conversation_id) || !old.display_name || old.display_name === old.conversation_id))
        this.upsertPolicy({ ...old, display_name: item.display_name });
      else if (!old && !unnamedOnly) this.upsertPolicy({ ...item, scope_key: key, tier: "archive_only", delay_s: 0, daily_run_hhmm: null,
        group_id: null, alias_of_scope_key: null, daily_token_limit: this.normalLimit, allow_extract: false,
        allow_memory_write: true, allow_urgent_check: true });
    }
  }
  upsertPolicy(p: PolicyInput, edit?: { manual_name?: boolean; acknowledge?: boolean }) {
    if (Array.isArray(p.group_ids)) p = { ...p, group_id: p.group_ids[0] ?? null };
    assertPolicy(p);
    return this.db.runInTransaction(tx => {
      const old = this.policies.get(tx, p.scope_key);
      const group_ids = [...new Set(p.group_ids ?? (p.group_id ? [p.group_id] : []))];
      if (group_ids.some(id => !this.groups.get(tx, id))) invalid("Unknown workspace group");
      const row: ConversationPolicy = {
        display_name_custom: 0, discovered_at: null, discovery_acknowledged: 1,
        last_received_seq: 0, last_processed_seq: 0, last_received_at: null, last_processed_at: null,
        first_unprocessed_at: null, scheduled_fire_at: null, backlog_count: 0, status: "idle", budget_paused_since: null,
        ...old, ...p, trashed: p.trashed ?? old?.trashed ?? false, trashed_at: old?.trashed_at ?? null, group_ids, policy_version: (old?.policy_version ?? 0) + 1, updated_at: nowUtcIso(this.clock),
      };
      if (row.trashed || old?.trashed) {
        Object.assign(row, { tier: "archive_only", delay_s: 0, daily_run_hhmm: null, allow_extract: false,
          allow_urgent_check: false, allow_memory_write: false, discovery_acknowledged: 1, first_unprocessed_at: null,
          scheduled_fire_at: null, budget_paused_since: null, status: "idle",
          trashed_at: row.trashed ? old?.trashed_at ?? row.updated_at : null });
      }
      if (p.alias_of_scope_key) {
        const target = this.policies.get(tx, this.resolve(tx, p.alias_of_scope_key));
        if (target) {
          const hints = [...new Set([...target.group_ids, ...(old && !old.alias_of_scope_key ? old.group_ids : [])])];
          target.group_ids = hints;
          target.group_id = hints[0] ?? null;
          this.policies.put(tx, target.scope_key, target);
          Object.assign(row, { alias_of_scope_key: target.scope_key, group_ids: hints, group_id: target.group_id });
        }
      }
      if (edit?.manual_name) row.display_name_custom = 1;
      if (edit?.acknowledge) row.discovery_acknowledged = 1;
      this.policies.put(tx, p.scope_key, row);
      this.resolve(tx, p.scope_key);
      return row;
    });
  }
  private resolve(tx: SqliteTx, key: string) {
    const seen = new Set<string>();
    let next = key;
    for (;;) {
      if (seen.has(next)) invalid("Cyclic conversation alias");
      seen.add(next);
      const alias = this.policies.get(tx, next)?.alias_of_scope_key;
      if (!alias) return next;
      next = alias;
    }
  }
  resolveCanonicalScopeKey(key: string) { return this.db.runInTransaction(tx => this.resolve(tx, key)); }
  getPolicy(key: string) { return this.db.runInTransaction(tx => this.policies.get(tx, key)); }
  listPolicies() { return this.db.runInTransaction(tx => this.policies.list(tx)); }
  getArchiveCursorSeq() { return this.db.runInTransaction(tx => this.cursors.get(tx, "archive") ?? 0); }
  syncWatermarksInTx(tx: SqliteTx, changes: ArchiveChangeItem[]) {
    let cursor = this.cursors.get(tx, "archive") ?? 0;
    const touched = new Set<string>();
    for (const c of [...changes].sort((a, b) => a.seq - b.seq)) {
      if (c.seq <= cursor) continue;
      cursor = c.seq;
      if (c.op !== "created" && c.op !== "revised") continue;
      const scope = this.resolve(tx, c.scope_key);
      let p = this.policies.get(tx, scope);
      if (!p) {
        const id = decodeScopeKey(scope);
        p = { ...id, trashed: false, trashed_at: null, display_name_custom: 0, discovered_at: nowUtcIso(this.clock), discovery_acknowledged: 0,
          scope_key: scope, group_ids: [], display_name: c.display_name || id.conversation_id, group_id: null, alias_of_scope_key: null,
          tier: "archive_only", delay_s: 0, daily_run_hhmm: null,
          daily_token_limit: this.normalLimit, allow_extract: false, allow_memory_write: true,
          allow_urgent_check: true, policy_version: 1, last_processed_seq: 0, last_received_seq: 0,
          last_processed_at: null, last_received_at: null, first_unprocessed_at: null, scheduled_fire_at: null,
          status: "idle", backlog_count: 0, budget_paused_since: null, updated_at: c.archived_at };
      }
      if (c.display_name && !p.display_name_custom && (!p.display_name || p.display_name === p.conversation_id))
        p.display_name = c.display_name;
      p.last_received_seq = c.seq;
      p.last_received_at = c.archived_at;
      if (p.tier !== "archive_only" && p.allow_extract) {
        p.first_unprocessed_at ??= c.archived_at;
        p.scheduled_fire_at ??= deadline(p, p.first_unprocessed_at);
        if (p.status === "idle") p.status = "scheduled";
      }
      if (p.tier === "archive_only" && !p.trashed) {
        if (!p.backlog_count) p.last_processed_seq = c.seq;
      } else {
        p.backlog_count++;
        this.pending.put(tx, String(c.seq), { ...c, scope_key: scope });
      }
      p.updated_at = c.archived_at;
      this.policies.put(tx, scope, p);
      touched.add(scope);
    }
    this.cursors.put(tx, "archive", cursor);
    return { archive_cursor_seq: cursor, updated_scope_keys: [...touched] };
  }
  claimDueConversations(now: string, max_items: number) {
    assertUtcIso(now);
    assertInteger(max_items, "max_items");
    return this.db.runInTransaction(tx => {
      const plans: DueConversationPlan[] = [];
      const policies = this.policies.list(tx).sort((a, b) => (a.scheduled_fire_at ?? "").localeCompare(b.scheduled_fire_at ?? ""));
      for (const p of policies) {
        if (plans.length >= max_items) break;
        if (p.budget_paused_since && toBeijingDate(now) > toBeijingDate(p.budget_paused_since)) {
          p.budget_paused_since = null;
          p.status = p.backlog_count ? "scheduled" : "idle";
          this.policies.put(tx, p.scope_key, p);
        }
        if (p.trashed || !p.backlog_count || !p.scheduled_fire_at || p.scheduled_fire_at > now || p.alias_of_scope_key
          || p.tier === "archive_only" || !p.allow_extract || p.status !== "scheduled") continue;
        p.status = "processing";
        this.policies.put(tx, p.scope_key, p);
        plans.push({ scope_key: p.scope_key, group_id: p.group_id, group_ids: p.group_ids,
          workspace_groups: p.group_ids.map(id => this.groups.get(tx, id)!), workspace_group: p.group_id ? this.groups.get(tx, p.group_id) : null,
          after_seq: p.last_processed_seq, through_seq: p.last_received_seq, policy: p });
      }
      return plans;
    });
  }
  commitProcessedSeqInTx(tx: SqliteTx, key: string, seq: number, at: string, remaining: number) {
    const p = this.policies.get(tx, key);
    if (!p || seq < p.last_processed_seq || seq > p.last_received_seq) invalid("Invalid processed watermark");
    assertUtcIso(at);
    assertInteger(remaining, "remaining_backlog");
    const changes = this.pending.list(tx).filter(c => c.scope_key === key);
    for (const c of changes) if (c.seq <= seq) this.pending.delete(tx, String(c.seq));
    const next = changes.filter(c => c.seq > seq).sort((a, b) => a.seq - b.seq);
    if (next.length !== remaining) invalid("Remaining backlog does not match watermark");
    p.last_processed_seq = seq;
    p.last_processed_at = at;
    p.backlog_count = remaining;
    p.first_unprocessed_at = p.tier === "archive_only" ? null : next[0]?.archived_at ?? null;
    p.scheduled_fire_at = p.first_unprocessed_at ? deadline(p, p.first_unprocessed_at) : null;
    p.status = p.budget_paused_since ? "budget_paused" : p.scheduled_fire_at ? "scheduled" : "idle";
    p.updated_at = at;
    this.policies.put(tx, key, p);
  }
  private used(tx: SqliteTx, day: string, key: string, soul: boolean) {
    return this.entries.list(tx).filter(e => e.biz_date_bj === day && (e.slot_role === "soul_wakeup") === soul
      && (soul || e.scope_key === key) && e.state !== "expired")
      .reduce((sum, e) => sum + (e.actual?.total_tokens ?? e.estimated_tokens), 0);
  }
  reserveTokens(req: ReserveTokensRequest): BudgetReservation {
    assertInteger(req.estimated_tokens, "estimated_tokens", 1);
    const now = nowUtcIso(this.clock);
    const day = toBeijingDate(now);
    return this.db.runInTransaction(tx => {
      const soul = req.slot_role === "soul_wakeup";
      const p = this.policies.get(tx, req.scope_key);
      if (!soul && !p) invalid("Unknown budget scope");
      const limit = soul ? this.soulLimit : p!.daily_token_limit;
      if (limit !== null && this.used(tx, day, req.scope_key, soul) + req.estimated_tokens > limit)
        throw new DafeiyuError("BUDGET_EXCEEDED", "Daily token budget exhausted", true, { scope_key: req.scope_key });
      const row = { ...req, usage_id: newId("usage"), biz_date_bj: day, created_at: now,
        expires_at: new Date(Date.parse(now) + TOKEN_RESERVATION_TTL_MS).toISOString() };
      this.entries.put(tx, row.usage_id, { ...row, state: "reserved" });
      return row;
    });
  }
  settleTokens(id: string, actual?: TokenUsage) {
    this.db.runInTransaction(tx => {
      const e = this.entries.get(tx, id);
      if (!e) invalid("Unknown usage_id");
      if (e.state !== "reserved") return;
      if (actual) for (const n of [actual.prompt_tokens, actual.completion_tokens, actual.total_tokens]) assertInteger(n, "token usage");
      this.entries.put(tx, id, { ...e, state: "settled", actual });
      const p = this.policies.get(tx, e.scope_key);
      if (p && !p.trashed && e.slot_role !== "soul_wakeup" && e.biz_date_bj === toBeijingDate(nowUtcIso(this.clock))
        && p.daily_token_limit !== null && this.used(tx, e.biz_date_bj, e.scope_key, false) >= p.daily_token_limit) {
        p.status = "budget_paused";
        p.budget_paused_since ??= nowUtcIso(this.clock);
        this.policies.put(tx, p.scope_key, p);
      }
    });
  }
  reclaimExpiredReservations(now: string) {
    assertUtcIso(now);
    return this.db.runInTransaction(tx => {
      const expired = this.entries.list(tx).filter(e => e.state === "reserved" && e.expires_at <= now);
      for (const e of expired) this.entries.put(tx, e.usage_id, { ...e, state: "expired" });
      return expired.length;
    });
  }
  listBudgetSummary(day: string) {
    return this.db.runInTransaction(tx => {
      const rows = new Map<string, BudgetSummary>();
      for (const e of this.entries.list(tx).filter(e => e.biz_date_bj === day && e.state !== "expired")) {
        const key = e.scope_key + "|" + e.slot_role;
        const row = rows.get(key) ?? { biz_date_bj: day, scope_key: e.scope_key, slot_role: e.slot_role, reserved_tokens: 0, settled_tokens: 0 };
        if (e.state === "reserved") row.reserved_tokens += e.estimated_tokens;
        else row.settled_tokens += e.actual?.total_tokens ?? e.estimated_tokens;
        rows.set(key, row);
      }
      return [...rows.values()];
    });
  }
  listBacklogAlerts(): BacklogAlert[] {
    const now = this.clock.now().getTime();
    return this.listPolicies().flatMap<BacklogAlert>(p => {
      if (p.trashed) return [];
      if (p.backlog_count > 2000) return [{ scope_key: p.scope_key, backlog_count: p.backlog_count, reason: "high_backlog" }];
      if (p.budget_paused_since && now - Date.parse(p.budget_paused_since) >= 48 * 3600000)
        return [{ scope_key: p.scope_key, backlog_count: p.backlog_count, reason: "budget_paused" }];
      return [];
    });
  }
  applyBacklogAction(key: string, action: BacklogAction, extra_tokens?: number) {
    return this.db.runInTransaction(tx => {
      const p = this.policies.get(tx, key);
      if (!p) invalid("Unknown policy");
      if (action === "fast_forward") {
        this.commitProcessedSeqInTx(tx, key, p.last_received_seq, nowUtcIso(this.clock), 0);
        return this.policies.get(tx, key)!;
      }
      if (action === "boost_budget") {
        assertInteger(extra_tokens, "extra_tokens", 1);
        if (p.daily_token_limit !== null) p.daily_token_limit += extra_tokens;
        p.budget_paused_since = null;
        p.status = p.backlog_count ? "scheduled" : "idle";
      } else if (action === "archive_only") p.tier = "archive_only";
      else invalid("Unknown backlog action");
      this.policies.put(tx, key, p);
      return p;
    });
  }
}
