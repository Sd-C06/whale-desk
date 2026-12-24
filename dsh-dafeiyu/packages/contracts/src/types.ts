import type { ErrorCode } from "./errors.js";
import type { SqliteTx, StateDb } from "./state-db.js";
import type { Clock } from "./time.js";

export type ScopeKey = string;
export interface ScopeIdentity {
  platform: "qq" | "wechat" | "clawbot";
  account_id: string;
  conversation_type: "private" | "group";
  conversation_id: string;
}
export interface ConversationMetadata extends ScopeIdentity {
  platform: "qq" | "wechat";
  display_name: string;
}
export interface SourceRef {
  namespace: string;
  record_id: string;
  revision: number;
  scope_key?: ScopeKey;
  occurred_at?: string;
  time_source?: "platform" | "observed";
}
export type EvidenceStatus = "active" | "expired_after_retention";
export type JsonValue = null | string | number | boolean | JsonValue[] | { [key: string]: JsonValue };

export interface CanonicalMessageInput extends ScopeIdentity {
  platform: "qq" | "wechat";
  message_id: string;
  text: string;
  occurred_at: string;
  sender_id?: string | null;
  sender_name?: string | null;
  conversation_title?: string;
  time_source?: "platform" | "observed";
  observed_at?: string | null;
  platform_message_id?: string | null;
  platform_sent_at?: string | null;
  capture_method?: string;
  /** One-based occurrence among identical bubbles from one sender in the same confirmed OCR frame. */
  ocr_occurrence?: number;
  needs_review?: boolean;
}
export interface ArchivedRecord extends CanonicalMessageInput, Required<Pick<SourceRef, "namespace" | "record_id" | "revision" | "scope_key">> {
  archived_at: string;
  time_source: "platform" | "observed";
}
export interface IngestResult {
  status: "created" | "duplicate" | "ignored_purged" | "ignored_ocr_duplicate";
  source_ref: SourceRef;
}
export interface PhoneNotificationObservation {
  receiver_account_ref: string;
  device_ref: string;
  notification_key: string;
  observed_at: string;
  notification_when_ms: number | null;
  notification_updated_ms: number;
  notification_created_ms?: number | null;
  notification_ranking_ms?: number | null;
  title: string;
  text: string;
  parsed_sender: string | null;
  parsed_body: string;
  unread_count: number | null;
  truncated: boolean;
  source: "adb-notification" | "webhook-notification";
  platform_message_id?: null;
  platform_sent_at?: null;
}
type ParsedFields = "parsed_sender" | "parsed_body" | "unread_count" | "truncated";
export type PhoneNotificationRequest = PhoneNotificationObservation |
  (Omit<PhoneNotificationObservation, ParsedFields | "source"> & { source: "webhook-notification" });
