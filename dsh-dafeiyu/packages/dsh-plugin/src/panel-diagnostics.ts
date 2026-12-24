export type ScanDiagnostics = {
  scan_at: string; engine: string | null; fallbacks: number | null;
  pinned_checked_at: string | null; pinned_state: string | null; scans: number | null; skipped: number | null;
  scroll_pending: boolean | null; attempts: number | null; successes: number | null; takeovers: number | null;
  last_reason: string | null; last_pages: number | null; last_elapsed_ms: number | null; last_started_at: string | null;
};

export type NotificationMonitor = {
  enabled: boolean; running: boolean; persistent_shell: boolean | null; configuration_error: boolean;
  last_success_at: string | null; last_delivery_at: string | null;
  poll_mode: "idle" | "burst" | "backoff" | null;
} & Record<"shell_starts" | "consecutive_adb_errors" | "adb_errors" | "delivery_errors" | "dropped" |
  "possible_overwrites" | "unparsed_active" | "pending" | "last_period_ms" | "next_interval_ms", number | null>;
