export type ChatSource = "panel" | "clawbot" | "urgent" | "ledger" | "activity" | "other";
export interface SoulToolTrace {
  id: string; name: string; label: string; status: "running" | "completed" | "failed" | "cancelled";
  summary: string; started_at: string; finished_at?: string;
}
export interface SoulQueuedItem {
  request_id: string; source: "panel" | "clawbot"; text: string;
}
export type SoulChatAttachmentInput =
  | { kind: "image"; name: string; media_type: string; data_base64: string }
  | { kind: "text"; name: string; content: string };

export interface SoulChatAttachmentSummary {
  kind: "image" | "text";
  name: string;
  media_type: string;
  bytes: number;
  width?: number;
  height?: number;
  attachment_id?: string;
}

export interface SoulChatMessage {
  tools?: SoulToolTrace[]; model_id?: string;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  id: string; role: "user" | "assistant"; source: ChatSource; text: string; at: string;
  fast_path?: boolean; source_label?: string;
  attachments?: SoulChatAttachmentSummary[];
}
export interface SoulPresenceSummary {
  line: string;
  pose_label: string;
  sky_label: string;
  mood_label: string;
  energy: number;
  mood: number;
  last_chat_gap: string | null;
  open_mine_todos: number;
  unread_urgent: number;
}
export interface SoulTriggerOrigin {
  at: string;
  role: "human" | "system" | "event";
  text_sig?: string;
}
export interface SoulChatSnapshot {
  active_tools?: SoulToolTrace[]; queued_items?: SoulQueuedItem[]; current_model?: { provider: string; model: string } | null;
  can_cancel?: boolean; can_compact?: boolean; today_tokens?: number; presence?: SoulPresenceSummary;
  trigger_origins?: SoulTriggerOrigin[];
  session_id: string | null; persona_name: string; busy: boolean; queued_count: number; messages: SoulChatMessage[];
}