export type PhoneMatch = "unmatched" | "linked_full";
export interface PhoneNotificationReceipt {
  observation_id: string;
  status: "created" | "duplicate";
  match_status: PhoneMatch;
}
export interface StoredPhoneNotification extends PhoneNotificationObservation {
  observation_id: string;
  archived_at: string;
  match_status: PhoneMatch;
  source_ref: SourceRef | null;
}
export type NotificationFilter = "linked" | "truncated_pending" | "unmatched";
export interface NotificationAccount {
  receiver_account_ref: string;
  total: number; linked: number; truncated_pending: number; unmatched: number;
  last_archived_at: string | null;
}
export interface NotificationSummary {
  observation_id: string; receiver_account_ref: string; observed_at: string;
  source: PhoneNotificationObservation["source"]; truncated: boolean;
  characters: number; has_sender: boolean; unread_count: number | null;
  status: NotificationFilter;
  pc: { record_id: string; revision: number } | null;
}
export interface PhoneNotificationArchive {
  ingestPhoneNotification(input: PhoneNotificationObservation): PhoneNotificationReceipt;
  listPhoneNotifications(opts?: { receiver_account_ref?: string; limit?: number }): StoredPhoneNotification[];
  phoneNotificationStats(receiver_account_ref?: string): {
    total: number; linked: number; truncated: number; unmatched: number; latest_updated_ms: number | null;
  };
  phoneNotificationAccounts(): NotificationAccount[];
  pagePhoneNotifications(opts?: { receiver_account_ref?: string; status?: NotificationFilter; limit?: number; offset?: number }):
    { items: NotificationSummary[]; total: number; limit: number; offset: number };
  lastPhoneNotificationAt(): string | null;
}
export interface CaptureGapInput {
  platform: ScopeIdentity["platform"];
  account_id: string;
  scope_key?: ScopeKey;
  gap_start_at: string;
  gap_end_at: string;
  reason: string;
  detail?: string;
}
export interface CaptureGapRecord extends CaptureGapInput { gap_id: string; created_at: string }
export interface ArchiveChangeItem extends SourceRef {
  seq: number;
  scope_key: ScopeKey;
  display_name?: string;
  op: "created" | "revised" | "deleted" | "purged";
  occurred_at: string;
  archived_at: string;
}
export interface ChangeBatch { items: ArchiveChangeItem[]; next_after_seq: number; has_more: boolean }
export type VerifySourceResult =
  | { status: "found_exact" | "found_revised"; record: ArchivedRecord; context: ArchivedRecord[] }
  | { status: "expired_after_retention" | "deleted" | "not_found" | "unavailable"; record: null };
export interface SearchQuery {
  order?: "asc" | "desc";
  /** Case-insensitive sender ID or display name, before pagination. */
  sender?: string;
  sender_identities?: Pick<RosterIdentity, "platform" | "account_id" | "external_sender_id">[];
  scope_keys: ScopeKey[];
  since_iso?: string;
  until_iso?: string;
  q?: string;
  sender_id?: string;
  cursor?: string;
  limit: number;
}
export interface PagedSearchResult { items: ArchivedRecord[]; total_matched: number; next_cursor: string | null }
export interface RetentionPurgeReceipt { dry_run: boolean; record_count: number; expired_refs: SourceRef[] }
export interface ArchiveService extends Partial<PhoneNotificationArchive> {
  lastWechatObservation?(account_id: string): string | null;
  ingestMessage(input: CanonicalMessageInput): IngestResult;
  recordCaptureGap(gap: CaptureGapInput): CaptureGapRecord;
  listCaptureGaps(opts: { since_iso?: string; scope_key?: ScopeKey; limit?: number }): CaptureGapRecord[];
  pullChanges(query: { namespaces?: string[]; after_seq: number; limit: number }): ChangeBatch;
  listConversationNames?(scope_keys: string[]): ConversationMetadata[];
  getRecord(namespace: string, record_id: string): ArchivedRecord | null;
  verifyRecordById(req: { namespace: string; record_id: string; expected_revision?: number; context_window?: number }): VerifySourceResult;
  searchRecords(query: SearchQuery): PagedSearchResult;
  runRetentionPurge(opts: { older_than_months: number; dry_run: boolean }): RetentionPurgeReceipt;
  close(): void;
}

export interface WorkspaceGroup {
  group_id: string;
  name: string;
  topic_kind: string;
  board_enabled: boolean;
  description: string | null;
  created_at: string;
  updated_at: string;
}
export type WorkspaceGroupInput = Omit<WorkspaceGroup, "created_at" | "updated_at">;
export interface PolicyInput extends ScopeIdentity {
  trashed?: boolean;
  trashed_at?: string | null;
  scope_key: ScopeKey;
  group_id: string | null;
  group_ids?: string[];
  alias_of_scope_key: ScopeKey | null;
  display_name: string;
  tier: "5m" | "10m" | "30m" | "3h" | "daily" | "archive_only" | "custom";
  delay_s: number;
  daily_run_hhmm?: string | null;
  allow_extract: boolean;
  allow_urgent_check: boolean;
  allow_memory_write: boolean;
  daily_token_limit: number | null;
}
export interface ConversationPolicy extends PolicyInput {
  trashed: boolean;
  trashed_at: string | null;
  group_ids: string[];
  display_name_custom: number;
  discovered_at: string | null;
  discovery_acknowledged: number;
  policy_version: number;
  last_received_seq: number;
  last_processed_seq: number;
  last_received_at: string | null;
  last_processed_at: string | null;
  first_unprocessed_at: string | null;
  scheduled_fire_at: string | null;
  backlog_count: number;
  status: "idle" | "scheduled" | "processing" | "budget_paused";
  budget_paused_since: string | null;
  updated_at: string;
}
export interface WatermarkSyncResult { archive_cursor_seq: number; updated_scope_keys: ScopeKey[] }
export interface DueConversationPlan {
  scope_key: ScopeKey;
  group_id: string | null;
  workspace_group: WorkspaceGroup | null;
  workspace_groups?: WorkspaceGroup[];
  group_ids?: string[];
  after_seq: number;
  through_seq: number;
  policy: ConversationPolicy;
}
export type SlotRole = "group_notes" | "coordination" | "soul_wakeup";
export interface TokenUsage { prompt_tokens: number; completion_tokens: number; total_tokens: number }
export interface ReserveTokensRequest { scope_key: ScopeKey; model_id: string; slot_role: SlotRole; estimated_tokens: number }
export interface BudgetReservation extends ReserveTokensRequest {
  usage_id: string;
  biz_date_bj: string;
  created_at: string;
  expires_at: string;
}
export interface BudgetSummary {
  biz_date_bj: string;
  scope_key: ScopeKey;
  slot_role: SlotRole;
  reserved_tokens: number;
  settled_tokens: number;
}
export interface BacklogAlert { scope_key: ScopeKey; backlog_count: number; reason: "high_backlog" | "budget_paused" }
export type BacklogAction = "boost_budget" | "fast_forward" | "archive_only";
export const TOKEN_RESERVATION_TTL_MS = 10 * 60_000;
export interface PolicySchedulerService {
  upsertGroup(g: WorkspaceGroupInput): WorkspaceGroup;
  listGroups(): WorkspaceGroup[];
  upsertPolicy(p: PolicyInput, edit?: { manual_name?: boolean; acknowledge?: boolean }): ConversationPolicy;
  acknowledgeConversation(scope_key: string): ConversationPolicy;
  syncConversationMetadata(items: ConversationMetadata[], now?: string, unnamedOnly?: boolean): void;
  getPolicy(scope_key: ScopeKey): ConversationPolicy | null;
  listPolicies(): ConversationPolicy[];
  resolveCanonicalScopeKey(scope_key: ScopeKey): ScopeKey;
  getArchiveCursorSeq(): number;
  syncWatermarksInTx(tx: SqliteTx, changes: ArchiveChangeItem[]): WatermarkSyncResult;
  listPendingSequences?(scope_key: string, after: number, through: number): number[];
  claimDueConversations(now_iso: string, max_items: number): DueConversationPlan[];
  reserveTokens(req: ReserveTokensRequest): BudgetReservation;
  settleTokens(usage_id: string, actual?: TokenUsage): void;
  reclaimExpiredReservations(now_iso: string): number;
  commitProcessedSeqInTx(tx: SqliteTx, scope_key: ScopeKey, processed_seq: number, processed_at: string, remaining_backlog: number): void;
  listBudgetSummary(biz_date_bj: string): BudgetSummary[];
  listBacklogAlerts(): BacklogAlert[];
  applyBacklogAction(scope_key: ScopeKey, action: BacklogAction, extra_tokens?: number): ConversationPolicy;
}

export type ConfidenceLevel = "owner_confirmed" | "authorized_role" | "group_confirmed" | "tentative";
export interface MatterField {
  field_name: string;
  value: JsonValue;
  confidence_level: ConfidenceLevel;
  source_ref: SourceRef;
  evidence_status: EvidenceStatus;
}
export interface Matter {
  matter_id: string; group_id: string; title: string; aliases: string[]; category: string;
  status: "active" | "completed" | "cancelled"; summary: string; board_visible: boolean; updated_at: string;
  schedule_status?: "rescheduled" | "cancelled";
}
export interface MatterDetail extends Matter {
  fields: MatterField[];
  field_history?: (MatterField & { intent?: string })[];
  candidate_sources?: SourceRef[];
  todos?: SharedTodo[];
}
export interface MatterConflict {
  conflict_id: string; matter_id: string; description: string; field_name: string;
  source_refs: SourceRef[]; status: "open" | "resolved";
}
export interface CreateTodoInput {
  title: string;
  ownership?: "mine" | "organization";
  matter_id?: string | null;
  due_at?: string | null;
  priority?: "normal" | "high";
  note?: string | null;
  source_ref?: SourceRef;
}
export interface SharedTodo {
  todo_id: string; matter_id: string | null; ownership: "mine" | "organization";
  assignee_person_id: string | null; assignee_name?: string; title: string; due_at: string | null;
  priority: "normal" | "high"; status: "open" | "done" | "dismissed"; source_ref: SourceRef; evidence_status: EvidenceStatus;
}
export interface RosterIdentity {
  platform: ScopeIdentity["platform"]; account_id: string; external_sender_id: string; display_name: string; confirmed: boolean;
}
export interface RosterPerson {
  person_id: string; display_name: string; org_name: string; is_owner: boolean;
  identities?: RosterIdentity[];
  roles?: { role_title: string; authority_scope: string; valid_from: string; valid_to: string | null }[];
  facts?: { fact_type: string; content: string; source_ref: SourceRef; evidence_status: EvidenceStatus }[];
}
export interface GroupLocalView {
  scope_key: ScopeKey; projects: { project_slug: string; title: string; summary: string; source_refs: SourceRef[] }[];
}
export interface OwnerDecision {
  matter_id?: string; title?: string; group_id?: string; field_name: string; value: JsonValue; source_ref: SourceRef;
}
export type OwnerDecisionResult =
  | { status: "applied"; matter: MatterDetail }
  | { status: "not_found" }
  | { status: "ambiguous"; code: "AMBIGUOUS_TARGET"; candidates: Matter[] };
export type CuratedCategory = "activity_review" | "confirmed_fact" | "owner_preference" | "member_profile";
export interface CuratedDocument {
  document_id: string; content_version: number; category: CuratedCategory; content: string; reason: string; source_refs: SourceRef[];
}
export interface PendingMemory extends Omit<CuratedDocument, "document_id" | "content_version"> {
  candidate_id: string; matter_id: string; status: "pending" | "confirmed" | "rejected"; created_at: string; decided_at: string | null;
}
export interface UrgentOwnerEvent {
  event_id: string; version: number; urgency: "attention" | "urgent"; matter_id: string | null;
  reason: "old_notice_conflict" | "matter_conflict" | "todo_due" | "urgent_change";
  summary: string; fallback_body: string; source_refs: SourceRef[]; expires_at: string;
}
export interface DailyOverview { biz_date_bj: string; matters: Matter[]; todos: SharedTodo[]; conflicts: MatterConflict[] }
export interface CoordThreadStatus {
  generation: number; turn_count: number; last_prompt_tokens: number;
  max_turns: number; max_prompt_tokens: number; rolled_at: string;
}
export interface LedgerQueryService {
  getCoordThreadStatus?(): CoordThreadStatus;
  resetCoordThread?(): CoordThreadStatus;
  getDailyOverview(biz_date_bj: string): DailyOverview;
  listBoardEvidence?(overview: DailyOverview): {
    matter_id: string; fields: MatterField[]; history: NonNullable<MatterDetail["field_history"]>;
  }[];
  listMatters(filter: { group_id?: string; status?: Matter["status"]; q?: string }): Matter[];
  getMatterDetail(matter_id: string): MatterDetail | null;
  listConflicts(status?: MatterConflict["status"]): MatterConflict[];
  applyOwnerDecision(decision: OwnerDecision): OwnerDecisionResult;
  createTodo?(input: CreateTodoInput): SharedTodo;
  updateTodo?(todo_id: string, action: "claim" | "complete" | "reopen" | "dismiss"): SharedTodo;
  listTodos(filter: { matter_id?: string; ownership?: SharedTodo["ownership"]; status?: SharedTodo["status"] }): SharedTodo[];
  importRoster(format: "csv" | "json", content: string): { imported_count: number };
  searchRoster(q: string): RosterPerson[];
  listPendingMemories(): PendingMemory[];
  confirmMemoryCandidate(id: string): PendingMemory;
  rejectMemoryCandidate(id: string): PendingMemory;
  markSourcesExpiredInTx(tx: SqliteTx, refs: SourceRef[]): void;
  getGroupLocalView(scope_key: ScopeKey): GroupLocalView;
}
export interface LlmInvokeResult { text: string; model_id: string; usage: TokenUsage | null; finish_reason: string }
export interface LlmChatMessage { role: "user" | "assistant"; content: string }
export interface LlmCaller {
  invoke(slot: "group_notes" | "coordination", prompt: string): Promise<LlmInvokeResult>;
  invokeConversation?(slot: "group_notes" | "coordination", messages: LlmChatMessage[]): Promise<LlmInvokeResult>;
}
export interface GroupNotes {
  group_ids?: string[];
  scope_key: ScopeKey; group_id: string | null; board_enabled: boolean; through_seq: number; summary: string; source_refs: SourceRef[];
  proposed_fields: MatterField[]; proposed_todos: SharedTodo[];
}
export interface BrainChanges {
  matters: MatterDetail[]; conflicts: MatterConflict[]; todos: SharedTodo[]; local_views: GroupLocalView[];
  pending_memories: PendingMemory[]; notifications: UrgentOwnerEvent[];
}
export interface BrainProcessor {
  // The runner supplies its scheduler so each actual model call, including an
  // optional coordination call, can reserve and settle the matching usage_id.
  extractGroupNotes(
    plan: DueConversationPlan,
    records: ArchivedRecord[],
    budget: ProcessingBudget,
    options?: { recent_context?: ArchivedRecord[] },
  ): Promise<GroupNotes | null>;
  mergeGroupNotes(notes: GroupNotes[], budget: ProcessingBudget): Promise<BrainChanges>;
  commitChangesInTx(tx: SqliteTx, changes: BrainChanges): void;
  flushMarkdownViews(): Promise<void>;
  listConfirmedMemoriesForDelivery(limit: number): CuratedDocument[];
  markMemoryDeliveredInTx(tx: SqliteTx, receipt: MemoryReceipt): void;
}
export type ProcessingBudget = Pick<PolicySchedulerService, "reserveTokens" | "settleTokens"> & Partial<Pick<PolicySchedulerService, "listGroups">>;
export interface RunnerTickReport { archive_cursor_seq: number; claimed_count: number; processed_count: number; pending_event_ids: string[];
  extraction_failures?: { through_seq: number; failed_at: string; reason: string }[];
}
export interface ProcessingRunner { tickOnce(now_iso: string): Promise<RunnerTickReport> }

export interface RecallQuery { q: string; limit: number; category?: CuratedCategory }
export interface CuratedHit extends CuratedDocument { bank_id: string; evidence_status: EvidenceStatus }
export interface MemoryReceipt { bank_id: string; document_id: string; content_version: number; status: "upserted" | "deleted" }
export interface BankStatus { active_bank: string; legacy_banks: string[]; document_count: number }
export interface MemoryService {
  upsertCuratedDocument(doc: CuratedDocument): Promise<MemoryReceipt>;
  deleteCuratedDocument(document_id: string): Promise<MemoryReceipt>;
  getCuratedDocumentById(document_id: string): Promise<CuratedHit | null>;
  recallCurated(query: RecallQuery): Promise<CuratedHit[]>;
  recallReadOnlyForExternalBot(query: RecallQuery): Promise<CuratedHit[]>;
  getBankStatus(): BankStatus;
  markSourcesExpiredInTx(tx: SqliteTx, refs: SourceRef[]): void;
}

export type OutboxStatus = "pending" | "sending" | "waiting_context" | "platform_accepted" | "failed" | "unknown" | "expired";
export const MAX_UNKNOWN_RETRIES = 1;
export type NotificationChannel = "desktop" | "windows" | "clawbot";
export interface OutboxInput {
  event_id: string; version: number; route: "clawbot"; binding_version: number; account_id: string; owner_id: string;
  body: string; available_at: string; expires_at: string;
}
export interface OutboxItem extends OutboxInput {
  last_error_code?: string | null; last_error_msg?: string | null;
  delivery_id: string; status: OutboxStatus; unknown_retry_count: 0 | 1; attempt: number;
  lease_token: string | null; lease_until: string | null;
}
export interface OutboxClaimRequest { account_id: string; owner_id: string; limit: number }
export interface OutboxResultRequest {
  delivery_id: string; lease_token: string; status: "platform_accepted" | "waiting_context" | "failed" | "unknown";
  receipt?: JsonValue; error_code?: string; error_message?: string;
}
export interface OutboxService {
  enqueueInTx(tx: SqliteTx, item: OutboxInput): OutboxItem;
  claimOutbox(req: OutboxClaimRequest): OutboxItem[];
  reportOutboxResult(req: OutboxResultRequest): OutboxItem;
  wakeWaitingContextForOwner(account_id: string, owner_id: string, now_iso: string): number;
  listOutboxStatus(filter: { event_id?: string; status?: OutboxStatus }): OutboxItem[];
  markOwnerRead(event_id: string, version: number, channel: NotificationChannel): void;
}
export interface DispatchReport { dispatched_count: number; fallback_count: number; pending_count: number }
export interface NotificationDispatcher { drainPendingNotifications(now_iso: string): Promise<DispatchReport> }

export interface OwnerChannel { account_id: string; owner_id: string }
export interface OwnerBinding extends OwnerChannel { session_id: string; binding_version: number }
export interface BindingReceipt { ok: true; session_id: string; binding_version: number }
export interface OwnerInboundRequest { account_id: string; sender_id: string; message_id: string; request_id: string; text: string }
export interface OwnerInboundResult { ok: true; session_id: string; request_id: string; reply: string }
export interface OwnerChatBridge {
  bindOwnerChannel(input: OwnerChannel): Promise<BindingReceipt>;
  getBinding(): OwnerBinding | null;
  sendOwnerMessage(req: OwnerInboundRequest): Promise<OwnerInboundResult>;
}

export type AdapterMessageRequest = Omit<OwnerInboundRequest, "request_id"> & { chat_type: "private"; request_id?: string };
export interface AdapterSourceRecord extends ArchivedRecord {
  id: string;
  kind: `${ArchivedRecord["platform"]}-message`;
  display_name?: string;
  metadata: Omit<ArchivedRecord, "text" | "record_id" | "scope_key" | "revision" | "archived_at" | "namespace"> & {
    event_type: "message"; direction: "inbound"; received_at: string; sender_id_type?: "display_name";
  };
}
export interface HttpErrorBody { error: { code: Lowercase<ErrorCode>; message: string; retryable?: boolean } }
export type GatewayHttpError = { status: 400 | 401 | 403 | 409 | 502; body: HttpErrorBody };
type NotFound = { status: 404; body: { error: { code: "not_found"; message: string } } };
type Route<Request, Body, Status extends number = 200, ExtraError = never> = {
  request: Request;
  response: { status: Status; body: Body } | GatewayHttpError | ExtraError;
};
export interface AdapterHttpContract {
  "GET /api/health": Route<void, { service: "bf65-console"; pid: number; instance: string }>;
  "GET /api/sources/:namespace/:id": Route<{ namespace: string; id: string }, AdapterSourceRecord, 200, NotFound>;
  "POST /api/ingest/conversation-metadata": Route<{ items: ConversationMetadata[] }, { count: number }, 200, NotFound>;
  "POST /api/ingest/messages": {
    request: CanonicalMessageInput;
    response: GatewayHttpError
      | { status: 201; body: IngestResult & { status: "created" } }
      | { status: 200; body: IngestResult & { status: Exclude<IngestResult["status"], "created"> } };
  };
  "POST /api/ingest/capture-gap": Route<CaptureGapInput, CaptureGapRecord, 201>;
  "POST /api/ingest/phone-notifications": Route<PhoneNotificationRequest, PhoneNotificationReceipt, 200 | 201, NotFound>;
  "POST /api/clawbot/binding": Route<OwnerChannel, BindingReceipt>;
  "POST /api/clawbot/message": Route<AdapterMessageRequest, OwnerInboundResult>;
  "POST /api/clawbot/outbox/claim": Route<OutboxClaimRequest, { items: OutboxItem[] }>;
  "POST /api/clawbot/outbox/result": Route<OutboxResultRequest, OutboxItem>;
}
export interface GatewayServer {
  start(): Promise<void>;
  close(): Promise<void>;
  address(): { host: "127.0.0.1"; port: number } | null;
}

export interface ArchiveServiceOptions {
  archive_db_path: string; search_index_db_path: string; attachments_root?: string; fts5_enabled: boolean; clock?: Clock;
}
export interface SchedulerServiceOptions {
  state_db: StateDb; clock?: Clock; default_token_limits?: { important: number; normal: number; soul_wakeup: number };
}
export interface MemoryServiceOptions {
  state_db: StateDb; hindsight_url: string; active_bank: string; legacy_banks?: string[]; fetch_impl?: typeof fetch; clock?: Clock;
}
export interface BrainServiceOptions { coord_max_turns?: number; coord_max_prompt_tokens?: number; state_db: StateDb; markdown_root: string; llm: LlmCaller; clock?: Clock }
export interface ProcessingRunnerOptions {
  state_db: StateDb; archive: ArchiveService; scheduler: PolicySchedulerService; processor: BrainProcessor;
  memory: MemoryService; micro_batch_window_ms?: number; clock?: Clock;
}
export interface OutboxServiceOptions { state_db: StateDb; clock?: Clock; max_unknown_retries?: number }
export interface GatewayServerOptions {
  wallpaper_state?: () => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;
  wallpaper_media?: (query: { file: string; theme?: string }) =>
    Promise<{ path: string; content_type: string } | null> | { path: string; content_type: string } | null;
  host: "127.0.0.1"; port: number; owner_bearer_token: string; clawbot_bearer_token: string;
  onConversationMetadata?(items: ConversationMetadata[]): void;
  archive: ArchiveService; outbox: OutboxService; owner_chat_bridge: OwnerChatBridge; clock?: Clock;
}
export interface ModuleFactories {
  createArchiveService(opts: ArchiveServiceOptions): ArchiveService;
  createSchedulerService(opts: SchedulerServiceOptions): PolicySchedulerService;
  createMemoryService(opts: MemoryServiceOptions): MemoryService;
  createBrainService(opts: BrainServiceOptions): { ledger: LedgerQueryService; processor: BrainProcessor };
  createProcessingRunner(opts: ProcessingRunnerOptions): ProcessingRunner;
  createOutboxService(opts: OutboxServiceOptions): OutboxService;
  createGatewayServer(opts: GatewayServerOptions): GatewayServer;
}
