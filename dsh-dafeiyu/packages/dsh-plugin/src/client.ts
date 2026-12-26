// The DSH web loader executes a classic script and supplies its own React instance.
interface PanelReact {
  createElement(tag: unknown, props: object | null, ...children: unknown[]): unknown;
  memo<T>(component: T): T;
  useState<T>(initial: T): [T, (value: T | ((old: T) => T)) => void];
  useEffect(callback: () => void | (() => void), deps: unknown[]): void;
  useRef<T>(initial: T): { current: T };
}
interface PanelClient {
  layout: { selectPanel(id: string): void };
  slots: { inject(name: string, cb: () => unknown): void; register(options: object, view: (props?: { size?: number }) => unknown): unknown };
  uiWorkspace?: { openSession?(id: string): void | Promise<void> };
  get?<T = unknown>(name: string): T | undefined;
  inject?(deps: string[], cb: (scope: PanelClient) => void): unknown;
}
interface SoulNavigation {
  enter(external: boolean): Promise<void>;
  canEnter(): boolean;
  frameReady(): void;
  cancelEntry(): void;
  inside(): boolean;
  exit(): Promise<void>;
}
type SettingsTarget = "models" | "soul" | "memory" | "persona" | "capture";
type WorkbenchIntent = { tab: number; section: SettingsTarget; anchor?: "memories" | "desktop" | "policies" | "notifications" };
interface Window {
  __ModuleLoader__: { load(module: { id: string; factory(get: (id: string) => PanelReact): unknown }): void };
  __DFY_INIT_VIZOR__?: (hostReact: PanelReact) => {
    mountVizorCss(ctx: PanelClient): void;
    createSoulNavigation(ctx: PanelClient, getService: (name: string) => unknown, mainSession: (signal: AbortSignal) => Promise<string>): SoulNavigation;
    createVizorHeroFrame(
      ctx: PanelClient,
      helpers: {
        navigation: SoulNavigation;
        openWorkbenchTab(idx: number, section?: SettingsTarget, anchor?: WorkbenchIntent["anchor"]): void;
        getService?<T = unknown>(name: string): T | undefined;
      },
    ): (props?: unknown) => unknown;
  };
}

type TokenRow = Pick<import("@dafeiyu/contracts").BudgetSummary, "scope_key" | "reserved_tokens" | "settled_tokens"> &
  Partial<import("@dafeiyu/scheduler").CacheSummary>;

type ScanDiagnostics = import("./panel-diagnostics").ScanDiagnostics;
type WechatWindowState = {
  diagnostics?: ScanDiagnostics | null;
  mode: "primary" | "offscreen" | "minimized" | "missing" | "unknown";
  pending_count?: number | null; pending_unverified_count?: number | null;
  available: boolean; taskbar_toggle_enabled: boolean; collector_status: string | null; last_result: string | null;
};

type TodoSourceContext = {
  platform: string;
  conversation_type: string | null;
  conversation_name: string | null;
  scope_key: string | null;
  sender_name: string | null;
  occurred_at: string | null;
  excerpt: string | null;
  evidence_expired?: boolean;
};
type BoardTodo = import("@dafeiyu/contracts").SharedTodo & { source_context?: TodoSourceContext };

type OverviewPayload = {
  scope?: string;
  policy_names?: {scope_key: string; display_name: string}[];
  policy_stats?: { total: number; active: number; discoveries: number; scheduled: number };
  board_stats?: { matters: number; conflicts: number; todos: number; memories: number; desktop: number };
  inbox_health?: {
    main: { online: boolean | null; last_received_at: string | null };
    receiver: { online: boolean | null; last_received_at: string | null };
    last_wechat_observed_at?: string | null; last_notification_at?: string | null; engine?: string | null;
    heartbeat_at: string | null; review_count: number | null; review_scope: string | null;
    unread_gaps: number; new_gaps: number; wechat_new_gaps: number;
    model_pending: number; pending_scope: string | null;
  };
  wechat_window?: WechatWindowState;
  coord_thread?: import("@dafeiyu/contracts").CoordThreadStatus | null;
  overview: import("@dafeiyu/contracts").DailyOverview;
  agenda_matters?: (import("@dafeiyu/contracts").Matter & { agenda_tag: "today_event" | "updated_today" })[];
  open_conflicts?: import("@dafeiyu/contracts").DailyOverview["conflicts"];
  conflict_titles?: Record<string, string>;
  board_todos: BoardTodo[];
  evidence: { matter_id: string; fields: import("@dafeiyu/contracts").MatterField[];
    history: NonNullable<import("@dafeiyu/contracts").MatterDetail["field_history"]> }[];
  reviewed_memories: { candidate_id: string; status: string; title: string; decided_at: string; remote_status: string | null }[];
  model_cache: { model: string; hits: number; inputs: number }[];
  groups: import("@dafeiyu/contracts").WorkspaceGroup[];
  policies: import("@dafeiyu/contracts").ConversationPolicy[];
  default_token_limits?: import("@dafeiyu/contracts").SchedulerServiceOptions["default_token_limits"];
  backlog: import("@dafeiyu/contracts").BacklogAlert[];
  gaps: import("@dafeiyu/contracts").CaptureGapRecord[];
  pending_memories: import("@dafeiyu/contracts").PendingMemory[];
  tokens: Record<string, TokenRow[]>;
  outbox: import("@dafeiyu/contracts").OutboxItem[];
  desktop_items: { item_id?: string; event_id?: string; version?: number; urgency?: string; title?: string; body: string; created_at?: string; read_at?: string | null }[];
  session_id?: string | null;
  binding?: { account_id: string; owner_id: string; binding_version: number } | null;
  verify_source_calls?: number;
};

window.__ModuleLoader__.load({ id: "@dafeiyu/dsh-plugin", factory(get) {
  const hostReact = get("react");
  const { createElement: h, memo, useState, useEffect, useRef } = hostReact;

  const STYLE_ID = "dfy-dsh-plugin-styles";
  const PANEL_CSS = `
.dfy-root {
  --dfy-bg: var(--dsw-alias-bg-base, #111318);
  --dfy-surface: var(--dsw-alias-bg-layer-1, #181b22);
  --dfy-surface-2: var(--dsw-alias-bg-layer-2, #1f242e);
  --dfy-surface-3: var(--dsw-alias-bg-layer-3, #272d3a);
  --dfy-hover: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.1));
  --dfy-active: var(--dsw-alias-interactive-bg-active, rgba(127, 127, 127, 0.16));
  --dfy-border: var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2));
  --dfy-border-strong: var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.32));
  --dfy-text: var(--dsw-alias-label-primary, #eef1f6);
  --dfy-text-2: var(--dsw-alias-label-secondary, #a7b0c0);
  --dfy-text-3: var(--dsw-alias-label-tertiary, #778196);
  --dfy-brand: var(--dsw-alias-brand-primary, #4d8eff);
  --dfy-brand-fg: var(--dsw-alias-label-primary-foreground, #ffffff);
  --dfy-ok: var(--dsw-alias-state-success-primary, #2fb370);
  --dfy-warn: var(--dsw-alias-state-warn-primary, #e59c36);
  --dfy-err: var(--dsw-alias-state-error-primary, #e05252);
  --dfy-qq: #3d9bff;
  --dfy-mono: var(--dsw-font-family-mono, var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace));
  /* Type, spacing and radius scale. */
  --dfy-fs-xs: 11px; --dfy-fs-sm: 12px; --dfy-fs-md: 13px; --dfy-fs-lg: 15px; --dfy-fs-title: 18px;
  --dfy-sp-1: 4px; --dfy-sp-2: 8px; --dfy-sp-3: 12px; --dfy-sp-4: 16px; --dfy-sp-5: 24px;
  --dfy-r-sm: 6px; --dfy-r-md: 10px; --dfy-r-lg: 14px;
  --dfy-radius: var(--dsw-radius-md, var(--dfy-r-md));
  --dfy-top: var(--dsh-frame-top-clearance, 0px);
  /* State colours are mixed with the host text colour, so they stay readable on light and dark hosts. */
  --dfy-brand-soft: color-mix(in srgb, var(--dfy-brand) 13%, transparent);
  --dfy-brand-line: color-mix(in srgb, var(--dfy-brand) 40%, transparent);
  --dfy-brand-text: color-mix(in srgb, var(--dfy-brand) 72%, var(--dfy-text));
  --dfy-ok-soft: color-mix(in srgb, var(--dfy-ok) 13%, transparent);
  --dfy-ok-line: color-mix(in srgb, var(--dfy-ok) 40%, transparent);
  --dfy-ok-text: color-mix(in srgb, var(--dfy-ok) 72%, var(--dfy-text));
  --dfy-warn-soft: color-mix(in srgb, var(--dfy-warn) 14%, transparent);
  --dfy-warn-line: color-mix(in srgb, var(--dfy-warn) 42%, transparent);
  --dfy-warn-text: color-mix(in srgb, var(--dfy-warn) 72%, var(--dfy-text));
  --dfy-err-soft: color-mix(in srgb, var(--dfy-err) 13%, transparent);
  --dfy-err-line: color-mix(in srgb, var(--dfy-err) 42%, transparent);
  --dfy-err-text: color-mix(in srgb, var(--dfy-err) 75%, var(--dfy-text));
  --dfy-qq-soft: color-mix(in srgb, var(--dfy-qq) 13%, transparent);
  --dfy-qq-line: color-mix(in srgb, var(--dfy-qq) 36%, transparent);
  --dfy-qq-text: color-mix(in srgb, var(--dfy-qq) 72%, var(--dfy-text));
  --dfy-shadow: 0 10px 28px color-mix(in srgb, #000 22%, transparent);
  color: var(--dfy-text);
  background: var(--dfy-bg);
  height: 100%;
  overflow: auto;
  box-sizing: border-box;
  padding: 0 var(--dfy-sp-5);
  font-size: var(--dfy-fs-md);
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
/* The chat tab fills the window: header and tabs stay put, only the message log scrolls. */
.dfy-root[data-tab="chat"] { display: flex; flex-direction: column; }
.dfy-root[data-tab="chat"] > .dfy-container { flex: 1 1 auto; min-height: 0; width: 100%; gap: 10px; padding-bottom: var(--dfy-sp-3); }
.dfy-container {
  container: dfy-panel / inline-size;
  max-width: 1180px;
  margin: 0 auto;
  padding: calc(var(--dfy-top) + 14px) 0 32px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.dfy-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
}
.dfy-brand-block { display: flex; align-items: center; gap: 10px; min-width: 0; }
.dfy-logo {
  width: 32px;
  height: 32px;
  border-radius: var(--dfy-r-md);
  background: linear-gradient(135deg, color-mix(in srgb, var(--dfy-brand) 22%, transparent), color-mix(in srgb, var(--dfy-ok) 16%, transparent));
  border: 1px solid var(--dfy-border-strong);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dfy-brand);
  flex-shrink: 0;
}
.dfy-title-wrap { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dfy-title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dfy-title {
  margin: 0;
  font-size: var(--dfy-fs-title);
  font-weight: 650;
  letter-spacing: -0.01em;
  color: var(--dfy-text);
}
.dfy-subtitle { margin: 0; font-size: var(--dfy-fs-sm); color: var(--dfy-text-3); }
.dfy-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--dfy-sp-2); }
.dfy-btn {
  appearance: none;
  border: 1px solid var(--dfy-border-strong);
  background: var(--dfy-surface-2);
  color: var(--dfy-text);
  border-radius: 8px;
  padding: 5px 12px;
  font: inherit;
  font-size: var(--dfy-fs-sm);
  font-weight: 500;
  line-height: 1.35;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  text-decoration: none;
  transition: background 140ms ease, border-color 140ms ease, transform 80ms ease;
}
.dfy-btn:hover { background: var(--dfy-hover); border-color: var(--dfy-brand); }
.dfy-btn:active { transform: translateY(0.5px); }
.dfy-btn:focus-visible { outline: 2px solid var(--dfy-brand); outline-offset: 1px; }
.dfy-btn-primary { background: var(--dfy-brand); border-color: transparent; color: var(--dfy-brand-fg); }
.dfy-btn-primary:hover { filter: brightness(1.08); background: var(--dfy-brand); border-color: transparent; }
.dfy-btn-ghost { background: transparent; border-color: var(--dfy-border); color: var(--dfy-text-2); }
.dfy-btn-ghost:hover { color: var(--dfy-text); background: var(--dfy-hover); }
.dfy-btn-sm { padding: 3px 9px; font-size: var(--dfy-fs-sm); border-radius: var(--dfy-r-sm); }
.dfy-btn-ok { border-color: var(--dfy-ok-line); color: var(--dfy-ok-text); background: var(--dfy-ok-soft); }
.dfy-btn-ok:hover { background: color-mix(in srgb, var(--dfy-ok) 22%, transparent); border-color: var(--dfy-ok); }
.dfy-btn-warn { border-color: var(--dfy-warn-line); color: var(--dfy-warn-text); background: var(--dfy-warn-soft); }
.dfy-btn-warn:hover { background: color-mix(in srgb, var(--dfy-warn) 24%, transparent); border-color: var(--dfy-warn); }
.dfy-btn-danger { border-color: var(--dfy-err-line); color: var(--dfy-err-text); background: var(--dfy-err-soft); }
.dfy-btn-danger:hover { background: color-mix(in srgb, var(--dfy-err) 22%, transparent); border-color: var(--dfy-err); }
.dfy-section[aria-label="后台服务"] { container: dfy-services / inline-size; }
.dfy-health {
  display: grid;
  grid-template-columns: auto repeat(3, minmax(0, 1.18fr)) repeat(4, minmax(0, 1fr));
  align-items: stretch;
  gap: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--dfy-border);
}
.dfy-health-caption, .dfy-health-item {
  display: flex; flex-direction: column; justify-content: center; gap: 3px;
  padding: 5px 7px; color: var(--dfy-text); text-align: left;
  font: inherit; font-size: var(--dfy-fs-sm); line-height: 1.45;
}
.dfy-health-item { border: 0; border-radius: var(--dfy-r-sm); background: transparent; cursor: pointer; }
.dfy-health-item span { color: var(--dfy-text-2); font-size: var(--dfy-fs-xs); font-variant-numeric: tabular-nums; }
.dfy-health-item[data-warn="true"] strong { color: var(--dfy-warn-text); }
.dfy-health-item:hover, .dfy-health-item:focus-visible { background: var(--dfy-hover); }
.dfy-health-item:hover strong { text-decoration: underline; }
.dfy-root [data-section]:focus, .dfy-root details[data-scope]:focus { outline: 2px solid var(--dfy-brand); }
@container dfy-services (max-width: 970px) {
  .dfy-health { grid-template-columns: repeat(4,minmax(0,1fr)); }
}
@container dfy-services (max-width: 460px) {
  .dfy-health { grid-template-columns: repeat(2,minmax(0,1fr)); }
}
/* Thin status band used outside the board and session tabs. */
.dfy-statusband {
  border: 1px solid var(--dfy-border); border-radius: var(--dfy-r-md); background: var(--dfy-surface); min-width: 0;
}
.dfy-statusband > summary {
  list-style: none; display: flex; align-items: center; gap: 10px; padding: 5px 12px; cursor: pointer;
  font-size: var(--dfy-fs-sm); color: var(--dfy-text-2); white-space: nowrap; overflow: hidden; user-select: none;
}
.dfy-statusband > summary::-webkit-details-marker { display: none; }
.dfy-statusband > summary::after { content: "展开 ▾"; margin-left: auto; padding-left: 8px; color: var(--dfy-text-3); }
.dfy-statusband[open] > summary::after { content: "收起 ▴"; }
.dfy-statusband > summary:hover { background: var(--dfy-hover); }
.dfy-statusband-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.dfy-statusband-body {
  container: dfy-services / inline-size;
  display: flex; flex-direction: column; gap: 10px; padding: 4px 12px 12px; border-top: 1px solid var(--dfy-border);
}
.dfy-dot { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; color: var(--dfy-text-2); font-size: var(--dfy-fs-sm); }
.dfy-dot::before { content: ""; flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dfy-text-3); }
.dfy-dot[data-tone="ok"]::before { background: var(--dfy-ok); }
.dfy-dot[data-tone="warn"]::before { background: var(--dfy-warn); }
.dfy-dot[data-tone="err"]::before { background: var(--dfy-err); }
.dfy-dot[data-tone="brand"]::before { background: var(--dfy-brand); }
.dfy-diagnostics, .dfy-notification-accounts {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 250px), 1fr)); gap: 10px;
  font-variant-numeric: tabular-nums;
}
.dfy-diagnostics > div { border-left: 2px solid var(--dfy-border-strong); padding-left: 10px; }
.dfy-diagnostics small, .dfy-notification-row small { display: block; color: var(--dfy-text-2); line-height: 1.6; }
.dfy-notification-accounts .dfy-card { padding: 10px 12px; }
.dfy-notification-list { max-height: 280px; overflow: auto; }
.dfy-notification-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  padding: 8px 2px; border-top: 1px solid var(--dfy-border); gap: 6px 14px; font-size: var(--dfy-fs-md); }
.dfy-notification-row > div { min-width: 0; overflow-wrap: anywhere; }
.dfy-service-tools { display: flex; flex-wrap: wrap; align-items: center; gap: var(--dfy-sp-2); }
.dfy-service-tools h3 { margin-right: auto; }
.dfy-service-list {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr));
  column-gap: 18px; margin-top: 6px; max-height: min(27vh, 220px); overflow-y: auto;
}
.dfy-service-list > p { grid-column: 1 / -1; margin: 2px 0; }
.dfy-selected { max-height: 132px; overflow-y: auto; padding: 6px 10px; border-left: 3px solid var(--dfy-brand); }
.dfy-selected > div { padding-block: 3px; overflow-wrap: anywhere; }
.dfy-evidence { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; overflow-wrap: anywhere; margin-block: 6px; }
.dfy-evidence small { color: var(--dfy-text-2); }
.dfy-root button:disabled { opacity: .55; cursor: default; }
.dfy-service-row {
  display: grid; grid-template-columns: minmax(0, 1fr) max-content max-content;
  align-items: center; gap: 8px; padding: 4px 0; border-top: 1px solid var(--dfy-border);
}
.dfy-service-detail { font-size: var(--dfy-fs-sm); color: var(--dfy-text-2); overflow-wrap: anywhere; }
.dfy-service-status { display: inline-flex; align-items: center; gap: 6px; font-size: var(--dfy-fs-sm); }
.dfy-service-status::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--dfy-text-3); }
.dfy-service-status[data-state="running"]::before { background: var(--dfy-ok); }
.dfy-service-status[data-state="starting"]::before { background: var(--dfy-warn); }
.dfy-service-status[data-state="failed"]::before { background: var(--dfy-err); }
.dfy-service-tools button:disabled, .dfy-service-row button:disabled { opacity: .55; cursor: wait; }

.dfy-kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; }
.dfy-kpi {
  background: var(--dfy-surface);
  border: 1px solid var(--dfy-border);
  border-radius: var(--dfy-radius);
  padding: 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.dfy-kpi-label {
  font-size: var(--dfy-fs-xs);
  color: var(--dfy-text-3);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.dfy-kpi-value {
  font-size: var(--dfy-fs-title);
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  color: var(--dfy-text);
}
.dfy-kpi-sub { font-size: var(--dfy-fs-xs); color: var(--dfy-text-2); display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

/* Tabs sit right under the header and stay pinned while the page scrolls. */
.dfy-nav-bar {
  position: sticky;
  top: var(--dfy-top);
  z-index: 6;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  margin-top: -6px;
  padding: 6px 0;
  background: var(--dfy-bg);
  border-bottom: 1px solid var(--dfy-border);
}
.dfy-room-frame {
  display:block; width:100%; height:auto; aspect-ratio:16/9; min-height:460px;
  border:1px solid var(--dfy-border); border-radius:var(--dfy-r-lg); background:#0a1018;
}
.dfy-room-tools { font-size:var(--dfy-fs-sm); gap:8px; justify-content:flex-start; }
.dfy-room-tools .dfy-badge { white-space:normal; overflow-wrap:anywhere; }
.dfy-room-editor { min-width:0; margin:0; }
.dfy-room-fields { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(165px,100%),1fr)); gap:10px; align-items:end; }
.dfy-room-fields .dfy-field, .dfy-room-editor :is(input,select) { min-width:0; max-width:100%; }
.dfy-tabs {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  padding: 3px;
  background: var(--dfy-surface);
  border: 1px solid var(--dfy-border);
  border-radius: var(--dfy-r-md);
}
.dfy-tab {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--dfy-text-2);
  padding: 5px 12px;
  border-radius: 7px;
  font: inherit;
  font-size: var(--dfy-fs-md);
  font-weight: 500;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease;
}
.dfy-tab:hover { color: var(--dfy-text); background: var(--dfy-hover); }
.dfy-tab[aria-pressed="true"] {
  background: var(--dfy-surface-3);
  color: var(--dfy-text);
  box-shadow: 0 1px 2px color-mix(in srgb, #000 20%, transparent);
}

.dfy-status { margin: 0; min-height: 0; font-size: var(--dfy-fs-sm); }
.dfy-nav-bar .dfy-status:empty { flex: 0 0 0; }
.dfy-nav-bar .dfy-status { flex: 1 1 220px; min-width: 0; }
.dfy-nav-bar .dfy-status-box { padding: 4px 10px; }
.dfy-status-box {
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--dfy-brand-soft);
  border: 1px solid var(--dfy-brand-line);
  color: var(--dfy-text);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  overflow-wrap: anywhere;
}
.dfy-status-err { color: var(--dfy-err-text); }
.dfy-status-box.dfy-status-err { background: var(--dfy-err-soft); border-color: var(--dfy-err-line); }

.dfy-grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
  gap: 14px;
  align-items: start;
}
.dfy-section {
  background: var(--dfy-surface);
  border: 1px solid var(--dfy-border);
  border-radius: var(--dfy-radius);
  padding: 14px var(--dfy-sp-4);
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.dfy-section-compact { padding: 10px 14px; gap: 8px; }
.dfy-section-alert { border-color: var(--dfy-err-line); background: linear-gradient(180deg, color-mix(in srgb, var(--dfy-err) 7%, var(--dfy-surface)), var(--dfy-surface)); }
.dfy-section-warn { border-color: var(--dfy-warn-line); background: linear-gradient(180deg, color-mix(in srgb, var(--dfy-warn) 7%, var(--dfy-surface)), var(--dfy-surface)); }
.dfy-okbar {
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; padding: 7px 14px;
  border: 1px solid var(--dfy-ok-line); border-radius: var(--dfy-r-md); background: var(--dfy-ok-soft);
}
.dfy-okbar .dfy-h3 { font-size: var(--dfy-fs-md); }
.dfy-okbar .dfy-muted { color: var(--dfy-ok-text); }
.dfy-section-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.dfy-h3 {
  margin: 0;
  font-size: var(--dfy-fs-lg);
  font-weight: 600;
  color: var(--dfy-text);
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.dfy-h4 {
  margin: 0 0 8px;
  font-size: var(--dfy-fs-md);
  font-weight: 600;
  color: var(--dfy-text);
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.dfy-muted { margin: 0; font-size: var(--dfy-fs-sm); color: var(--dfy-text-3); }
.dfy-empty {
  padding: 14px 12px;
  text-align: center;
  color: var(--dfy-text-3);
  font-size: var(--dfy-fs-sm);
  background: var(--dfy-surface-2);
  border: 1px dashed var(--dfy-border);
  border-radius: 8px;
  margin: 0;
}

.dfy-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: var(--dfy-fs-xs);
  font-weight: 500;
  line-height: 1.45;
  border: 1px solid var(--dfy-border);
  background: var(--dfy-surface-2);
  color: var(--dfy-text-2);
  white-space: nowrap;
}
.dfy-badge-brand { background: var(--dfy-brand-soft); border-color: var(--dfy-brand-line); color: var(--dfy-brand-text); }
.dfy-badge-ok { background: var(--dfy-ok-soft); border-color: var(--dfy-ok-line); color: var(--dfy-ok-text); }
.dfy-badge-warn { background: var(--dfy-warn-soft); border-color: var(--dfy-warn-line); color: var(--dfy-warn-text); }
.dfy-badge-err { background: var(--dfy-err-soft); border-color: var(--dfy-err-line); color: var(--dfy-err-text); }
.dfy-badge-qq { background: var(--dfy-qq-soft); border-color: var(--dfy-qq-line); color: var(--dfy-qq-text); }
.dfy-badge-wx { background: var(--dfy-ok-soft); border-color: var(--dfy-ok-line); color: var(--dfy-ok-text); }

.dfy-pills { display: flex; flex-wrap: wrap; gap: 6px; }
.dfy-pill {
  appearance: none;
  border: 1px solid var(--dfy-border);
  background: var(--dfy-surface-2);
  color: var(--dfy-text-2);
  border-radius: 999px;
  padding: 3px 10px;
  font: inherit;
  font-size: var(--dfy-fs-sm);
  cursor: pointer;
  transition: all 120ms ease;
}
.dfy-pill:hover { color: var(--dfy-text); border-color: var(--dfy-border-strong); }
.dfy-pill-active { background: var(--dfy-brand-soft); border-color: var(--dfy-brand-line); color: var(--dfy-text); font-weight: 500; }
/* Segmented filter groups. */
.dfy-seg { gap: 0; padding: 2px; border: 1px solid var(--dfy-border); border-radius: 8px; background: var(--dfy-surface-2); }
.dfy-seg .dfy-pill { border-color: transparent; background: transparent; border-radius: var(--dfy-r-sm); padding: 2px 10px; }
.dfy-seg .dfy-pill-active { background: var(--dfy-surface-3); border-color: var(--dfy-border); box-shadow: 0 1px 2px color-mix(in srgb, #000 14%, transparent); }

.dfy-stack { display: flex; flex-direction: column; gap: 8px; }
.dfy-card {
  background: var(--dfy-surface-2);
  border: 1px solid var(--dfy-border);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.dfy-living { display:grid; gap:10px; min-width:0; }
.dfy-living details { min-width:0; border:1px solid var(--dfy-border); border-radius:var(--dfy-r-md); background:var(--dfy-surface-2); }
.dfy-living summary { padding:11px 14px; font-weight:600; cursor:pointer; }
.dfy-living summary small { margin-left:12px; color:var(--dfy-text-3); font-weight:400; }
.dfy-life-body { padding:0 14px 14px; display:grid; gap:10px; min-width:0; }
.dfy-life-body form.dfy-life-body { padding:0; }
.dfy-life-body > button, .dfy-life-body form.dfy-life-body > button { justify-self:start; }
.dfy-life-sub { font-size:var(--dfy-fs-sm); color:var(--dfy-text-2); font-weight:600; padding-top:8px; border-top:1px solid var(--dfy-border); }
.dfy-life-body .dfy-field { flex:1 1 150px; min-width:0; }
.dfy-life-body :is(input,select,textarea) { width:100%; min-width:0; }
.dfy-life-body .dfy-actions { align-items:end; flex-wrap:wrap; }
.dfy-life-row { display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:7px 0; border-top:1px solid var(--dfy-border); }
.dfy-life-row > span:first-child { flex:1 1 175px; overflow-wrap:anywhere; }
.dfy-life-list { max-height:220px; overflow:auto; }
.dfy-life-row > select.dfy-select { width:auto; max-width:100%; }
.dfy-life-row small { display:block; color:var(--dfy-text-3); margin-top:3px; }
.dfy-life-pending .dfy-card { background: var(--dfy-surface); }
.dfy-details {
  background: var(--dfy-surface-2);
  border: 1px solid var(--dfy-border);
  border-radius: 8px;
  overflow: hidden;
  transition: border-color 140ms ease;
}
.dfy-details[data-scope]:not([open]) { content-visibility: auto; contain-intrinsic-block-size: auto 64px; }
.dfy-details[open] { border-color: var(--dfy-border-strong); }
.dfy-summary {
  list-style: none;
  cursor: pointer;
  padding: 9px 12px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  user-select: none;
}
.dfy-summary::-webkit-details-marker { display: none; }
.dfy-summary:hover { background: var(--dfy-hover); }
.dfy-summary-main { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-weight: 500; color: var(--dfy-text); min-width: 0; }
.dfy-summary-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: var(--dfy-fs-sm); color: var(--dfy-text-2); }
.dfy-details-body {
  padding: 10px 12px 12px;
  border-top: 1px solid var(--dfy-border);
  background: var(--dfy-surface);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
/* Session cards: checkbox and identity on the left, schedule and actions on the right. */
.dfy-policy-summary { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, auto); align-items: center; gap: 6px 12px; }
.dfy-policy-summary .dfy-summary-main { gap: 6px; }
.dfy-policy-summary .dfy-summary-meta { justify-content: flex-end; }
.dfy-policy-name { min-width: 0; overflow-wrap: anywhere; }
@container dfy-panel (max-width: 720px) {
  .dfy-policy-summary { grid-template-columns: minmax(0, 1fr); }
  .dfy-policy-summary .dfy-summary-meta { justify-content: flex-start; }
}

.dfy-form { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px 10px; }
.dfy-field { display: inline-flex; flex-direction: column; gap: 4px; font-size: var(--dfy-fs-xs); color: var(--dfy-text-2); }
.dfy-input, .dfy-select, .dfy-textarea {
  background: var(--dfy-bg);
  color: var(--dfy-text);
  border: 1px solid var(--dfy-border-strong);
  border-radius: 7px;
  padding: 5px 9px;
  font-size: var(--dfy-fs-sm);
  font-family: inherit;
  min-height: 30px;
  box-sizing: border-box;
}
.dfy-input:focus, .dfy-select:focus, .dfy-textarea:focus {
  outline: none;
  border-color: var(--dfy-brand);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dfy-brand) 22%, transparent);
}
.dfy-textarea {
  width: 100%;
  min-height: 92px;
  font-family: var(--dfy-mono);
  font-size: var(--dfy-fs-sm);
  resize: vertical;
  padding: 8px 10px;
}
.dfy-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.dfy-toolbar-2 { display: flex; flex-direction: column; gap: 8px; }
.dfy-toolbar-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; }
.dfy-toolbar-row .dfy-search-input { margin-left: auto; }
.dfy-search-input { min-width: 210px; flex: 1 1 210px; max-width: 340px; }
/* Batch selection stays reachable while scrolling a long session list. */
.dfy-batchbar {
  position: sticky; top: calc(var(--dfy-top) + 50px); z-index: 4;
  margin-inline: -4px; padding: 6px 4px; border-radius: 8px;
  background: color-mix(in srgb, var(--dfy-surface) 94%, transparent); backdrop-filter: blur(6px);
  border: 1px solid transparent;
}
.dfy-batchbar[data-active="true"] { border-color: var(--dfy-brand-line); background: color-mix(in srgb, var(--dfy-brand) 8%, var(--dfy-surface)); }

.dfy-group-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px; }
.dfy-roster-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(270px, 1fr)); gap: 10px; }

.dfy-table-wrap { width: 100%; overflow-x: auto; border: 1px solid var(--dfy-border); border-radius: 8px; }
.dfy-table { width: 100%; border-collapse: collapse; font-size: var(--dfy-fs-sm); font-variant-numeric: tabular-nums; }
.dfy-table th {
  text-align: left;
  padding: 8px 10px;
  font-weight: 600;
  color: var(--dfy-text-2);
  background: var(--dfy-surface-2);
  border-bottom: 1px solid var(--dfy-border);
  white-space: nowrap;
}
.dfy-table td { padding: 7px 10px; border-bottom: 1px solid var(--dfy-border); color: var(--dfy-text); white-space: nowrap; }
.dfy-table :is(th,td):first-child {
  position: sticky; left: 0; z-index: 1; background: var(--dfy-surface-2); max-width: 190px;
  white-space: normal; overflow-wrap: anywhere; box-shadow: 1px 0 var(--dfy-border);
}
.dfy-table tr:last-child td { border-bottom: none; }
.dfy-table tbody tr:hover { background: var(--dfy-hover); }
.dfy-num { text-align: right; font-family: var(--dfy-mono); font-size: var(--dfy-fs-xs); }
.dfy-bar-track { width: 100%; height: 6px; border-radius: 999px; background: var(--dfy-surface-3); overflow: hidden; margin-top: 4px; }
.dfy-bar-fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, var(--dfy-brand), var(--dfy-ok)); transition: width 260ms ease; }

.dfy-dock-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.24));
  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.08));
  color: var(--dsw-alias-label-secondary, #c2cad8);
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 12px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: all 140ms ease;
}
.dfy-dock-btn:hover {
  color: var(--dsw-alias-label-primary, #ffffff);
  border-color: var(--dsw-alias-brand-primary, #4d8eff);
  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.14));
}
.dfy-settings-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, #181b22);
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.24));
}

/* Settings centre: pinned navigation, a readable content column and a pinned save bar. */
.dfy-settings-shell { display: grid; grid-template-columns: 204px minmax(0, 1fr); gap: var(--dfy-sp-4); align-items: start; }
.dfy-settings-nav {
  position: sticky;
  top: calc(var(--dfy-top) + 56px);
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: var(--dfy-surface);
  border: 1px solid var(--dfy-border);
  border-radius: var(--dfy-radius);
  padding: 6px;
}
.dfy-settings-nav button {
  appearance: none;
  text-align: left;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dfy-text-2);
  padding: 7px 10px;
  border-radius: 8px;
  font: inherit;
  font-size: var(--dfy-fs-md);
  font-weight: 500;
  cursor: pointer;
}
.dfy-settings-nav button::after {
  content: attr(data-desc); display: block; margin-top: 1px;
  font-size: var(--dfy-fs-xs); font-weight: 400; line-height: 1.4; color: var(--dfy-text-3);
}
.dfy-settings-nav button:hover { background: var(--dfy-hover); color: var(--dfy-text); }
.dfy-settings-nav button[aria-pressed="true"] { background: var(--dfy-brand-soft); border-color: var(--dfy-brand-line); color: var(--dfy-text); font-weight: 600; }
.dfy-settings-main { min-width: 0; max-width: 760px; }
/* Cards nested in a settings section become plain divided blocks. */
.dfy-settings-main .dfy-section .dfy-card {
  background: transparent; border: 0; border-top: 1px solid var(--dfy-border); border-radius: 0; padding: 12px 0 2px;
}
.dfy-settings-main .dfy-section .dfy-card .dfy-card, .dfy-settings-main [data-provider-editor] {
  border: 1px solid var(--dfy-border); border-radius: 8px; padding: 10px 12px; background: var(--dfy-surface-2);
}
.dfy-settings-main .dfy-section > .dfy-section-head + .dfy-card, .dfy-settings-main .dfy-section > .dfy-section-head + .dfy-stack > .dfy-card:first-child { border-top: 0; padding-top: 4px; }
.dfy-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
  border-top: 1px solid var(--dfy-border);
  font-size: var(--dfy-fs-md);
}
label.dfy-toggle-row { cursor: pointer; }
.dfy-toggle-row:hover { background: linear-gradient(90deg, transparent, var(--dfy-hover), transparent); }
.dfy-switch {
  appearance: none; -webkit-appearance: none; flex: none; position: relative; box-sizing: border-box;
  width: 34px; height: 20px; margin: 0; border-radius: 999px; cursor: pointer;
  background: var(--dfy-surface-3); border: 1px solid var(--dfy-border-strong);
  transition: background 140ms ease, border-color 140ms ease;
}
.dfy-switch::before {
  content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%;
  background: var(--dfy-text-2); transition: transform 140ms ease, background 140ms ease;
}
.dfy-switch:checked { background: var(--dfy-brand); border-color: transparent; }
.dfy-switch:checked::before { transform: translateX(14px); background: var(--dfy-brand-fg); }
.dfy-switch:focus-visible { outline: 2px solid var(--dfy-brand); outline-offset: 2px; }
.dfy-switch:disabled { opacity: .5; cursor: default; }
.dfy-group { border-top: 1px solid var(--dfy-border); min-width: 0; }
.dfy-group > summary {
  list-style: none; display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; padding: 12px 0; cursor: pointer;
  font-size: var(--dfy-fs-lg); font-weight: 600; color: var(--dfy-text); user-select: none;
}
.dfy-group > summary::-webkit-details-marker { display: none; }
.dfy-group > summary small { font-size: var(--dfy-fs-xs); font-weight: 400; color: var(--dfy-text-3); }
.dfy-group > summary::after { content: "▾"; margin-left: auto; color: var(--dfy-text-3); transition: transform 140ms ease; }
.dfy-group[open] > summary::after { transform: rotate(180deg); }
.dfy-group-body { display: flex; flex-direction: column; gap: 10px; padding-bottom: 16px; min-width: 0; }
.dfy-group-body > .dfy-toggle-row:first-child, .dfy-group-body > .dfy-card:first-child { border-top: 0; }
.dfy-savebar {
  position: sticky; bottom: 0; z-index: 4;
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px;
  margin: 4px calc(-1 * var(--dfy-sp-4)) -14px; padding: 10px var(--dfy-sp-4);
  background: color-mix(in srgb, var(--dfy-surface) 94%, transparent); backdrop-filter: blur(6px);
  border-top: 1px solid var(--dfy-border); border-radius: 0 0 var(--dfy-radius) var(--dfy-radius);
}
.dfy-savebar-count { font-size: var(--dfy-fs-sm); color: var(--dfy-text-3); }
.dfy-savebar-count[data-dirty="true"] { color: var(--dfy-warn-text); font-weight: 500; }
.dfy-todo-source {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: var(--dfy-fs-sm);
  color: var(--dfy-text-2);
  margin-top: 2px;
}
.dfy-todo-speaker { color: var(--dfy-text); font-weight: 500; }
.dfy-todo-quote {
  margin-top: 2px;
  padding: 5px 8px;
  border-left: 2px solid var(--dfy-border-strong);
  border-radius: 4px;
  background: var(--dfy-surface);
  color: var(--dfy-text-2);
  font-size: var(--dfy-fs-sm);
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.dfy-todo-quote > summary { cursor: pointer; list-style: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dfy-todo-quote[open] > summary { white-space: normal; }
.dfy-todo-quote > summary::-webkit-details-marker { display: none; }
/* Board: conflicts pinned on top, 5:7 matters and to-dos, compact two-line to-do rows. */
.dfy-board-main { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 14px; align-items: start; }
@container dfy-panel (max-width: 780px) { .dfy-board-main { grid-template-columns: minmax(0, 1fr); } }
.dfy-todo-list { display: flex; flex-direction: column; max-height: 62vh; overflow-y: auto; margin-inline: -6px; }
.dfy-todo {
  display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 3px 10px;
  padding: 8px 8px 8px 10px; border-top: 1px solid var(--dfy-border); border-left: 3px solid transparent;
}
.dfy-todo-list > .dfy-todo:first-child { border-top-color: transparent; }
.dfy-todo[data-due="overdue"] { border-left-color: var(--dfy-err); }
.dfy-todo[data-due="today"] { border-left-color: var(--dfy-warn); }
.dfy-todo:hover { background: var(--dfy-hover); }
.dfy-todo-line { display: flex; align-items: center; gap: 6px; min-width: 0; grid-column: 1; }
.dfy-todo-title { min-width: 0; font-weight: 500; color: var(--dfy-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dfy-todo-due { margin-left: auto; padding-left: 6px; flex: none; font-size: var(--dfy-fs-xs); color: var(--dfy-text-2); white-space: nowrap; font-variant-numeric: tabular-nums; }
.dfy-todo[data-due="overdue"] .dfy-todo-due { color: var(--dfy-err-text); font-weight: 600; }
.dfy-todo[data-due="today"] .dfy-todo-due { color: var(--dfy-warn-text); font-weight: 600; }
.dfy-todo-line2 { font-size: var(--dfy-fs-xs); color: var(--dfy-text-2); overflow: hidden; white-space: nowrap; }
.dfy-todo-line2 > * { flex: none; }
.dfy-todo-line2 .dfy-todo-speaker { font-weight: 500; }
.dfy-todo-line2 .dfy-todo-excerpt { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--dfy-text-3); }
.dfy-todo > .dfy-todo-quote { grid-column: 1; margin: 0; padding: 3px 8px; font-size: var(--dfy-fs-xs); }
.dfy-todo > .dfy-actions { grid-column: 2; grid-row: 1 / span 2; flex-wrap: nowrap; gap: 4px; }
@container dfy-panel (max-width: 780px) {
  .dfy-todo { grid-template-columns: minmax(0, 1fr); }
  .dfy-todo > .dfy-actions { grid-column: 1; grid-row: auto; flex-wrap: wrap; }
}
.dfy-todo-group { margin: 8px 6px 0; }
.dfy-notice-list { display: flex; flex-direction: column; }
.dfy-notice-row {
  display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 2px 10px;
  padding: 7px 2px; border-top: 1px solid var(--dfy-border);
}
.dfy-notice-list > .dfy-notice-row:first-child { border-top: 0; }
.dfy-notice-row strong { font-size: var(--dfy-fs-md); font-weight: 600; }
.dfy-notice-row p {
  margin: 0; color: var(--dfy-text-2); font-size: var(--dfy-fs-sm); overflow-wrap: anywhere;
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
}
.dfy-notice-row small { color: var(--dfy-text-3); font-size: var(--dfy-fs-xs); }
.dfy-notice-row > :last-child { grid-column: 2; grid-row: 1 / span 3; align-self: center; }
.dfy-notice-row[data-read="true"] { opacity: .72; }
.dfy-pending-zone { display: flex; flex-direction: column; gap: 10px; }
@container dfy-panel (max-width: 660px) {
  .dfy-settings-shell { grid-template-columns: 1fr; }
  .dfy-settings-nav { position: static; flex-direction: row; flex-wrap: wrap; }
  .dfy-settings-nav button::after { display: none; }
}

/* ---------- 大肥鱼对话 ---------- */
.dfy-chat { padding: 0; gap: 0; min-width: 0; position: relative; }
.dfy-root[data-tab="chat"] .dfy-chat { flex: 1 1 0; min-height: 0; }
.dfy-chat-head { position: relative; display: flex; flex-direction: column; gap: 6px; padding: 10px var(--dfy-sp-4) 8px; border-bottom: 1px solid var(--dfy-border); }
.dfy-chat-head-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; min-width: 0; }
.dfy-chat-title { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1 1 260px; }
.dfy-chat-title .dfy-logo { width: 28px; height: 28px; border-radius: 8px; }
.dfy-chat-title .dfy-h3 { white-space: nowrap; }
.dfy-chat-head .dfy-actions { gap: 6px; margin-left: auto; }
.dfy-chat-sub { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; font-size: var(--dfy-fs-sm); color: var(--dfy-text-2); }
.dfy-chat-presence { min-width: 0; color: var(--dfy-text-2); overflow-wrap: anywhere; }
.dfy-chat-presence::before { content: "· "; color: var(--dfy-text-3); }
.dfy-chat-model { max-width: 100%; cursor: pointer; font: inherit; font-size: var(--dfy-fs-xs); }
.dfy-chat-model span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; max-width: 250px; }
.dfy-chat-model::after { content: "▾"; }
.dfy-chat-model[aria-expanded="true"]::after { content: "▴"; }
.dfy-model-picker {
  position: absolute; z-index: 8; inset: calc(100% - 4px) auto auto 16px; box-sizing: border-box;
  width: min(390px, 100% - 32px); padding: 14px; border: 1px solid var(--dfy-border-strong);
  background: var(--dfy-surface); border-radius: var(--dfy-radius); box-shadow: var(--dfy-shadow);
}
.dfy-model-picker .dfy-field, [data-setting-slot="soul"] .dfy-field { min-width: 0; max-width: 100%; flex: 1 1 156px; }
.dfy-model-picker .dfy-actions { justify-content: space-between; }
.dfy-more { position: relative; }
.dfy-more > summary { list-style: none; user-select: none; }
.dfy-more > summary::-webkit-details-marker { display: none; }
.dfy-more[open] > summary { background: var(--dfy-active); color: var(--dfy-text); }
.dfy-more-menu {
  position: absolute; right: 0; top: calc(100% + 4px); z-index: 8; min-width: 168px;
  display: flex; flex-direction: column; gap: 2px; padding: 6px;
  background: var(--dfy-surface); border: 1px solid var(--dfy-border-strong); border-radius: var(--dfy-r-md); box-shadow: var(--dfy-shadow);
}
.dfy-more-menu .dfy-btn { width: 100%; justify-content: flex-start; border-color: transparent; background: transparent; }
.dfy-more-menu .dfy-btn:hover { background: var(--dfy-hover); border-color: transparent; }
.dfy-chat-filters { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; padding: 6px var(--dfy-sp-4); border-bottom: 1px solid var(--dfy-border); }
.dfy-chat-filters .dfy-seg .dfy-pill { font-size: var(--dfy-fs-xs); }
.dfy-chat-filters .dfy-input { min-width: 0; flex: 1 1 150px; max-width: 280px; margin-left: auto; min-height: 26px; padding: 3px 9px; }
.dfy-chat-filters .dfy-muted { font-variant-numeric: tabular-nums; font-size: var(--dfy-fs-xs); }
.dfy-mem-chip-wrap { display: inline-flex; flex-direction: column; align-items: flex-start; vertical-align: baseline; margin: 0 2px; }
.dfy-mem-chip {
  appearance: none; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;
  padding: 1px 7px; border-radius: 999px; font: inherit; font-size: var(--dfy-fs-xs); line-height: 1.45;
  color: var(--dfy-brand-text); background: var(--dfy-brand-soft); border: 1px solid var(--dfy-brand-line);
}
.dfy-mem-chip:hover, .dfy-mem-chip:focus-visible { background: color-mix(in srgb, var(--dfy-brand) 22%, transparent); }
.dfy-mem-pop {
  display: block; margin-top: 4px; padding: 6px 9px; border-radius: 8px; font-size: 11.5px; line-height: 1.5;
  color: var(--dfy-text); background: var(--dfy-surface); border: 1px solid var(--dfy-border-strong); max-width: 340px;
}
.dfy-life-pending {
  display: grid; gap: 8px; padding: 10px; border-radius: var(--dfy-r-md);
  border: 1px solid var(--dfy-warn-line);
  background: color-mix(in srgb, var(--dfy-warn) 8%, var(--dfy-surface));
}
.dfy-life-merge { display: grid; gap: 6px; padding-top: 6px; border-top: 1px dashed var(--dfy-border); }
/* "待你处理" tray: proactive cards and controlled drafts, capped height with its own scroll. */
.dfy-tray { border-bottom: 1px solid var(--dfy-border); background: color-mix(in srgb, var(--dfy-warn) 5%, var(--dfy-surface)); }
.dfy-tray > summary {
  list-style: none; display: flex; align-items: center; gap: 8px; padding: 6px var(--dfy-sp-4); cursor: pointer;
  font-size: var(--dfy-fs-sm); font-weight: 600; color: var(--dfy-text); user-select: none;
}
.dfy-tray > summary::-webkit-details-marker { display: none; }
.dfy-tray > summary::after { content: "展开 ▾"; margin-left: auto; font-weight: 400; color: var(--dfy-text-3); }
.dfy-tray[open] > summary::after { content: "收起 ▴"; }
.dfy-tray-list { display: flex; flex-direction: column; gap: 8px; padding: 0 var(--dfy-sp-4) 10px; max-height: min(20vh, 210px); overflow-y: auto; overscroll-behavior: contain; }
.dfy-proactive-card {
  min-width: 0; padding: 10px 12px; border-radius: var(--dfy-r-md); border: 1px solid var(--dfy-border);
  background: var(--dfy-surface); display: flex; flex-direction: column; gap: 6px;
}
.dfy-proactive-card .dfy-title-row, .dfy-proactive-card strong { min-width: 0; overflow-wrap: anywhere; }
.dfy-proactive-card .dfy-title-row { flex-wrap: wrap; }
.dfy-card-kind { font-size: var(--dfy-fs-xs); font-weight: 600; color: var(--dfy-brand-text); white-space: nowrap; }
.dfy-proactive-body { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; font-size: 12.5px; line-height: 1.55; color: var(--dfy-text); }
.dfy-proactive-full { min-width: 0; }
.dfy-proactive-full > summary { list-style: none; cursor: pointer; min-width: 0; }
.dfy-proactive-full > summary::-webkit-details-marker { display: none; }
.dfy-proactive-full > summary::after { content: "展开全文 ▾"; display: block; margin-top: 2px; font-size: var(--dfy-fs-xs); color: var(--dfy-text-3); }
.dfy-proactive-full[open] > summary::after { content: "收起 ▴"; }
.dfy-clamp { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.dfy-proactive-full[open] .dfy-clamp { display: block; -webkit-line-clamp: unset; overflow: visible; }
.dfy-proactive-card .dfy-textarea { min-height: 52px; font-family: inherit; font-size: 12.5px; }
.dfy-steps { display: flex; flex-wrap: wrap; gap: 4px; margin: 0; padding: 0; list-style: none; font-size: var(--dfy-fs-xs); color: var(--dfy-text-3); }
.dfy-steps li { flex: 1 1 0; min-width: 52px; padding-top: 4px; border-top: 3px solid var(--dfy-surface-3); white-space: nowrap; }
.dfy-steps li[data-state="done"] { border-top-color: var(--dfy-ok); color: var(--dfy-text-2); }
.dfy-steps li[data-state="current"] { border-top-color: var(--dfy-brand); color: var(--dfy-text); font-weight: 600; }
.dfy-steps li[data-state="error"] { border-top-color: var(--dfy-err); color: var(--dfy-err-text); font-weight: 600; }
.dfy-steps li[data-state="skip"] { border-top-style: dashed; }
/* Floating feedback over the top of the message log. */
.dfy-toast-anchor { position: relative; height: 0; z-index: 7; }
.dfy-toast {
  position: absolute; top: 8px; left: 50%; transform: translateX(-50%); box-sizing: border-box;
  width: max-content; max-width: min(560px, calc(100% - 32px)); padding: 7px 8px 7px 12px;
  background: color-mix(in srgb, var(--dfy-brand) 12%, var(--dfy-surface)); box-shadow: var(--dfy-shadow);
  animation: dfy-toast-in 160ms ease;
}
.dfy-toast.dfy-status-err { background: color-mix(in srgb, var(--dfy-err) 12%, var(--dfy-surface)); }
@keyframes dfy-toast-in { from { opacity: 0; transform: translate(-50%, -4px); } }
.dfy-chat-log {
  flex: 1 1 0; min-height: 88px; box-sizing: border-box;
  display: flex; flex-direction: column; gap: 14px;
  overflow-y: auto; overscroll-behavior: contain; padding: 16px var(--dfy-sp-4); background: var(--dfy-bg);
  scrollbar-color: var(--dfy-text-3) transparent; scrollbar-width: thin;
}
.dfy-chat-row { display: flex; align-items: flex-start; gap: 10px; max-width: min(86%, 740px); }
.dfy-chat-row.dfy-chat-cont { margin-top: -8px; }
.dfy-chat-owner { align-self: flex-end; }
.dfy-chat-content { display: grid; grid-template-columns: minmax(0, 1fr); gap: 3px; min-width: 0; }
.dfy-chat-byline { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: var(--dfy-fs-xs); color: var(--dfy-text-3); }
.dfy-chat-byline strong { color: var(--dfy-text-2); font-size: var(--dfy-fs-sm); font-weight: 600; }
.dfy-chat-meta {
  display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; font-size: var(--dfy-fs-xs); color: var(--dfy-text-3);
  overflow-wrap: anywhere; opacity: .45; transition: opacity 140ms ease;
}
.dfy-chat-row:hover .dfy-chat-meta, .dfy-chat-notice:hover .dfy-chat-meta, .dfy-chat-meta:focus-within { opacity: 1; }
@media (hover: none) { .dfy-chat-meta { opacity: .85; } }
.dfy-chat-meta .dfy-btn-sm { padding: 1px 6px; font-size: var(--dfy-fs-xs); }
.dfy-chat-owner .dfy-chat-byline, .dfy-chat-owner .dfy-chat-meta { justify-content: flex-end; }
.dfy-chat-avatar { width: 28px; height: 28px; border-radius: 50%; }
.dfy-chat-avatar-gap { flex: none; width: 28px; }
.dfy-chat-bubble { margin: 0; padding: 2px 0; border-radius: 4px 14px 14px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.dfy-chat-owner .dfy-chat-bubble {
  padding: 8px 13px; border-radius: 14px 4px 14px 14px;
  background: color-mix(in srgb, var(--dfy-brand) 14%, var(--dfy-surface));
}
.dfy-chat-cont.dfy-chat-owner .dfy-chat-bubble { border-top-right-radius: 14px; }
.dfy-chat-notice {
  align-self: center; display: grid; gap: 2px; max-width: min(80%, 640px); padding: 3px 12px;
  border-left: 2px solid var(--dfy-border-strong); border-radius: 4px; color: var(--dfy-text-2);
  font-size: var(--dfy-fs-sm); overflow-wrap: anywhere;
}
.dfy-chat-notice[data-source="urgent"] { border-left-color: var(--dfy-warn); background: var(--dfy-warn-soft); }
.dfy-chat-notice .dfy-markdown { line-height: 1.6; }
.dfy-msg-atts { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; white-space: normal; }
.dfy-msg-thumb { display: block; width: 104px; height: 78px; object-fit: cover; border-radius: 8px; border: 1px solid var(--dfy-border); background: var(--dfy-surface-2); }
.dfy-msg-file {
  display: inline-flex; align-items: center; gap: 6px; max-width: 240px; padding: 4px 9px; border-radius: 8px;
  font-size: var(--dfy-fs-xs); color: var(--dfy-text-2); background: var(--dfy-surface-2); border: 1px solid var(--dfy-border);
}
.dfy-msg-file > span { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dfy-chat-copy {
  appearance: none; cursor: pointer; border: 0; padding: 1px 5px; font: inherit; font-size: var(--dfy-fs-xs);
  color: var(--dfy-text-2); background: transparent; border-radius: 5px;
}
.dfy-chat-copy:hover, .dfy-chat-copy:focus-visible { color: var(--dfy-brand); background: var(--dfy-hover); }
.dfy-markdown { min-width: 0; white-space: normal; line-height: 1.7; overflow-wrap: anywhere; }
.dfy-markdown > * { margin: 0; }
.dfy-markdown > * + * { margin-top: .65em; }
.dfy-markdown :is(p,li,blockquote) { white-space: pre-wrap; }
.dfy-markdown :is(h1,h2,h3,h4) { font-weight: 650; line-height: 1.45; color: var(--dfy-text); }
.dfy-markdown h1 { font-size: 1.38em; }
.dfy-markdown h2 { font-size: 1.24em; }
.dfy-markdown h3 { font-size: 1.12em; }
.dfy-markdown h4 { font-size: 1em; }
.dfy-markdown :is(ul,ol) { padding-left: 1.65em; }
.dfy-markdown ul { list-style: disc; }
.dfy-markdown ol { list-style: decimal; }
.dfy-markdown li::marker { color: var(--dfy-brand); }
.dfy-markdown blockquote { padding-left: .8em; color: var(--dfy-text-2); border-left: 3px solid var(--dfy-brand); }
.dfy-markdown hr { border: 0; border-top: 1px solid var(--dfy-border-strong); }
.dfy-markdown code { font: .94em/1.6 var(--dfy-mono); }
.dfy-markdown :not(pre) > code { padding: .12em .32em; border-radius: 4px; background: var(--dfy-active); }
.dfy-chat-code { overflow: hidden; background: var(--dfy-surface); border-radius: 8px; border: 1px solid var(--dfy-border); }
.dfy-chat-code > div { padding: 4px 10px; background: var(--dfy-surface-2); color: var(--dfy-text-2); font-size: var(--dfy-fs-xs); }
.dfy-chat-code pre { margin: 0; padding: 10px 12px; white-space: pre; overflow-x: auto; }
.dfy-tool-trace { color: var(--dfy-text-2); font-size: var(--dfy-fs-sm); overflow-wrap: anywhere; }
.dfy-tool-trace summary { cursor: pointer; }
.dfy-tool-trace summary:hover { color: var(--dfy-brand); }
.dfy-tool-trace > div { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 5px 10px; border-left: 2px solid var(--dfy-border-strong); }
.dfy-tool-trace time { color: var(--dfy-text-3); font-size: var(--dfy-fs-xs); }
.dfy-tool-active { padding: 6px var(--dfy-sp-4); color: var(--dfy-brand-text); background: var(--dfy-brand-soft); font-size: var(--dfy-fs-sm); overflow-wrap: anywhere; }
.dfy-chat-compose { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; padding: 10px var(--dfy-sp-4) 12px; border-top: 1px solid var(--dfy-border); }
.dfy-chat-queue {
  max-height: 112px; overflow-y: auto; padding: 4px 10px; border-radius: 8px;
  background: var(--dfy-surface-2); border: 1px solid var(--dfy-border); font-size: var(--dfy-fs-sm);
}
.dfy-chat-queue > div { display: flex; align-items: center; gap: 8px; padding-block: 2px; }
.dfy-chat-queue .dfy-queue-preview { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dfy-chat-queue .dfy-muted { margin-right: auto; }
.dfy-quick { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; padding-bottom: 1px; mask-image: linear-gradient(90deg, #000 92%, transparent); }
.dfy-quick::-webkit-scrollbar { display: none; }
.dfy-quick .dfy-pill { flex: none; white-space: nowrap; font-size: var(--dfy-fs-xs); }
.dfy-composer {
  display: flex; flex-direction: column; gap: 6px; padding: 8px 10px 6px; border-radius: var(--dfy-r-lg);
  border: 1px solid var(--dfy-border-strong); background: var(--dfy-bg); transition: border-color 140ms ease, box-shadow 140ms ease;
}
.dfy-composer:focus-within { border-color: var(--dfy-brand); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dfy-brand) 18%, transparent); }
.dfy-composer textarea {
  width: 100%; min-height: 44px; max-height: 140px; padding: 2px 2px; border: 0; outline: none; resize: none;
  background: transparent; color: var(--dfy-text); font: inherit; line-height: 1.55; box-sizing: border-box;
}
.dfy-composer-bar { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dfy-composer-bar .dfy-muted { flex: 1 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: var(--dfy-fs-xs); }
.dfy-composer-bar .dfy-btn-primary { padding-inline: 16px; }
.dfy-compose-atts { display: flex; flex-wrap: wrap; gap: 6px; }
.dfy-compose-att {
  position: relative; display: inline-flex; align-items: center; gap: 6px; max-width: 220px; padding: 3px 24px 3px 4px;
  border-radius: 8px; border: 1px solid var(--dfy-border); background: var(--dfy-surface-2); font-size: var(--dfy-fs-xs); color: var(--dfy-text-2);
}
.dfy-compose-att img { width: 40px; height: 40px; object-fit: cover; border-radius: 6px; flex: none; }
.dfy-compose-att > span { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dfy-compose-att > button {
  position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%;
  background: transparent; color: inherit; cursor: pointer; font: inherit; line-height: 18px;
}
.dfy-compose-att > button:hover { background: var(--dfy-hover); color: var(--dfy-text); }
.dfy-chat button:disabled { opacity: .55; cursor: default; }
@container dfy-panel (max-width: 550px) {
  .dfy-chat-log, .dfy-chat-head, .dfy-chat-compose { padding-inline: 10px; }
  .dfy-chat-head .dfy-actions { width: 100%; margin-left: 0; }
  .dfy-chat-model span { max-width: 100%; }
  .dfy-chat-filters { padding-inline: 10px; }
  .dfy-chat-filters .dfy-input { margin-left: 0; max-width: none; }
  .dfy-chat-row { max-width: 94%; }
  .dfy-tray-list, .dfy-tray > summary { padding-inline: 10px; }
}
`;

  function ensureStyles() {
    if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = PANEL_CSS;
    document.head.appendChild(style);
  }

  function FishIcon({ size = 18 }: { size?: number }) {
    return h("svg", {
      width: size, height: size, viewBox: "0 0 24 24", fill: "none",
      stroke: "currentColor", strokeWidth: 1.85, strokeLinecap: "round", strokeLinejoin: "round",
      "aria-hidden": "true",
    },
      h("path", { d: "M6.5 12c2.2-3.6 5.6-5.2 9.4-5.2 2.4 0 4.3 1.4 5.6 5.2-1.3 3.8-3.2 5.2-5.6 5.2-3.8 0-7.2-1.6-9.4-5.2Z" }),
      h("path", { d: "M6.5 12 2.5 8.5v7L6.5 12Z" }),
      h("circle", { cx: 16.4, cy: 11.2, r: 1, fill: "currentColor", stroke: "none" }),
    );
  }

  const scopes = ["chat", "board", "policies", "roster", "usage", "activities", "settings", "room"];
  const tabs = ["大肥鱼对话", "活动大黑板", "会话与采集", "人员名册", "用量与投递", "手机与活动", "设置", "大肥鱼的家"];
  let navigation: SoulNavigation | undefined;
  let workbenchIntent: WorkbenchIntent | undefined;
  let openTabHook: ((intent: WorkbenchIntent) => void) | null = null;
  let openNativeSessionHook: (() => Promise<void>) | null = null;
  const tierLabels: Record<string, string> = {
    "5m": "5 分钟", "10m": "10 分钟", "30m": "30 分钟", "3h": "3 小时", daily: "每日定时", archive_only: "仅归档", custom: "自定义间隔",
  };
  const tierDelays: Record<string, number> = { "5m": 300, "10m": 600, "30m": 1800, "3h": 10800 };
  const outboxMeta: Record<string, { label: string; cls: string }> = {
    platform_accepted: { label: "平台已确认", cls: "dfy-badge-ok" },
    pending: { label: "待发出", cls: "dfy-badge-brand" },
    sending: { label: "发送中", cls: "dfy-badge-brand" },
    waiting_context: { label: "待刷新上下文", cls: "dfy-badge-warn" },
    unknown: { label: "平台结果未知", cls: "dfy-badge-err" },
    failed: { label: "发送失败", cls: "dfy-badge-err" },
    expired: { label: "已过期", cls: "" },
  };
  const localTime = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "medium" });
  // Beijing calendar day, used to mark overdue and due-today to-dos.
  const bjDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
  const dueState = (at?: string | null): "overdue" | "today" | undefined => {
    const ms = at ? Date.parse(at) : NaN;
    if (!Number.isFinite(ms)) return undefined;
    return ms < Date.now() ? "overdue" : bjDay.format(ms) === bjDay.format(Date.now()) ? "today" : undefined;
  };
  const fmtInt = (n?: number | null) => n == null ? "—" : n.toLocaleString("zh-CN");
  const fmtPct = (rate?: number | null) => rate == null ? "—" : (rate * 100).toFixed(2) + "%";

  const bj = (at?: string | null) => at && Number.isFinite(Date.parse(at)) ? localTime.format(new Date(at)) : "时间未知";
  const exhausted = (o: OverviewPayload["outbox"][number]) => o.status === "unknown" && o.last_error_code === "unknown_retry_exhausted";
  const labels: Record<string, string> = { active: "进行中", completed: "已完成", cancelled: "已取消", done: "已完成", open: "待完成",
    status: "状态", date: "日期", time: "时间", location: "地点", entry_time: "入场时间", start_time: "开始时间",
    deadline: "截止时间", original_schedule: "原安排", conclusion: "结论", description: "说明", content: "内容", task: "任务",
    exhibit: "展品", entrance: "入口", checklist: "清单", summary: "摘要", responsibility: "分工", requirements: "要求" };
  const displayValue = (value: unknown): string => typeof value === "string"
    ? value.replace(/\b(active|completed|cancelled|done|open)\b/g, key => labels[key]!) : JSON.stringify(value);
  const cacheRate = (r?: OverviewPayload["model_cache"][number]) => r?.inputs ? r.hits / r.inputs : null;
  function Countdown({ at }: { at: string }) {
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
      const timer = setInterval(() => setNow(Date.now()), 1000);
      return () => clearInterval(timer);
    }, [at]);
    const seconds = Math.max(0, Math.ceil((Date.parse(at) - now) / 1000));
    return h("time", {
      dateTime: at,
      title: localTime.format(new Date(at)) + " 北京时间",
      className: "dfy-badge dfy-badge-brand",
    }, seconds ? Math.floor(seconds / 60) + " 分 " + (seconds % 60) + " 秒后处理" : "已到处理时间");
  }

  function badge(text: string, cls = "") {
    return h("span", { className: "dfy-badge" + (cls ? " " + cls : "") }, text);
  }

  function btn(label: string, fn: () => void, cls = "") {
    return h("button", { type: "button", className: "dfy-btn" + (cls ? " " + cls : ""), onClick: fn }, label);
  }

  function fieldInput(name: string, label: string, value = "", required = true, placeholder = "") {
    return h("label", { className: "dfy-field" }, label,
      h("input", { className: "dfy-input", name, defaultValue: value, required, placeholder }));
  }

  function fieldSelect(name: string, label: string, options: [string, string][], selected?: string, key?: string | number) {
    return h("label", { className: "dfy-field" }, label,
      h("select", { key, className: "dfy-select", name, defaultValue: selected },
        ...options.map(([val, text]) => h("option", { key: val, value: val }, text))));
  }

  async function request<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
    const res = await fetch("/api/dafeiyu/" + path, body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal }
      : { signal });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error?.message ?? (typeof data.error === "string" ? data.error : String(res.status))), { status: res.status });
    return data as T;
  }

  function aggregateTokens(tokens: Record<string, TokenRow[]>) {
    let prompt = 0, completion = 0, hit = 0, measuredPrompt = 0, cost = 0, covered = 0, receipts = 0, settled = 0;
    let hasCost = false;
    for (const rows of Object.values(tokens)) {
      for (const r of rows) {
        settled += r.settled_tokens ?? 0;
        prompt += r.prompt_tokens ?? 0;
        completion += r.completion_tokens ?? 0;
        hit += r.covered_hit_tokens ?? 0;
        measuredPrompt += r.covered_prompt_tokens ?? 0;
        if (r.flash_offpeak_cny != null) {
          cost += r.flash_offpeak_cny;
          hasCost = true;
        }
        covered += r.covered_count ?? 0;
        receipts += r.receipt_count ?? 0;
      }
    }
    const hitRate = measuredPrompt > 0 ? hit / measuredPrompt : null;
    return { prompt, completion, settled, hit, measuredPrompt, hitRate, cost: hasCost ? cost : null, covered, receipts };
  }

  type ChatSnapshot = import("./soul-chat-types").SoulChatSnapshot;
  type ChatMessage = ChatSnapshot["messages"][number];
  const defaultPrompts = ["今天的安排", "我的待办", "查近期群聊重点", "系统健康体检", "有哪些未决冲突？", "待审批复盘记忆"];

  function CopyButton({ text, label = "复制" }: { text: string; label?: string }) {
    const [feedback, setFeedback] = useState("");
    const timer = useRef<number | undefined>(undefined);
    useEffect(() => () => window.clearTimeout(timer.current), []);
    async function copy() {
      let copied = false;
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        const previous = document.activeElement;
        const area = document.createElement("textarea");
        area.value = text;
        area.style.cssText = "position:fixed;left:-10000px;top:0";
        document.body.append(area);
        try { area.select(); copied = document.execCommand("copy"); }
        catch { copied = false; }
        finally {
          area.remove();
          if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
        }
      }
      setFeedback(copied ? "已复制" : "复制失败");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setFeedback(""), 1600);
    }
    return h("button", { type: "button", className: "dfy-chat-copy", "aria-live": "polite", onClick: copy }, feedback || label);
  }

  function MemoryRefChip({ id }: { id: string }) {
    const [open, setOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const [detail, setDetail] = useState<{ text: string; status: string; tags: string[]; vivid: number; state: string; source_refs: unknown[]; created_at: number } | null | undefined>(undefined);
    const [err, setErr] = useState("");
    async function toggle() {
      const next = !open;
      setOpen(next);
      if (next && !loading) {
        setLoading(true); setErr("");
        try {
          const res = await request<{ item: typeof detail }>("living-memory?" + new URLSearchParams({ id }));
          setDetail(res.item ?? null);
        } catch (e) { setErr(String(e)); }
        finally { setLoading(false); }
      }
    }
    const statusMap: Record<string, string> = { retracted: "已撤回", superseded: "已替代", pending_verify: "待核对" };
    const stateLabel = detail
      ? (detail.status !== "active"
        ? (statusMap[detail.status] ?? detail.status)
        : detail.tags.includes("#待核对")
          ? "待核对"
          : (({ awake: "清醒", hazy: "迷糊", dormant: "沉睡" } as Record<string, string>)[detail.state] ?? detail.state) + " " + detail.vivid.toFixed(2))
      : "";
    return h("span", { className: "dfy-mem-chip-wrap" },
      h("button", { type: "button", className: "dfy-mem-chip", "data-mem-ref": id, "aria-expanded": open, onClick: () => void toggle() }, "记忆来源"),
      open && h("span", { className: "dfy-mem-pop", role: "note" },
        loading ? "正在读取记忆来源…" : err ? err : detail === null ? "未找到对应记忆（可能已撤回）" : detail && h("span", null,
          h("strong", null, detail.text),
          h("br", null),
          h("small", { className: "dfy-muted" },
            (detail.tags.join(" ") || "#记忆") + " · " + stateLabel +
            " · 来源 " + detail.source_refs.length + " · " + bj(new Date(detail.created_at).toISOString())))));
  }

  // Only create known elements. Message text never becomes markup, attributes or a URL.
  function inlineMemoryRefs(text: string): unknown[] {
    const nodes: unknown[] = [];
    let pos = 0;
    for (const m of text.matchAll(/\[?记忆#((?:lm_[A-Za-z0-9_-]+|diary_\d{4}-\d{2}-\d{2}))\]?/g)) {
      if (m.index > pos) nodes.push(text.slice(pos, m.index));
      nodes.push(h(MemoryRefChip, { key: m.index + ":" + m[1], id: m[1] }));
      pos = m.index + m[0].length;
    }
    if (pos < text.length) nodes.push(text.slice(pos));
    return nodes.length ? nodes : [text];
  }
  function inlineCodeAndRefs(text: string): unknown[] {
    const nodes: unknown[] = [];
    let pos = 0;
    for (const m of text.matchAll(/`([^`\n]+)`/g)) {
      if (m.index > pos) nodes.push(...inlineMemoryRefs(text.slice(pos, m.index)));
      nodes.push(h("code", { key: "c:" + m.index }, m[1]));
      pos = m.index + m[0].length;
    }
    if (pos < text.length) nodes.push(...inlineMemoryRefs(text.slice(pos)));
    return nodes;
  }
  function inlineMarkdown(text: string) {
    const nodes: unknown[] = [];
    let pos = 0;
    for (const m of text.matchAll(/`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g)) {
      if (m.index > pos) nodes.push(...inlineMemoryRefs(text.slice(pos, m.index)));
      if (m[1]) nodes.push(h("code", null, m[1]));
      else nodes.push(h(m[2] ? "strong" : "em", null, ...inlineCodeAndRefs(m[2] ?? m[3])));
      pos = m.index + m[0].length;
    }
    if (pos < text.length) nodes.push(...inlineMemoryRefs(text.slice(pos)));
    return nodes;
  }

  const AssistantText = memo(function AssistantText({ text }: { text: string }) {
    const lines = text.split(/\r?\n/);
    const blocks: unknown[] = [];
    const list = /^\s*(?:([-+*])|(\d+)[.)])\s+(.+)$/;
    const quote = /^\s*>\s?/;
    const heading = /^(#{1,4})\s+(.+)$/;
    const divider = /^\s*---+\s*$/;
    const fence = /^\s*```([^`]*)$/;
    let i = 0;
    while (i < lines.length) {
      const line = lines[i++];
      if (!line.trim()) continue;
      const code = fence.exec(line), title = heading.exec(line), item = list.exec(line);
      if (code) {
        const start = i;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) i++;
        const content = lines.slice(start, i).join("\n");
        if (i < lines.length) i++;
        blocks.push(h("div", { className: "dfy-chat-code" },
          h("div", { className: "dfy-section-head" }, code[1].trim() || "代码", h(CopyButton, { text: content, label: "复制代码" })),
          h("pre", null, h("code", null, content))));
      } else if (title) {
        blocks.push(h("h" + title[1].length, null, ...inlineMarkdown(title[2])));
      } else if (divider.test(line)) {
        blocks.push(h("hr", null));
      } else if (quote.test(line)) {
        const body = [line.replace(quote, "")];
        while (i < lines.length && quote.test(lines[i])) body.push(lines[i++].replace(quote, ""));
        blocks.push(h("blockquote", null, ...inlineMarkdown(body.join("\n"))));
      } else if (item) {
        const ordered = !!item[2];
        const items = [h("li", null, ...inlineMarkdown(item[3]))];
        while (i < lines.length) {
          const next = list.exec(lines[i]);
          if (!next || !!next[2] !== ordered) break;
          items.push(h("li", null, ...inlineMarkdown(next[3])));
          i++;
        }
        blocks.push(h(ordered ? "ol" : "ul", ordered ? { start: Number(item[2]) } : null, ...items));
      } else {
        const start = i - 1;
        while (i < lines.length && lines[i].trim() && ![heading, list, quote, divider, fence].some(re => re.test(lines[i]))) i++;
        blocks.push(h("p", null, ...inlineMarkdown(lines.slice(start, i).join("\n"))));
      }
    }
    return h("div", { className: "dfy-markdown" }, ...blocks);
  });

  function toolTrace(tools: NonNullable<ChatMessage["tools"]>) {
    const status = { completed: "完成", failed: "失败", cancelled: "已取消", running: "运行中" };
    const tone = { completed: "dfy-badge-ok", failed: "dfy-badge-err", cancelled: "", running: "dfy-badge-brand" };
    const names = [...new Set(tools.map(t => t.label))];
    return h("details", { className: "dfy-tool-trace" },
      h("summary", null, "已执行 " + tools.length + " 项操作：" + names.slice(0, 3).join("、") + (names.length > 3 ? "…" : "")),
      ...tools.map(t => h("div", { key: t.id },
        h("strong", null, t.label), t.summary !== t.label && h("span", null, t.summary.replace(t.label + " · ", "")),
        badge(status[t.status], tone[t.status]),
        h("time", { dateTime: t.started_at }, bj(t.started_at), t.finished_at && " – " + bj(t.finished_at).split(" ").at(-1)))));
  }

  const isNotice = (m: ChatMessage) => m.source === "urgent" || m.source === "ledger" || m.source === "activity";
  const channelLabel = (m: Pick<ChatMessage, "source" | "source_label">) =>
    m.source === "urgent" ? "紧急提醒" : m.source === "activity" ? (m.source_label || "活动回报") : m.source === "ledger" ? "台账" :
    m.source === "clawbot" ? "微信 ClawBot" : m.source === "panel" ? "桌面" : (m.source_label || "其他渠道");

  function chatNotice(m: ChatMessage) {
    if (m.source === "ledger") {
      try {
        const day = JSON.parse(m.text) as OverviewPayload["overview"] & { totals?: { matters: number; todos: number; conflicts: number } };
        const mc = day.totals?.matters ?? day.matters.length;
        const tc = day.totals?.todos ?? day.todos.length;
        const cc = day.totals?.conflicts ?? day.conflicts.length;
        return "已载入当前台账 · " + mc + " 项活动 · " + tc + " 项待办 · " + cc + " 项冲突";
      } catch { return m.text; }
    }
    return m.text.replace(/^请根据以下台账提醒给主人写一条简短通知，保留原有事实与时间。\s*/u, "");
  }

  type ProactiveCardItem = {
    card_id: string; kind: "morning" | "evening" | "followup"; biz_date_bj: string; title: string; body: string;
    meta?: { has_todos?: boolean; has_conflicts?: boolean; conflict_count?: number; todo_count?: number; backlog_total?: number; polished?: boolean; clawbot_enqueued?: boolean };
    status: string; created_at: string;
  };
  type ProactivePreviewData = {
    preview: true; kind: "morning" | "evening"; biz_date_bj: string; generated_at_bj: string; title: string; body: string; has_content: boolean;
  };
  type OutboundDraftItem = {
    draft_id: string;
    platform: "qq" | "wechat" | "clawbot";
    account_id: string | null;
    conversation_type: "group" | "private" | null;
    conversation_id: string | null;
    conversation_title: string;
    body: string;
    reason: string | null;
    status: "draft" | "copied" | "queued" | "discarded";
    delivery_event_id: string | null;
    delivery: {
      delivery_id: string; event_id: string; status: string; attempt: number;
      last_error_code?: string | null; last_error_msg?: string | null; owner_read_at: string | null;
    } | null;
    copied_at: string | null;
    sent_at: string | null;
    updated_at: string;
  };
  type ComposeAttachment = {
    id: string;
    kind: "image" | "text";
    name: string;
    media_type: string;
    bytes: number;
    data_base64?: string;
    previewUrl?: string;
    content?: string;
  };
  function stripMarkdownForSpeech(raw: string): string {
    return raw
      .replace(/```[\s\S]*?```/g, "（代码片段略）")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/记忆#(?:lm_[A-Za-z0-9_-]+|diary_\d{4}-\d{2}-\d{2})/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^[#>*\-\s]+/gm, "")
      .replace(/[*_~]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }
  function draftStatusBadge(d: OutboundDraftItem): { label: string; cls: string } {
    if (d.status === "discarded") return { label: "已作废", cls: "" };
    if (d.status === "copied") return { label: "已复制 · 待主人亲发", cls: "dfy-badge-ok" };
    if (d.status === "queued") {
      if (d.delivery?.owner_read_at) return { label: "主人已读", cls: "dfy-badge-ok" };
      const st = d.delivery?.status;
      if (st === "platform_accepted") return { label: "平台已收", cls: "dfy-badge-ok" };
      if (st === "waiting_context") return { label: "等待上下文", cls: "dfy-badge-warn" };
      if (st === "unknown") return { label: "平台结果待核对", cls: "dfy-badge-err" };
      if (st === "failed") return { label: "发送失败", cls: "dfy-badge-err" };
      if (st === "expired") return { label: "投递已过期", cls: "" };
      return { label: "已入队 · 待发出", cls: "dfy-badge-brand" };
    }
    return { label: "草稿 · 未发送", cls: "dfy-badge-warn" };
  }
  // Draft → copied → queued → platform accepted → owner read. Copy-mode drafts end at "copied"; ClawBot drafts skip it.
  const draftSteps = ["草稿", "已复制", "已入队", "平台已收", "主人已读"];
  function draftProgress(d: OutboundDraftItem): { at: number; error: boolean; skipCopy: boolean } {
    const skipCopy = d.platform === "clawbot";
    if (d.status === "copied") return { at: 1, error: false, skipCopy };
    if (d.status === "queued") {
      if (d.delivery?.owner_read_at) return { at: 4, error: false, skipCopy };
      const st = d.delivery?.status;
      if (st === "platform_accepted") return { at: 3, error: false, skipCopy };
      return { at: 2, error: st === "unknown" || st === "failed" || st === "expired", skipCopy };
    }
    return { at: 0, error: d.status === "discarded", skipCopy };
  }
  function SoulChat({ bound, renew, refreshOverview, openSettings, openBoard, settingsRevision, settingsChanged, savedSoul, settingsLoaded }: {
    bound: boolean; renew(): Promise<void>; refreshOverview(): void; openSettings(): void; openBoard(section: "todos" | "conflicts"): void;
    settingsRevision: number; settingsChanged(saved?: SoulSettings): void; savedSoul: SoulSettings | null;
    settingsLoaded(soul: SoulSettings): void;
  }) {
    const [chat, setChat] = useState<ChatSnapshot | null>(null);
    const [proactiveCards, setProactiveCards] = useState<ProactiveCardItem[]>([]);
    const [outboundDrafts, setOutboundDrafts] = useState<OutboundDraftItem[]>([]);
    const [draftEdits, setDraftEdits] = useState<Record<string, { body: string; version: string }>>({});
    const [draftBusy, setDraftBusy] = useState("");
    const [cardBusy, setCardBusy] = useState("");
    const cardPollSeq = useRef(0);
    const [revisionLocal, refresh] = useState(0);
    const [settings, setSettings] = useState<SettingsPayload | null>(null);
    const [settingsError, setSettingsError] = useState("");
    const [modelDraft, setModelDraft] = useState<RouteValue | null>(null);
    const [filter, setFilter] = useState("全部");
    const [query, setQuery] = useState("");
    const [working, setWorking] = useState("");
    const [result, setResult] = useState<{ text: string; error?: boolean } | null>(null);
    const [draft, setDraft] = useState("");
    const [composeAtts, setComposeAtts] = useState<ComposeAttachment[]>([]);
    const [speakingId, setSpeakingId] = useState("");
    const autoSpokenRef = useRef<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    type Submission = { text: string; request_id: string; attachments?: ComposeAttachment[] };
    const [pending, setPending] = useState(0);
    const [failed, setFailed] = useState<(Submission & { error: string })[]>([]);
    const [elapsed, setElapsed] = useState(0);
    const [renewing, setRenewing] = useState(false);
    const [loadError, setLoadError] = useState("");
    const scroll = useRef<HTMLDivElement | null>(null);
    const composerRef = useRef<HTMLTextAreaElement | null>(null);
    const follow = useRef(true);
    const previewCache = useRef(new Map<string, string>());
    const sending = pending > 0;
    const busy = !!chat?.busy || sending || !!chat?.queued_count;
    const model = chat?.current_model ?? settings?.soul_default_model;
    const modelName = model ? model.provider + "/" + model.model : "DSH 默认模型";
    const hosts = settings?.catalog.filter(c => c.source !== "custom" && c.source !== "missing") ?? [];
    const config = settings?.settings.soul ?? savedSoul;
    const prompts = config?.quick_prompts ?? defaultPrompts;
    const traces = config?.show_tool_traces !== false;
    const queued = chat?.queued_items ?? [];
    const needle = query.trim().toLowerCase();
    const messages = (chat?.messages ?? []).filter(m => {
      if (filter !== "全部" && (filter === "提醒与活动") !== isNotice(m)) return false;
      if (!needle) return true;
      const matches = (value?: string) => value?.toLowerCase().includes(needle);
      return matches(m.text) || matches(channelLabel(m)) || matches(m.source_label) || (isNotice(m) && matches(chatNotice(m))) ||
        (traces && m.tools?.some(t => matches(t.label) || matches(t.summary)));
    });
    useEffect(() => {
      const abort = new AbortController();
      request<SettingsPayload>("settings", undefined, abort.signal).then(data => {
        if (!abort.signal.aborted) { setSettings(data); settingsLoaded(data.settings.soul); setSettingsError(""); }
      }).catch(e => { if (!abort.signal.aborted) setSettingsError("读取 Soul 设置失败：" + String(e)); });
      return () => abort.abort();
    }, [settingsRevision, settingsLoaded]);
    useEffect(() => {
      if (!busy) { setElapsed(0); return; }
      const start = Date.now();
      const timer = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
      return () => clearInterval(timer);
    }, [busy]);
    useEffect(() => {
      const abort = new AbortController();
      let reading = false;
      async function read() {
        if (reading) return;
        reading = true;
        const seq = ++cardPollSeq.current;
        try {
          const [result, cards, draftsRes] = await Promise.all([
            request<ChatSnapshot>("soul-chat", undefined, abort.signal),
            request<{ enabled?: boolean; active: ProactiveCardItem[] }>("proactive/cards", undefined, abort.signal).catch(() => null),
            request<{ drafts: OutboundDraftItem[] }>("drafts?status=active", undefined, abort.signal).catch(() => null),
          ]);
          if (!abort.signal.aborted) {
            setChat(result);
            if (cards && seq === cardPollSeq.current) {
              setProactiveCards(cards.enabled === false ? [] : (cards.active ?? []));
            }
            if (draftsRes && seq === cardPollSeq.current) {
              setOutboundDrafts(draftsRes.drafts ?? []);
            }
            setLoadError("");
          }
        } catch (e) { if (!abort.signal.aborted) setLoadError(String(e)); }
        finally { reading = false; }
      }
      void read();
      const timer = setInterval(() => void read(), busy ? 1200 : 4000);
      return () => { clearInterval(timer); abort.abort(); };
    }, [revisionLocal, busy, settingsRevision]);
    useEffect(() => {
      if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    }, [chat?.session_id, messages.at(-1)?.id, filter, needle]);
    useEffect(() => {
      if (!modelDraft) return;
      const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setModelDraft(null); };
      const onPointer = (e: PointerEvent) => {
        const el = e.target as Element | null;
        if (!el?.closest(".dfy-model-picker,.dfy-chat-model")) setModelDraft(null);
      };
      document.addEventListener("keydown", onKey);
      document.addEventListener("pointerdown", onPointer);
      return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("pointerdown", onPointer); };
    }, [!!modelDraft]);
    // Success feedback floats for 8 seconds. Errors stay until closed.
    useEffect(() => {
      if (!result || result.error) return;
      const timer = setTimeout(() => setResult(null), 8000);
      return () => clearTimeout(timer);
    }, [result]);
    useEffect(() => {
      const onPointer = (e: PointerEvent) => {
        for (const menu of document.querySelectorAll<HTMLDetailsElement>("details.dfy-more[open]"))
          if (!menu.contains(e.target as Node)) menu.open = false;
      };
      document.addEventListener("pointerdown", onPointer);
      return () => document.removeEventListener("pointerdown", onPointer);
    }, []);
    useEffect(() => {
      const el = composerRef.current;
      if (!el) return;
      el.style.height = "auto";
      el.style.height = Math.min(140, el.scrollHeight) + "px";
    }, [draft]);

    async function control(action: "model" | "compact" | "cancel", options: { request_id?: string; clear_queue?: boolean } = {}) {
      if (working) return;
      setWorking(action);
      setResult(null);
      try {
        if (action === "model" && modelDraft) {
          const route = { ...modelDraft, model: modelDraft.model.trim() };
          const updated = await request<SettingsPayload>("settings", { soul_default_model: route });
          setSettings(updated);
          settingsChanged(updated.settings.soul);
          if (!modelMatches(updated.soul_default_model, route)) throw new Error("DSH 宿主未确认所选模型，请检查主程序的模型设置。");
          setModelDraft(null);
          setResult({ text: "已切换到 " + route.provider + "/" + route.model });
        } else if (action === "compact") {
          const r = await request<{ compacted: boolean; compacted_count: number; partial_continuity?: boolean }>("soul-chat/compact", {});
          const suffix = r.partial_continuity ? "（部分连续性上下文未恢复，基础人格已就绪）" : "";
          setResult({ text: (r.compacted ? "已压缩 " + fmtInt(r.compacted_count) + " 条消息" : "当前对话无需压缩") + suffix });
        } else if (action === "cancel") {
          const r = await request<{ cancelled: boolean; cleared_count: number }>("soul-chat/cancel", options);
          setResult({ text: options.request_id ? (r.cleared_count ? "已撤回排队消息" : "消息已不在队列中") :
            options.clear_queue ? "已清空 " + r.cleared_count + " 条排队消息" : r.cancelled ? "已停止本次生成" : "当前没有正在生成的回答" });
        }
      } catch (e) { setResult({ text: String(e), error: true }); }
      finally {
        setWorking("");
        refresh(n => n + 1);
      }
    }

    const ttsSupported = typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
    const stopSpeech = () => {
      if (ttsSupported) { try { window.speechSynthesis.cancel(); } catch { /* ignore */ } }
      setSpeakingId("");
    };
    const speakText = (id: string, rawText: string) => {
      if (!ttsSupported) return;
      if (speakingId === id) { stopSpeech(); return; }
      const clean = stripMarkdownForSpeech(rawText);
      if (!clean) return;
      try {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(clean);
        utt.lang = "zh-CN";
        utt.rate = typeof config?.tts_rate === "number" ? config.tts_rate : 1.0;
        const voices = window.speechSynthesis.getVoices?.() ?? [];
        const zh = voices.find(v => /^zh[-_]CN/i.test(v.lang)) ?? voices.find(v => /^zh/i.test(v.lang));
        if (zh) utt.voice = zh;
        utt.onend = () => setSpeakingId(cur => cur === id ? "" : cur);
        utt.onerror = () => setSpeakingId(cur => cur === id ? "" : cur);
        setSpeakingId(id);
        window.speechSynthesis.speak(utt);
      } catch {
        setSpeakingId("");
      }
    };
    useEffect(() => () => { if (ttsSupported) { try { window.speechSynthesis.cancel(); } catch { /* ignore */ } } }, []);
    useEffect(() => {
      const latestAssistant = [...(chat?.messages ?? [])].reverse().find(m => m.role === "assistant" && !isNotice(m));
      if (!latestAssistant) return;
      if (autoSpokenRef.current === null) {
        autoSpokenRef.current = latestAssistant.id;
        return;
      }
      if (latestAssistant.id !== autoSpokenRef.current) {
        autoSpokenRef.current = latestAssistant.id;
        if (config?.tts_auto_read === true && ttsSupported) speakText(latestAssistant.id, latestAssistant.text);
      }
    }, [chat?.messages?.length, config?.tts_auto_read]);

    async function addFiles(fileList: FileList | File[]) {
      const files = [...fileList];
      if (!files.length) return;
      const allowedImg = new Set(["image/png", "image/jpeg", "image/webp"]);
      const textExt = /\.(?:txt|md|json|csv|log|ts|tsx|js|jsx|mjs|cjs|py|yaml|yml|xml|html|css)$/i;
      const next: ComposeAttachment[] = [...composeAtts];
      let imgCount = next.filter(a => a.kind === "image").length;
      let txtCount = next.filter(a => a.kind === "text").length;
      for (const f of files) {
        if (next.length >= 6) { setResult({ text: "单次最多附带 6 个附件（最多 4 张图片、2 个文本）", error: true }); break; }
        const mime = (f.type || "").toLowerCase();
        if (allowedImg.has(mime)) {
          if (imgCount >= 4) { setResult({ text: "单次最多发送 4 张图片", error: true }); continue; }
          if (f.size > 6 * 1024 * 1024) { setResult({ text: `${f.name || "图片"} 超过 6 MB 限制`, error: true }); continue; }
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result ?? ""));
            reader.onerror = () => reject(new Error("读取图片失败"));
            reader.readAsDataURL(f);
          }).catch(() => "");
          if (!dataUrl) { setResult({ text: "读取图片失败", error: true }); continue; }
          const base64 = dataUrl.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
          next.push({ id: "att-" + crypto.randomUUID(), kind: "image", name: f.name || `screenshot-${imgCount + 1}.png`,
            media_type: mime, bytes: f.size, data_base64: base64, previewUrl: dataUrl });
          imgCount++;
        } else if (mime.startsWith("text/") || mime === "application/json" || textExt.test(f.name || "")) {
          if (txtCount >= 2) { setResult({ text: "单次最多附带 2 个文本文件", error: true }); continue; }
          if (f.size > 32 * 1024) { setResult({ text: `${f.name} 超过 32 KB 文本限制`, error: true }); continue; }
          const content = await f.text().catch(() => "");
          if (!content) { setResult({ text: `${f.name} 内容为空`, error: true }); continue; }
          next.push({ id: "att-" + crypto.randomUUID(), kind: "text", name: f.name || `snippet-${txtCount + 1}.txt`,
            media_type: "text/plain", bytes: f.size, content });
          txtCount++;
        } else {
          setResult({ text: `不支持的附件类型：${f.name || mime || "未知文件"}（仅支持 PNG/JPEG/WebP 与 32KB 内文本）`, error: true });
        }
      }
      setComposeAtts(next);
    }

    async function actDraft(draftId: string, action: "update" | "copy" | "send_clawbot" | "discard", bodyOverride?: string) {
      if (draftBusy) return;
      cardPollSeq.current++;
      setDraftBusy(draftId);
      try {
        const edited = bodyOverride;
        const orig = outboundDrafts.find(d => d.draft_id === draftId);
        if ((action === "send_clawbot" || action === "copy") && !orig) return;
        const bodyToUse = (edited ?? orig?.body ?? "").trim();
        if (action === "copy") {
          if (!bodyToUse || !navigator.clipboard?.writeText) {
            throw new Error("当前环境无法访问剪贴板，请手动复制草稿正文");
          }
          await navigator.clipboard.writeText(bodyToUse);
        }
        const payload = action === "send_clawbot" || action === "copy"
          ? { action, draft_id: draftId, body: bodyToUse, expected_updated_at: orig!.updated_at }
          : action === "update"
          ? { action: "update", draft_id: draftId, body: bodyToUse }
          : { action, draft_id: draftId };
        const res = await request<{ drafts: OutboundDraftItem[] }>("drafts", payload);
        cardPollSeq.current++;
        setOutboundDrafts(res.drafts ?? []);
        if (action === "update" || action === "copy" || action === "discard" || action === "send_clawbot") {
          setDraftEdits(old => { const next = { ...old }; delete next[draftId]; return next; });
        }
        setResult({
          text: action === "copy" ? "已复制草稿正文并留证，请粘贴后由你亲自发送"
            : action === "send_clawbot" ? "已确认提交至绑定微信 Outbox 队列"
            : action === "update" ? "草稿修改已保存"
            : "已作废该草稿",
        });
      } catch (e) {
        if ((action === "send_clawbot" || action === "copy") && (e as { status?: number }).status === 409) {
          const seq = ++cardPollSeq.current;
          setDraftEdits(old => { const next = { ...old }; delete next[draftId]; return next; });
          setResult({ text: "草稿已变更，请核对最新正文后重新确认。", error: true });
          const latest = await request<{ drafts: OutboundDraftItem[] }>("drafts?status=active").catch(() => null);
          if (seq === cardPollSeq.current) setOutboundDrafts(latest?.drafts ?? []);
        } else setResult({ text: String(e), error: true });
      } finally {
        setDraftBusy("");
      }
    }

    async function send(value: string, retry?: Submission, shortcut = false) {
      const text = value.trim();
      const atts = retry ? (retry.attachments ?? []) : (shortcut ? [] : composeAtts);
      if ((!text && !atts.length) || renewing || working === "compact") return;
      const request_id = retry?.request_id ?? "panel-" + crypto.randomUUID();
      if (retry) setFailed(old => old.filter(r => r.request_id !== request_id));
      else if (!shortcut) { setDraft(""); setComposeAtts([]); }
      for (const a of atts) if (a.previewUrl) previewCache.current.set(a.name + "|" + a.bytes, a.previewUrl);
      setPending(n => n + 1);
      setResult(null);
      setQuery("");
      setFilter("全部");
      follow.current = true;
      try {
        const attachmentsPayload = atts.length ? atts.map(a => a.kind === "image"
          ? { kind: "image" as const, name: a.name, media_type: a.media_type, data_base64: a.data_base64 ?? "" }
          : { kind: "text" as const, name: a.name, content: a.content ?? "" }) : undefined;
        // Each POST owns its request id. The host persists and serializes the turns.
        await request("soul-chat", { text, request_id, ...(attachmentsPayload ? { attachments: attachmentsPayload } : {}) });
        refreshOverview();
      } catch (e) {
        setFailed(old => [...old, { text, request_id, ...(atts.length ? { attachments: atts } : {}), error: String(e) }]);
      } finally {
        setPending(n => n - 1);
        refresh(n => n + 1);
      }
    }
    const title = chat?.persona_name && chat.persona_name !== "大肥鱼" && chat.persona_name !== "大肥鱼 Soul"
      ? chat.persona_name + " · 大肥鱼 Soul" : "大肥鱼 Soul";
    // Consecutive messages from the same side and channel within five minutes share one byline and avatar.
    const sameGroup = (m: ChatMessage, prev?: ChatMessage) => !!prev && !isNotice(m) && !isNotice(prev) &&
      prev.role === m.role && prev.source === m.source && (prev.source_label ?? "") === (m.source_label ?? "") &&
      Math.abs(Date.parse(m.at) - Date.parse(prev.at)) < 5 * 60_000;
    function renderMessage(m: ChatMessage, prev?: ChatMessage) {
      const owner = m.role === "user", notice = isNotice(m);
      const cont = sameGroup(m, prev);
      const text = notice && owner ? chatNotice(m) : m.text;
      const channel = channelLabel(m);
      const tone = m.source === "clawbot" ? "dfy-badge-wx" : m.source === "other" || m.source === "activity" ? "dfy-badge-qq"
        : m.source === "urgent" ? "dfy-badge-warn" : "";
      const byline = !cont && h("div", { className: "dfy-chat-byline" },
        owner || notice ? badge(channel, tone) : h("strong", null, chat?.persona_name || "大肥鱼"),
        !owner && !notice && m.source !== "panel" && badge("回复 · " + channel, tone),
        h("time", { dateTime: m.at }, bj(m.at)));
      // The copy button stays the first button in the meta row.
      const meta = h("div", { className: "dfy-chat-meta" },
        cont && h("time", { dateTime: m.at }, bj(m.at)),
        m.fast_path && badge("台账秒回 · 0 Token", "dfy-badge-ok"),
        m.model_id && h("span", null, m.model_id),
        m.usage?.total_tokens != null && h("span", null, fmtInt(m.usage.total_tokens) + " tokens"),
        h(CopyButton, { text }),
        !owner && !notice && ttsSupported && h("button", {
          type: "button", className: "dfy-btn dfy-btn-sm dfy-btn-ghost", "data-tts-btn": m.id,
          onClick: () => speakText(m.id, text),
        }, speakingId === m.id ? "停止朗读" : "朗读"));
      const trace = !owner && traces && !!m.tools?.length && toolTrace(m.tools);
      const attachments = !!m.attachments?.length && h("div", { className: "dfy-msg-atts", "data-msg-attachments": "1" },
        ...m.attachments.map((a, idx) => {
          const size = a.width && a.height ? a.width + "×" + a.height : Math.max(1, Math.round(a.bytes / 1024)) + " KB";
          // The host keeps no image URL. Images sent from this panel keep their local preview for the session.
          const thumb = a.kind === "image" ? previewCache.current.get(a.name + "|" + a.bytes) : undefined;
          return thumb
            ? h("img", { key: idx, className: "dfy-msg-thumb", src: thumb, alt: a.name, title: a.name + " · " + size })
            : h("span", { key: idx, className: "dfy-msg-file", title: a.name + " · " + size },
              a.kind === "image" ? "🖼" : "📄", h("span", null, a.name), h("small", null, size));
        }));
      const body = owner ? text : h(AssistantText, { text });
      if (notice) return h("div", { key: m.id, className: "dfy-chat-notice", "data-source": m.source }, byline, trace, body, meta);
      return h("div", { key: m.id, className: "dfy-chat-row" + (owner ? " dfy-chat-owner" : "") + (cont ? " dfy-chat-cont" : "") },
        !owner && (cont ? h("span", { className: "dfy-chat-avatar-gap", "aria-hidden": "true" })
          : h("span", { className: "dfy-logo dfy-chat-avatar" }, h(FishIcon, { size: 17 }))),
        h("div", { className: "dfy-chat-content" }, byline, trace,
          h("div", { className: "dfy-chat-bubble" }, attachments, owner ? h("p", { style: { margin: 0 } }, body) : body),
          meta));
    }
    async function actCard(card_id: string, action: "dismiss" | "snooze") {
      if (cardBusy) return;
      cardPollSeq.current++;
      setCardBusy(card_id);
      try {
        const res = await request<{ enabled?: boolean; active: ProactiveCardItem[] }>("proactive/action", { card_id, action, ...(action === "snooze" ? { snooze_minutes: 60 } : {}) });
        cardPollSeq.current++;
        setProactiveCards(res.enabled === false ? [] : (res.active ?? []));
        setResult({ text: action === "snooze" ? "已推后 60 分钟提醒" : "已收起该主动卡片" });
      } catch (e) { setResult({ text: String(e), error: true }); }
      finally { setCardBusy(""); }
    }
    const blockSend = renewing || working === "compact";
    const feedbackBox = (floating: boolean) => result && h("div", { role: result.error ? "alert" : "status",
      className: "dfy-status-box" + (floating ? " dfy-toast" : "") + (result.error ? " dfy-status-err" : "") },
      h("span", null, result.text), btn("关闭", () => setResult(null), "dfy-btn-sm dfy-btn-ghost"));
    // Items in the "更多" menu keep their exact labels and close the menu after use.
    const menuItem = (label: string, fn: () => void, disabled = false) => h("button", { type: "button", className: "dfy-btn", disabled,
      onClick: (e: { currentTarget: HTMLElement }) => {
        const menu = e.currentTarget.closest("details");
        if (menu) menu.open = false;
        fn();
      } }, label);
    const statusText = loadError ? "读取失败" : !chat ? "正在连接…" : busy ? "正在回答 · 已等待 " + elapsed + " 秒" :
      (bound ? "在线 · 已联通台账与 ClawBot" : "在线 · 已联通台账");
    const trayCount = proactiveCards.length + outboundDrafts.length;
    return h("section", { className: "dfy-chat dfy-section", "aria-label": "大肥鱼对话" },
      h("div", { className: "dfy-chat-head" },
        h("div", { className: "dfy-chat-head-row" },
          h("div", { className: "dfy-chat-title" },
            h("span", { className: "dfy-logo" }, h(FishIcon, { size: 18 })),
            h("h3", { className: "dfy-h3" }, title),
            h("span", { className: "dfy-dot", "data-tone": loadError ? "err" : !chat ? "warn" : busy ? "brand" : "ok" }, statusText)),
          h("div", { className: "dfy-actions" },
            busy && h("button", { type: "button", className: "dfy-btn dfy-btn-danger dfy-btn-sm", disabled: !!working || !chat?.can_cancel,
              onClick: () => void control("cancel") }, "停止生成"),
            h("button", { type: "button", className: "dfy-btn dfy-btn-sm", disabled: busy || renewing || !!working, onClick: async () => {
              setRenewing(true);
              try { await renew(); } finally { setRenewing(false); }
            } }, "新建 Soul 对话"),
            openNativeSessionHook && h("button", {
              type: "button",
              className: "dfy-btn dfy-btn-sm dfy-btn-ghost",
              "data-open-soul-space": "1",
              title: "在 DSH 原生窗口打开 Soul 3D 空间与对话",
              onClick: () => void openNativeSessionHook?.(),
            }, "✦ Soul 空间"),
            h("details", { className: "dfy-more" },
              h("summary", { className: "dfy-btn dfy-btn-sm dfy-btn-ghost", title: "原生窗口、浓缩上下文、刷新对话与 Soul 设置" }, "⋯ 更多"),
              h("div", { className: "dfy-more-menu" },
                openNativeSessionHook && menuItem("在 DSH 原生窗口打开", () => void openNativeSessionHook?.()),
                !busy && chat?.session_id && menuItem(working === "compact" ? "正在浓缩…" : "浓缩上下文", () => void control("compact"),
                  !!working || renewing || !chat.can_compact),
                menuItem("刷新对话", () => { refresh(n => n + 1); if (settingsError) settingsChanged(); }),
                menuItem("Soul 设置", openSettings))))),
        h("div", { className: "dfy-chat-sub" },
          h("button", { type: "button", className: "dfy-badge dfy-badge-brand dfy-chat-model",
            "aria-expanded": !!modelDraft, title: "切换 DSH 宿主模型 · " + modelName,
            onClick: () => setModelDraft(modelDraft ? null : model ?? { provider: "", model: "" }) },
            h("span", null, modelName)),
          chat?.today_tokens != null && badge("今日 Soul · " + fmtInt(chat.today_tokens) + " tokens"),
          chat?.presence && h("span", { className: "dfy-chat-presence", "data-chat-presence": "1" }, [
            chat.presence.pose_label,
            chat.presence.mood_label,
            "精力 " + chat.presence.energy,
            chat.presence.open_mine_todos + " 件待办",
            chat.presence.unread_urgent + " 条要紧未读",
            chat.presence.last_chat_gap,
          ].filter(Boolean).join(" · "))),
        modelDraft && h("div", { className: "dfy-model-picker dfy-stack", "aria-label": "切换 DSH 宿主模型",
          onKeyDown: (e: KeyboardEvent) => { if (e.key === "Escape") setModelDraft(null); } },
          h("div", { className: "dfy-section-head" }, h("strong", null, "DSH 宿主模型"),
            btn("关闭", () => setModelDraft(null), "dfy-btn-sm dfy-btn-ghost")),
          h("p", { className: "dfy-muted" }, "切换会更新 DeepSeek Harness 主程序的默认模型。"),
          hosts.length ? routeFields(hosts, modelDraft, setModelDraft, false, true)
            : h("p", { className: "dfy-muted" }, settingsError || (settings ? "暂无可选宿主供应商" : "正在读取模型目录…")),
          result?.error && feedbackBox(false),
          h("div", { className: "dfy-actions" },
            btn("前往 Soul 设置", openSettings, "dfy-btn-sm dfy-btn-ghost"),
            h("button", { type: "button", className: "dfy-btn dfy-btn-primary dfy-btn-sm",
              disabled: !!working || !modelDraft.model.trim() || !hosts.some(c => c.provider === modelDraft.provider),
              onClick: () => void control("model") }, working === "model" ? "保存中…" : "切换模型")))),
      h("div", { className: "dfy-chat-filters" },
        h("div", { className: "dfy-pills dfy-seg", role: "group", "aria-label": "对话来源" },
          ...["全部", "仅对话", "提醒与活动"].map(label => h("button", { key: label, type: "button", "aria-pressed": filter === label,
            className: "dfy-pill" + (filter === label ? " dfy-pill-active" : ""), onClick: () => setFilter(label) }, label))),
        h("input", { type: "search", "aria-label": "搜索当前对话", placeholder: "搜索消息、来源或工具", value: query,
          className: "dfy-input", onChange: (e: { currentTarget: HTMLInputElement }) => setQuery(e.currentTarget.value) }),
        h("span", { className: "dfy-muted", role: "status" }, (needle ? "命中 " : "共 ") + messages.length + " 条"),
        (query || filter !== "全部") && btn("清空", () => { setQuery(""); setFilter("全部"); }, "dfy-btn-sm dfy-btn-ghost")),
      // Proactive cards and controlled drafts share one capped tray, open by default.
      trayCount > 0 && h("details", { className: "dfy-tray", open: true },
        h("summary", null, "待你处理", badge(String(trayCount), "dfy-badge-warn")),
        h("div", { className: "dfy-tray-list" },
          proactiveCards.length > 0 && h("div", { className: "dfy-stack", "data-proactive-cards": "1" },
            ...proactiveCards.map(c => h("div", { key: c.card_id, className: "dfy-proactive-card", "data-proactive-card-id": c.card_id },
              h("div", { className: "dfy-section-head" },
                h("div", { className: "dfy-title-row" },
                  h("span", { className: "dfy-card-kind" }, c.kind === "morning" ? "晨报" : c.kind === "evening" ? "晚间复盘" : "待办提醒"),
                  h("strong", { style: { fontSize: "12.5px" } }, c.title),
                  c.meta?.clawbot_enqueued && h("span", { className: "dfy-dot", "data-tone": "ok" }, "已同步微信")),
                h("small", { className: "dfy-muted" }, bj(c.created_at))),
              // The full text opens in place. The action row stays the card's first buttons.
              h("details", { className: "dfy-proactive-full" },
                h("summary", null, h("span", { className: "dfy-proactive-body dfy-clamp" }, c.body))),
              h("div", { className: "dfy-actions" },
                btn("查看待办", () => openBoard("todos"), "dfy-btn-sm"),
                c.meta?.has_conflicts && btn("查看冲突", () => openBoard("conflicts"), "dfy-btn-sm dfy-btn-warn"),
                h("button", { type: "button", className: "dfy-btn dfy-btn-sm", "data-proactive-discuss": c.card_id,
                  onClick: () => {
                    const snippet = c.body.split("\n").slice(0, 4).join("\n");
                    setDraft(`关于刚才的「${c.title}」，我们一起理一下重点和下一步安排：\n${snippet}`);
                    requestAnimationFrame(() => {
                      composerRef.current?.focus();
                      composerRef.current?.scrollIntoView({ block: "nearest" });
                    });
                  } }, "和她聊聊这件事"),
                h("button", { type: "button", className: "dfy-btn dfy-btn-sm dfy-btn-ghost", disabled: !!cardBusy,
                  onClick: () => void actCard(c.card_id, "snooze") }, "稍后再看"),
                h("button", { type: "button", className: "dfy-btn dfy-btn-sm dfy-btn-ghost", disabled: !!cardBusy,
                  onClick: () => void actCard(c.card_id, "dismiss") }, "收起"))))),
          outboundDrafts.length > 0 && h("div", { className: "dfy-stack", "data-outbound-drafts": "1" },
            ...outboundDrafts.map(d => {
              const st = draftStatusBadge(d);
              const progress = draftProgress(d);
              const editable = d.status === "draft" || d.status === "copied";
              const edit = draftEdits[d.draft_id];
              const currentBody = d.status !== "queued" && edit?.version === d.updated_at ? edit.body : d.body;
              const dirty = currentBody !== d.body;
              const platLabel = d.platform === "qq" ? "QQ" : d.platform === "wechat" ? "微信" : "绑定微信 ClawBot";
              return h("div", { key: d.draft_id, className: "dfy-proactive-card", "data-draft-id": d.draft_id },
                h("div", { className: "dfy-section-head" },
                  h("div", { className: "dfy-title-row" },
                    h("span", { className: "dfy-card-kind" }, "受控拟稿 · " + platLabel),
                    h("strong", { style: { fontSize: "12.5px" } }, d.conversation_title),
                    badge(st.label, st.cls)),
                  h("small", { className: "dfy-muted" }, bj(d.updated_at))),
                h("ol", { className: "dfy-steps", "aria-label": "外发进度" }, ...draftSteps.map((label, i) => {
                  const skip = progress.skipCopy ? i === 1 : i >= 2;
                  const state = skip ? "skip" : i < progress.at ? "done" : i === progress.at ? (progress.error ? "error" : "current") : "todo";
                  return h("li", { key: label, "data-state": state,
                    title: skip ? (progress.skipCopy ? "经绑定微信发送，无需复制" : "由主人亲自发送，系统不跟踪此步") : undefined }, label);
                })),
                d.reason && h("small", { className: "dfy-muted" }, "拟稿说明：" + d.reason),
                h("textarea", {
                  className: "dfy-textarea", rows: 2, "data-draft-body": d.draft_id,
                  disabled: !editable || !!draftBusy, value: currentBody,
                  onChange: (e: { currentTarget: HTMLTextAreaElement }) => {
                    const body = e.currentTarget.value;
                    setDraftEdits(old => ({ ...old, [d.draft_id]: { body, version: d.updated_at } }));
                  },
                }),
                d.delivery?.last_error_msg && h("small", { className: "dfy-status-err" }, "投递诊断：" + d.delivery.last_error_msg),
                h("div", { className: "dfy-actions" },
                  editable && dirty && h("button", { type: "button", className: "dfy-btn dfy-btn-sm", disabled: !!draftBusy || !currentBody.trim(),
                    onClick: () => void actDraft(d.draft_id, "update", currentBody) }, "保存修改"),
                  editable && d.platform !== "clawbot" && h("button", { type: "button", className: "dfy-btn dfy-btn-sm dfy-btn-primary",
                    "data-draft-copy": d.draft_id, disabled: !!draftBusy || !currentBody.trim(),
                    onClick: () => void actDraft(d.draft_id, "copy", currentBody) }, "复制正文并标记已复制"),
                  editable && d.platform === "clawbot" && h("button", { type: "button", className: "dfy-btn dfy-btn-sm dfy-btn-primary",
                    "data-draft-send": d.draft_id, disabled: !!draftBusy || !currentBody.trim(),
                    onClick: () => void actDraft(d.draft_id, "send_clawbot", currentBody) }, "确认发到绑定微信"),
                  editable && h("button", { type: "button", className: "dfy-btn dfy-btn-sm dfy-btn-ghost",
                    "data-draft-discard": d.draft_id, disabled: !!draftBusy,
                    onClick: () => void actDraft(d.draft_id, "discard") }, "作废")));
            })))),
      h("div", { className: "dfy-toast-anchor" }, !(modelDraft && result?.error) && feedbackBox(true)),
      h("div", { className: "dfy-chat-log", role: "log", "aria-label": "对话消息", ref: scroll,
        onScroll: (e: { currentTarget: HTMLDivElement }) => {
          const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        } },
        ...(messages.length ? messages.map((m, i) => renderMessage(m, messages[i - 1])) :
          [h("p", { key: "empty", className: "dfy-muted" }, !chat ? "正在读取对话…" :
            query || filter !== "全部" ? "未找到匹配消息" : "还没有消息，可以从今天的安排聊起。")])),
      busy && traces && !!chat?.active_tools?.length && h("div", { role: "status", className: "dfy-tool-active" },
        "正在执行：" + chat.active_tools.map(t => t.summary || t.label).join("、")),
      h("form", { className: "dfy-chat-compose", onSubmit: (e: { preventDefault(): void }) => { e.preventDefault(); void send(draft); } },
        !!queued.length && h("div", { className: "dfy-chat-queue" },
          queued.length > 1 && h("div", null,
            h("span", { className: "dfy-muted" }, "清空排队也会停止当前生成"),
            h("button", { type: "button", className: "dfy-btn dfy-btn-sm dfy-btn-danger", disabled: !!working,
              onClick: () => void control("cancel", { clear_queue: true }) }, "清空排队")),
          ...queued.map(q => h("div", { key: q.source + ":" + q.request_id }, badge(channelLabel(q)),
            h("span", { className: "dfy-queue-preview", title: q.text }, q.text),
            h("button", { type: "button", className: "dfy-btn dfy-btn-sm", disabled: !!working,
              onClick: () => void control("cancel", { request_id: q.request_id }) }, "撤回")))),
        settingsError && h("p", { className: "dfy-muted", role: "alert" }, settingsError),
        !!prompts.length && h("div", { className: "dfy-pills dfy-quick", role: "group", "aria-label": "快捷提问" }, ...prompts.map((label, i) =>
          h("button", { type: "button", key: i, className: "dfy-pill", disabled: blockSend, onClick: () => void send(label, undefined, true) }, label))),
        h("div", { className: "dfy-composer" },
          !!composeAtts.length && h("div", { className: "dfy-compose-atts", "data-compose-attachments": "1" },
            ...composeAtts.map(att => h("span", { key: att.id, className: "dfy-compose-att", title: att.name },
              att.previewUrl ? h("img", { src: att.previewUrl, alt: att.name }) : h("span", { "aria-hidden": "true" }, "📄"),
              h("span", null, (att.kind === "image" ? "图 · " : "文 · ") + att.name),
              h("button", { type: "button", "aria-label": "移除附件 " + att.name,
                onClick: () => setComposeAtts(old => old.filter(x => x.id !== att.id)) }, "×")))),
          h("input", {
            ref: fileInputRef, type: "file", multiple: true, style: { display: "none" }, "data-attach-input": "1",
            accept: "image/png,image/jpeg,image/webp,.txt,.md,.json,.csv,.log,.ts,.js,.py",
            onChange: (e: { currentTarget: HTMLInputElement }) => {
              if (e.currentTarget.files?.length) void addFiles(e.currentTarget.files);
              e.currentTarget.value = "";
            },
          }),
          h("textarea", { ref: composerRef, rows: 2, "aria-label": "给 Soul 发消息", value: draft,
            placeholder: "给 Soul 发消息…（支持 Ctrl+V 粘贴截图或附文本）", onChange: (e: { currentTarget: HTMLTextAreaElement }) => setDraft(e.currentTarget.value),
            onPaste: (e: { clipboardData?: DataTransfer; preventDefault(): void }) => {
              const items = [...(e.clipboardData?.items ?? [])];
              const files: File[] = [];
              for (const item of items) {
                if (item.kind === "file" && /^image\/(png|jpeg|webp)$/i.test(item.type)) {
                  const f = item.getAsFile();
                  if (f) files.push(f);
                }
              }
              if (files.length) {
                e.preventDefault();
                void addFiles(files);
              }
            },
            onKeyDown: (e: { key: string; shiftKey: boolean; nativeEvent: KeyboardEvent; preventDefault(): void }) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                e.preventDefault(); void send(draft);
              }
            } }),
          h("div", { className: "dfy-composer-bar" },
            h("button", { type: "button", className: "dfy-btn dfy-btn-sm dfy-btn-ghost", "data-attach-btn": "1", disabled: blockSend,
              onClick: () => fileInputRef.current?.click() }, "附图片 / 文本"),
            h("span", { className: "dfy-muted", role: "status" }, chat?.queued_count ? chat.queued_count + " 条消息排队中"
              : pending > 1 ? "正在提交排队消息…" : busy ? "正在处理，可继续输入并排队" : "Enter 发送 · Shift+Enter 换行 · 支持粘贴截图"),
            h("button", { type: "submit", className: "dfy-btn dfy-btn-primary", disabled: blockSend || (!draft.trim() && !composeAtts.length) }, busy ? "排队发送" : "发送"))),
        loadError && h("p", { className: "dfy-status-box dfy-status-err", role: "alert" }, loadError),
        ...failed.map(r => h("div", { key: r.request_id, className: "dfy-status-box dfy-status-err", role: "alert" },
          "未取得回复 · " + (r.text || "（附件消息）") + " · " + r.error, btn("重试此条", () => void send(r.text, r))))));
  }
  type Policy = import("@dafeiyu/contracts").ConversationPolicy;
  type BatchPatch = import("@dafeiyu/scheduler").BatchPolicyPatch;
  type Save = (path: string, payload: object) => Promise<void>;
  const monitored = (p: Policy) => p.allow_extract && p.tier !== "archive_only";
  function typeBadge(p: Policy) {
    return badge((p.platform === "qq" ? "QQ " : p.platform === "wechat" ? "微信" : "ClawBot ") +
      (p.conversation_type === "group" ? "群" : "私聊"), p.platform === "qq" ? "dfy-badge-qq" : "dfy-badge-wx");
  }
  const tierOptions: [Policy["tier"], string][] = [
    ["5m","5 分钟"], ["10m","10 分钟"], ["30m","30 分钟"], ["3h","3 小时"], ["daily","每日定时"],
    ["archive_only","仅归档"], ["custom","自定义间隔…"]];
  function select(name: string, label: string, value: string, change: (v: string) => void, options: [string, string][]) {
    return h("label", { className: "dfy-field" }, label, h("select", { name, value, className: "dfy-select",
      onChange: (e: { currentTarget: HTMLSelectElement }) => change(e.currentTarget.value) },
      ...options.map(([v, title]) => h("option", { value: v, key: v }, title))));
  }
  function number(name: string, label: string, min: number, value: number) {
    return h("label", { className: "dfy-field" }, label, h("input",
      { name, className: "dfy-input", type: "number", min, step: 1, defaultValue: value, required: true }));
  }
  function domainPicker(groups: OverviewPayload["groups"], selected: string[], setSelected: (ids: string[]) => void,
    creating: boolean, setCreating: (value: boolean) => void) {
    return h("fieldset", { className: "dfy-field" }, h("legend", null, "关联专题提示（可多选）"),
      h("div", { className: "dfy-actions" }, ...groups.map(g => {
        const checked = selected.includes(g.group_id);
        return h("label", { key: g.group_id, className: "dfy-pill" + (checked ? " dfy-pill-active" : "") },
          h("input", { type: "checkbox", name: "group_ids", value: g.group_id, checked,
            onChange: () => setSelected(checked ? selected.filter(id => id !== g.group_id) : [...selected, g.group_id]) }), g.name);
      }), h("button", { type: "button", className: "dfy-btn dfy-btn-sm", "aria-pressed": creating,
        onClick: () => setCreating(!creating) }, "+ 新建专题")),
      creating && fieldInput("group_name", "新专题名称", "", true),
      creating && fieldInput("group_kind", "专题类型", "general", true));
  }
  function PolicyForm({ p, groups, save, normal, important }: {
    p: Policy; groups: OverviewPayload["groups"]; save: Save; normal: number; important: number;
  }) {
    const [selectedTier, setTier] = useState<string>(p.tier);
    const [hints, setHints] = useState<string[]>(p.group_ids ?? (p.group_id ? [p.group_id] : []));
    const [creating, setCreating] = useState(false);
    const [budget, setBudget] = useState("");
    const [saving, setSaving] = useState(false);
    async function submit(e: { preventDefault(): void; currentTarget: HTMLFormElement }) {
      e.preventDefault();
      if (saving) return;
      const f = new FormData(e.currentTarget);
      const tier = String(f.get("tier")), choice = String(f.get("budget"));
      const daily = tier === "daily" ? String(f.get("daily") || "") || null : null;
      const limit = choice === "__unlimited__" ? null : choice === "__custom__" ? Number(f.get("custom_budget")) :
        choice ? Number(choice) : p.daily_token_limit;
      const delay = tier === "custom" ? Number(f.get("minutes")) * 60 :
        tierDelays[tier] ?? (tier === "daily" && !daily ? (p.tier === "daily" ? p.delay_s : 86400) : 0);
      setSaving(true);
      try {
        await save("policy", { ...p, tier, delay_s: delay, daily_run_hhmm: daily, group_id: hints[0] ?? null, group_ids: hints,
          ...(creating && { new_group: { name: f.get("group_name"), topic_kind: f.get("group_kind") } }),
          allow_extract: tier !== "archive_only", daily_token_limit: limit });
      } finally { setSaving(false); }
    }
    return h("form", { className: "dfy-form", onSubmit: submit },
      select("tier", "触发档位", selectedTier, setTier, tierOptions),
      selectedTier === "custom" && number("minutes", "自定义间隔（分钟）", 1, Math.max(1, Math.round(p.delay_s / 60)) || 15),
      selectedTier === "daily" && h("label", { className: "dfy-field" }, "每日执行时间（北京时间）",
        h("input", { className: "dfy-input", type: "time", name: "daily", defaultValue: p.tier === "daily" ? p.daily_run_hhmm ?? "" : "21:30" })),
      domainPicker(groups, hints, setHints, creating, setCreating),
      select("budget", "每日 Token 预算", budget, setBudget, [["", "当前额度 · " + (p.daily_token_limit ?? "无上限")],
        [String(normal), "普通 · " + normal], [String(important), "重要 · " + important],
        ["__unlimited__", "无上限（不熔断）"], ["__custom__", "自定义数值…"]]),
      budget === "__custom__" && number("custom_budget", "自定义预算（Token）", 1000, Math.max(1000, p.daily_token_limit ?? normal)),
      h("button", { className: "dfy-btn dfy-btn-primary dfy-btn-sm", type: "submit", disabled: saving }, "保存策略"));
  }

  function BatchPolicyForm({ count, groups, normal, important, apply }: {
    count: number; groups: OverviewPayload["groups"]; normal: number; important: number; apply: (patch: BatchPatch) => Promise<void>;
  }) {
    const [hints, setHints] = useState<string[]>([]);
    const [creating, setCreating] = useState(false);
    const [choices, setChoices] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);
    const onOff: [string, string][] = [["on", "开启"], ["off", "关闭"]];
    function choice(name: string, label: string, options: [string, string][]) {
      return select(name, label, choices[name] ?? "", value => setChoices(old => ({ ...old, [name]: value })),
        [["", "不修改（保持原值）"], ...options]);
    }
    async function submit(e: { preventDefault(): void; currentTarget: HTMLFormElement }) {
      e.preventDefault();
      if (saving) return;
      const form = new FormData(e.currentTarget);
      const patch: BatchPatch = {};
      if (choices.monitoring) patch.monitoring = choices.monitoring as BatchPatch["monitoring"];
      if (choices.tier) patch.tier = choices.tier as Policy["tier"];
      if (patch.tier === "daily") patch.daily_run_hhmm = String(form.get("daily") || "") || null;
      if (patch.tier === "custom") patch.delay_s = Number(form.get("minutes")) * 60;
      if (choices.group) {
        patch.group_hint_mode = choices.group as BatchPatch["group_hint_mode"];
        if (choices.group !== "clear") {
          patch.group_ids = hints;
          if (creating) patch.new_group = { name: String(form.get("group_name")), topic_kind: String(form.get("group_kind")) };
        }
      }
      if (choices.budget) patch.daily_token_limit = choices.budget === "__unlimited__" ? null :
        Number(choices.budget === "__custom__" ? form.get("custom_budget") : choices.budget);
      if (choices.allow_urgent_check) patch.allow_urgent_check = choices.allow_urgent_check === "on";
      if (choices.allow_memory_write) patch.allow_memory_write = choices.allow_memory_write === "on";
      if (choices.discovery_acknowledged) patch.discovery_acknowledged = true;
      if (!Object.keys(patch).length) return;
      setSaving(true);
      try { await apply(patch); } finally { setSaving(false); }
    }
    return h("div", { className: "dfy-card" },
      h("h4", { className: "dfy-h4" }, "批量修改已选 " + count + " 个会话"),
      h("form", { className: "dfy-form", "aria-label": "批量编辑会话策略", onSubmit: submit },
        choice("monitoring", "监控状态", [["enable", "开启监控"], ["blacklist", "仅归档"], ["trash", "扔进垃圾桶"]]),
        choice("tier", "触发档位", tierOptions),
        choices.tier === "daily" && h("label", { className: "dfy-field" }, "每日执行时间（北京时间）",
          h("input", { className: "dfy-input", type: "time", name: "daily", defaultValue: "21:30" })),
        choices.tier === "custom" && number("minutes", "自定义间隔（分钟）", 1, 15),
        choice("group", "关联专题提示", [["replace", "设为所选专题"], ["add", "追加所选专题"], ["clear", "清空专题提示"]]),
        ["add","replace"].includes(choices.group) && domainPicker(groups, hints, setHints, creating, setCreating),
        choice("budget", "每日 Token 预算", [[String(normal), "普通 · " + normal], [String(important), "重要 · " + important],
          ["__unlimited__", "无上限（不熔断）"], ["__custom__", "自定义数值…"]]),
        choices.budget === "__custom__" && number("custom_budget", "自定义预算（Token）", 1, normal),
        choice("allow_urgent_check", "紧急提醒开关", onOff),
        choice("allow_memory_write", "精选记忆写入", onOff),
        choice("discovery_acknowledged", "新发现提醒", [["known", "标记已知"]]),
        h("button", { className: "dfy-btn dfy-btn-primary", type: "submit", disabled: saving || !Object.values(choices).some(Boolean) },
          "应用到已选 " + count + " 个会话")));
  }

  type ServiceRow = {
    qq_ports?: { main: boolean; receiver: boolean };
    cleanup_pending?: boolean;
    id: string; name: string; running: boolean; controllable: boolean; pid: number | null;
    status: "running" | "stopped" | "starting" | "failed" | "unconfigured"; detail: string; endpoint: string | null;
  };
  type ServiceSnapshot = {
    logon_recheck?: { enabled: boolean; delay_minutes: number | null; last_run_at: string | null; last_result: number | null } | null;
    services: ServiceRow[]; autostart_enabled: boolean | null; autostart_task: string;
  };
  type ServiceAction = "ensure-started" | "stop";
  type ServiceResult = {
    id: string; status: "already_running" | "started" | "starting" | "failed" | "already_stopped" | "stopped"; detail: string;
  };
  const actionLabels: Record<ServiceResult["status"], string> = {
    started: "已启动", already_running: "已在运行", starting: "启动中", failed: "失败", already_stopped: "已是关闭状态", stopped: "已关闭",
  };
  type Health = NonNullable<OverviewPayload["inbox_health"]>;
  type PolicyView = "normal" | "discoveries" | "trash";
  type Jump = { scope?: string | null; section: "gaps" | "wechat" | "policies" | "notifications" | "board-todos" | "board-conflicts" | "memories" | "desktop"; platform?: "qq" | "wechat"; view?: PolicyView };
  const windowMode = (wx?: WechatWindowState) =>
    ({ primary:"主屏", offscreen:"离屏", minimized:"最小化", missing:"未找到窗口", unknown:"未知" })[wx?.mode ?? "unknown"];
  function captureStatus(wx?: WechatWindowState, health?: Health) {
    const age = Date.now() - Date.parse(wx?.diagnostics?.scan_at ?? health?.heartbeat_at ?? "");
    const fresh = wx?.available && Number.isFinite(age) && age >= 0 && age < 45_000;
    const labels: Record<string,string> = { watching:"观察中", switching:"切换会话中", waiting:"等待会话",
      different_chat:"其他会话", user_control:"用户接管", window_unavailable:"窗口不可读",
      receiver_unbound:"接收号未绑定", receiver_not_found:"未找到接收号", muted:"已静音", unverified:"待核实" };
    const label = !fresh ? "心跳异常" : wx.collector_status === "user_control" ? "用户接管"
      : wx.mode === "minimized" || wx.mode === "missing" ? "窗口不可读" : labels[wx.collector_status ?? ""] ?? "采集未知";
    const watching = !!fresh && wx.collector_status === "watching" && (wx.mode === "offscreen" || wx.mode === "primary");
    return { label, watching, engine: fresh ? (wx.diagnostics ? wx.diagnostics.engine : health?.engine) : null };
  }
  function WechatDiagnostics({ wechat, health }: { wechat?: WechatWindowState; health?: Health }) {
    const status = captureStatus(wechat, health), d = wechat?.diagnostics;
    const reasons: Record<string,string> = { success:"成功", user_takeover:"用户接管中断", window_changed:"窗口变化",
      title_changed:"会话变化", receiver_changed:"接收号变化", bottom_changed:"底屏变化", timeout:"超时",
      no_motion:"页面未移动", page_ambiguous:"翻页重叠不明", anchor_ambiguous:"历史锚点不唯一",
      author_unknown:"作者未知", mute_conflict:"静音状态冲突", page_limit:"达到页数上限" };
    const pin = d?.pinned_state === "expanded" ? "展开" : d?.pinned_state === "collapsed" ? "折叠" : "状态未知";
    const reason = d?.last_reason ? reasons[d.last_reason] ?? d.last_reason : d?.attempts === 0 ? "尚未触发" : "暂无结果";
    return h("div", { className:"dfy-diagnostics", "aria-label":"微信 2.0 实时诊断" },
      h("div", null, h("strong", null, "微信 2.0 · " + status.label + " · " + (status.engine ?? "引擎未知")),
        h("small", null, "扫描心跳 " + bj(d?.scan_at ?? health?.heartbeat_at)),
        h("small", null, "已归档 OCR 最近观察 " + (health?.last_wechat_observed_at ? bj(health.last_wechat_observed_at) : "暂无记录"))),
      h("div", null, h("strong", null, "置顶巡检 · " + pin),
        h("small", null, bj(d?.pinned_checked_at) + " · OCR 回退 " + fmtInt(d?.fallbacks) + " 次"),
        h("small", null, "本次运行扫描 " + fmtInt(d?.scans) + " 帧 · 跳过 " + fmtInt(d?.skipped) + " 帧")),
      h("div", null, h("strong", null, "自动上翻 · " + (d?.scroll_pending ? "等待回底复核" : reason)),
        h("small", { title: bj(d?.last_started_at) }, "最近一次" + (d?.scroll_pending ? " " + reason : "") + " · " +
          fmtInt(d?.last_pages) + " 页 · " + fmtInt(d?.last_elapsed_ms) + " ms"),
        h("small", null, "成功 " + fmtInt(d?.successes) + " / " + fmtInt(d?.attempts) + " 次 · 用户接管中断 " + fmtInt(d?.takeovers) + " 次")));
  }

  type Monitor = import("./panel-diagnostics").NotificationMonitor;
  type Receiver = import("@dafeiyu/contracts").NotificationAccount & { pc_receiver: boolean | null };
  type NotificationPage = { available: boolean; accounts: Receiver[]; total: number;
    items: import("@dafeiyu/contracts").NotificationSummary[] };
  const matchNames = { linked:"同号已关联 PC 原文", truncated_pending:"截断待补全", unmatched:"未匹配" };

  function MonitorStatus() {
    const [monitor, update] = useState<Monitor | null | undefined>(undefined);
    useEffect(() => {
      const abort = new AbortController();
      const load = async () => {
        const data = await request<{monitor: Monitor | null}>("phone/notifications/status", undefined, abort.signal).catch(() => null);
        if (!abort.signal.aborted) update(data?.monitor ?? null);
      };
      void load();
      const timer = setInterval(() => { if (!document.hidden) void load(); }, 4000);
      return () => { clearInterval(timer); abort.abort(); };
    }, []);
    const m = monitor;
    if (!m || !m.enabled || !m.running) return h("p", { className:"dfy-muted" },
      m === undefined ? "正在读取监听状态…" : !m ? "监听状态未知，历史观察仍可查询。" :
      !m.enabled ? "监听已关闭，历史观察仍可查询。" : m.configuration_error ? "监听配置异常" : "监听已启用，当前未运行");
    const age = Date.now() - Date.parse(m.last_success_at ?? "");
    const retry = !!m.consecutive_adb_errors;
    const fresh = age >= 0 && age < Math.max(10_000, (m.next_interval_ms ?? 0) * 3);
    const pipe = m.persistent_shell === true ? "独立 ADB 管道" : m.persistent_shell === false ? "独立 ADB 短连接" : "ADB";
    const mode = retry ? "重连退避" : m.poll_mode === "burst" ? "提频" : m.poll_mode === "idle" ? "常态"
      : m.next_interval_ms === 250 ? "默认常态周期" : m.next_interval_ms === 65 ? "默认提频周期" : "档位未知";
    return h("div", { className:"dfy-diagnostics", "aria-label":"通知监听状态" },
      h("div", null, h("strong", null, "监听已启用 · " + pipe + (retry ? "重连中" : fresh ? "在线" : "采样待确认")),
        h("small", null, "最近采样 " + bj(m.last_success_at)),
        h("small", null, mode + " " + fmtInt(m.next_interval_ms) + " ms · 实际周期 " + fmtInt(m.last_period_ms) + " ms")),
      h("div", null, h("strong", null, "待传 " + fmtInt(m.pending) + " · 丢弃 " + fmtInt(m.dropped)),
        h("small", null, "最近回执 " + bj(m.last_delivery_at)),
        h("small", null, "累计 ADB 异常 " + fmtInt(m.adb_errors) + " · 交付异常 " + fmtInt(m.delivery_errors))),
      h("div", null, h("strong", null, "未读计数跳增 " + fmtInt(m.possible_overwrites) + " 次 · 未解析 " + fmtInt(m.unparsed_active)),
        h("small", null, "未读计数跳增仅提示可能存在覆盖，不等于漏收条数。")));
  }

  function PhoneNotifications({ revision }: { revision: number }) {
    const [receiver, setReceiver] = useState("");
    const [status, setStatus] = useState("");
    const [offset, setOffset] = useState(0);
    const [result, setResult] = useState<{query: string; data: NotificationPage | null} | null>(null);
    const limit = 10;
    const params = new URLSearchParams({ limit:String(limit), offset:String(offset) });
    if (receiver) params.set("receiver_account_ref", receiver);
    if (status) params.set("status", status);
    const query = params.toString();
    useEffect(() => {
      const abort = new AbortController();
      void request<NotificationPage>("phone/notifications?" + query, undefined, abort.signal)
        .then(data => { if (!abort.signal.aborted) setResult({ query, data }); })
        .catch(() => { if (!abort.signal.aborted) setResult({ query, data:null }); });
      return () => abort.abort();
    }, [query, revision]);
    const page = result?.query === query ? result.data : undefined;
    const accounts = result?.data?.accounts ?? [];
    const names = new Map(accounts.map(a => [a.receiver_account_ref,
      (a.pc_receiver == null ? "接收号" : a.pc_receiver ? "PC 主号" : "独立接收号") + " · " + a.receiver_account_ref.slice(-6)]));
    const filter = (set: (value: string) => void) => (value: string) => { set(value); setOffset(0); };
    const pager = (label: string, delta: number, disabled: boolean) =>
      h("button", { type:"button", className:"dfy-btn dfy-btn-sm", disabled, onClick: () => setOffset(offset + delta) }, label);
    return h("section", { tabIndex:-1, className:"dfy-section", "data-section":"notifications", "aria-label":"备用机系统通知" },
      h("div", { className:"dfy-section-head" }, h("h3", { className:"dfy-h3" }, "备用机系统通知", badge("只读")),
        h("span", { className:"dfy-muted" }, "按接收号分列 · 北京时间 · 回执含重复确认")),
      h(MonitorStatus, null),
      accounts.length > 0 && h("div", { className:"dfy-notification-accounts" }, ...accounts.map(a =>
        h("div", { className:"dfy-card", key:a.receiver_account_ref, "data-receiver":a.receiver_account_ref },
          h("div", { className:"dfy-section-head" }, h("strong", null, names.get(a.receiver_account_ref)),
            badge("观察 " + fmtInt(a.total) + " 条", "dfy-badge-brand")),
          h("div", { className:"dfy-actions" }, "同号已关联 PC 原文 " + fmtInt(a.linked),
            badge("截断待补全 " + fmtInt(a.truncated_pending), a.truncated_pending ? "dfy-badge-warn" : ""),
            badge("未匹配 " + fmtInt(a.unmatched))),
          h("p", { className:"dfy-muted" }, "最近入库 " + (a.last_archived_at ? bj(a.last_archived_at) : "暂无记录"))))),
      h("div", { className:"dfy-form" },
        select("receiver_account_ref", "接收号", receiver, filter(setReceiver), [["","全部接收号"], ...names.entries()]),
        select("notification_status", "关联状态", status, filter(setStatus), [["","全部状态"], ...Object.entries(matchNames)]),
        page?.available && h("div", { className:"dfy-actions" },
          pager("上一页", -limit, !offset), h("span", { className:"dfy-muted" },
            "第 " + (offset / limit + 1) + " 页 · 共 " + fmtInt(page.total) + " 条"), pager("下一页", limit, offset + limit >= page.total)),
        (receiver || status || offset > 0) && btn("清空筛选", () => { setReceiver(""); setStatus(""); setOffset(0); }, "dfy-btn-sm")),
      !page?.available ? h("p", { className:"dfy-muted" }, page === undefined ? "正在读取观察…" : "通知归档暂不可用")
        : !page.items.length ? h("p", { className:"dfy-empty" }, receiver || status || offset ? "当前筛选下暂无观察" : "暂无系统通知观察")
        : h("div", { key:query, className:"dfy-notification-list", role:"list", "aria-label":"通知观察摘要" },
          ...page.items.map(item => h("div", { key:item.observation_id, role:"listitem", className:"dfy-notification-row" },
            h("div", null, h("strong", null, names.get(item.receiver_account_ref)), " · " + bj(item.observed_at),
              h("small", null, (item.source === "webhook-notification" ? "webhook" : item.source) +
                " · 预览 " + fmtInt(item.characters) + " 字" + (item.has_sender ? " · 含发送者前缀" : "") +
                (item.unread_count == null ? "" : " · 未读 " + fmtInt(item.unread_count)))),
            h("div", { className:"dfy-actions" }, item.truncated && badge("已截断（仅前 150 字左右）", "dfy-badge-warn"),
              badge(matchNames[item.status], item.pc ? "dfy-badge-ok" : ""),
              item.pc && h("small", { title:item.pc.record_id }, "原文 " + item.pc.record_id.slice(-8) + " · 修订 " + item.pc.revision))))),
      h("p", { className:"dfy-muted" }, "仅同号匹配 PC 原文。已关联的截断预览仍保留截断标记，未匹配数不含截断待补全。"));
  }

  const qqOnline = (health: Health, role: "main" | "receiver", probe?: Partial<ServiceRow>) => probe?.qq_ports?.[role] ??
    (probe?.status === "stopped" ? false : probe ? null : health[role].online);
  function inboxRisk(health: Health, wechat?: WechatWindowState, probe?: Partial<ServiceRow>) {
    return qqOnline(health, "main", probe) === false || qqOnline(health, "receiver", probe) === false ||
      !captureStatus(wechat, health).watching || health.unread_gaps > 0 ||
      (health.review_count ?? 0) > 0 || (wechat?.pending_count ?? 0) > 0;
  }
  function InboxHealth({ health, wechat, probe, jump }: {
    health: Health; wechat?: WechatWindowState; probe?: Partial<ServiceRow>; jump(target: Jump): void;
  }) {
    const capture = captureStatus(wechat, health);
    const stale = !capture.watching;
    const short = (at: string | null) => at ? bj(at).replace(/^\d{4}\//, "") : "暂无记录";
    const status = (role: "main" | "receiver") => qqOnline(health, role, probe);
    const risk = inboxRisk(health, wechat, probe);
    const tile = (key: string, title: string, detail: string, target: Jump, warn: boolean) =>
      h("button", { key, type:"button", className:"dfy-health-item", "data-health":key,
        "data-warn":warn, title: title + " · " + detail + "（北京时间）", onClick: () => jump(target) },
        h("strong", null, title), h("span", null, detail));
    const account = (key: "main" | "receiver", name: string) => {
      const connected = status(key);
      return tile(key, name + (connected == null ? " · 未知" : connected ? " · 在线" : " · 离线"),
        "收件 " + short(health[key].last_received_at), connected === false ? { section:"gaps" }
          : { section:"policies", platform:"qq" }, connected !== true);
    };
    const mode = windowMode(wechat);
    return h("div", { className:"dfy-health", "aria-label":"收件健康概览" },
      h("div", { className:"dfy-health-caption" }, h("strong", null, "收件健康概览"),
        h("span", { className:risk ? "dfy-status-err" : "dfy-muted" }, risk ? "有漏收风险" : "北京时间")),
      account("main", "QQ 主号"), account("receiver", "QQ 副号"),
      tile("wechat", "微信 · " + mode + (capture.engine ? " · " + capture.engine : ""),
        capture.label + " · 心跳 " + bj(wechat?.diagnostics?.scan_at ?? health.heartbeat_at).split(" ").at(-1),
        { section:"wechat" }, stale),
      tile("notifications", "备用机通知", health.last_notification_at ? "入库 " + short(health.last_notification_at) : "查看监听与记录",
        { section:"notifications" }, false),
      tile("review", "待核对 " + (health.review_count ?? "—") + " 屏", "微信待传 " + (wechat?.pending_count ?? "—") + " 条",
        { section:"gaps", scope:health.review_scope }, !!health.review_count || !!wechat?.pending_count),
      tile("gaps", "断档 " + health.unread_gaps + " 条未读", "今日新增 " + health.new_gaps + " · 微信 " + health.wechat_new_gaps,
        { section:"gaps" }, !!health.unread_gaps),
      tile("backlog", "模型待处理", health.model_pending + " 条" + (health.pending_scope ? " · 查看积压" : ""),
        { section:"policies", scope:health.pending_scope }, !!health.model_pending));
  }

  function ServiceControls({ wechat, outbox, reload, health, jump, compact = false }: {
    health?: Health; jump(target: Jump): void; compact?: boolean;
    wechat?: WechatWindowState; outbox: OverviewPayload["outbox"]; reload(): void;
  }) {
    const unconfirmed = outbox.filter(o => o.status !== "platform_accepted").length;
    const stopped = outbox.filter(exhausted).length;
    const [snapshot, setSnapshot] = useState<ServiceSnapshot | null>(null);
    const [expanded, setExpanded] = useState(false);
    const [reading, setReading] = useState(false);
    const [readError, setReadError] = useState("");
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
    const pending = useRef(new Map<string, ServiceAction>());
    const [busy, setBusy] = useState(new Map<string, ServiceAction>());
    const readVersion = useRef(0);

    async function inspect(signal?: AbortSignal, manual = false) {
      if (pending.current.size) return;
      const version = ++readVersion.current;
      setReading(true);
      try {
        const data = await request<ServiceSnapshot>("services/status", undefined, signal);
        if (version !== readVersion.current || signal?.aborted) return;
        setSnapshot(data);
        setReadError("");
        if (manual) { setErrors({}); reload(); }
      } catch (error) {
        if (version === readVersion.current && !signal?.aborted) setReadError(String(error));
      } finally {
        if (version === readVersion.current && !signal?.aborted) setReading(false);
      }
    }
    useEffect(() => {
      const controller = new AbortController();
      void inspect(controller.signal);
      const timer = setInterval(() => {
        if (!document.hidden && !pending.current.size) void inspect(controller.signal);
      }, 15000);
      return () => { clearInterval(timer); controller.abort(); };
    }, []);
    // A launch may outlast the POST. Poll only while its health is pending.
    const waiting = snapshot?.services.some(s => s.status === "starting");
    useEffect(() => {
      if (!waiting || reading || readError || busy.size) return;
      const timer = setTimeout(() => void inspect(), 3000);
      return () => clearTimeout(timer);
    }, [waiting, reading, readError, busy]);
    useEffect(() => {
      if (!notice) return;
      const timer = setTimeout(() => setNotice(null), 6000);
      return () => clearTimeout(timer);
    }, [notice]);

    async function act(action: ServiceAction, row?: ServiceRow) {
      const key = row?.id ?? "all";
      if (pending.current.has(key) || pending.current.has("all") || (!row && pending.current.size)) return;
      pending.current.set(key, action);
      setBusy(new Map(pending.current));
      readVersion.current++;
      setReading(false);
      setExpanded(true);
      try {
        const data = await request<ServiceSnapshot & { results: ServiceResult[] }>(
          "services/" + action, row ? { service_id: row.id } : {});
        // Concurrent row actions may finish out of order. Apply each affected row once.
        setSnapshot(old => !row || !old ? data : { ...old, services: old.services.map(service =>
          service.id === key ? data.services.find(s => s.id === key) ?? service : service) });
        setReadError("");
        setErrors(old => {
          const next = { ...old };
          for (const result of data.results) next[result.id] = result.status === "failed" ? result.detail : "";
          return next;
        });
        const failed = data.results.some(r => r.status === "failed");
        const counts = new Map<ServiceResult["status"], number>();
        for (const result of data.results) counts.set(result.status, (counts.get(result.status) ?? 0) + 1);
        const text = row && data.results[0] ? actionLabels[data.results[0].status] + " · " + row.name
          : [...counts].map(([status, n]) => actionLabels[status] + " " + n + " 项").join("，");
        setNotice({ text, error: failed });
      } catch (error) {
        const message = String(error);
        if (row) setErrors(old => ({ ...old, [key]: message }));
        setNotice({ text: (row?.name ?? "服务自检") + " · " + message, error: true });
      } finally {
        pending.current.delete(key);
        setBusy(new Map(pending.current));
      }
    }
    const rows = snapshot?.services ?? [];
    const recheck = snapshot?.logon_recheck;
    const capture = captureStatus(wechat, health);
    const summary = readError ? "状态读取失败" : snapshot ? rows.filter(s => s.running).length + "/" + rows.length + " 运行中"
      : reading ? "正在检查…" : "服务状态";
    const statusLabels: Record<ServiceRow["status"], string> = {
      running: "运行中", starting: "启动中", stopped: "未运行", unconfigured: "未配置", failed: "异常",
    };
    const probe: Partial<ServiceRow> | undefined = readError ? { status: "failed" } : rows.find(row => row.id === "qq_onebot");
    const content = [
      h("div", { key: "tools", className: "dfy-service-tools" },
        h("h3", { className: "dfy-h3" }, "后台服务"),
        wechat && (wechat.pending_count == null ? badge("微信待传未知", "dfy-badge-warn")
          : wechat.pending_count > 0 && badge("微信待传 " + wechat.pending_count +
            (wechat.pending_unverified_count ? " · 待核实 " + wechat.pending_unverified_count : ""), "dfy-badge-warn")),
        unconfirmed > 0 && badge("投递未确认 " + unconfirmed + (stopped ? " · 重试耗尽 " + stopped : ""), "dfy-badge-err"),
        h("button", { type: "button", className: "dfy-btn dfy-btn-primary", disabled: busy.size > 0,
          onClick: () => void act("ensure-started") }, busy.has("all") ? "正在检查并启动…" : "一键检查并启动全部"),
        h("button", { type: "button", className: "dfy-btn dfy-btn-sm", title: "展开或收起服务列表",
          "aria-expanded": expanded, onClick: () => setExpanded(old => !old) }, summary),
        h("button", { type: "button", className: "dfy-btn dfy-btn-ghost", title: "刷新服务状态",
          "aria-label": "刷新服务状态", disabled: reading || busy.size > 0, onClick: () => void inspect(undefined, true) }, "↻"),
      ),
      health && !expanded && h(InboxHealth, { key: "health", health, wechat, jump, probe }),
      notice && h("p", { key: "notice", role: "status", className: "dfy-status-box" + (notice.error ? " dfy-status-err" : "") }, notice.text),
      expanded && h("div", { key: "list", className: "dfy-service-list" },
        readError && h("p", { className: "dfy-status-err" }, readError),
        snapshot && h("p", { className: "dfy-service-detail", title: snapshot.autostart_task },
          "登录自愈 · " + (snapshot.autostart_enabled == null ? "主任务未知" : snapshot.autostart_enabled ? "开机自启已启用" : "开机自启未启用"),
          !recheck ? " · 独立复查未知" : " · 独立复查" + (recheck.enabled ? "已启用" : "已关闭") +
            (recheck.delay_minutes != null ? "（登录后 " + recheck.delay_minutes + " 分钟）" : "") +
            (recheck.last_run_at ? " · 上次运行 " + bj(recheck.last_run_at) + "，结果码 " + (recheck.last_result ?? "未知") : " · 暂无运行记录"),
          " · 主任务关闭时跳过复查，保留本次登录手动停运项"),
        ...rows.map(row => {
          const operation = busy.get(row.id) ?? (row.controllable ? busy.get("all") : undefined);
          const error = errors[row.id];
          const state = error ? "failed" : row.status;
          const action: ServiceAction = row.running || row.status === "starting" ? "stop" : "ensure-started";
          const label = action === "stop" ? "关闭" : "启动";
          return h("div", { key: row.id, className: "dfy-service-row", "data-service": row.id },
            h("div", null, h("strong", null, row.name),
              h("div", { className: "dfy-service-detail" }, [row.detail, row.endpoint, row.pid ? "PID " + row.pid : null].filter(Boolean).join(" · ")),
              row.id === "wechat" && h("div", { className: "dfy-service-detail" },
                "采集 · " + (row.running ? capture.label : "服务未就绪") + " · " + windowMode(wechat) +
                (row.running && capture.engine ? " · " + capture.engine : "") + " · 最近观察 " + (health?.last_wechat_observed_at ? bj(health.last_wechat_observed_at) : "暂无记录")),
              error && h("div", { className: "dfy-status-err" }, error)),
            h("span", { className: "dfy-service-status", "data-state": state }, statusLabels[state]),
              row.cleanup_pending && h("button", { type: "button", className: "dfy-btn dfy-btn-sm",
                disabled: !!operation, onClick: () => void act("stop", row) }, "关闭残留数据库"),
            row.controllable ? h("button", { type: "button", className: "dfy-btn dfy-btn-sm", disabled: !!operation,
              "aria-busy": !!operation, onClick: () => void act(action, row) },
              operation ? (operation === "stop" ? "关闭中…" : "检查中…") : (error ? "重试" + label : label)) : badge("核心宿主"),
          );
        }),
      ),
    ];
    // Outside the board and session tabs the same controls fold into a one-line status band.
    if (compact) {
      const risk = health ? inboxRisk(health, wechat, probe) : null;
      const parts = [
        health ? "收件健康 · " + (risk ? "有漏收风险" : "正常") : "收件健康读取中",
        "服务 " + summary,
        wechat?.pending_count ? "微信待传 " + wechat.pending_count : "",
        unconfirmed ? "投递未确认 " + unconfirmed : "",
      ].filter(Boolean);
      return h("details", { className: "dfy-statusband", "data-statusband": "1" },
        h("summary", { title: "展开后台服务与收件健康概览" },
          h("span", { className: "dfy-dot", "data-tone": risk == null ? "brand" : risk ? "warn" : "ok" }),
          h("span", { className: "dfy-statusband-text" }, parts.join(" · "))),
        h("div", { className: "dfy-statusband-body" }, ...content));
    }
    return h("section", { className: "dfy-section", "aria-label": "后台服务" }, ...content);
  }

  type Evidence = OverviewPayload["evidence"][number];
  type Ref = import("@dafeiyu/contracts").SourceRef;
  const sameSource = (a: Ref, b: Ref) => a.namespace === b.namespace && a.record_id === b.record_id && a.revision === b.revision;
  function ConflictCard({ conflict: c, evidence, title, save }: {
    conflict: OverviewPayload["overview"]["conflicts"][number]; evidence?: Evidence; title?: string; save: Save;
  }) {
    const [value, setValue] = useState("");
    const [choice, setChoice] = useState<import("@dafeiyu/contracts").MatterField | null>(null);
    const field = labels[c.field_name] ?? c.field_name;
    const fields = [...(evidence?.history ?? []), ...(evidence?.fields ?? [])];
    return h("details", { className: "dfy-details" },
      h("summary", { className: "dfy-summary" }, badge(field, "dfy-badge-warn"), title,
        h("span", { className: "dfy-muted" }, "查看 " + c.source_refs.length + " 条证据与候选值 ▾")),
      h("div", { className: "dfy-details-body" },
        h("p", { className: "dfy-muted" }, displayValue(c.description.replaceAll(c.field_name, field))),
        ...c.source_refs.map((r, i) => {
          const from = fields.filter(f => sameSource(f.source_ref, r));
          const candidate = from.find(f => f.field_name === c.field_name);
          const shown = candidate ?? (c.field_name === "entry_time" ? from.find(f => f.field_name === "start_time") : undefined);
          return h("div", { key: i, className: "dfy-evidence" },
            h("strong", null, "来源 " + (i + 1)),
            shown ? (labels[shown.field_name] ?? shown.field_name) + " · " + displayValue(shown.value) : "缺少对应字段，请核对原文",
            candidate && btn("选用此值", () => { setChoice(candidate); setValue(displayValue(candidate.value)); }, "dfy-btn-sm"),
            h("small", null, [r.scope_key, r.namespace + " / " + r.record_id + " · 版本 " + r.revision,
              r.occurred_at && bj(r.occurred_at) + " 北京时间", shown?.evidence_status === "expired_after_retention" && "原文已过留存期"].filter(Boolean).join(" · ")));
        }),
        h("form", { className: "dfy-form", onSubmit: (e: Event) => {
          e.preventDefault();
          const status = ({ "已取消": "cancelled", "进行中": "active", "已完成": "completed" } as Record<string,string>)[value.trim()];
          void save("decisions", { matter_id: c.matter_id, field_name: c.field_name,
            value: choice ? choice.value : c.field_name === "status" && status ? status : value.trim(),
            source_ref: { namespace: "owner.panel", record_id: crypto.randomUUID(), revision: 1 } });
        } },
          h("label", { className: "dfy-field" }, "确认" + field, h("input", { className: "dfy-input", name: "value", value,
            onChange: (e: { currentTarget: HTMLInputElement }) => { setChoice(null); setValue(e.currentTarget.value); }, placeholder: "选择候选值或手动输入" })),
          h("button", { className: "dfy-btn dfy-btn-primary", disabled: !value.trim() }, "确认决定"))));
  }

  type RouteValue = { provider: string; model: string };
  const modelMatches = (current: RouteValue | null, requested: RouteValue) =>
    current?.provider === requested.provider && current.model === requested.model.trim();
  type ThinkingMode = "default" | "off" | "on";
  type SlotParamsDraft = { temperature: string; max_tokens: string; timeout_s: string; thinking_mode: ThinkingMode };
  type PublicCustomProvider = {
    id: string;
    display_name: string;
    base_url: string;
    api_format: "openai-completions";
    thinking_mode: ThinkingMode;
    models: { id: string; name: string }[];
    enabled: boolean;
    updated_at: string;
    has_api_key: boolean;
    api_key_masked: string;
  };
  const permissionRows = [
    ["manage_todos", "允许修改与自建待办", "新建、认领、完成、忽略或重开待办。"],
    ["manage_conversations", "允许调整群聊监控、垃圾桶与立刻整理", "还可确认新会话、处理积压。"],
    ["ack_gaps", "允许将采集断档标为已阅", "已阅后保留断档记录。"],
    ["confirm_decisions", "允许登记主人确认的决定", "登记你确认的结论，也允许主会话按你的要求管理活体记忆、写手账。"],
    ["dispatch_activities", "允许派发手机活动任务", "允许 Soul 把任务交给手机活动会话。"],
  ] as const;
  const experienceRows = [
    ["fast_reply_enabled", "0 费用固定问题秒回", "从本地台账和最近一次体检结果直接回答常见问题。"],
    ["show_tool_traces", "显示工具调用过程", "显示正在执行的操作与答复上方的操作记录。"],
    ["auto_inject_ledger_on_renew", "新建对话时自动载入今日台账", "开启后，新对话会带上今日活动、待办和冲突。"],
    ["wallpaper_bridge_enabled", "Wallpaper Engine 壁纸联动", "允许本机网页读取卧室画面、统计数量、聚合手账和主题素材。关闭后桌面改用离线模式。"],
    ["tts_auto_read", "新回复自动语音朗读（默认静音）", "使用浏览器原生中文语音朗读大肥鱼的新回复；随时可在单条消息点「朗读 / 停止朗读」。"],
  ] as const;
  type ProactiveConfig = {
    enabled: boolean; morning_enabled: boolean; morning_time: string;
    evening_enabled: boolean; evening_time: string; followup_enabled: boolean; backlog_enabled: boolean;
    polish_enabled: boolean; clawbot_enabled: boolean;
  };
  const defaultProactive: ProactiveConfig = {
    enabled: false, morning_enabled: true, morning_time: "08:30",
    evening_enabled: true, evening_time: "21:30", followup_enabled: true, backlog_enabled: true,
    polish_enabled: true, clawbot_enabled: false,
  };
  type SoulSettings = Record<(typeof experienceRows)[number][0], boolean> & {
    tool_permissions: Record<(typeof permissionRows)[number][0], boolean>;
    busy_ack_seconds: number; tts_rate?: number; quick_prompts: string[];
    memory_backend: string; auto_harvest_memory?: boolean; life_daily_token_budget: number; life_rhythm_room_bubbles: boolean;
    proactive?: ProactiveConfig;
  };
  type SettingsPayload = {
    settings: {
      soul: SoulSettings;
      models: {
        group_notes: RouteValue | null;
        coordination: RouteValue | null;
        fallback_group_notes: RouteValue | null;
        fallback_coordination: RouteValue | null;
        slot_params?: {
          group_notes?: { temperature?: number | null; max_tokens?: number | null; timeout_s?: number | null; thinking_mode?: ThinkingMode };
          coordination?: { temperature?: number | null; max_tokens?: number | null; timeout_s?: number | null; thinking_mode?: ThinkingMode };
        };
      };
      owner_profile: {
        display_name: string;
        aliases: string[];
        qq_accounts: string[];
        wechat_accounts: string[];
        role_note: string;
      };
      urgent_rules: {
        enabled: boolean;
        notify_model_urgent: boolean;
        notify_at_me: boolean;
        notify_owner_name: boolean;
        notify_high_priority_todo: boolean;
        notify_schedule_change: boolean;
        notify_keywords: boolean;
        model_prompt_hint: string;
        keywords: string[];
        quiet_hours_start: string | null;
        quiet_hours_end: string | null;
        channels: { desktop: boolean; soul: boolean; clawbot: boolean };
      };
      defaults: {
        normal_token_limit: number;
        important_token_limit: number;
        coord_max_turns: number;
        coord_max_prompt_tokens: number;
        recent_context_count?: number;
        default_group_daily_hhmm?: string;
      };
    };
    catalog: { provider: string; display_name: string; source?: "host" | "custom" | "missing"; models: { id: string; name: string }[] }[];
    custom_providers?: PublicCustomProvider[];
    default_urgent_prompt_hint?: string;
    soul_default_model: RouteValue | null;
    discovered_accounts: { qq: string[]; wechat: string[] };
    wechat_adapter: {
      available: boolean;
      ocr_engine: "auto" | "wxocr" | "rapidocr";
      foreground_idle_seconds: number;
      capture_mode?: "blacklist" | "selected";
      taskbar_toggle_enabled?: boolean;
    };
    phone_adapter?: {
      available: boolean;
      notification_enabled: boolean;
      poll_ms: number;
      burst_poll_ms: number;
      burst_duration_ms: number;
    };
    memory_bank: { active_bank: string; legacy_banks: string[]; document_count: number } | null;
    binding: { account_id: string; owner_id: string; binding_version: number } | null;
  };
  type ModelTestResult = {
    ok: boolean; elapsed_ms: number; model_id: string; finish_reason: string | null;
    json_ok: boolean; usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null;
    error: string | null;
  };
  type UrgentTestResult = {
    event_id: string; at: string; quiet_hours_active: boolean;
    board?: { ok: boolean };
    desktop?: { ok: boolean; skipped?: boolean; elapsed_ms?: number; reason?: string; error?: string };
    soul?: { ok: boolean; skipped?: boolean; session_ready?: boolean; reason?: string; note?: string };
    clawbot?: { ok: boolean; skipped?: boolean; bound?: boolean; enqueued?: boolean; reason?: string; note?: string };
  };

  function parseListText(text: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const part of text.split(/[,，、\r\n]+/)) {
      const t = part.trim();
      if (t && !seen.has(t)) { seen.add(t); out.push(t); }
    }
    return out;
  }

  function toSlotParamsDraft(p?: { temperature?: number | null; max_tokens?: number | null; timeout_s?: number | null; thinking_mode?: ThinkingMode }): SlotParamsDraft {
    return {
      temperature: p?.temperature != null ? String(p.temperature) : "",
      max_tokens: p?.max_tokens != null ? String(p.max_tokens) : "",
      timeout_s: p?.timeout_s != null ? String(p.timeout_s) : "",
      thinking_mode: p?.thinking_mode === "off" || p?.thinking_mode === "on" ? p.thinking_mode : "default",
    };
  }

  function fromSlotParamsDraft(d: SlotParamsDraft) {
    return {
      temperature: d.temperature.trim() === "" ? null : Number(d.temperature),
      max_tokens: d.max_tokens.trim() === "" ? null : Math.floor(Number(d.max_tokens)),
      timeout_s: d.timeout_s.trim() === "" ? null : Math.floor(Number(d.timeout_s)),
      thinking_mode: d.thinking_mode,
    };
  }

  const PROVIDER_PRESETS: {
    label: string; id: string; display_name: string; base_url: string; thinking_mode: ThinkingMode; models: string;
  }[] = [
    { label: "DeepSeek 官方", id: "custom-deepseek", display_name: "DeepSeek 自定义", base_url: "https://api.deepseek.com/v1", thinking_mode: "default", models: "deepseek-chat, deepseek-reasoner" },
    { label: "智谱 BigModel", id: "custom-zhipu", display_name: "智谱 BigModel", base_url: "https://open.bigmodel.cn/api/paas/v4", thinking_mode: "off", models: "glm-4.5-flash, glm-4.5-air, glm-4-flash" },
    { label: "OpenAI / Codex", id: "custom-openai", display_name: "OpenAI", base_url: "https://api.openai.com/v1", thinking_mode: "default", models: "gpt-5-mini, gpt-4.1-mini, o4-mini" },
    { label: "OpenRouter", id: "custom-openrouter", display_name: "OpenRouter", base_url: "https://openrouter.ai/api/v1", thinking_mode: "default", models: "" },
    { label: "阿里云百炼", id: "custom-dashscope", display_name: "阿里云百炼", base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1", thinking_mode: "off", models: "qwen-plus, qwen-turbo, qwen3-32b" },
    { label: "硅基流动", id: "custom-siliconflow", display_name: "硅基流动", base_url: "https://api.siliconflow.cn/v1", thinking_mode: "off", models: "" },
    { label: "本地 Ollama", id: "custom-ollama", display_name: "本地 Ollama", base_url: "http://127.0.0.1:11434/v1", thinking_mode: "default", models: "" },
  ];

  function routeFields(pool: SettingsPayload["catalog"], value: RouteValue, onChange: (next: RouteValue) => void,
    allowEmpty: boolean, hostOnly: boolean) {
    const providers = pool.map(c => ({
      id: c.provider,
      label: (c.display_name === c.provider ? c.provider : c.display_name + " (" + c.provider + ")") +
        (c.source === "custom" ? " · 自定义" : " · DSH 宿主"),
    }));
    if (value.provider && !providers.some(p => p.id === value.provider)) {
      providers.push({ id: value.provider, label: value.provider + "（已删除或已停用，请改选）" });
    }
    const selectedCat = pool.find(c => c.provider === value.provider);
    const knownModels = selectedCat?.models ?? [];
    const modelInList = knownModels.some(m => m.id === value.model);
    return h("div", { className: "dfy-form" },
      h("label", { className: "dfy-field" }, "供应商",
        h("select", {
          className: "dfy-select", value: value.provider,
          onChange: (e: { currentTarget: HTMLSelectElement }) => {
            const nextProv = e.currentTarget.value;
            if (!nextProv) { onChange({ provider: "", model: "" }); return; }
            const firstModel = pool.find(c => c.provider === nextProv)?.models[0]?.id ?? "";
            onChange({ provider: nextProv, model: firstModel });
          },
        },
          allowEmpty && h("option", { value: "" }, hostOnly ? "沿用 DSH 默认模型" : "不启用"),
          !allowEmpty && !value.provider && h("option", { value: "" }, "请选择供应商"),
          ...providers.map(p => h("option", { key: p.id, value: p.id }, p.label)),
        )),
      value.provider && h("label", { className: "dfy-field" }, "模型",
        knownModels.length > 0
          ? h("select", {
            className: "dfy-select",
            value: modelInList ? value.model : "__custom__",
            onChange: (e: { currentTarget: HTMLSelectElement }) => {
              const v = e.currentTarget.value;
              onChange({ provider: value.provider, model: v === "__custom__" ? "" : v });
            },
          },
            ...knownModels.map(m => h("option", { key: m.id, value: m.id }, m.name === m.id ? m.id : m.name + " (" + m.id + ")")),
            h("option", { value: "__custom__" }, "手动输入模型名…"),
          )
          : h("input", {
            className: "dfy-input", value: value.model, placeholder: "输入模型 ID",
            onChange: (e: { currentTarget: HTMLInputElement }) => onChange({ provider: value.provider, model: e.currentTarget.value }),
          })),
      value.provider && knownModels.length > 0 && !modelInList && h("label", { className: "dfy-field" }, "自定义模型 ID",
        h("input", {
          className: "dfy-input", value: value.model, placeholder: "例如 glm-4.5-flash",
          onChange: (e: { currentTarget: HTMLInputElement }) => onChange({ provider: value.provider, model: e.currentTarget.value }),
        })),
    );
  }

  type AnchorData = {core:{name:string;relationship:string};expression:{habits:string[]};
    soft:{pinned:{text:string;since:number}[]} };
  type LifePayload = {
    anchors:AnchorData; life:{mood_label:string;energy:number;mood:number}; tokens:number;
    senses:{sense:"see"|"hear"|"voice";state:"absent"|"available"|"muted"|"active"|"error";provider:string|null;consent:string}[];
    extensions:{name:string;detected:boolean}[];
  };
  type RelatedMem = { id: string; kind: string; text: string; tags: string[]; vivid: number; state: string; source_count: number; is_curated: boolean; is_diary?: boolean; mergeable?: boolean; exact_duplicate: boolean };
  type PendingLiving = { id: string; kind: string; text: string; origin: string; tags: string[]; vivid: number; state: "awake" | "hazy" | "dormant"; is_legacy_tagged: boolean; is_curated: boolean; is_diary?: boolean; duplicate_of: string | null; similar_items: RelatedMem[] };
  type MaintPromise = { id: string; text: string; valid_until: number; tags: string[]; pinned: boolean; state: "awake" | "hazy" | "dormant" };
  type MaintDupPair = { primary: RelatedMem; duplicate: RelatedMem; reason: "exact" | "similar"; similarity: number };
  type MaintReport = {
    expired_promises: MaintPromise[];
    expiring_soon_promises: MaintPromise[];
    duplicate_pairs: MaintDupPair[];
    summary: { total_active: number; awake: number; hazy: number; dormant: number; pending_verify: number; expired_promises: number; duplicate_pairs: number };
  };
  type Memories = {
    stats: { awake: number; hazy: number; dormant: number; diary: number; pending_verify?: number };
    items: { id: string; text: string; tags: string[]; pinned: boolean; vivid: number; state: "awake" | "hazy" | "dormant"; valid_until?: number | null }[];
    pending?: PendingLiving[];
    maintenance?: MaintReport;
  };
  function formatValidUntil(ms?: number | null) {
    if (ms == null) return "";
    if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15 || Math.abs(ms + 8 * 3_600_000) > 8.64e15) return " · 有效期时间待核对";
    return " · 有效期至 " + bj(new Date(ms).toISOString());
  }
  function LivingCards({soul,change,saved}: {soul:SoulSettings;change:(v:SoulSettings)=>void;saved:(section:"memory"|"rhythm",v:SoulSettings)=>void}) {
    const [data,setData]=useState<LifePayload|null>(null);
    const [mem,setMem]=useState<Memories|null>(null);
    const [notice,setNotice]=useState("");
    const [tag,setTag]=useState("");
    const [query,setQuery]=useState("");
    const [addKind,setAddKind]=useState("preference");
    const [mergeDraft,setMergeDraft]=useState<{ id: string; target_id: string; text: string } | null>(null);
    const [activeMergeDraft,setActiveMergeDraft]=useState<{ id: string; target_id: string; text: string } | null>(null);
    const [busy,setBusy]=useState(false);
    const filter=(q = query, t = tag)=> "living-memory?"+new URLSearchParams({tag:t.trim(),q:q.trim(),deep:"true"});
    const save=(section:"memory"|"rhythm")=>void task(async()=>{
      const patch=section==="memory" ? {memory_backend:soul.memory_backend, auto_harvest_memory: soul.auto_harvest_memory !== false} :
        {life_rhythm_room_bubbles:soul.life_rhythm_room_bubbles,life_daily_token_budget:soul.life_daily_token_budget};
      const result=await request<SettingsPayload>("settings",{soul:patch});
      saved(section,result.settings.soul);
    },section==="memory" ? "记忆引擎已保存" : "生活节律已保存");
    const requestLife=async (body?:object)=>setData(await request<LifePayload>("living-soul",body));
    const requestMem=async (q = query, t = tag)=>{
      const next = await request<Memories>(filter(q, t));
      setMem(next);
      setMergeDraft(cur => {
        if (!cur) return null;
        const cand = (next.pending ?? []).find(p => p.id === cur.id);
        const targets = cand?.similar_items.filter(s => s.mergeable !== false && !s.is_curated && !s.is_diary) ?? [];
        return cand && targets.some(s => s.id === cur.target_id) ? cur : null;
      });
      setActiveMergeDraft(cur => {
        if (!cur) return null;
        return (next.maintenance?.duplicate_pairs ?? []).some(p => p.duplicate.id === cur.id && p.primary.id === cur.target_id) ? cur : null;
      });
      return next;
    };
    const task=async (fn:()=>Promise<unknown>,done="")=>{
      setBusy(true); setNotice("");
      try { const msg = await fn(); setNotice(typeof msg === "string" && msg ? msg : done); } catch(error) {
        setNotice(String(error));
        if (/刷新|已变化|已被处理|冲突|已生效|已撤回|已按其他/.test(String(error))) {
          setMergeDraft(null);
          setActiveMergeDraft(null);
          await requestMem().catch(()=>{});
        }
      }
      finally { setBusy(false); }
    };
    useEffect(()=>{
      const controller=new AbortController();
      void Promise.all([request<LifePayload>("living-soul",undefined,controller.signal),request<Memories>("living-memory",undefined,controller.signal)])
        .then(([view,items])=>{setData(view);setMem(items);}).catch(e=>{if(!controller.signal.aborted)setNotice(String(e));});
      return ()=>controller.abort();
    },[]);
    const card=(key:string,title:string,summary:string,...body:unknown[])=>h("details",{"data-living":key},
      h("summary",null,title,h("small",null,summary)),h("div",{className:"dfy-life-body"},...body));
    const row=(...items:unknown[])=>h("div",{className:"dfy-actions"},...items);
    const select=(name:string,label:string,value:string,options:string[][],set:(v:string)=>void)=>h("label",{className:"dfy-field"},label,
      h("select",{name,className:"dfy-select",value,onChange:(e:Event)=>set((e.target as HTMLSelectElement).value)},
        ...options.map(([v,l])=>h("option",{key:v,value:v},l))));
    const mutate=async (input:object, clearFilter = false)=>{
      const res = await request<{ related?: { duplicate_of: string | null; similar_items: RelatedMem[] } }>("living-memory",input);
      if (clearFilter && (query.trim() || tag.trim())) {
        setQuery(""); setTag("");
        await requestMem("", "");
      } else await requestMem();
      if (res?.related?.duplicate_of) return "已保存（提示：与已有记忆内容相同）";
      if (res?.related?.similar_items?.length) return "已保存（提示：发现 " + res.related.similar_items.length + " 条相似记忆）";
      return "";
    };
    const forms=(fn:(form:FormData)=>Promise<unknown>,reset=false)=>(e:{preventDefault():void;currentTarget:HTMLFormElement})=>{
      e.preventDefault();
      const form=e.currentTarget;
      void task(async()=>{const res = await fn(new FormData(form)); if(reset)form.reset(); return res;},"已保存");
    };
    const stats=mem?.stats, pending=mem?.pending ?? [], maint=mem?.maintenance, anchors=data?.anchors, life=data?.life;
    const expiredPromises = maint?.expired_promises ?? [];
    const dupPairs = maint?.duplicate_pairs ?? [];
    const maintCount = expiredPromises.length + dupPairs.length;
    const labels={see:"视觉摄像头",hear:"听觉麦克风",voice:"语音发声"};
    const recommended={see:"dsh-see-world",hear:"dsh-camera-bridge",voice:"dsh-tts-bridge"};
    const stateLabels={absent:"未安装",muted:"已安装",available:"可用",active:"使用中",error:"探测失败"};
    const originLabels: Record<string, string> = { fish_inferred: "鱼的推断", owner_said: "主人交代", owner_confirmed: "主人确认", fish_diary: "鱼的手账", import_hindsight: "迁移导入" };
    const lines=(text:FormDataEntryValue|null)=>String(text ?? "").split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
    const submit=(label:string)=>h("button",{type:"submit",className:"dfy-btn",disabled:busy},label);
    const hasFilter = !!(query.trim() || tag.trim());
    const pendingCount = stats?.pending_verify ?? pending.length;
    return h("div",{className:"dfy-living"},
      card("memory","记忆引擎与活体记忆",stats ? "清醒 "+stats.awake+" · 迷糊 "+stats.hazy+" · 沉睡 "+stats.dormant+" · 日记 "+stats.diary + (pendingCount ? " · 待核对 " + pendingCount : "") + (maintCount ? " · 需整理 " + maintCount : "") : "读取中",
        maintCount > 0 && h("div",{className:"dfy-life-pending","data-living-maintenance":"1"},
          h("div",{className:"dfy-life-sub"},"记忆健康巡检与整理建议（过期约定 " + expiredPromises.length + " · 疑似重复 " + dupPairs.length + "）"),
          ...expiredPromises.map(p => h("div",{key:"exp:"+p.id,className:"dfy-card","data-expired-promise-id":p.id},
            h("div",null,h("strong",null,p.text)," ",badge("约定已过期","dfy-badge-warn")),
            h("small",{className:"dfy-muted"},p.tags.join(" ")+formatValidUntil(p.valid_until)),
            h("div",{className:"dfy-actions"},
              h("button",{type:"button",className:"dfy-btn dfy-btn-sm dfy-btn-ghost",disabled:busy,
                onClick:()=>void task(()=>mutate({action:"retract",id:p.id}),"已撤回过期约定")},"撤回过期约定")))),
          ...dupPairs.map(pair => {
            const key = pair.duplicate.id + ":" + pair.primary.id;
            const activeEdit = activeMergeDraft && activeMergeDraft.id === pair.duplicate.id && activeMergeDraft.target_id === pair.primary.id ? activeMergeDraft : null;
            return h("div",{key:"dup:"+key,className:"dfy-card","data-dup-pair-id":pair.duplicate.id},
              h("div",null,
                h("strong",null,pair.primary.text)," ",
                badge(pair.reason === "exact" ? "内容重复" : "高度相似 " + Math.round(pair.similarity * 100) + "%", "dfy-badge-warn")),
              h("small",{className:"dfy-muted"},"另一条：" + pair.duplicate.text),
              h("div",{className:"dfy-actions"},
                h("button",{type:"button",className:"dfy-btn dfy-btn-sm",disabled:busy,
                  onClick:()=>setActiveMergeDraft(activeEdit ? null : { id: pair.duplicate.id, target_id: pair.primary.id, text: pair.primary.text })},"合并重复项")),
              activeEdit && h("div",{className:"dfy-life-merge","data-active-merge-form":pair.duplicate.id},
                h("label",{className:"dfy-field"},"合并后的最终结论（最多 160 字）",
                  h("input",{className:"dfy-input",name:"active_merge_text",maxLength:160,value:activeEdit.text,disabled:busy,
                    onChange:(e:Event)=>setActiveMergeDraft({...activeEdit,text:(e.target as HTMLInputElement).value})})),
                h("div",{className:"dfy-actions"},
                  h("button",{type:"button",className:"dfy-btn dfy-btn-sm dfy-btn-primary",disabled:busy || !activeEdit.text.trim(),
                    onClick:()=>void task(async()=>{
                      await mutate({action:"merge_active",id:activeEdit.id,target_id:activeEdit.target_id,text:activeEdit.text});
                      setActiveMergeDraft(null);
                    },"已合并两条重复记忆")},"确认合并"),
                  h("button",{type:"button",className:"dfy-btn dfy-btn-sm dfy-btn-ghost",disabled:busy,
                    onClick:()=>setActiveMergeDraft(null)},"取消"))));
          })),
        pending.length > 0 && h("div",{className:"dfy-life-pending","data-living-pending":"1"},
          h("div",{className:"dfy-life-sub"},"待核对记忆队列（" + pending.length + " 条 · 确认后才会参与对话召回）"),
          ...pending.map(cand => {
            const mergeTargets = cand.similar_items.filter(s => s.mergeable !== false && !s.is_curated && !s.is_diary);
            const activeMerge = mergeDraft?.id === cand.id ? mergeDraft : null;
            return h("div",{key:cand.id,className:"dfy-card","data-pending-memory-id":cand.id},
              h("div",null,
                h("strong",null,cand.text),
                " ",
                badge(cand.is_legacy_tagged ? "历史待核对" : (originLabels[cand.origin] ?? cand.origin), "dfy-badge-warn"),
                cand.duplicate_of && badge("疑似重复", "dfy-badge-err"),
              ),
              h("small",{className:"dfy-muted"},cand.tags.join(" ")),
              cand.similar_items.length > 0 && h("small",{className:"dfy-muted"},
                "相似已有记忆：" + cand.similar_items.slice(0, 3).map(s => (s.exact_duplicate ? "[重复]" : "") + s.text + (s.is_curated ? "（精选文档）" : s.is_diary ? "（日记）" : "")).join("；")),
              h("div",{className:"dfy-actions"},
                h("button",{type:"button",className:"dfy-btn dfy-btn-sm dfy-btn-ok",disabled:busy,onClick:()=>void task(async()=>{ await mutate({action:"confirm",id:cand.id}); setMergeDraft(null); },"已确认生效")},"确认生效"),
                h("button",{type:"button",className:"dfy-btn dfy-btn-sm dfy-btn-ghost",disabled:busy,onClick:()=>void task(async()=>{ await mutate({action:"ignore",id:cand.id}); setMergeDraft(null); },"已忽略该候选")},"忽略"),
                !cand.is_curated && !cand.is_diary && mergeTargets.length > 0 && h("button",{type:"button",className:"dfy-btn dfy-btn-sm",disabled:busy,onClick:()=>setMergeDraft(
                  activeMerge ? null : { id: cand.id, target_id: mergeTargets[0].id, text: cand.text }
                )},"合并到旧项")),
              activeMerge && h("div",{className:"dfy-life-merge","data-merge-form":cand.id},
                h("label",{className:"dfy-field"},"选择要合并的旧记忆",
                  h("select",{className:"dfy-select",name:"merge_target",value:activeMerge.target_id,disabled:busy,
                    onChange:(e:Event)=>setMergeDraft({...activeMerge,target_id:(e.target as HTMLSelectElement).value})},
                    ...mergeTargets.map(t => h("option",{key:t.id,value:t.id},t.text)))),
                h("label",{className:"dfy-field"},"合并后的最终结论（最多 160 字）",
                  h("input",{className:"dfy-input",name:"merge_text",maxLength:160,value:activeMerge.text,disabled:busy,
                    onChange:(e:Event)=>setMergeDraft({...activeMerge,text:(e.target as HTMLInputElement).value})})),
                h("div",{className:"dfy-actions"},
                  h("button",{type:"button",className:"dfy-btn dfy-btn-sm dfy-btn-primary",disabled:busy || !activeMerge.text.trim(),onClick:()=>void task(async()=>{
                    await mutate({action:"merge",id:cand.id,target_id:activeMerge.target_id,text:activeMerge.text});
                    setMergeDraft(null);
                  },"已合并并保留替代关系")},"确认合并"),
                  h("button",{type:"button",className:"dfy-btn dfy-btn-sm dfy-btn-ghost",disabled:busy,onClick:()=>setMergeDraft(null)},"取消"))));
          })),
        h("div",{className:"dfy-life-sub"},"记忆引擎"),
        row(
          select("memory_backend","主会话记忆引擎",soul.memory_backend,[["living","只用本地活体记忆"],["both","本地优先，合并 Hindsight"],["hindsight","只用 Hindsight"]],
            v=>change({...soul,memory_backend:v})),
          select("auto_harvest_memory","对话后自动提炼待核对",String(soul.auto_harvest_memory !== false),[["true","开启（仅进待核对队列）"],["false","关闭"]],
            v=>change({...soul,auto_harvest_memory:v==="true"})),
          btn("保存记忆引擎",()=>save("memory")),
        ),
        h("div",{className:"dfy-life-sub"},"检索已有记忆（按回车立即查询）"),
        h("form",{className:"dfy-actions",onSubmit:(e:{preventDefault():void})=>{ e.preventDefault(); void task(()=>requestMem()); }},
          ...[["memory_q","关键词",query,setQuery],["memory_tag","筛选标签",tag,setTag]].map(([name,label,value,set])=>
            h("label",{key:name,className:"dfy-field"},label,h("input",{name,className:"dfy-input",value,placeholder:name==="memory_tag"?"#主人偏好":"可查沉睡记忆",
              onChange:(e:Event)=>(set as typeof setTag)((e.target as HTMLInputElement).value)}))),
          submit("查看记忆"),
          hasFilter && btn("清空筛选",()=>{ setQuery(""); setTag(""); void task(()=>requestMem("","")); },"dfy-btn-ghost")),
        h("div",{className:"dfy-life-sub"},"手动新增一条记忆"),
        h("form",{className:"dfy-actions",onSubmit:forms(async f=>mutate({action:"remember",kind:f.get("kind"),text:f.get("memory_text"),
          tags:String(f.get("tags")).split(/[\s，,]+/).filter(Boolean),
          ...(String(f.get("valid_until_bj") ?? "").trim() ? { valid_until_bj: String(f.get("valid_until_bj")).trim() } : {})}, true),true)},
          select("kind","类型",addKind,[["preference","主人偏好"],["anchor","人格锚点"],["episode","相处经历"],["promise","重要约定"],["lesson","踩坑教训"],["fact","事实"]],setAddKind),
          h("label",{className:"dfy-field"},"简短结论（最多 160 字）",
            h("input",{className:"dfy-input",name:"memory_text",defaultValue:"",required:true,maxLength:160,placeholder:"只写结论"})),
          addKind === "promise" && h("label",{className:"dfy-field"},"约定期限（北京时间，可选）",
            h("input",{className:"dfy-input",name:"valid_until_bj",defaultValue:"",placeholder:"2026-12-25 15:00"})),
          fieldInput("tags","标签（可选）","",false,"#主人偏好/饮食"),submit("记住")),
        h("div",{className:"dfy-life-list"},mem && !mem.items.length && h("small",{className:"dfy-muted"},hasFilter ? "当前筛选条件下没有匹配的记忆，可点「清空筛选」查看全部。" : "这里还没有匹配的记忆。"),
          ...[...mem?.items ?? []].map(item=>h("div",{key:item.id,className:"dfy-life-row","data-memory-id":item.id},
            h("span",null,item.text,h("small",null,item.tags.join(" ")+" · "+({awake:"清醒",hazy:"迷糊",dormant:"沉睡"})[item.state]+" "+item.vivid.toFixed(2)+formatValidUntil(item.valid_until))),
            btn(item.pinned?"取消钉住":"钉住",()=>void task(()=>mutate({action:"pin",id:item.id,pinned:!item.pinned})),"dfy-btn-sm"),
            btn("撤回",()=>void task(()=>mutate({action:"retract",id:item.id})),"dfy-btn-sm"))))),
      card("persona","人格锚点与生活节律",life ? life.mood_label+" · 心情 "+life.mood+" · 精力 "+life.energy : "读取中",
        anchors && h("form",{className:"dfy-life-body",onSubmit:forms(async f=>{
          const pinned=lines(f.get("anchor_pinned")).map(text=>anchors.soft.pinned.find(p=>p.text===text) ?? {text,since:Date.now()});
          await requestLife({action:"anchors",anchors:{...anchors,core:{...anchors.core,name:f.get("anchor_name"),relationship:f.get("anchor_relation")},
            expression:{...anchors.expression,habits:lines(f.get("anchor_habits"))},soft:{...anchors.soft,pinned}}});
        })},row(fieldInput("anchor_name","称呼",anchors.core.name),fieldInput("anchor_relation","关系边界",anchors.core.relationship)),
        row(...[["anchor_habits","说话习惯（每行一条）",anchors.expression.habits.join("\n")],["anchor_pinned","钉住的软锚点（最多 6 条、240 字）",anchors.soft.pinned.map(p=>p.text).join("\n")]]
          .map(([name,label,defaultValue])=>h("label",{key:name,className:"dfy-field"},label,h("textarea",{name,rows:2,className:"dfy-textarea",defaultValue})))),
        row(submit("保存人格锚点"))),
        row(select("life_rhythm_room_bubbles","房间早晚问候",String(soul.life_rhythm_room_bubbles),[["true","开启"],["false","关闭"]],v=>change({...soul,life_rhythm_room_bubbles:v==="true"})),
          h("label",{className:"dfy-field"},"手账每日 Token 上限（今日已用 "+(data?.tokens ?? 0)+"）",h("input",{name:"life_daily_token_budget",className:"dfy-input",type:"number",min:0,max:50000,
            value:soul.life_daily_token_budget,onChange:(e:Event)=>change({...soul,life_daily_token_budget:Number((e.target as HTMLInputElement).value)})})),btn("保存生活节律",()=>save("rhythm"))),
        h("small",{className:"dfy-muted"},"北京时间 23:30 写手账。预算为 0 时使用本地模板，问候只在卧室里显示。")),
      card("senses","五感与外部插件扩展","仅探测工具，不启动设备",
        ...(data?.senses ?? []).map(s=>h("div",{key:s.sense,className:"dfy-life-row"},
          h("span",null,labels[s.sense],h("small",null,s.provider ?? recommended[s.sense])),badge(stateLabels[s.state]),
          h("select",{className:"dfy-select",name:"consent_"+s.sense,value:s.consent,disabled:!s.provider || busy,
            onChange:(e:Event)=>{const consent=(e.target as HTMLSelectElement).value;void task(()=>requestLife({action:"consent",sense:s.sense,consent}),"感知授权已更新");}},
            h("option",{value:"off"},"授权关闭"),h("option",{value:"session"},"仅本次会话"),h("option",{value:"always"},"始终允许")))),
        h("small",{className:"dfy-muted"},"在 DSH 插件管理中搜索并启用上面的插件，返回后重新探测。参考记忆插件 ",
          data?.extensions?.map(p=>p.name+"（"+(p.detected?"已发现工具":"未探测到工具")+"）").join("、")),
        row(btn("重新探测",()=>void task(()=>requestLife(),"已重新探测")))),
      notice && h("small",{role:"status","data-life-notice":true},notice));
  }

  function SettingsCenter({ refreshOverview, initialSection, settingsChanged }: {
    refreshOverview(): void; initialSection: SettingsTarget; settingsChanged(saved: SoulSettings): void;
  }) {
    const sections = [
      { id: "models", label: "模型与路由", desc: "供应商 API Key、模型路由与推理参数" },
      { id: "owner", label: "我是谁（主人身份）", desc: "让系统认清你的名字和账号" },
      { id: "urgent", label: "要紧信息提醒", desc: "模型语义判定、快通道兜底与测试" },
      { id: "capture", label: "采集与预算", desc: "微信/手机采集细项与每日预算" },
      { id: "connections", label: "连接与状态", desc: "记忆库、ClawBot 与自启状态" },
      { id: "soul", label: "Soul 对话与工具", desc: "对话模型、操作权限与快捷提问" },
    ] as const;
    type SectionId = (typeof sections)[number]["id"];
    const sectionTarget = initialSection === "persona" || initialSection === "memory" ? "soul" : initialSection;
    const [section, setSection] = useState<SectionId>(sectionTarget);
    useEffect(() => setSection(sectionTarget), [initialSection]);
    const [data, setData] = useState<SettingsPayload | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [statusMsg, setStatusMsg] = useState<{ text: string; isError: boolean } | null>(null);

    // Editable drafts synced from server snapshot
    const [groupNotes, setGroupNotes] = useState<RouteValue>({ provider: "", model: "" });
    const [coordination, setCoordination] = useState<RouteValue>({ provider: "", model: "" });
    const [soulModel, setSoulModel] = useState<RouteValue>({ provider: "", model: "" });
    const [soulModelBase, setSoulModelBase] = useState<RouteValue | null>(null);
    const [soul, setSoul] = useState<SoulSettings | null>(null);
    const [soulBase, setSoulBase] = useState<SoulSettings | null>(null);
    const [seconds, setSeconds] = useState("");
    const [promptText, setPromptText] = useState("");
    const [proactivePreview, setProactivePreview] = useState<ProactivePreviewData | null>(null);
    const [previewLoading, setPreviewLoading] = useState("");
    const [previewError, setPreviewError] = useState("");
    const soulSection = useRef<HTMLElement | null>(null);
    useEffect(() => {
      if (sectionTarget !== "soul" || loading || !soulSection.current) return;
      const card = soulSection.current.querySelector<HTMLDetailsElement>('[data-living="' + initialSection + '"]');
      if (card) card.open = true;
      const target = card?.querySelector<HTMLElement>(initialSection === "memory" ? '[name="memory_backend"]' : "summary") ?? soulSection.current;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: card ? "center" : "start" });
    }, [initialSection, loading, section]);
    const [fbGroupNotes, setFbGroupNotes] = useState<RouteValue>({ provider: "", model: "" });
    const [fbCoordination, setFbCoordination] = useState<RouteValue>({ provider: "", model: "" });
    const [groupParams, setGroupParams] = useState<SlotParamsDraft>({ temperature: "", max_tokens: "", timeout_s: "", thinking_mode: "default" });
    const [coordParams, setCoordParams] = useState<SlotParamsDraft>({ temperature: "", max_tokens: "", timeout_s: "", thinking_mode: "default" });
    const [testingSlot, setTestingSlot] = useState<string>("");
    const [testResults, setTestResults] = useState<Record<string, ModelTestResult>>({});

    // Custom provider editor state
    const [providerFormOpen, setProviderFormOpen] = useState(false);
    const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
    const [provId, setProvId] = useState("");
    const [provName, setProvName] = useState("");
    const [provUrl, setProvUrl] = useState("");
    const [provKey, setProvKey] = useState("");
    const [provKeyMasked, setProvKeyMasked] = useState("");
    const [provThinking, setProvThinking] = useState<ThinkingMode>("default");
    const [provModelsText, setProvModelsText] = useState("");
    const [provEnabled, setProvEnabled] = useState(true);
    const [fetchingModels, setFetchingModels] = useState(false);

    const [ownerName, setOwnerName] = useState("");
    const [ownerAliasesText, setOwnerAliasesText] = useState("");
    const [ownerRoleNote, setOwnerRoleNote] = useState("");
    const [ownerQqSet, setOwnerQqSet] = useState<string[]>([]);
    const [ownerQqExtra, setOwnerQqExtra] = useState("");
    const [ownerWxSet, setOwnerWxSet] = useState<string[]>([]);
    const [ownerWxExtra, setOwnerWxExtra] = useState("");

    const [urgentEnabled, setUrgentEnabled] = useState(true);
    const [notifyModelUrgent, setNotifyModelUrgent] = useState(true);
    const [modelPromptHint, setModelPromptHint] = useState("");
    const [notifyAtMe, setNotifyAtMe] = useState(true);
    const [notifyOwnerName, setNotifyOwnerName] = useState(true);
    const [notifyHighTodo, setNotifyHighTodo] = useState(true);
    const [notifySchedule, setNotifySchedule] = useState(true);
    const [notifyKeywords, setNotifyKeywords] = useState(false);
    const [keywordsText, setKeywordsText] = useState("");
    const [quietStart, setQuietStart] = useState("");
    const [quietEnd, setQuietEnd] = useState("");
    const [chDesktop, setChDesktop] = useState(true);
    const [chSoul, setChSoul] = useState(true);
    const [chClawbot, setChClawbot] = useState(true);
    const [includeClawbotTest, setIncludeClawbotTest] = useState(false);
    const [urgentTesting, setUrgentTesting] = useState(false);
    const [urgentReport, setUrgentReport] = useState<UrgentTestResult | null>(null);

    const [ocrEngine, setOcrEngine] = useState<"auto" | "wxocr" | "rapidocr">("auto");
    const [idleSeconds, setIdleSeconds] = useState("15");
    const [captureMode, setCaptureMode] = useState<"blacklist" | "selected">("blacklist");
    const [taskbarToggle, setTaskbarToggle] = useState(true);
    const [phoneNotifEnabled, setPhoneNotifEnabled] = useState(false);
    const [phonePollMs, setPhonePollMs] = useState("250");
    const [phoneBurstMs, setPhoneBurstMs] = useState("65");
    const [phoneBurstDurMs, setPhoneBurstDurMs] = useState("4000");
    const [normalLimit, setNormalLimit] = useState("60000");
    const [importantLimit, setImportantLimit] = useState("150000");
    const [coordTurns, setCoordTurns] = useState("24");
    const [coordPromptTokens, setCoordPromptTokens] = useState("28000");
    const [recentContextCount, setRecentContextCount] = useState("6");
    const [dailyHhmm, setDailyHhmm] = useState("21:30");

    function applySnapshot(s: SettingsPayload, scope: "all" | "models" | "soul" | "soul_model" | "owner" | "urgent" | "capture" = "all") {
      setData(s);
      if (scope === "soul_model") {
        setSoulModel(s.soul_default_model ?? { provider: "", model: "" });
        setSoulModelBase(s.soul_default_model ?? null);
        return;
      }
      if (scope === "all" || scope === "models") {
        setGroupNotes(s.settings.models.group_notes ?? { provider: "", model: "" });
        setCoordination(s.settings.models.coordination ?? { provider: "", model: "" });
        setSoulModel(s.soul_default_model ?? { provider: "", model: "" });
        setSoulModelBase(s.soul_default_model ?? null);
        setFbGroupNotes(s.settings.models.fallback_group_notes ?? { provider: "", model: "" });
        setFbCoordination(s.settings.models.fallback_coordination ?? { provider: "", model: "" });
        setGroupParams(toSlotParamsDraft(s.settings.models.slot_params?.group_notes));
        setCoordParams(toSlotParamsDraft(s.settings.models.slot_params?.coordination));
      }
      if (scope === "all" || scope === "soul") {
        setSoulModel(s.soul_default_model ?? { provider: "", model: "" });
        setSoulModelBase(s.soul_default_model ?? null);
        setSoul(s.settings.soul);
        setSoulBase(s.settings.soul);
        setSeconds(String(s.settings.soul?.busy_ack_seconds ?? 5));
        setPromptText((s.settings.soul?.quick_prompts ?? defaultPrompts).join("\n"));
      }
      if (scope === "all" || scope === "owner") {
        setOwnerName(s.settings.owner_profile.display_name);
        setOwnerAliasesText(s.settings.owner_profile.aliases.join("，"));
        setOwnerRoleNote(s.settings.owner_profile.role_note);
        const discQq = new Set(s.discovered_accounts.qq);
        setOwnerQqSet(s.settings.owner_profile.qq_accounts.filter(id => discQq.has(id)));
        setOwnerQqExtra(s.settings.owner_profile.qq_accounts.filter(id => !discQq.has(id)).join(", "));
        const discWx = new Set(s.discovered_accounts.wechat);
        setOwnerWxSet(s.settings.owner_profile.wechat_accounts.filter(id => discWx.has(id)));
        setOwnerWxExtra(s.settings.owner_profile.wechat_accounts.filter(id => !discWx.has(id)).join(", "));
      }
      if (scope === "all" || scope === "urgent") {
        setUrgentEnabled(s.settings.urgent_rules.enabled);
        setNotifyModelUrgent(s.settings.urgent_rules.notify_model_urgent !== false);
        setModelPromptHint(s.settings.urgent_rules.model_prompt_hint ?? "");
        setNotifyAtMe(s.settings.urgent_rules.notify_at_me);
        setNotifyOwnerName(s.settings.urgent_rules.notify_owner_name);
        setNotifyHighTodo(s.settings.urgent_rules.notify_high_priority_todo);
        setNotifySchedule(s.settings.urgent_rules.notify_schedule_change);
        setNotifyKeywords(Boolean(s.settings.urgent_rules.notify_keywords));
        setKeywordsText(s.settings.urgent_rules.keywords.join("，"));
        setQuietStart(s.settings.urgent_rules.quiet_hours_start ?? "");
        setQuietEnd(s.settings.urgent_rules.quiet_hours_end ?? "");
        setChDesktop(s.settings.urgent_rules.channels.desktop);
        setChSoul(s.settings.urgent_rules.channels.soul);
        setChClawbot(s.settings.urgent_rules.channels.clawbot);
      }
      if (scope === "all" || scope === "capture") {
        setOcrEngine(s.wechat_adapter.ocr_engine);
        setIdleSeconds(String(s.wechat_adapter.foreground_idle_seconds));
        setCaptureMode(s.wechat_adapter.capture_mode === "selected" ? "selected" : "blacklist");
        setTaskbarToggle(s.wechat_adapter.taskbar_toggle_enabled !== false);
        if (s.phone_adapter) {
          setPhoneNotifEnabled(s.phone_adapter.notification_enabled);
          setPhonePollMs(String(s.phone_adapter.poll_ms));
          setPhoneBurstMs(String(s.phone_adapter.burst_poll_ms));
          setPhoneBurstDurMs(String(s.phone_adapter.burst_duration_ms));
        }
        setNormalLimit(String(s.settings.defaults.normal_token_limit));
        setImportantLimit(String(s.settings.defaults.important_token_limit));
        setCoordTurns(String(s.settings.defaults.coord_max_turns));
        setCoordPromptTokens(String(s.settings.defaults.coord_max_prompt_tokens));
        setRecentContextCount(String(s.settings.defaults.recent_context_count ?? 6));
        setDailyHhmm(s.settings.defaults.default_group_daily_hhmm ?? "21:30");
      }
    }

    async function load(signal?: AbortSignal) {
      setLoading(true);
      try {
        const res = await request<SettingsPayload>("settings", undefined, signal);
        if (!signal?.aborted) applySnapshot(res);
      } catch (e) {
        if (!signal?.aborted) setStatusMsg({ text: "读取设置失败：" + String(e), isError: true });
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    }
    useEffect(() => {
      const abort = new AbortController();
      void load(abort.signal);
      return () => abort.abort();
    }, []);

    async function persist(payload: Record<string, unknown> & { soul_default_model?: RouteValue }, okText: string) {
      setSaving(true);
      setStatusMsg(null);
      try {
        const updated = await request<SettingsPayload>("settings", payload);
        const scope = payload.soul ? "soul" : payload.models ? "models" : payload.soul_default_model ? "soul_model"
          : payload.owner_profile ? "owner" : payload.urgent_rules ? "urgent"
          : (payload.defaults || payload.wechat_adapter || payload.phone_adapter) ? "capture" : "all";
        applySnapshot(updated, scope);
        if (payload.soul || payload.soul_default_model) settingsChanged(updated.settings.soul);
        if (payload.soul_default_model && !modelMatches(updated.soul_default_model, payload.soul_default_model)) {
          setStatusMsg({ text: "其他设置已保存，DSH 宿主未确认所选模型，已显示当前模型。", isError: true });
        } else setStatusMsg({ text: okText, isError: false });
        refreshOverview();
      } catch (e) {
        setStatusMsg({ text: String(e), isError: true });
      } finally {
        setSaving(false);
      }
    }

    function openNewProvider(preset?: (typeof PROVIDER_PRESETS)[number]) {
      setEditingProviderId(null);
      setProvId(preset?.id ?? "");
      setProvName(preset?.display_name ?? "");
      setProvUrl(preset?.base_url ?? "");
      setProvKey("");
      setProvKeyMasked("");
      setProvThinking(preset?.thinking_mode ?? "default");
      setProvModelsText(preset?.models ?? "");
      setProvEnabled(true);
      setProviderFormOpen(true);
    }

    function openEditProvider(p: PublicCustomProvider) {
      setEditingProviderId(p.id);
      setProvId(p.id);
      setProvName(p.display_name);
      setProvUrl(p.base_url);
      setProvKey("");
      setProvKeyMasked(p.api_key_masked);
      setProvThinking(p.thinking_mode);
      setProvModelsText(p.models.map(m => m.id).join(", "));
      setProvEnabled(p.enabled);
      setProviderFormOpen(true);
    }

    async function saveCustomProviderForm() {
      setSaving(true);
      setStatusMsg(null);
      try {
        const updated = await request<SettingsPayload>("settings/provider", {
          id: provId.trim(),
          display_name: provName.trim() || provId.trim(),
          base_url: provUrl.trim(),
          ...(provKey.trim() ? { api_key: provKey.trim() } : {}),
          thinking_mode: provThinking,
          models: parseListText(provModelsText),
          enabled: provEnabled,
        });
        setData(updated);
        setProviderFormOpen(false);
        setProvKey("");
        setStatusMsg({ text: "自定义供应商已保存（密钥已独立存入本机 llm-providers.json）", isError: false });
      } catch (e) {
        setStatusMsg({ text: String(e), isError: true });
      } finally {
        setSaving(false);
      }
    }

    async function removeCustomProvider(id: string) {
      setSaving(true);
      setStatusMsg(null);
      try {
        const updated = await request<SettingsPayload>("settings/provider-delete", { id });
        setData(updated);
        if (editingProviderId === id) setProviderFormOpen(false);
        setStatusMsg({ text: "已删除自定义供应商 " + id, isError: false });
      } catch (e) {
        setStatusMsg({ text: String(e), isError: true });
      } finally {
        setSaving(false);
      }
    }

    async function fetchModelsForForm(existingId?: string) {
      setFetchingModels(true);
      setStatusMsg(null);
      try {
        const res = await request<{ ok: boolean; models: { id: string; name: string }[] }>("settings/fetch-models", {
          ...(existingId ? { provider_id: existingId } : {}),
          ...(provUrl.trim() ? { base_url: provUrl.trim() } : {}),
          ...(provKey.trim() ? { api_key: provKey.trim() } : {}),
        });
        const ids = res.models.map(m => m.id);
        if (ids.length) {
          setProvModelsText(ids.join(", "));
          setStatusMsg({ text: "成功拉取到 " + ids.length + " 个可用模型，点击「保存供应商」后即可在下方选用", isError: false });
        } else {
          setStatusMsg({ text: "接口连通，但未返回模型列表，可直接在下方手动填写模型 ID", isError: false });
        }
      } catch (e) {
        setStatusMsg({ text: String(e), isError: true });
      } finally {
        setFetchingModels(false);
      }
    }

    async function testSlot(key: string, route: RouteValue, slot: "group_notes" | "coordination", params?: SlotParamsDraft) {
      if (!route.provider.trim() || !route.model.trim()) {
        setStatusMsg({ text: "请先选择或填写供应商与模型名称后再测试", isError: true });
        return;
      }
      setTestingSlot(key);
      setStatusMsg(null);
      try {
        const res = await request<ModelTestResult>("settings/test-model", {
          provider: route.provider.trim(),
          model: route.model.trim(),
          slot,
          ...(params ? { params: fromSlotParamsDraft(params) } : {}),
        });
        setTestResults(old => ({ ...old, [key]: res }));
      } catch (e) {
        setTestResults(old => ({ ...old, [key]: {
          ok: false, elapsed_ms: 0, model_id: route.provider + "/" + route.model,
          finish_reason: null, json_ok: false, usage: null, error: String(e),
        } }));
      } finally {
        setTestingSlot("");
      }
    }

    async function applyBudgetToPolicies(scope: "monitored_limited" | "monitored_all", limit: number | null, label: string) {
      setSaving(true);
      setStatusMsg(null);
      try {
        const res = await request<{ updated_count: number; daily_token_limit: number | null }>("settings/apply-budget", {
          scope, daily_token_limit: limit,
        });
        setStatusMsg({ text: label + "：已更新 " + res.updated_count + " 个监控会话", isError: false });
        refreshOverview();
      } catch (e) {
        setStatusMsg({ text: String(e), isError: true });
      } finally {
        setSaving(false);
      }
    }

    async function runUrgentSelfTest() {
      setUrgentTesting(true);
      setStatusMsg(null);
      try {
        const res = await request<UrgentTestResult>("settings/test-urgent", {
          include_clawbot: includeClawbotTest, force: true,
        });
        setUrgentReport(res);
        setStatusMsg({ text: "要紧提醒联调测试已执行，下方为各通道实测结果", isError: false });
        refreshOverview();
      } catch (e) {
        setStatusMsg({ text: "测试失败：" + String(e), isError: true });
      } finally {
        setUrgentTesting(false);
      }
    }

    const catalog = data?.catalog ?? [];
    const customProviders = data?.custom_providers ?? [];
    const hostProviders = catalog.filter(c => c.source !== "custom" && c.source !== "missing");

    function renderSlotParamsEditor(params: SlotParamsDraft, setParams: (next: SlotParamsDraft) => void) {
      const hasCustom = Boolean(params.temperature || params.max_tokens || params.timeout_s || params.thinking_mode !== "default");
      return h("details", { className: "dfy-details", style: { marginTop: "6px" } },
        h("summary", { className: "dfy-summary" },
          h("span", { className: "dfy-muted", style: { fontSize: "12px" } }, "高级推理参数（温度 / 最大输出 / 超时 / 思考模式）"),
          badge(hasCustom ? "已自定义" : "默认", hasCustom ? "dfy-badge-brand" : ""),
        ),
        h("div", { className: "dfy-details-body" },
          h("div", { className: "dfy-form" },
            h("label", { className: "dfy-field" }, "温度（0~2，留空默认）",
              h("input", { className: "dfy-input", type: "number", min: 0, max: 2, step: 0.1, placeholder: "默认",
                value: params.temperature, onChange: (e: { currentTarget: HTMLInputElement }) => setParams({ ...params, temperature: e.currentTarget.value }) })),
            h("label", { className: "dfy-field" }, "最大输出 Token（留空默认）",
              h("input", { className: "dfy-input", type: "number", min: 64, max: 131072, step: 256, placeholder: "默认",
                value: params.max_tokens, onChange: (e: { currentTarget: HTMLInputElement }) => setParams({ ...params, max_tokens: e.currentTarget.value }) })),
            h("label", { className: "dfy-field" }, "超时秒数（5~600，留空默认）",
              h("input", { className: "dfy-input", type: "number", min: 5, max: 600, step: 5, placeholder: "120",
                value: params.timeout_s, onChange: (e: { currentTarget: HTMLInputElement }) => setParams({ ...params, timeout_s: e.currentTarget.value }) })),
            h("label", { className: "dfy-field" }, "思考 / 推理模式",
              h("select", { className: "dfy-select", value: params.thinking_mode,
                onChange: (e: { currentTarget: HTMLSelectElement }) => setParams({ ...params, thinking_mode: e.currentTarget.value as ThinkingMode }) },
                h("option", { value: "default" }, "跟随供应商默认"),
                h("option", { value: "off" }, "关闭思考（更快更省 Token）"),
                h("option", { value: "on" }, "开启深度思考"),
              )),
          ),
        ),
      );
    }

    function renderRoutePicker(
      slotKey: string,
      title: string,
      desc: string,
      value: RouteValue,
      onChange: (next: RouteValue) => void,
      testRole: "group_notes" | "coordination",
      allowEmpty = false,
      opts?: { hostOnly?: boolean; params?: SlotParamsDraft; setParams?: (next: SlotParamsDraft) => void },
    ) {
      const pool = opts?.hostOnly ? hostProviders : catalog.filter(c => c.source !== "missing");
      const providerValid = Boolean(value.provider && pool.some(p => p.provider === value.provider));
      const testRes = testResults[slotKey];
      return h("div", { key: slotKey, className: "dfy-card", "data-setting-slot": slotKey },
        h("div", { className: "dfy-section-head" },
          h("div", null,
            h("strong", null, title),
            h("div", { className: "dfy-muted" }, desc),
          ),
          h("button", {
            type: "button", className: "dfy-btn dfy-btn-sm",
            disabled: testingSlot === slotKey || !providerValid || !value.model.trim(),
            onClick: () => void testSlot(slotKey, value, testRole, opts?.params),
          }, testingSlot === slotKey ? "测速中…" : "测试连通性"),
        ),
        routeFields(pool, value, onChange, allowEmpty, !!opts?.hostOnly),
        opts?.params && opts.setParams && renderSlotParamsEditor(opts.params, opts.setParams),
        testRes && h("div", { className: "dfy-actions", role: "status", style: { marginTop: "6px" } },
          badge(testRes.ok ? (testRes.json_ok ? "连通正常 · JSON 校验通过" : "已连通 · 返回非标准 JSON") : "连通失败",
            testRes.ok ? (testRes.json_ok ? "dfy-badge-ok" : "dfy-badge-warn") : "dfy-badge-err"),
          badge(testRes.elapsed_ms + " ms"),
          testRes.usage?.total_tokens != null && badge(testRes.usage.total_tokens + " tokens"),
          testRes.error && h("span", { className: "dfy-status-err" }, testRes.error),
        ),
      );
    }

    function toggleRow(label: string, hint: string, checked: boolean, onChange: (v: boolean) => void, name?: string) {
      return h("label", { className: "dfy-toggle-row", key: name },
        h("div", null,
          h("div", { style: { fontWeight: 500 } }, label),
          hint && h("div", { className: "dfy-muted", style: { fontSize: "11.5px" } }, hint),
        ),
        h("input", { type: "checkbox", className: "dfy-switch", role: "switch", name, checked, onChange: (e: { currentTarget: HTMLInputElement }) => onChange(e.currentTarget.checked) }),
      );
    }

    function toggleItem(list: string[], id: string, setList: (next: string[]) => void) {
      setList(list.includes(id) ? list.filter(x => x !== id) : [...list, id]);
    }

    function renderRight() {
      if (loading && !data) return h("div", { className: "dfy-section" }, h("p", { className: "dfy-empty" }, "正在读取设置中心…"));
      if (section === "models") {
        return h("section", { className: "dfy-section", "data-settings-section": "models" },
          h("div", { className: "dfy-section-head" },
            h("div", null,
              h("h3", { className: "dfy-h3" }, "模型与路由"),
              h("p", { className: "dfy-muted", style: { margin: "2px 0 0" } }, "可直接选用 DSH 宿主已配模型，也可以像 Codex / Harness 一样新增自定义 OpenAI 兼容供应商（自定义 API Key 与 Base URL）、自动拉取模型列表并独立调节每个槽位的推理参数。保存后立即热生效。"),
            ),
            h("div", { className: "dfy-actions" },
              btn("+ 添加自定义供应商", () => openNewProvider(), "dfy-btn-sm dfy-btn-primary"),
              btn("刷新模型目录", () => void load(), "dfy-btn-sm"),
            ),
          ),

          h("div", { className: "dfy-card", "data-provider-manager": "1" },
            h("div", { className: "dfy-section-head" },
              h("div", null,
                h("strong", null, "已接入模型供应商"),
                h("div", { className: "dfy-muted" }, "DSH 宿主内置 " + hostProviders.length + " 个 · 自定义供应商 " + customProviders.length + " 个（自定义 API Key 独立保存在本机 llm-providers.json，不入库、不进代码仓）"),
              ),
            ),
            hostProviders.length > 0 && h("div", { className: "dfy-pills", style: { marginTop: "6px" } },
              ...hostProviders.map(hp => badge(hp.display_name + "（DSH 宿主 · " + hp.models.length + " 模型）", "dfy-badge-brand")),
            ),
            customProviders.length > 0 && h("div", { className: "dfy-stack", style: { marginTop: "8px" } },
              ...customProviders.map(cp => h("div", { key: cp.id, className: "dfy-toggle-row", "data-custom-provider": cp.id },
                h("div", null,
                  h("div", { style: { display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" } },
                    h("strong", null, cp.display_name),
                    badge(cp.id),
                    badge(cp.enabled ? "已启用" : "已停用", cp.enabled ? "dfy-badge-ok" : "dfy-badge-warn"),
                    badge(cp.has_api_key ? "Key " + cp.api_key_masked : "无 Key（本地/免密）"),
                    cp.thinking_mode !== "default" && badge(cp.thinking_mode === "off" ? "默认关思考" : "默认开思考", "dfy-badge-brand"),
                  ),
                  h("div", { className: "dfy-muted", style: { fontSize: "11.5px", marginTop: "2px" } },
                    cp.base_url + " · " + cp.models.length + " 个模型" + (cp.models.length ? "（" + cp.models.slice(0, 4).map(m => m.id).join("、") + (cp.models.length > 4 ? " 等" : "") + "）" : "")),
                ),
                h("div", { className: "dfy-actions" },
                  btn("编辑", () => openEditProvider(cp), "dfy-btn-sm"),
                  btn("删除", () => void removeCustomProvider(cp.id), "dfy-btn-sm dfy-btn-ghost"),
                ),
              )),
            ),
            providerFormOpen && h("div", { className: "dfy-card", style: { marginTop: "10px", background: "var(--dfy-surface-2)" }, "data-provider-editor": "1" },
              h("div", { className: "dfy-section-head" },
                h("strong", null, editingProviderId ? "编辑自定义供应商：" + editingProviderId : "新增自定义 OpenAI 兼容供应商"),
                btn("收起", () => setProviderFormOpen(false), "dfy-btn-sm dfy-btn-ghost"),
              ),
              !editingProviderId && h("div", { className: "dfy-pills", style: { marginTop: "6px", marginBottom: "8px" } },
                h("span", { className: "dfy-muted", style: { fontSize: "11.5px", alignSelf: "center" } }, "一键填模板："),
                ...PROVIDER_PRESETS.map(pr => h("button", {
                  key: pr.id, type: "button", className: "dfy-pill",
                  onClick: () => openNewProvider(pr),
                }, pr.label)),
              ),
              h("div", { className: "dfy-form" },
                h("label", { className: "dfy-field" }, "供应商 ID（英文标识）",
                  h("input", { className: "dfy-input", value: provId, disabled: Boolean(editingProviderId), placeholder: "例如 custom-deepseek",
                    onChange: (e: { currentTarget: HTMLInputElement }) => setProvId(e.currentTarget.value) })),
                h("label", { className: "dfy-field" }, "显示名称",
                  h("input", { className: "dfy-input", value: provName, placeholder: "例如 DeepSeek 自建 Key",
                    onChange: (e: { currentTarget: HTMLInputElement }) => setProvName(e.currentTarget.value) })),
                h("label", { className: "dfy-field", style: { flex: "1 1 280px" } }, "接口地址 Base URL（OpenAI 兼容）",
                  h("input", { className: "dfy-input", value: provUrl, placeholder: "https://api.deepseek.com/v1",
                    onChange: (e: { currentTarget: HTMLInputElement }) => setProvUrl(e.currentTarget.value) })),
                h("label", { className: "dfy-field", style: { flex: "1 1 240px" } }, "API Key" + (provKeyMasked ? "（当前 " + provKeyMasked + "，留空保留）" : "（本地 Ollama 可留空）"),
                  h("input", { className: "dfy-input", type: "password", value: provKey, autoComplete: "off",
                    placeholder: provKeyMasked ? "留空则保留现有密钥" : "sk-...",
                    onChange: (e: { currentTarget: HTMLInputElement }) => setProvKey(e.currentTarget.value) })),
                h("label", { className: "dfy-field" }, "默认思考模式",
                  h("select", { className: "dfy-select", value: provThinking,
                    onChange: (e: { currentTarget: HTMLSelectElement }) => setProvThinking(e.currentTarget.value as ThinkingMode) },
                    h("option", { value: "default" }, "跟随模型默认"),
                    h("option", { value: "off" }, "关闭思考（推荐速记，省时省 Token）"),
                    h("option", { value: "on" }, "开启深度思考"),
                  )),
              ),
              h("div", { style: { marginTop: "8px" } },
                h("div", { className: "dfy-section-head", style: { marginBottom: "4px" } },
                  h("span", { style: { fontSize: "12px", fontWeight: 500 } }, "可用模型 ID 列表（逗号或换行分隔）"),
                  h("button", {
                    type: "button", className: "dfy-btn dfy-btn-sm",
                    disabled: fetchingModels || !provUrl.trim(),
                    onClick: () => void fetchModelsForForm(editingProviderId ?? undefined),
                  }, fetchingModels ? "正在拉取 /models…" : "从接口拉取可用模型"),
                ),
                h("textarea", {
                  className: "dfy-textarea", style: { minHeight: "56px" }, value: provModelsText,
                  placeholder: "例如：deepseek-chat, deepseek-reasoner, glm-4.5-flash",
                  onChange: (e: { currentTarget: HTMLTextAreaElement }) => setProvModelsText(e.currentTarget.value),
                }),
              ),
              h("div", { className: "dfy-actions", style: { marginTop: "8px" } },
                h("label", { className: "dfy-muted", style: { display: "inline-flex", alignItems: "center", gap: "6px" } },
                  h("input", { type: "checkbox", checked: provEnabled, onChange: (e: { currentTarget: HTMLInputElement }) => setProvEnabled(e.currentTarget.checked) }),
                  "启用此供应商",
                ),
                h("button", {
                  type: "button", className: "dfy-btn dfy-btn-primary dfy-btn-sm", disabled: saving || !provId.trim() || !provUrl.trim(),
                  onClick: () => void saveCustomProviderForm(),
                }, saving ? "保存中…" : "保存供应商"),
              ),
            ),
          ),

          h("div", { className: "dfy-stack" },
            renderRoutePicker("group_notes", "会话速记与分类模型", "负责把每批群聊/私聊消息提炼成事项、待办、人物身份与要紧提醒（支持 DSH 宿主与自定义供应商）", groupNotes, setGroupNotes, "group_notes", false, { params: groupParams, setParams: setGroupParams }),
            renderRoutePicker("coordination", "统一统筹与跨群合并模型", "负责把多个群的消息归并到同一活动、识别改期冲突和分配主题域（支持 DSH 宿主与自定义供应商）", coordination, setCoordination, "coordination", false, { params: coordParams, setParams: setCoordParams }),
            renderRoutePicker("soul", "大肥鱼对话（Soul）默认模型", "负责「大肥鱼对话」页签里的日常问答、查原话和主动汇报（由 DSH 主程序运行，选用 DSH 宿主模型）", soulModel, setSoulModel, "group_notes", true, { hostOnly: true }),
            h("details", { className: "dfy-details" },
              h("summary", { className: "dfy-summary" },
                h("span", { className: "dfy-summary-main" }, "高级：失败自动回退备选模型（可选）"),
                h("span", { className: "dfy-muted" }, (fbGroupNotes.model || fbCoordination.model) ? "已配置回退" : "未启用 ▾"),
              ),
              h("div", { className: "dfy-details-body" },
                renderRoutePicker("fb_group_notes", "速记备选模型", "主速记模型报错或超时时自动切换", fbGroupNotes, setFbGroupNotes, "group_notes", true),
                renderRoutePicker("fb_coordination", "统筹备选模型", "主统筹模型报错或超时时自动切换", fbCoordination, setFbCoordination, "coordination", true),
              ),
            ),
          ),
          h("div", { className: "dfy-actions" },
            h("button", {
              type: "button", className: "dfy-btn dfy-btn-primary", disabled: saving,
              onClick: () => {
                const selectable = catalog.filter(c => c.source !== "missing");
                const inPool = (p: string) => selectable.some(c => c.provider === p);
                if (!groupNotes.provider || !inPool(groupNotes.provider) || !groupNotes.model.trim()) {
                  setStatusMsg({ text: "请为会话速记模型选择有效供应商并填写模型 ID", isError: true });
                  return;
                }
                if (!coordination.provider || !inPool(coordination.provider) || !coordination.model.trim()) {
                  setStatusMsg({ text: "请为统一统筹模型选择有效供应商并填写模型 ID", isError: true });
                  return;
                }
                if (fbGroupNotes.provider && (!inPool(fbGroupNotes.provider) || !fbGroupNotes.model.trim())) {
                  setStatusMsg({ text: "请为速记备选模型选择有效供应商或设为不启用", isError: true });
                  return;
                }
                if (fbCoordination.provider && (!inPool(fbCoordination.provider) || !fbCoordination.model.trim())) {
                  setStatusMsg({ text: "请为统筹备选模型选择有效供应商或设为不启用", isError: true });
                  return;
                }
                if (soulModel.provider && (!soulModel.model.trim() || !hostProviders.some(p => p.provider === soulModel.provider))) {
                  setStatusMsg({ text: "请为大肥鱼对话（Soul）选用有效宿主供应商并填写模型 ID", isError: true });
                  return;
                }
                void persist({
                  models: {
                    group_notes: { provider: groupNotes.provider, model: groupNotes.model.trim() },
                    coordination: { provider: coordination.provider, model: coordination.model.trim() },
                    fallback_group_notes: fbGroupNotes.provider ? { provider: fbGroupNotes.provider, model: fbGroupNotes.model.trim() } : null,
                    fallback_coordination: fbCoordination.provider ? { provider: fbCoordination.provider, model: fbCoordination.model.trim() } : null,
                    slot_params: {
                      group_notes: fromSlotParamsDraft(groupParams),
                      coordination: fromSlotParamsDraft(coordParams),
                    },
                  },
                  ...(soulModel.provider && soulModel.model.trim()
                    ? { soul_default_model: { provider: soulModel.provider, model: soulModel.model.trim() } }
                    : {}),
                }, "模型路由与推理参数已保存并立即生效");
              },
            }, saving ? "保存中…" : "保存模型设置（立即热生效）"),
          ),
        );
      }

      if (section === "soul") {
        if (!soul) return h("div", { className: "dfy-section" }, "尚未取得 Soul 设置", btn("重新读取", () => void load()));
        const prompts = promptText.trim() ? promptText.trim().split(/\r?\n/).map(line => line.trim()) : [];
        const invalidLine = prompts.findIndex(line => !line || [...line].length > 80);
        const promptError = prompts.length > 12 ? "快捷提示最多 12 条" :
          invalidLine >= 0 ? "第 " + (invalidLine + 1) + " 条应为 1–80 字" : "";
        const invalidSeconds = !Number.isInteger(Number(seconds)) || Number(seconds) < 2 || Number(seconds) > 30;
        const invalidModel = !!soulModel.provider && (!soulModel.model.trim() || !hostProviders.some(p => p.provider === soulModel.provider));
        const pro: ProactiveConfig = { ...defaultProactive, ...(soul.proactive ?? {}) };
        const hhmmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
        const invalidProactiveTime = !hhmmRe.test(pro.morning_time) || !hhmmRe.test(pro.evening_time);
        const setPro = (patch: Partial<ProactiveConfig>) => setSoul({ ...soul, proactive: { ...pro, ...patch } });
        const runPreview = async (kind: "morning" | "evening") => {
          setPreviewLoading(kind); setProactivePreview(null); setPreviewError(""); setStatusMsg(null);
          try {
            const res = await request<ProactivePreviewData>("proactive/preview?kind=" + kind + "&backlog=" + (pro.backlog_enabled ? "1" : "0"));
            setProactivePreview(res);
          } catch (e) { setPreviewError("预览失败：" + String(e)); }
          finally { setPreviewLoading(""); }
        };
        // Diff strictly against the Soul section's own edit baseline (soulBase) so provider refreshes cannot cause stale rewrites (P2-11).
        // The same diff drives the unsaved-change count in the save bar.
        const soulDiff = () => {
          const base = soulBase;
          const basePro = { ...defaultProactive, ...(base?.proactive ?? {}) };
          const soulPatch: Record<string, unknown> = {};
          let count = 0;
          const permDiff: Record<string, boolean> = {};
          for (const [k] of permissionRows) {
            if (!base || soul.tool_permissions[k] !== base.tool_permissions[k]) permDiff[k] = soul.tool_permissions[k];
          }
          count += Object.keys(permDiff).length;
          if (Object.keys(permDiff).length) soulPatch.tool_permissions = permDiff;
          for (const [k] of experienceRows) {
            if (!base || soul[k] !== base[k]) { soulPatch[k] = soul[k]; count++; }
          }
          const nextSec = Number(seconds);
          if (!base || nextSec !== base.busy_ack_seconds) { soulPatch.busy_ack_seconds = nextSec; count++; }
          const nextRate = Number(soul.tts_rate ?? 1.0);
          if (!base || nextRate !== Number(base.tts_rate ?? 1.0)) { soulPatch.tts_rate = nextRate; count++; }
          if (!base || JSON.stringify(prompts) !== JSON.stringify(base.quick_prompts)) { soulPatch.quick_prompts = prompts; count++; }
          const proDiff: Record<string, unknown> = {};
          for (const k of ["enabled", "morning_enabled", "morning_time", "evening_enabled", "evening_time", "followup_enabled", "backlog_enabled", "polish_enabled", "clawbot_enabled"] as const) {
            if (!base || pro[k] !== basePro[k]) proDiff[k] = pro[k];
          }
          count += Object.keys(proDiff).length;
          if (Object.keys(proDiff).length) soulPatch.proactive = proDiff;
          const trimmedModel = soulModel.provider ? { provider: soulModel.provider, model: soulModel.model.trim() } : null;
          const modelChanged = Boolean(trimmedModel && !modelMatches(soulModelBase, trimmedModel));
          const payload: Record<string, unknown> & { soul_default_model?: RouteValue } = {};
          if (Object.keys(soulPatch).length) payload.soul = soulPatch;
          if (modelChanged && trimmedModel) { payload.soul_default_model = trimmedModel; count++; }
          return { payload, count };
        };
        const pending = soulDiff();
        const enabledPerms = permissionRows.filter(([k]) => soul.tool_permissions[k]).length;
        // Four folding groups. Closed groups keep every named field in the DOM.
        const group = (props: Record<string, unknown>, title: string, hint: unknown, ...body: unknown[]) =>
          h("details", { className: "dfy-group", ...props }, h("summary", null, title, hint), h("div", { className: "dfy-group-body" }, ...body));
        return h("section", { className: "dfy-section", "data-settings-section": "soul", ref: soulSection, tabIndex: -1 },
          h("div", null,
            h("h3", { className: "dfy-h3" }, "Soul 对话与工具"),
            h("p", { className: "dfy-muted", style: { margin: "2px 0 0" } }, "前三组的改动由底部保存栏统一提交；活体记忆卡片内的按钮即时生效。")),
          group({ "data-soul-group": "model", open: true }, "对话模型与动手权限",
            h("small", null, (soulModel.provider ? soulModel.provider + "/" + soulModel.model : "沿用 DSH 默认模型") + " · 已开 " + enabledPerms + " / " + permissionRows.length + " 项动手权限"),
            renderRoutePicker("soul", "Soul 对话模型（读取 DeepSeek Harness 宿主配置）",
              "默认沿用 DSH 主程序已配模型。这里与「模型与路由」共用同一选择，保存会更新宿主默认模型。",
              soulModel, setSoulModel, "group_notes", true, { hostOnly: true }),
            invalidModel && h("p", { role: "alert", className: "dfy-status-err" }, "请选用 DSH 宿主供应商并填写模型 ID。"),
            h("div", { className: "dfy-card" },
              h("strong", null, "Soul 动手权限"),
              h("p", { className: "dfy-muted" }, "台账、聊天记录检索、系统体检和备用机通知等只读查询始终开启。"),
              ...permissionRows.map(([key, label, hint]) => toggleRow(label, hint, soul.tool_permissions[key],
                value => setSoul({ ...soul, tool_permissions: { ...soul.tool_permissions, [key]: value } }), key)))),
          group({ "data-soul-group": "experience", open: true }, "对话体验与快捷提问",
            h("small", null, prompts.length + " 条快捷提问 · 忙时 " + seconds + " 秒后提示"),
            ...experienceRows.map(([key, label, hint]) => toggleRow(label, hint, soul[key],
              value => setSoul({ ...soul, [key]: value }), key)),
            h("div", { className: "dfy-form" },
              h("label", { className: "dfy-field" }, "忙时等待多少秒后提示稍后回复（2–30 秒）",
                h("input", { className: "dfy-input", name: "busy_ack_seconds", type: "number", min: 2, max: 30, step: 1,
                  value: seconds, "aria-invalid": invalidSeconds, onChange: (e: { currentTarget: HTMLInputElement }) => setSeconds(e.currentTarget.value) })),
              h("label", { className: "dfy-field" }, "语音朗读语速（浏览器原生语音）",
                h("select", { className: "dfy-select", name: "tts_rate", value: String(soul.tts_rate ?? 1.0),
                  onChange: (e: { currentTarget: HTMLSelectElement }) => setSoul({ ...soul, tts_rate: Number(e.currentTarget.value) }) },
                  ...[["0.8", "0.8x（较慢）"], ["1", "1.0x（标准）"], ["1.2", "1.2x（略快）"], ["1.4", "1.4x（较快）"], ["1.6", "1.6x（高速）"]].map(([v, lbl]) =>
                    h("option", { key: v, value: v }, lbl))))),
            invalidSeconds && h("small", { role: "alert", className: "dfy-status-err" }, "请输入 2 到 30 之间的整数。"),
            h("label", { className: "dfy-field" }, "快捷提问（每行一条，每条 1–80 字，留空可隐藏全部）",
              h("textarea", { className: "dfy-textarea", rows: 6, name: "quick_prompts", value: promptText, "aria-invalid": !!promptError,
                onChange: (e: { currentTarget: HTMLTextAreaElement }) => setPromptText(e.currentTarget.value) })),
            h("div", { className: "dfy-section-head" },
              h("small", { role: "status", className: promptError ? "dfy-status-err" : "dfy-muted" }, promptError || prompts.length + " / 12 条"),
              btn("恢复默认提示", () => setPromptText(defaultPrompts.join("\n")), "dfy-btn-sm dfy-btn-ghost"))),
          group({ "data-soul-group": "proactive", "data-proactive-settings": "1" }, "主动脉搏",
            h("span", { style: { display: "inline-flex", alignItems: "center", gap: "8px" } },
              badge(pro.enabled ? (pro.clawbot_enabled ? "已开启 · 本地+微信" : "已开启 · 本地卡片") : "默认关闭", pro.enabled ? "dfy-badge-ok" : ""),
              h("small", null, "晨报 " + pro.morning_time + " · 晚间复盘 " + pro.evening_time)),
            h("p", { className: "dfy-muted" }, "定时小报与克制跟进，默认关闭。默认仅在大肥鱼对话页生成本地定时小报与跟进卡；遵循免打扰时段、每日上限与冷却。熟人开场润色共享生活日预算且绝不改写事实，微信同步推送默认关闭、按需开启。"),
            toggleRow("开启主动脉搏", "开启后按下方北京时间生成晨报、晚间复盘与克制跟进卡。", pro.enabled, v => setPro({ enabled: v }), "proactive_enabled"),
            toggleRow("晨间小报", "汇总今日截止、逾期、高优待办与未决冲突（最多 3 个重点）。", pro.morning_enabled, v => setPro({ morning_enabled: v }), "proactive_morning_enabled"),
            toggleRow("晚间复盘", "汇总今日完成、遗留待办与明日临期事项。", pro.evening_enabled, v => setPro({ evening_enabled: v }), "proactive_evening_enabled"),
            toggleRow("高优 4 小时前 / 逾期 2 小时后轻轻提醒", "避开截止前 1 小时紧急催办；每日最多 1 张，冷却 2 小时，完成或改期自动消失。", pro.followup_enabled, v => setPro({ followup_enabled: v }), "proactive_followup_enabled"),
            toggleRow("晨晚报并入监控群积压摘要", "仅统计正常监控中的会话，自动忽略垃圾桶与仅归档会话。", pro.backlog_enabled, v => setPro({ backlog_enabled: v }), "proactive_backlog_enabled"),
            toggleRow("熟人口吻开场润色（不改写事实）", "在生活日预算内给卡片加一句大肥鱼开场白；绝不改动待办、时间与数字，预算为 0 或离线时零消耗回落模板。", pro.polish_enabled, v => setPro({ polish_enabled: v }), "proactive_polish_enabled"),
            toggleRow("同步推送到已绑定微信（ClawBot，默认关闭）", "开启后，新生成的主动卡片经 Outbox 同步发给已绑定的主人微信；遵循免打扰、提醒总开关与换绑隔离，关闭即停发。", pro.clawbot_enabled, v => setPro({ clawbot_enabled: v }), "proactive_clawbot_enabled"),
            h("div", { className: "dfy-form" },
              h("label", { className: "dfy-field" }, "晨报时间（北京时间）",
                h("input", { className: "dfy-input", type: "time", name: "proactive_morning_time", value: pro.morning_time,
                  onChange: (e: { currentTarget: HTMLInputElement }) => setPro({ morning_time: e.currentTarget.value }) })),
              h("label", { className: "dfy-field" }, "晚间复盘时间（北京时间）",
                h("input", { className: "dfy-input", type: "time", name: "proactive_evening_time", value: pro.evening_time,
                  onChange: (e: { currentTarget: HTMLInputElement }) => setPro({ evening_time: e.currentTarget.value }) }))),
            invalidProactiveTime && h("small", { role: "alert", className: "dfy-status-err" }, "请填写有效的 HH:mm 北京时间。"),
            h("div", { className: "dfy-actions" },
              h("button", { type: "button", className: "dfy-btn dfy-btn-sm", disabled: !!previewLoading,
                onClick: () => void runPreview("morning") }, previewLoading === "morning" ? "生成预览中…" : "预览晨报（只读）"),
              h("button", { type: "button", className: "dfy-btn dfy-btn-sm", disabled: !!previewLoading,
                onClick: () => void runPreview("evening") }, previewLoading === "evening" ? "生成预览中…" : "预览晚间复盘（只读）")),
            previewError && h("div", { role: "alert", className: "dfy-status-box dfy-status-err", "data-proactive-preview-error": "1" }, previewError),
            proactivePreview && h("div", { className: "dfy-proactive-card", "data-proactive-preview": proactivePreview.kind },
              h("div", { className: "dfy-section-head" },
                h("div", { className: "dfy-title-row" },
                  badge("只读预览", "dfy-badge-brand"),
                  h("strong", { style: { fontSize: "12.5px" } }, proactivePreview.title)),
                btn("关闭预览", () => setProactivePreview(null), "dfy-btn-sm dfy-btn-ghost")),
              h("p", { className: "dfy-proactive-body" }, proactivePreview.body),
              h("small", { className: "dfy-muted" }, "预览时间 " + proactivePreview.generated_at_bj + " 北京时间 · 零副作用（按当前勾选积压选项只读生成，不落库、不发微信、不弹窗、不耗模型）"))),
          group({ "data-soul-group": "living", open: true }, "活体记忆与生活节律",
            h("small", null, "记忆引擎、人格锚点、五感扩展 · 卡片内按钮即时保存"),
            h(LivingCards,{soul,change:setSoul,saved:(subSection: "memory" | "rhythm", next: SoulSettings) => {
              setSoul(old => old ? (subSection === "memory"
                ? { ...old, memory_backend: next.memory_backend, auto_harvest_memory: next.auto_harvest_memory }
                : { ...old, life_daily_token_budget: next.life_daily_token_budget, life_rhythm_room_bubbles: next.life_rhythm_room_bubbles }) : next);
              setSoulBase(old => old ? (subSection === "memory"
                ? { ...old, memory_backend: next.memory_backend, auto_harvest_memory: next.auto_harvest_memory }
                : { ...old, life_daily_token_budget: next.life_daily_token_budget, life_rhythm_room_bubbles: next.life_rhythm_room_bubbles }) : next);
              settingsChanged(next);
            }})),
          // Pinned save bar with the number of unsaved changes.
          h("div", { className: "dfy-savebar" },
            h("button", { type: "button", className: "dfy-btn dfy-btn-primary",
              disabled: saving || invalidSeconds || !!promptError || invalidModel || invalidProactiveTime,
              onClick: () => {
                const { payload } = soulDiff();
                if (!Object.keys(payload).length) { setStatusMsg({ text: "Soul 设置已保存并立即生效", isError: false }); return; }
                void persist(payload, "Soul 设置已保存并立即生效");
              } }, saving ? "保存中…" : "保存 Soul 设置（立即生效）"),
            h("span", { className: "dfy-savebar-count", "data-dirty": pending.count > 0 },
              pending.count ? pending.count + " 项改动未保存" : "没有未保存的改动"),
            statusMsg && h("span", { className: statusMsg.isError ? "dfy-status-err" : "dfy-muted", role: "status" }, statusMsg.text)));
      }

      if (section === "owner") {
        const discQq = data?.discovered_accounts.qq ?? [];
        const discWx = data?.discovered_accounts.wechat ?? [];
        return h("section", { className: "dfy-section", "data-settings-section": "owner" },
          h("div", { className: "dfy-section-head" },
            h("div", null,
              h("h3", { className: "dfy-h3" }, "我是谁（主人身份）"),
              h("p", { className: "dfy-muted", style: { margin: "2px 0 0" } }, "告诉大肥鱼你的常用名字、别称和 QQ/微信账号，系统就能准确区分「你发的」和「别人 @ 你 / 指派你的」，不再把别人认错成你。"),
            ),
          ),
          h("div", { className: "dfy-stack" },
            h("div", { className: "dfy-form" },
              h("label", { className: "dfy-field" }, "常用称呼 / 姓名",
                h("input", { className: "dfy-input", value: ownerName, placeholder: "例如：张三",
                  onChange: (e: { currentTarget: HTMLInputElement }) => setOwnerName(e.currentTarget.value) })),
              h("label", { className: "dfy-field", style: { flex: "1 1 240px" } }, "群里常用别名 / 昵称（逗号分隔）",
                h("input", { className: "dfy-input", value: ownerAliasesText, placeholder: "例如：小张，老张，张同学",
                  onChange: (e: { currentTarget: HTMLInputElement }) => setOwnerAliasesText(e.currentTarget.value) })),
              h("label", { className: "dfy-field" }, "身份备注（可选）",
                h("input", { className: "dfy-input", value: ownerRoleNote, placeholder: "例如：研究生 / 项目负责人",
                  onChange: (e: { currentTarget: HTMLInputElement }) => setOwnerRoleNote(e.currentTarget.value) })),
            ),
            h("div", { className: "dfy-card" },
              h("strong", null, "我的 QQ 号"),
              h("div", { className: "dfy-muted", style: { marginBottom: "6px" } }, "勾选已自动发现的本机 QQ 号，或在下方手动补充（逗号分隔）"),
              discQq.length > 0 && h("div", { className: "dfy-pills", style: { marginBottom: "8px" } },
                ...discQq.map(acc => h("label", { key: acc, className: "dfy-badge dfy-badge-qq", style: { cursor: "pointer" } },
                  h("input", { type: "checkbox", checked: ownerQqSet.includes(acc), onChange: () => toggleItem(ownerQqSet, acc, setOwnerQqSet) }),
                  "QQ · " + acc,
                )),
              ),
              h("input", { className: "dfy-input", style: { width: "100%" }, value: ownerQqExtra, placeholder: "手动补充 QQ 号（多个用逗号隔开）",
                onChange: (e: { currentTarget: HTMLInputElement }) => setOwnerQqExtra(e.currentTarget.value) }),
            ),
            h("div", { className: "dfy-card" },
              h("strong", null, "我的微信账号标识"),
              h("div", { className: "dfy-muted", style: { marginBottom: "6px" } }, "用于区分你自己在微信里发的消息和别人发给你的消息"),
              discWx.length > 0 && h("div", { className: "dfy-pills", style: { marginBottom: "8px" } },
                ...discWx.map(acc => h("label", { key: acc, className: "dfy-badge dfy-badge-wx", style: { cursor: "pointer" } },
                  h("input", { type: "checkbox", checked: ownerWxSet.includes(acc), onChange: () => toggleItem(ownerWxSet, acc, setOwnerWxSet) }),
                  "微信 · " + acc,
                )),
              ),
              h("input", { className: "dfy-input", style: { width: "100%" }, value: ownerWxExtra, placeholder: "手动补充微信账号标识（多个用逗号隔开）",
                onChange: (e: { currentTarget: HTMLInputElement }) => setOwnerWxExtra(e.currentTarget.value) }),
            ),
          ),
          h("div", { className: "dfy-actions" },
            h("button", {
              type: "button", className: "dfy-btn dfy-btn-primary", disabled: saving,
              onClick: () => void persist({
                owner_profile: {
                  display_name: ownerName.trim(),
                  aliases: parseListText(ownerAliasesText),
                  role_note: ownerRoleNote.trim(),
                  qq_accounts: [...new Set([...ownerQqSet, ...parseListText(ownerQqExtra)])],
                  wechat_accounts: [...new Set([...ownerWxSet, ...parseListText(ownerWxExtra)])],
                },
              }, "主人身份已保存，并已同步到人员名册（标记为本人与已确认）"),
            }, saving ? "保存中…" : "保存主人身份并同步名册"),
          ),
        );
      }

      if (section === "urgent") {
        const chBadge = (label: string, r?: { ok: boolean; skipped?: boolean; elapsed_ms?: number; reason?: string; note?: string; error?: string }) => {
          if (!r) return null;
          const cls = r.error ? "dfy-badge-err" : r.skipped ? "dfy-badge-warn" : r.ok ? "dfy-badge-ok" : "dfy-badge-err";
          const detail = r.error ? r.error : r.reason ? r.reason : r.note ? r.note : r.elapsed_ms != null ? "已送达 · " + r.elapsed_ms + " ms" : r.ok ? "正常" : "失败";
          return h("div", { key: label, className: "dfy-toggle-row" },
            h("strong", null, label),
            badge(detail, cls),
          );
        };
        const defaultHint = data?.default_urgent_prompt_hint ?? "";
        return h("section", { className: "dfy-section", "data-settings-section": "urgent" },
          h("div", { className: "dfy-section-head" },
            h("div", null,
              h("h3", { className: "dfy-h3" }, "要紧信息提醒"),
              h("p", { className: "dfy-muted", style: { margin: "2px 0 0" } }, "采用「模型语义判定为主 + 本地 0-Token @你兜底」双层策略：由速记模型直接按语义判断是否真要紧，大幅减少误报；同时保留 @你 的 5 秒级本地快通道，且同一条消息自动去重不重复弹窗。"),
            ),
          ),
          h("div", { className: "dfy-stack" },
            toggleRow("开启要紧信息提醒总开关", "关闭后将停止所有主动要紧提醒推送", urgentEnabled, setUrgentEnabled),
            h("div", { className: "dfy-card" },
              h("div", { className: "dfy-section-head" },
                h("strong", null, "第一层（主力）：模型语义判定"),
                badge("推荐 · 零额外调用", "dfy-badge-ok"),
              ),
              h("div", { className: "dfy-stack", style: { marginTop: "6px" } },
                toggleRow("由速记模型直接语义判断要紧消息并提醒", "要求模型在速记时一并甄别真正紧急的事项，过滤闲聊、玩笑和转发新闻", notifyModelUrgent, setNotifyModelUrgent),
                toggleRow("识别出高优先级待办或当天截止任务时提醒", "提炼出标记为高优的个人/团队任务时触发提醒", notifyHighTodo, setNotifyHighTodo),
                toggleRow("已有活动临时改期、改地点、取消或跨群冲突时提醒", "跨群同步发现时间变更或新旧通知打架时立即提醒", notifySchedule, setNotifySchedule),
              ),
              h("div", { style: { marginTop: "8px" } },
                h("div", { className: "dfy-section-head", style: { marginBottom: "4px" } },
                  h("span", { style: { fontSize: "12px", fontWeight: 500 } }, "给模型的要紧判定标准（自然语言规则，留空使用内置标准）"),
                  h("div", { className: "dfy-actions" },
                    defaultHint && btn("填入内置模板微调", () => setModelPromptHint(defaultHint), "dfy-btn-sm dfy-btn-ghost"),
                    modelPromptHint && btn("恢复留空（内置标准）", () => setModelPromptHint(""), "dfy-btn-sm dfy-btn-ghost"),
                  ),
                ),
                h("textarea", {
                  className: "dfy-textarea", style: { minHeight: "76px" }, value: modelPromptHint,
                  placeholder: defaultHint || "例如：凡涉及实验课改期、导师找我、当天截止的作业或必须本人签到的消息必须提醒；水群闲聊、抢红包、转发公众号文章一律不提醒。",
                  onChange: (e: { currentTarget: HTMLTextAreaElement }) => setModelPromptHint(e.currentTarget.value),
                }),
              ),
            ),
            h("div", { className: "dfy-card" },
              h("div", { className: "dfy-section-head" },
                h("strong", null, "第二层（瞬时兜底）：0-Token 本地快通道"),
                badge("5 秒级响应"),
              ),
              h("p", { className: "dfy-muted", style: { margin: "2px 0 6px" } }, "适合 30 分钟 / 每日汇总等慢排期群：有人明确 @你 或点名催办时，不等模型轮次即可在 5 秒内弹出提醒。"),
              h("div", { className: "dfy-stack" },
                toggleRow("群里 @我 / @全体成员（带行动要求）立即提醒", "自动识别 QQ @账号、微信 @名字 与 @全体成员 重要通知", notifyAtMe, setNotifyAtMe),
                toggleRow("点名提到我的名字或别名并交代事项时提醒", "需先在「我是谁」里填好你的称呼或别名", notifyOwnerName, setNotifyOwnerName),
                toggleRow("附加启用本地关键词匹配（默认关闭）", "纯关键词容易对闲聊误报；已开启模型语义判定时通常无需打开", notifyKeywords, setNotifyKeywords),
              ),
              notifyKeywords && h("div", { style: { marginTop: "8px" } },
                h("div", { className: "dfy-section-head", style: { marginBottom: "4px" } },
                  h("span", { style: { fontSize: "12px", fontWeight: 500 } }, "附加要紧关键词（逗号或换行分隔）"),
                  btn("恢复默认词表", () => setKeywordsText("紧急，马上，立刻，十分钟，今天截止，抓紧，务必，速回，临时取消，临时改"), "dfy-btn-sm dfy-btn-ghost"),
                ),
                h("textarea", {
                  className: "dfy-textarea", style: { minHeight: "56px" }, value: keywordsText,
                  placeholder: "紧急，马上，今天截止，速回…",
                  onChange: (e: { currentTarget: HTMLTextAreaElement }) => setKeywordsText(e.currentTarget.value),
                }),
              ),
            ),
            h("div", { className: "dfy-card" },
              h("div", { className: "dfy-section-head" },
                h("strong", null, "免打扰时段（北京时间）"),
                (quietStart || quietEnd) && btn("清空免打扰", () => { setQuietStart(""); setQuietEnd(""); }, "dfy-btn-sm dfy-btn-ghost"),
              ),
              h("div", { className: "dfy-form" },
                h("label", { className: "dfy-field" }, "开始时间",
                  h("input", { className: "dfy-input", type: "time", value: quietStart,
                    onChange: (e: { currentTarget: HTMLInputElement }) => setQuietStart(e.currentTarget.value) })),
                h("label", { className: "dfy-field" }, "结束时间",
                  h("input", { className: "dfy-input", type: "time", value: quietEnd,
                    onChange: (e: { currentTarget: HTMLInputElement }) => setQuietEnd(e.currentTarget.value) })),
              ),
              h("p", { className: "dfy-muted", style: { margin: "4px 0 0" } }, "免打扰期间提醒仍会记入「活动大黑板」，只暂停弹出 Windows 桌面通知。"),
            ),
            h("div", { className: "dfy-card" },
              h("strong", null, "提醒投递通道"),
              h("div", { className: "dfy-stack", style: { marginTop: "6px" } },
                toggleRow("Windows 桌面弹窗通知", "屏幕右下角弹出系统通知（需 Windows 通知权限未静音）", chDesktop, setChDesktop),
                toggleRow("写入「大肥鱼对话」主会话", "在主会话时间线里生成简短要紧通报，方便顺手追问", chSoul, setChSoul),
                toggleRow("推送到已绑定的微信 ClawBot", "出门离电脑时同步把要紧消息转到微信", chClawbot, setChClawbot),
              ),
            ),
            h("div", { className: "dfy-actions" },
              h("button", {
                type: "button", className: "dfy-btn dfy-btn-primary", disabled: saving,
                onClick: () => void persist({
                  urgent_rules: {
                    enabled: urgentEnabled,
                    notify_model_urgent: notifyModelUrgent,
                    model_prompt_hint: modelPromptHint.trim(),
                    notify_at_me: notifyAtMe,
                    notify_owner_name: notifyOwnerName,
                    notify_high_priority_todo: notifyHighTodo,
                    notify_schedule_change: notifySchedule,
                    notify_keywords: notifyKeywords,
                    keywords: parseListText(keywordsText),
                    quiet_hours_start: quietStart || null,
                    quiet_hours_end: quietEnd || null,
                    channels: { desktop: chDesktop, soul: chSoul, clawbot: chClawbot },
                  },
                }, "要紧提醒规则已保存并立即生效"),
              }, saving ? "保存中…" : "保存提醒规则"),
            ),
            h("div", { className: "dfy-card" },
              h("div", { className: "dfy-section-head" },
                h("div", null,
                  h("strong", null, "要紧提醒通道自检"),
                  h("div", { className: "dfy-muted" }, "点击后立即发一条测试提醒，实测大黑板、Windows 桌面弹窗与主会话是否畅通。"),
                ),
                h("button", { type: "button", className: "dfy-btn dfy-btn-primary dfy-btn-sm", disabled: urgentTesting,
                  onClick: () => void runUrgentSelfTest() }, urgentTesting ? "正在测试…" : "发送测试要紧提醒"),
              ),
              h("label", { className: "dfy-muted", style: { display: "inline-flex", alignItems: "center", gap: "6px", marginTop: "6px" } },
                h("input", { type: "checkbox", checked: includeClawbotTest,
                  onChange: (e: { currentTarget: HTMLInputElement }) => setIncludeClawbotTest(e.currentTarget.checked) }),
                "测试时同步向已绑定的微信 ClawBot 发一条测试提醒（默认不外发微信）",
              ),
              urgentReport && h("div", { className: "dfy-stack", style: { marginTop: "10px" }, "data-urgent-test-result": "1" },
                chBadge("活动大黑板", urgentReport.board),
                chBadge("Windows 桌面弹窗", urgentReport.desktop),
                chBadge("大肥鱼主会话", urgentReport.soul),
                chBadge("微信 ClawBot", urgentReport.clawbot),
              ),
            ),
          ),
        );
      }

      if (section === "capture") {
        const parsedNormal = Math.max(1000, Math.floor(Number(normalLimit) || 60000));
        const parsedImportant = Math.max(1000, Math.floor(Number(importantLimit) || 150000));
        return h("section", { className: "dfy-section", "data-settings-section": "capture" },
          h("div", { className: "dfy-section-head" },
            h("div", null,
              h("h3", { className: "dfy-h3" }, "采集与预算"),
              h("p", { className: "dfy-muted", style: { margin: "2px 0 0" } }, "调节每日 Token 预算、跨批次上下文条数、微信采集模式/OCR 引擎，以及备用机通知监听频率。"),
            ),
          ),
          h("div", { className: "dfy-stack" },
            h("div", { className: "dfy-card" },
              h("div", { className: "dfy-section-head" },
                h("div", null,
                  h("strong", null, "默认 Token 预算与上下文上限"),
                  h("div", { className: "dfy-muted" }, "按当前真实群聊流量估算：活跃群单日统筹可能消耗 3~5 万 Token；开启前缀缓存后 10 万 Token 仅约 ¥0.01~0.03，推荐至少 60,000 / 150,000。"),
                ),
              ),
              h("div", { className: "dfy-pills", style: { marginTop: "8px", marginBottom: "8px" } },
                h("span", { className: "dfy-muted", style: { fontSize: "11.5px", alignSelf: "center" } }, "快速档位："),
                h("button", { type: "button", className: "dfy-pill", onClick: () => { setNormalLimit("30000"); setImportantLimit("80000"); } }, "经济（3万 / 8万）"),
                h("button", { type: "button", className: "dfy-pill", onClick: () => { setNormalLimit("60000"); setImportantLimit("150000"); } }, "推荐宽松（6万 / 15万）"),
                h("button", { type: "button", className: "dfy-pill", onClick: () => { setNormalLimit("150000"); setImportantLimit("300000"); } }, "重度活跃（15万 / 30万）"),
              ),
              h("div", { className: "dfy-form" },
                h("label", { className: "dfy-field" }, "普通监控会话默认每日预算（Token）",
                  h("input", { className: "dfy-input", type: "number", min: 1000, step: 5000, value: normalLimit,
                    onChange: (e: { currentTarget: HTMLInputElement }) => setNormalLimit(e.currentTarget.value) })),
                h("label", { className: "dfy-field" }, "重要会话默认每日预算（Token）",
                  h("input", { className: "dfy-input", type: "number", min: 1000, step: 10000, value: importantLimit,
                    onChange: (e: { currentTarget: HTMLInputElement }) => setImportantLimit(e.currentTarget.value) })),
                h("label", { className: "dfy-field" }, "跨批次上下文参考消息条数（0~12）",
                  h("input", { className: "dfy-input", type: "number", min: 0, max: 12, value: recentContextCount,
                    onChange: (e: { currentTarget: HTMLInputElement }) => setRecentContextCount(e.currentTarget.value) })),
                h("label", { className: "dfy-field" }, "每日定时档默认汇总时间（北京时间）",
                  h("input", { className: "dfy-input", type: "time", value: dailyHhmm,
                    onChange: (e: { currentTarget: HTMLInputElement }) => setDailyHhmm(e.currentTarget.value) })),
                h("label", { className: "dfy-field" }, "统筹线程最大延续轮数",
                  h("input", { className: "dfy-input", type: "number", min: 1, max: 200, value: coordTurns,
                    onChange: (e: { currentTarget: HTMLInputElement }) => setCoordTurns(e.currentTarget.value) })),
                h("label", { className: "dfy-field" }, "统筹线程最大前缀 Token",
                  h("input", { className: "dfy-input", type: "number", min: 2000, step: 1000, value: coordPromptTokens,
                    onChange: (e: { currentTarget: HTMLInputElement }) => setCoordPromptTokens(e.currentTarget.value) })),
              ),
              h("div", { className: "dfy-actions", style: { marginTop: "10px", paddingTop: "8px", borderTop: "1px solid var(--dfy-border)" } },
                h("span", { className: "dfy-muted", style: { fontSize: "12px" } }, "一键同步到已有监控会话："),
                btn("将普通预算（" + fmtInt(parsedNormal) + "）应用到有限额会话",
                  () => void applyBudgetToPolicies("monitored_limited", parsedNormal, "已提升有限额监控会话预算"), "dfy-btn-sm"),
                btn("将重要预算（" + fmtInt(parsedImportant) + "）应用到全部监控会话",
                  () => void applyBudgetToPolicies("monitored_all", parsedImportant, "已统一全部监控会话预算"), "dfy-btn-sm"),
                btn("全部监控会话不设每日上限",
                  () => void applyBudgetToPolicies("monitored_all", null, "已解除全部监控会话每日上限"), "dfy-btn-sm dfy-btn-ghost"),
              ),
            ),
            h("div", { className: "dfy-card" },
              h("strong", null, "微信采集器设置"),
              data?.wechat_adapter.available
                ? h("div", { className: "dfy-stack", style: { marginTop: "8px" } },
                  h("div", { className: "dfy-form" },
                    h("label", { className: "dfy-field" }, "OCR 识别引擎（保存后自动生效）",
                      h("select", { className: "dfy-select", value: ocrEngine,
                        onChange: (e: { currentTarget: HTMLSelectElement }) => setOcrEngine(e.currentTarget.value as "auto" | "wxocr" | "rapidocr") },
                        h("option", { value: "auto" }, "自动（优先微信内置 wxocr，异常回退 RapidOCR）"),
                        h("option", { value: "wxocr" }, "仅使用微信内置 wxocr（最快最省 CPU）"),
                        h("option", { value: "rapidocr" }, "仅使用 RapidOCR"),
                      )),
                    h("label", { className: "dfy-field" }, "会话发现模式",
                      h("select", { className: "dfy-select", value: captureMode,
                        onChange: (e: { currentTarget: HTMLSelectElement }) => setCaptureMode(e.currentTarget.value as "blacklist" | "selected") },
                        h("option", { value: "blacklist" }, "黑名单模式（自动发现新会话，跳过垃圾桶/黑名单）"),
                        h("option", { value: "selected" }, "精选模式（仅采集配置文件里指定的会话）"),
                      )),
                    h("label", { className: "dfy-field" }, "主屏空闲多久后自动归回离屏（秒）",
                      h("input", { className: "dfy-input", type: "number", min: 0, max: 3600, value: idleSeconds,
                        onChange: (e: { currentTarget: HTMLInputElement }) => setIdleSeconds(e.currentTarget.value) })),
                  ),
                  toggleRow("点击任务栏微信图标时自动切换主屏 / 离屏", "关闭后微信窗口不会随任务栏点击自动切换位置", taskbarToggle, setTaskbarToggle),
                )
                : h("p", { className: "dfy-muted" }, "未检测到本机微信采集器配置文件"),
            ),
            h("div", { className: "dfy-card" },
              h("strong", null, "备用机通知监听设置"),
              data?.phone_adapter?.available
                ? h("div", { className: "dfy-stack", style: { marginTop: "8px" } },
                  toggleRow("开启备用机微信通知监听", "通过 ADB 读取备用机微信系统通知作为第二路观察（保存后在顶部「后台服务」重启手机适配器生效）", phoneNotifEnabled, setPhoneNotifEnabled),
                  h("div", { className: "dfy-form" },
                    h("label", { className: "dfy-field" }, "常态轮询间隔（ms，50~5000）",
                      h("input", { className: "dfy-input", type: "number", min: 50, max: 5000, step: 1, value: phonePollMs,
                        onChange: (e: { currentTarget: HTMLInputElement }) => setPhonePollMs(e.currentTarget.value) })),
                    h("label", { className: "dfy-field" }, "新消息提频间隔（ms，50 ≤ 提频 ≤ 常态）",
                      h("input", { className: "dfy-input", type: "number", min: 50, max: 5000, step: 1, value: phoneBurstMs,
                        onChange: (e: { currentTarget: HTMLInputElement }) => setPhoneBurstMs(e.currentTarget.value) })),
                    h("label", { className: "dfy-field" }, "提频持续时长（ms，1000~30000）",
                      h("input", { className: "dfy-input", type: "number", min: 1000, max: 30000, step: 1, value: phoneBurstDurMs,
                        onChange: (e: { currentTarget: HTMLInputElement }) => setPhoneBurstDurMs(e.currentTarget.value) })),
                  ),
                )
                : h("p", { className: "dfy-muted" }, "未检测到本机备用机适配器配置文件"),
            ),
          ),
          h("div", { className: "dfy-actions" },
            h("button", {
              type: "button", className: "dfy-btn dfy-btn-primary", disabled: saving,
              onClick: () => {
                const pPoll = Number(phonePollMs);
                const pBurst = Number(phoneBurstMs);
                const pDur = Number(phoneBurstDurMs);
                if (data?.phone_adapter?.available) {
                  if (phonePollMs.trim() === "" || !Number.isInteger(pPoll) || pPoll < 50 || pPoll > 5000) {
                    setStatusMsg({ text: "备用机常态轮询间隔需为 50 至 5000 ms 的整数", isError: true });
                    return;
                  }
                  if (phoneBurstMs.trim() === "" || !Number.isInteger(pBurst) || pBurst < 50 || pBurst > pPoll) {
                    setStatusMsg({ text: "备用机新消息提频间隔需为 50 ms 以上且不能大于常态轮询间隔", isError: true });
                    return;
                  }
                  if (phoneBurstDurMs.trim() === "" || !Number.isInteger(pDur) || pDur < 1000 || pDur > 30000) {
                    setStatusMsg({ text: "备用机提频持续时长需为 1000 至 30000 ms 的整数", isError: true });
                    return;
                  }
                }
                void persist({
                  defaults: {
                    normal_token_limit: parsedNormal,
                    important_token_limit: parsedImportant,
                    coord_max_turns: Math.max(1, Math.floor(Number(coordTurns) || 24)),
                    coord_max_prompt_tokens: Math.max(2000, Math.floor(Number(coordPromptTokens) || 28000)),
                    recent_context_count: Math.max(0, Math.min(12, Math.floor(Number(recentContextCount) || 0))),
                    default_group_daily_hhmm: dailyHhmm || "21:30",
                  },
                  ...(data?.wechat_adapter.available ? {
                    wechat_adapter: {
                      ocr_engine: ocrEngine,
                      capture_mode: captureMode,
                      foreground_idle_seconds: Math.max(0, Math.min(3600, Math.floor(Number(idleSeconds) || 0))),
                      taskbar_toggle_enabled: taskbarToggle,
                    },
                  } : {}),
                  ...(data?.phone_adapter?.available ? {
                    phone_adapter: {
                      notification_enabled: phoneNotifEnabled,
                      poll_ms: pPoll,
                      burst_poll_ms: pBurst,
                      burst_duration_ms: pDur,
                    },
                  } : {}),
                }, "采集与预算设置已保存");
              },
            }, saving ? "保存中…" : "保存采集与预算设置"),
          ),
        );
      }

      return h("section", { className: "dfy-section", "data-settings-section": "connections" },
        h("h3", { className: "dfy-h3" }, "连接与状态（只读）"),
        h("div", { className: "dfy-stack" },
          h("div", { className: "dfy-card" },
            h("div", { className: "dfy-section-head" },
              h("strong", null, "精选记忆库（Hindsight）"),
              badge(data?.memory_bank ? "已配置 · " + data.memory_bank.active_bank : "未配置", data?.memory_bank ? "dfy-badge-ok" : "dfy-badge-warn"),
            ),
            h("p", { className: "dfy-muted", style: { margin: "4px 0 0" } },
              data?.memory_bank
                ? "当前活跃记忆库已沉淀 " + data.memory_bank.document_count + " 条经你审批的精选记忆。" +
                  (data.memory_bank.legacy_banks.length ? "兼容只读旧库：" + data.memory_bank.legacy_banks.join("、") : "")
                : "记忆服务尚未初始化。"),
          ),
          h("div", { className: "dfy-card" },
            h("div", { className: "dfy-section-head" },
              h("strong", null, "微信 ClawBot 通道"),
              badge(data?.binding ? "已绑定 · 版本 " + data.binding.binding_version : "尚未绑定", data?.binding ? "dfy-badge-ok" : "dfy-badge-warn"),
            ),
            h("p", { className: "dfy-muted", style: { margin: "4px 0 0" } },
              data?.binding
                ? "已绑定到你的主会话，支持双向聊天和要紧提醒推送。"
                : "绑定后可在微信里直接向大肥鱼提问并接收要紧提醒。"),
          ),
          h("div", { className: "dfy-card" },
            h("strong", null, "隐私与凭据分离说明"),
            h("p", { className: "dfy-muted", style: { margin: "4px 0 0" } },
              "常规设置保存在本机用户目录的 state.sqlite3；自定义模型供应商的 API Key 单独保存在本机 llm-providers.json（与台账数据库及代码仓库隔离），界面仅显示脱敏尾号。系统已关闭开机自动拉起，需要时可从顶部「后台服务」一键启停。"),
          ),
        ),
      );
    }

    return h("div", { className: "dfy-settings-shell" },
      h("nav", { className: "dfy-settings-nav", "aria-label": "设置分区" },
        ...sections.map(s => h("button", {
          key: s.id, type: "button", "aria-pressed": section === s.id, "data-desc": s.desc, title: s.desc,
          onClick: () => { setSection(s.id); setStatusMsg(null); },
        }, s.label)),
      ),
      h("div", { className: "dfy-stack dfy-settings-main" },
        statusMsg && (section !== "soul" || !soul) && h("p", { role: "status", className: "dfy-status-box" + (statusMsg.isError ? " dfy-status-err" : "") }, statusMsg.text),
        renderRight(),
      ),
    );
  }

  type RoomConfig = import("./feiyu-room/bedroom-types").Behaviors;
  type Quick = RoomConfig["quick_actions"][number];
  type Rule = RoomConfig["auto_rules"][number];
  type BehaviorData = { config: RoomConfig; destinations: { id: string; label: string }[]; actions: string[] };
  type RoomStatus = { label: string; statusText: string; auto_sync: boolean };
  const roomPath = "/api/dafeiyu/feiyu-room/room/index.html";
  const roomApi = "feiyu-room/api/";
  const roomActionLabels: Record<string, string> = { pet: "摸头", poke: "轻戳", feed: "喂食", weather: "切换天气", play: "陪玩",
    sleep: "睡觉", wake: "叫醒", lamp: "切换灯光", talk: "留言" };
  const triggerLabels: Record<Rule["trigger"], string> = { journal_settle:"速记或日记整理", memory_write:"写入记忆",
    device_operating:"操作电脑", late_idle:"深夜空闲", soul_busy: "主会话忙碌", phone_activity: "手机任务运行中",
    urgent_notice: "未读要紧提醒", quiet_hours: "免打扰时段", time_range: "指定时段", idle: "空闲" };

  function RoomPanel() {
    const [status, setStatus] = useState<RoomStatus | null>(null);
    const [editor, setEditor] = useState<BehaviorData | null>(null);
    const [saving, setSaving] = useState(false);
    const [revision, reload] = useState(0);
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");
    useEffect(() => {
      const abort = new AbortController();
      async function poll() {
        try {
          const result = await request<RoomStatus>(roomApi + "status", undefined, abort.signal);
          if (!abort.signal.aborted) setStatus(result);
        } catch { if (!abort.signal.aborted) setStatus(null); }
      }
      void poll();
      const onMsg = (e: MessageEvent) => {
        if (e.origin !== location.origin || e.data?.type !== "dafeiyu-room-status") return;
        setStatus({ label: String(e.data.label ?? ""), statusText: String(e.data.statusText ?? ""), auto_sync: !!e.data.auto_sync });
      };
      window.addEventListener("message", onMsg);
      const timer = setInterval(() => { if (!document.hidden) void poll(); }, 2500);
      return () => { clearInterval(timer); window.removeEventListener("message", onMsg); abort.abort(); };
    }, [revision]);

    async function configure(mode: "open" | "toggle" | "save") {
      setSaving(true); setError(""); setMessage("");
      try {
        const data = mode === "save" && editor ? editor : await request<BehaviorData>(roomApi + "behaviors");
        if (mode === "open") { setEditor(data); return; }
        const next = mode === "toggle" ? { ...data.config, auto_sync: !data.config.auto_sync } : data.config;
        const saved = await request<BehaviorData>(roomApi + "behaviors", next);
        if (mode === "save") setEditor(saved);
        else setEditor(old => old && { ...old, config: { ...old.config, auto_sync: saved.config.auto_sync } });
        setStatus(old => old && { ...old, auto_sync: saved.config.auto_sync });
        setMessage(mode === "save" ? "行为已保存，房间会自动更新" : saved.config.auto_sync ? "已开启自动同步" : "已关闭自动同步");
      } catch (e) { setError((e as Error).message); }
      finally { setSaving(false); }
    }

    function renderEditor(data: BehaviorData) {
      const { config, destinations } = data;
      function update(patch: Partial<RoomConfig>) {
        setMessage(""); setError("");
        setEditor(old => old && { ...old, config: { ...old.config, ...patch } });
      }
      function input(label: string, value: string | undefined, edit: (v: string) => void, hint = "", type = "text") {
        return h("label", { className: "dfy-field" }, label,
          h("input", { type, className: "dfy-input", value: value ?? "", placeholder: hint,
            onChange: (e: Event) => edit((e.target as HTMLInputElement).value) }));
      }
      function select(label: string, value: string, options: [string, string][], edit: (v: string) => void) {
        return h("label", { className: "dfy-field" }, label,
          h("select", { className: "dfy-select", value, onChange: (e: Event) => edit((e.target as HTMLSelectElement).value) },
            ...options.map(([id, name]) => h("option", { key: id, value: id }, name))));
      }
      function place(row: Quick | Rule, required: boolean, edit: (patch: Pick<Quick, "node_id">) => void) {
        const places: [string, string][] = destinations.map(d => [d.id, d.label]);
        if (!required) places.unshift(["", "保持原位"]);
        return select("目标节点", row.node_id ?? "", places, id => edit({ node_id: id || undefined }));
      }
      const quick = config.quick_actions, rules = config.auto_rules;
      return h("fieldset", { className: "dfy-section dfy-stack dfy-room-editor", disabled: saving },
        h("legend", null, "自定义行为"),
        h("div", { className: "dfy-toolbar" }, h("strong", null, "快捷按钮 · " + quick.length + " / 20"),
          quick.length < 20 && btn("新增快捷按钮", () => update({ quick_actions: [...quick,
            { id: crypto.randomUUID(), label: "新动作", action: "pet" }] }))),
        h("p", { className: "dfy-muted" }, "选好节点后可叠加互动。主会话指令只在点击时发送。在画面内点「小屋工坊」可编辑流程图、家具热区或导入主题包。"),
        ...quick.map((row, i) => {
          const edit = (patch: Partial<Quick>) => update({ quick_actions: quick.map(q => q === row ? { ...q, ...patch } : q) });
          return h("div", { className: "dfy-card dfy-room-fields", key: row.id, "data-room-quick": row.id },
            input("按钮名称", row.label, label => edit({ label })),
            select("互动", row.action ?? "", [["", "无"], ...data.actions.map((x): [string,string] => [x, roomActionLabels[x]])],
              value => edit({ action: value || undefined })),
            place(row, false, edit), input("图标", row.icon, v => edit({ icon: v || undefined }), "表情或 .png"),
            input("气泡或留言", row.say, v => edit({ say: v || undefined })),
            input("主会话指令", row.send_to_soul, v => edit({ send_to_soul: v || undefined }), "留空不发送"),
            btn("删除按钮", () => update({ quick_actions: quick.filter((_, j) => j !== i) })));
        }),
        h("div", { className: "dfy-toolbar" }, h("strong", null, "自动规则 · " + rules.length + " / 20"),
          rules.length < 20 && btn("新增自动规则", () => update({ auto_rules: [...rules, { id: crypto.randomUUID(),
            name: "午后休息", enabled: true, trigger: "time_range", start_hhmm: "13:00", end_hhmm: "14:00", node_id: destinations[0].id }] }))),
        h("p", { className: "dfy-muted" }, "按北京时间执行，同一条件取首条已启用的匹配规则。手动操作后先听你的，90 秒内不会自动改道。"),
        ...rules.map((row, i) => {
          const edit = (patch: Partial<Rule>) => update({ auto_rules: rules.map(t => t === row ? { ...t, ...patch } : t) });
          return h("div", { className: "dfy-card dfy-room-fields", key: row.id, "data-room-rule": row.id },
            input("规则名称", row.name, name => edit({ name })),
            select("触发条件", row.trigger, Object.entries(triggerLabels), value => edit({ trigger: value as Rule["trigger"],
              start_hhmm: value === "time_range" ? "13:00" : undefined, end_hhmm: value === "time_range" ? "14:00" : undefined })),
            place(row, true, edit), input("气泡", row.say, v => edit({ say: v || undefined })),
            row.trigger === "time_range" && input("开始", row.start_hhmm, start_hhmm => edit({ start_hhmm }), "", "time"),
            row.trigger === "time_range" && input("结束", row.end_hhmm, end_hhmm => edit({ end_hhmm }), "", "time"),
            h("label", null, h("input", { type: "checkbox", checked: row.enabled, onChange: () => edit({ enabled: !row.enabled }) }), " 启用"),
            btn("删除规则", () => update({ auto_rules: rules.filter((_, j) => j !== i) })));
        }),
        h("div", { className: "dfy-actions" }, btn("保存并立即生效", () => void configure("save"), "dfy-btn-primary"),
          btn("收起编辑器", () => setEditor(null))));
    }
    return h("section", { className: "dfy-stack", "aria-label": "大肥鱼的家" },
      h("div", { className: "dfy-actions dfy-room-tools" },
        h("span", { className: "dfy-badge dfy-badge-brand", "data-room-status": true },
          status ? status.label + " · " + status.statusText : "正在连接房间…"),
        h("label", null, h("input", { type: "checkbox", checked: status?.auto_sync ?? false, disabled: saving || !status,
          onChange: () => void configure("toggle") }), " 自动同步大肥鱼状态"),
        h("button", { type: "button", className: "dfy-btn", "aria-expanded": !!editor, disabled: saving,
          onClick: () => editor ? setEditor(null) : void configure("open") }, "自定义行为（快捷按钮与规则）"),
        btn("刷新房间", () => reload(n => n + 1)),
        btn("纯净壁纸窗口", () => window.open(roomPath + "?mode=wallpaper", "_blank", "noopener")),
        h("a", { className:"dfy-btn", href:"/api/dafeiyu/"+roomApi+"wallpaper/export",
          download:"dafeiyu-wallpaper-engine.zip" }, "导出 Wallpaper 壁纸包"),
        btn("新窗口打开", () => window.open(roomPath, "_blank", "noopener"))),
      editor && renderEditor(editor),
      (message || error) && h("p", { className: error ? "dfy-status-err" : "dfy-muted", role: "status" }, error || message),
      h("iframe", { key: revision, className: "dfy-room-frame", src: roomPath, title: "大肥鱼的家 · 单间卧室",
        allow: "fullscreen 'self'" }));
  }

  // A bare main-slot mount is the sidebar entry. Internal links carry their tab before mounting.
  function Main() {
    const intent = useRef(workbenchIntent).current;
    const [immersive, setImmersive] = useState(false);
    const [failure, setFailure] = useState("");
    useEffect(() => {
      if (workbenchIntent === intent) workbenchIntent = undefined;
      if (intent || !navigation) return;
      const nav = navigation;
      let mounted = true, started = false;
      const tryEnter = () => {
        if (!mounted || started || !nav.canEnter()) return;
        started = true;
        setImmersive(true);
        void nav.enter(true).catch(error => {
          if (mounted) setFailure("进入大肥鱼空间失败，已打开管理中心。" + String(error));
        });
      };
      window.addEventListener("dafeiyu:vizor-services-ready", tryEnter);
      tryEnter();
      return () => {
        mounted = false;
        window.removeEventListener("dafeiyu:vizor-services-ready", tryEnter);
        if (started) nav.cancelEntry();
      };
    }, []);
    if (!intent && (immersive || navigation?.canEnter()) && !failure) return h("p", { role: "status" }, "正在进入大肥鱼空间…");
    return h(Panel, { intent, failure });
  }

  function Panel({ intent, failure }: { intent?: WorkbenchIntent; failure?: string }) {
    ensureStyles();
    const [tab, setTab] = useState(intent?.tab ?? 1);
    const [initialSection, setInitialSection] = useState<SettingsTarget>(intent?.section ?? "models");
    const [settingsRevision, bumpSettings] = useState(0);
    const [savedSoul, setSavedSoul] = useState<SoulSettings | null>(null);
    function settingsChanged(saved?: SoulSettings) {
      if (saved) setSavedSoul(saved);
      bumpSettings(n => n + 1);
    }
    function selectTab(idx: number, section: SettingsTarget = "models") {
      setTarget(null);
      setInitialSection(section);
      setTab(idx);
    }
    useEffect(() => {
      openTabHook = next => {
        selectTab(next.tab, next.section);
        if (next.anchor) setTarget({ section: next.anchor });
      };
      return () => { openTabHook = null; };
    }, []);
    const panel = useRef<HTMLElement | null>(null);
    const [target, setTarget] = useState<Jump | null>(intent?.anchor ? { section: intent.anchor } : null);
    const [chatRevision, refreshChat] = useState(0);
    const opening = useRef(false);
    const [revision, refresh] = useState(0);
    const [snapshot, setSnapshot] = useState<OverviewPayload | null>(null);
    const [warnings, setWarnings] = useState<import("@dafeiyu/scheduler").DailyUsageWarning[]>([]);
    const [people, setPeople] = useState<import("@dafeiyu/contracts").RosterPerson[]>([]);
    type ActivitySnapshot = {
      phone: { ok: boolean; online: boolean; serial?: string; screen_size?: [number, number]; error?: string; last_action_at?: string | null };
      leases: { resource_key: string; task_id: string; session_id: string; expires_at: string }[];
      tasks: { task_id: string; activity_type: string; goal: string; status: string; max_steps: number; steps_used: number; result_summary: string | null; error_message: string | null; urgent_flag: boolean; created_at: string; finished_at: string | null }[];
      diaries: { diary_id: string; biz_date_bj: string; activity_type: string; task_id: string | null; title: string; summary: string; highlights: string[]; reported_to_soul: boolean; created_at: string }[];
    };
    const [activitiesData, setActivitiesData] = useState<ActivitySnapshot | null>(null);
    const [previewTick, setPreviewTick] = useState(0);
    const [frame, setFrame] = useState<{ url: string; at: string | null } | null>(null);
    const [refreshing, setRefreshing] = useState(false);
    const [previewError, setPreviewError] = useState("");
    const [frameNow, setFrameNow] = useState(Date.now());
    const previewOnline = tab === 5 && !!activitiesData?.phone.online;
    const loadingFrame = useRef(false);
    useEffect(() => {
      if (!previewOnline) { setFrame(null); setPreviewError(""); setRefreshing(false); return; }
      const abort = new AbortController();
      loadingFrame.current = true;
      setRefreshing(true);
      setPreviewError("");
      void (async () => {
        let url: string | undefined;
        try {
          const res = await fetch("/api/dafeiyu/phone/preview?fresh=1", { signal: abort.signal, cache: "no-store" });
          if (!res.ok) throw new Error("刷新失败，请检查手机连接");
          url = URL.createObjectURL(await res.blob());
          const image = new Image();
          image.src = url;
          await image.decode();
          if (!abort.signal.aborted) {
            setFrame({ url, at: res.headers.get("X-Captured-At") });
            setFrameNow(Date.now());
            url = undefined;
          }
        } catch (e) { if (!abort.signal.aborted) setPreviewError(String(e)); }
        finally {
          if (url) URL.revokeObjectURL(url);
          if (!abort.signal.aborted) { loadingFrame.current = false; setRefreshing(false); }
        }
      })();
      return () => { abort.abort(); loadingFrame.current = false; };
    }, [previewOnline, previewTick]);
    useEffect(() => {
      if (!frame) return;
      const timer = setInterval(() => setFrameNow(Date.now()), 1000);
      return () => { clearInterval(timer); URL.revokeObjectURL(frame.url); };
    }, [frame]);
    const [activityBusy, setActivityBusy] = useState(false);
    const [filter, setFilter] = useState("");
    const [rosterQuery, setRosterQuery] = useState("");
    const [rosterLoaded, setRosterLoaded] = useState<string | null>(null);
    const [fullUsage, setFullUsage] = useState(false);
    const [feedback, setFeedback] = useState<{ text: string; isError: boolean }>({ text: "", isError: false });
    const [groupFilter, setGroupFilter] = useState("all");
    const [todoBusy, setTodoBusy] = useState("");
    const [showAllDesktop, setShowAllDesktop] = useState(false);
    const [todoFilter, setTodoFilter] = useState<"all" | "mine" | "organization">("all");
    const [todoChatFilter, setTodoChatFilter] = useState("all");
    const [typeFilter, setTypeFilter] = useState("all");
    const [monitorFilter, setMonitorFilter] = useState("all");
    const [visible, setVisible] = useState(40);
    const [openCards, setOpenCards] = useState<string[]>([]);
    const [selected, setSelected] = useState(new Set<string>());
    const [policyView, setPolicyView] = useState<PolicyView>("normal");
    const trashView = policyView === "trash";
    const discoveryView = policyView === "discoveries";
    const [policyQuery, setPolicyQuery] = useState("");
    const [platformFilter, setPlatformFilter] = useState<"all" | "qq" | "wechat">("all");
    const [tierFilter, setTierFilter] = useState<"all" | "fast" | "slow" | "daily" | "archive_only">("all");

    const [windowState, setWindowState] = useState<WechatWindowState | null>(null);
    const [windowBusy, setWindowBusy] = useState(false);
    const windowRequest = useRef(0);
    const wechat = windowState ?? snapshot?.wechat_window;
    useEffect(() => {
      const abort = new AbortController();
      async function poll() {
        if (document.hidden || windowBusy) return;
        const revision = ++windowRequest.current;
        try {
          const state = await request<WechatWindowState>("wechat-window", undefined, abort.signal);
          if (!abort.signal.aborted && revision === windowRequest.current) {
            // Ignore the faster window-control tick. The scan diagnostic snapshot changes less often.
            setWindowState(old => old && old.available === state.available && old.mode === state.mode &&
              old.collector_status === state.collector_status && old.taskbar_toggle_enabled === state.taskbar_toggle_enabled &&
              old.pending_count === state.pending_count && old.pending_unverified_count === state.pending_unverified_count &&
              old.diagnostics?.scan_at === state.diagnostics?.scan_at
              ? old : state);
          }
        } catch {
          if (!abort.signal.aborted && revision === windowRequest.current) setWindowState({
            available: false, mode: "unknown", taskbar_toggle_enabled: true, collector_status: null, last_result: null });
        }
      }
      const timer = setInterval(() => void poll(), 2000);
      return () => { clearInterval(timer); abort.abort(); };
    }, [windowBusy]);

    async function moveWindow(action: string, enabled?: boolean) {
      windowRequest.current++;
      setWindowBusy(true);
      try {
        const state = await request<WechatWindowState>("wechat-window", { action, enabled });
        setWindowState(state);
        setFeedback(state.last_result === "ok" ? { text: "微信窗口设置已更新", isError: false }
          : { text: state.last_result === "window_missing" ? "未检测到接收号窗口" : "微信窗口操作失败", isError: true });
      } catch (e) { setFeedback({ text: String(e), isError: true }); }
      finally { setWindowBusy(false); }
    }
    const mode = wechat?.mode ?? "unknown";
    const windowLabel = "微信：" + ({ primary: "主屏显示", offscreen: "虚拟离屏", minimized: "已最小化",
      missing: "未检测到窗口", unknown: "状态未知" })[mode];
    function windowButton(label: string, action: string) {
      return h("button", { type: "button", className: "dfy-btn", disabled: windowBusy || !wechat?.available ||
        mode === "missing", onClick: () => void moveWindow(action) }, label);
    }

    useEffect(() => {
      if (tab === 7) return;
      const abort = new AbortController();
      void request<OverviewPayload>("overview?scope=" + scopes[tab], undefined, abort.signal)
        .then(data => { if (!abort.signal.aborted) setSnapshot(data); })
        .catch((e: Error) => { if (!abort.signal.aborted) setFeedback({ text: e.message, isError: true }); });
      return () => abort.abort();
    }, [tab, revision]);

    function jump(to: Jump) {
      if (to.scope || to.section === "policies") {
        setPolicyView(to.view ?? "normal");
        setPolicyQuery(to.scope ?? "");
        setPlatformFilter(to.platform ?? "all");
        setTypeFilter("all"); setMonitorFilter("all"); setTierFilter("all");
      }
      if (to.section === "board-todos") {
        setTodoFilter("all");
        setTodoChatFilter("all");
      }
      setTarget(to);
      setTab(to.section === "notifications" ? 5 : (to.section === "board-todos" || to.section === "board-conflicts") ? 1 : 2);
    }
    const ready = snapshot && (!snapshot.scope || snapshot.scope === scopes[tab]);
    useEffect(() => {
      const targetTab = target?.section === "notifications" ? 5 : ["board-todos", "board-conflicts", "memories", "desktop"].includes(target?.section ?? "") ? 1 : 2;
      if (!target || tab !== targetTab || !ready || !panel.current) return;
      const card = target.scope && Array.from(panel.current.querySelectorAll<HTMLElement>("details[data-scope]"))
        .find(el => el.dataset.scope === target.scope);
      const el = card || panel.current.querySelector<HTMLElement>('[data-section="' + target.section + '"]');
      if (el) {
        el.focus({ preventScroll: true });
        el.scrollIntoView({ block: "start" });
      }
      setTarget(null);
    }, [target, tab, ready]);

    useEffect(() => {
      if (tab !== 4) return;
      const abort = new AbortController();
      void request<typeof warnings>("usage-warnings", undefined, abort.signal).then(setWarnings)
        .catch(e => { if (!abort.signal.aborted) setFeedback({ text:String(e), isError:true }); });
      return () => abort.abort();
    }, [tab, revision]);

    useEffect(() => {
      if (tab !== 3) return;
      const abort = new AbortController();
      void request<typeof people>("roster?q=" + encodeURIComponent(filter), undefined, abort.signal)
        .then(rows => { if (!abort.signal.aborted) { setPeople(rows); setRosterLoaded(filter); } })
        .catch(e => { if (!abort.signal.aborted) setFeedback({ text: String(e), isError: true }); });
      return () => abort.abort();
    }, [tab, filter, revision]);

    useEffect(() => {
      if (tab !== 5) return;
      const abort = new AbortController();
      const load = () => void request<ActivitySnapshot>("activities", undefined, abort.signal)
        .then(data => {
          if (abort.signal.aborted) return;
          setActivitiesData(data);
          if (!loadingFrame.current && data.phone.online && data.tasks.some(t => t.status === "running")) setPreviewTick(n => n + 1);
        })
        .catch(e => { if (!abort.signal.aborted) setFeedback({ text: String(e), isError: true }); });
      load();
      const timer = setInterval(() => { if (!document.hidden) load(); }, 4000);
      return () => { clearInterval(timer); abort.abort(); };
    }, [tab, revision]);

    useEffect(() => {
      const timer = setInterval(() => { if (!document.hidden) refresh(n => n + 1); }, 15000);
      return () => clearInterval(timer);
    }, [tab]);
    useEffect(() => { setVisible(40); }, [policyView, typeFilter, monitorFilter, tierFilter, platformFilter, policyQuery]);

    async function save(path: string, payload: object) {
      try {
        if (path === "decisions") {
          const submitted = payload as import("@dafeiyu/contracts").OwnerDecision;
          const result = await request<import("@dafeiyu/contracts").OwnerDecisionResult>(path, payload, AbortSignal.timeout(15000));
          const matches = (fields?: Evidence["fields"]) => fields?.some(f => f.field_name === submitted.field_name &&
            sameSource(f.source_ref, submitted.source_ref) && JSON.stringify(f.value) === JSON.stringify(submitted.value));
          const board = await request<OverviewPayload>("overview?scope=board", undefined, AbortSignal.timeout(15000));
          refresh(n => n + 1);
          if (result.status !== "applied" || result.matter.matter_id !== submitted.matter_id || !matches(result.matter.fields) ||
              !matches(board.evidence.find(m => m.matter_id === submitted.matter_id)?.fields)) {
            throw new Error("决定与最新台账不一致，请重新核对");
          }
          setFeedback({ text: "已保存并核对决定", isError: false });
          return;
        }
        const value = await request<{ status?: string; imported_count?: number; candidates?: { title: string; group_id: string }[] }>(path, payload);
        const text = value.status === "ambiguous"
          ? "请选择主题域：" + value.candidates?.map(c => c.title + " · " + c.group_id).join("、")
          : value.imported_count !== undefined
            ? "已导入 " + value.imported_count + " 人"
            : path === "memory-review" ? (value.status === "confirmed" ? "已确认，等待投递回执" : "已驳回")
            : value.status === "not_found" ? "未找到对应事项" : "已保存";
        setFeedback({ text, isError: value.status === "ambiguous" || value.status === "not_found" });
        refresh(n => n + 1);
      } catch (e) {
        setFeedback({ text: String(e), isError: true });
      }
    }

    useEffect(() => {
      if (!snapshot?.policies) return;
      const eligible = new Set(snapshot.policies.filter(p =>
        policyView === "trash" ? !!p.trashed :
        policyView === "discoveries" ? !p.trashed && p.discovery_acknowledged === 0 : !p.trashed
      ).map(p => p.scope_key));
      setSelected(current => {
        const next = new Set([...current].filter(key => eligible.has(key)));
        return next.size === current.size ? current : next;
      });
    }, [snapshot, policyView]);

    async function changeTrash(keys: string[], trashed: boolean) {
      try {
        const { updated_count } = await request<{ updated_count: number }>("policy-trash", { scope_keys: keys, trashed });
        setFeedback({ text: "已" + (trashed ? "扔进" : "移出") + "垃圾桶 " + updated_count + " 个会话", isError: false });
        refresh(n => n + 1);
      } catch (e) {
        setFeedback({ text: String(e), isError: true });
      }
    }

    async function applyBatch(patch: BatchPatch) {
      try {
        const { updated_count } = await request<{ updated_count: number }>("policies-batch", { scope_keys: [...selected], patch });
        setFeedback({ text: "已批量更新 " + updated_count + " 个会话", isError: false });
        setSelected(current => new Set([...current].filter(key => !selected.has(key))));
        refresh(n => n + 1);
      } catch (e) {
        setFeedback({ text: String(e), isError: true });
      }
    }
    function selectPolicies(keys: string[], invert = false) {
      setSelected(current => {
        const next = new Set(current);
        for (const key of keys) {
          if (invert && next.has(key)) next.delete(key);
          else next.add(key);
        }
        return next;
      });
    }

    async function openMain(renew: boolean) {
      if (opening.current) return;
      opening.current = true;
      try {
        const res = await request<{ session_id: string; partial_continuity?: boolean }>("main-session", { renew });
        const suffix = res.partial_continuity ? "（部分连续性上下文未恢复，基础人格已就绪）" : "";
        setFeedback({ text: !renew ? "" : (savedSoul?.auto_inject_ledger_on_renew
          ? "已基于最新台账开启新的 Soul 对话" : "已开启新的 Soul 对话") + suffix, isError: false });
        refreshChat(n => n + 1);
        setTab(0);
      } catch (e) {
        setFeedback({ text: String(e), isError: true });
      } finally { opening.current = false; }
    }

    function form(label: string, fields: unknown[], submit: (f: FormData) => void, btnCls = "") {
      return h("form", {
        className: "dfy-form",
        onSubmit: (e: { preventDefault(): void; currentTarget: HTMLFormElement }) => {
          e.preventDefault();
          submit(new FormData(e.currentTarget));
        },
      }, ...fields, h("button", { type: "submit", className: "dfy-btn" + (btnCls ? " " + btnCls : " dfy-btn-primary dfy-btn-sm") }, label));
    }

    function renderKpis(s: OverviewPayload) {
      const agg = aggregateTokens(s.tokens);
      const activePolicies = s.policy_stats?.active ?? s.policies.filter(p => p.tier !== "archive_only" && p.allow_extract).length;
      const discoveries = s.policy_stats?.discoveries ?? s.policies.filter(p => !p.trashed && p.discovery_acknowledged === 0).length;
      const scheduledNow = s.policy_stats?.scheduled ?? s.policies.filter(p => p.scheduled_fire_at).length;
      const conflictsCount = s.board_stats?.conflicts ?? s.overview.conflicts.length;
      const gapsCount = s.inbox_health?.unread_gaps ?? s.gaps.length;
      const ds = s.model_cache.find(r => r.model === "DeepSeek");
      const rate = cacheRate(ds);

      return h("div", { className: "dfy-kpi-grid" },
        h("div", { className: "dfy-kpi" },
          h("div", { className: "dfy-kpi-label" }, "活跃事项与待办",
            conflictsCount ? badge(conflictsCount + " 冲突", "dfy-badge-err") : badge("无冲突", "dfy-badge-ok")),
          h("div", { className: "dfy-kpi-value" }, fmtInt(s.board_stats?.matters ?? s.overview.matters.length) + " / " + fmtInt(s.board_stats?.todos ?? s.board_todos.filter(t => t.status === "open").length)),
          h("div", { className: "dfy-kpi-sub" },
            "待审批复盘 " + (s.board_stats?.memories ?? s.pending_memories.length) + " 条 · 桌面提醒 " + (s.board_stats?.desktop ?? s.desktop_items.length) + " 条"),
        ),
        h("div", { className: "dfy-kpi" },
          h("div", { className: "dfy-kpi-label" }, "会话策略与采集健康",
            gapsCount ? badge(gapsCount + " 断档", "dfy-badge-err") : badge("无未读断档", "dfy-badge-ok")),
          discoveries > 0 && h("button", { type: "button", className: "dfy-badge dfy-badge-warn",
            style: { cursor: "pointer", alignSelf: "flex-start" },
            title: "查看并批量处理新发现的会话",
            onClick: () => jump({ section: "policies", view: "discoveries" }) }, discoveries + " 个新会话"),
          h("div", { className: "dfy-kpi-value" }, activePolicies + " / " + (s.policy_stats?.total ?? s.policies.length)),
          h("div", { className: "dfy-kpi-sub" },
            "已监控会话 · " + scheduledNow + " 个倒计时中 · " + s.groups.length + " 主题域"),
        ),
        h("div", { className: "dfy-kpi" },
          h("div", { className: "dfy-kpi-label" }, "今日实测用量（Flash 空闲价）",
            badge(agg.cost != null ? "¥" + agg.cost.toFixed(4) : "—", "dfy-badge-brand")),
          h("div", { className: "dfy-kpi-value" }, fmtInt(agg.settled)),
          h("div", { className: "dfy-kpi-sub" },
            "输入 " + fmtInt(agg.prompt) + " · 输出 " + fmtInt(agg.completion)),
        ),
        h("div", { className: "dfy-kpi" },
          h("div", { className: "dfy-kpi-label" }, "DeepSeek 前缀缓存命中率",
            badge(s.binding ? "ClawBot 已绑定" : "未绑定 ClawBot", s.binding ? "dfy-badge-ok" : "dfy-badge-warn")),
          h("div", { className: "dfy-kpi-value" }, fmtPct(rate)),
          h("div", { className: "dfy-bar-track" },
            h("div", { className: "dfy-bar-fill", style: { width: rate != null ? Math.min(100, Math.round(rate * 100)) + "%" : "0%" } })),
          h("div", { className: "dfy-kpi-sub" },
            ds ? "命中 " + fmtInt(ds.hits) + " / 完整输入 " + fmtInt(ds.inputs) : "暂无完整回执"),
        ),
      );
    }

    function renderBoard(s: OverviewPayload) {
      const groupName = new Map(s.groups.map(g => [g.group_id, g.name]));
      const matters = groupFilter === "all"
        ? s.overview.matters
        : s.overview.matters.filter(m => (m.group_id ?? "__none__") === groupFilter);
      const evidence = new Map(s.evidence.map(row => [row.matter_id, row]));
      const titles = new Map(s.overview.matters.map(m => [m.matter_id, m.title]));
      if (s.conflict_titles) {
        for (const [mid, title] of Object.entries(s.conflict_titles)) {
          if (!titles.has(mid)) titles.set(mid, title);
        }
      }
      const conflictMap = new Map((s.open_conflicts ?? []).map(c => [c.conflict_id, c]));
      for (const c of s.overview.conflicts) {
        if (!conflictMap.has(c.conflict_id)) conflictMap.set(c.conflict_id, c);
      }
      const boardConflicts = [...conflictMap.values()];
      const todoChats = new Map<string, string>();
      for (const item of s.board_todos) {
        const sc = item.source_context;
        const key = sc?.scope_key || sc?.conversation_name;
        if (key && sc?.conversation_name && !todoChats.has(key)) {
          const plat = sc.platform === "qq" ? "QQ" : sc.platform === "wechat" ? "微信" : sc.platform || "";
          todoChats.set(key, (plat ? plat + " · " : "") + sc.conversation_name);
        }
      }
      const activeTodoChat = todoChatFilter !== "all" && todoChats.has(todoChatFilter) ? todoChatFilter : "all";
      const todos = s.board_todos.filter(t =>
        (todoFilter === "all" || t.ownership === todoFilter) &&
        (activeTodoChat === "all" || (t.source_context?.scope_key || t.source_context?.conversation_name) === activeTodoChat),
      ).sort((a, b) => Number(b.status === "open") - Number(a.status === "open") ||
        (a.due_at ?? "9999").localeCompare(b.due_at ?? "9999"));
      function todoCard(t: typeof todos[number]) {
        const open = t.status === "open";
        const dismissed = t.status === "dismissed";
        const sc = t.source_context;
        const platLabel = sc?.platform === "qq" ? "QQ" : sc?.platform === "wechat" ? "微信" : sc?.platform || "";
        const kindLabel = sc?.conversation_type === "private" ? "私聊" : sc?.conversation_type === "group" ? "群" : "";
        const chatTag = sc ? ((platLabel + kindLabel) ? (platLabel + kindLabel + " · ") : "") + (sc.conversation_name || "未知会话") : null;
        const platCls = sc?.platform === "qq" ? "dfy-badge-qq" : sc?.platform === "wechat" ? "dfy-badge-wx" : "";
        const due = open ? dueState(t.due_at) : undefined;
        const dueText = t.due_at ? (due === "overdue" ? "已逾期 · " : due === "today" ? "今天截止 · " : "截止 ") + bj(t.due_at).replace(/^\d{4}\//, "")
          : "无截止时间";
        const excerpt = !sc?.evidence_expired && sc?.excerpt ? sc.excerpt : "";
        const longQuote = excerpt.length > 90;
        const matter = t.matter_id ? titles.get(t.matter_id) : undefined;
        const action = (key: "claim" | "complete" | "reopen" | "dismiss", label: string, extraCls = "") =>
          h("button", { type: "button", disabled: !!todoBusy, className: "dfy-btn dfy-btn-sm" + (extraCls ? " " + extraCls : ""), onClick: async () => {
            setTodoBusy(t.todo_id);
            try {
              const updated = await request<typeof t>("todo-action", { todo_id: t.todo_id, action: key });
              setSnapshot(old => old?.board_todos ? ({ ...old, board_todos: old.board_todos.map(item => item.todo_id === t.todo_id ? updated : item) }) : old);
              setFeedback({
                text: key === "claim" ? "已认领为本人" : key === "complete" ? "已标记完成" : key === "dismiss" ? "已标记为与我无关" : "已重开待办",
                isError: false,
              });
            } catch (e) { setFeedback({ text: String(e), isError: true }); }
            finally { setTodoBusy(""); refresh(n => n + 1); }
          } }, label);
        // Two compact lines: what and when, then where it came from. Overdue rows get a red edge, today's an orange one.
        return h("div", { key: t.todo_id, className: "dfy-todo", "data-todo": t.todo_id, "data-due": due, "aria-busy": todoBusy === t.todo_id },
          h("div", { className: "dfy-todo-line" },
            badge(t.ownership === "mine" ? "本人" : t.assignee_name ? "提及 · " + t.assignee_name : "未明确归属",
              t.ownership === "mine" ? "dfy-badge-brand" : "dfy-badge-warn"),
            t.priority === "high" && badge("要紧", "dfy-badge-err"),
            !open && badge(dismissed ? "与我无关" : "已完成", dismissed ? "" : "dfy-badge-ok"),
            h("span", { className: "dfy-todo-title", title: t.title }, t.title),
            h("span", { className: "dfy-todo-due", title: t.due_at ? "截止 " + bj(t.due_at) + " 北京时间" : "不设定时提醒" }, dueText)),
          (sc || matter) && h("div", { className: "dfy-todo-line dfy-todo-line2" },
            chatTag && badge(chatTag, platCls),
            sc && h("span", { className: "dfy-todo-speaker" }, "发言人：" + (sc.sender_name || "未识别")),
            sc?.occurred_at && h("span", null, bj(sc.occurred_at).replace(/^\d{4}\//, "")),
            matter && h("span", null, "· " + matter),
            sc?.evidence_expired ? h("span", { className: "dfy-todo-excerpt" }, "原消息已过留存期，无法回看原话")
              : excerpt && !longQuote && h("span", { className: "dfy-todo-excerpt", title: excerpt }, "原话：“" + excerpt + "”")),
          longQuote && h("details", { className: "dfy-todo-quote" },
            h("summary", null, "原话：“" + excerpt.slice(0, 88) + "…” ▾"),
            h("div", { style: { marginTop: "4px", whiteSpace: "pre-wrap" } }, excerpt)),
          h("div", { className: "dfy-actions" },
            open && t.ownership !== "mine" && action("claim", "认领为本人"),
            open && action("complete", "标记完成"),
            open && action("dismiss", "与我无关", "dfy-btn-ghost"),
            !open && action("reopen", dismissed ? "恢复待办" : "重开")));
      }
      function matterCard(m: typeof matters[number]) {
        const row = evidence.get(m.matter_id);
        const cancelled = m.status === "cancelled";
        const schedule = row?.fields.filter(f => ["date","time","entry_time","start_time","location"].includes(f.field_name)) ?? [];
        const moved = m.schedule_status === "rescheduled" || schedule.some(f => row?.history.some(old =>
          old.intent === "reschedule" && old.field_name === f.field_name && sameSource(f.source_ref, old.source_ref)));
        const status = cancelled ? "已取消" : moved ? "最新改期" : labels[m.status]!;
        const current = schedule.map(f => labels[f.field_name] + " " + displayValue(f.value)).join(" · ");
        const cleanSummary = m.summary
          ? displayValue(m.summary.replace(/\b(status|date|start_time|entry_time|location|deadline|time)\s+/g, (_, k: string) => (labels[k] ?? k) + " "))
          : "";
        return h("details", { key: m.matter_id, className: "dfy-details", "data-matter": m.matter_id },
          h("summary", { className: "dfy-summary" },
            h("span", { className: "dfy-summary-main" }, badge(status, cancelled ? "dfy-badge-err" : moved ? "dfy-badge-warn" : "dfy-badge-ok"), m.title),
            m.group_id && badge(groupName.get(m.group_id) ?? m.group_id, "dfy-badge-brand"),
            moved && !cancelled && h("span", { className: "dfy-summary-meta" }, current)),
          h("div", { className: "dfy-details-body" },
            h("strong", null, cancelled ? "已取消，以下安排仅供回查" : status, current && " · " + current),
            cleanSummary && h("p", { className: "dfy-muted", style: { margin: 0 } }, cleanSummary),
            ...(row?.fields ?? []).filter(f => !schedule.includes(f) && f.field_name !== "status").map(f =>
              h("div", { key: f.field_name }, (labels[f.field_name] ?? f.field_name) + " · " + displayValue(f.value))),
            !cleanSummary && !row?.fields.length && h("p", { className: "dfy-muted" }, "暂无摘要")));
      }
      const open = todos.filter(t => t.status === "open");
      const done = todos.filter(t => t.status !== "open" && t.status !== "dismissed");
      const dismissed = todos.filter(t => t.status === "dismissed");
      const orderedDesktop = [...s.desktop_items].sort((a, b) => Number(Boolean(a.read_at)) - Number(Boolean(b.read_at)));
      const visibleDesktop = showAllDesktop ? orderedDesktop : orderedDesktop.slice(0, 12);
      return [
        // Conflicts stay pinned on top. Without any, a single green line keeps the jump target.
        boardConflicts.length > 0
          ? h("section", { key: "conflicts", className: "dfy-section dfy-section-warn", "data-section": "board-conflicts", tabIndex: -1 },
            h("div", { className: "dfy-section-head" },
              h("h3", { className: "dfy-h3" }, "待确认冲突", badge(boardConflicts.length + " 项需拍板", "dfy-badge-warn")),
              h("p", { className: "dfy-muted" }, "选用候选值后仍可编辑，确认决定后才会更新台账"),
            ),
            h("div", { className: "dfy-stack" }, ...boardConflicts.map(c => h(ConflictCard, {
              key: JSON.stringify([c.conflict_id, c.source_refs]), conflict: c, evidence: evidence.get(c.matter_id), title: titles.get(c.matter_id), save,
            }))))
          : h("section", { key: "conflicts", className: "dfy-okbar", "data-section": "board-conflicts", tabIndex: -1 },
            h("h3", { className: "dfy-h3" }, "待确认冲突"),
            h("span", { className: "dfy-dot", "data-tone": "ok" }, "0 项"),
            h("span", { className: "dfy-muted" }, "所有已识别事项均无未决冲突")),

        // Matters and to-dos side by side at 5:7.
        h("div", { key: "board-main", className: "dfy-board-main" },
          h("section", { className: "dfy-section" },
            h("div", { className: "dfy-section-head" },
              h("h3", { className: "dfy-h3" }, "活动", badge(String(matters.length), "dfy-badge-brand")),
              s.groups.length > 0 && h("div", { className: "dfy-pills" },
                h("button", {
                  type: "button", className: "dfy-pill" + (groupFilter === "all" ? " dfy-pill-active" : ""),
                  onClick: () => setGroupFilter("all"),
                }, "全部"),
                ...s.groups.map(g => h("button", {
                  key: g.group_id, type: "button",
                  className: "dfy-pill" + (groupFilter === g.group_id ? " dfy-pill-active" : ""),
                  onClick: () => setGroupFilter(g.group_id),
                }, g.name)),
              ),
            ),
            matters.length
              ? h("div", { className: "dfy-stack" }, ...matters.map(matterCard))
              : h("p", { className: "dfy-empty" }, "当前筛选下暂无活动事项"),
          ),

          h("section", { className: "dfy-section", "data-section": "board-todos", tabIndex: -1 },
            h("div", { className: "dfy-section-head" },
              h("h3", { className: "dfy-h3" }, "待办", badge(String(open.length) + " 待办", "dfy-badge-brand")),
              h("div", { className: "dfy-actions" },
                h("div", { className: "dfy-pills dfy-seg" },
                  ...([["all", "全部"], ["mine", "本人"], ["organization", "待确认·他人"]] as const).map(([k, lbl]) =>
                    h("button", {
                      key: k, type: "button",
                      className: "dfy-pill" + (todoFilter === k ? " dfy-pill-active" : ""),
                      onClick: () => setTodoFilter(k),
                    }, lbl)),
                ),
                todoChats.size > 1 && h("select", {
                  className: "dfy-select", "aria-label": "按来源群筛选待办", value: activeTodoChat,
                  onChange: (e: { currentTarget: HTMLSelectElement }) => setTodoChatFilter(e.currentTarget.value),
                },
                  h("option", { value: "all" }, "全部来源群/私聊"),
                  ...[...todoChats.entries()].map(([k, lbl]) => h("option", { key: k, value: k }, lbl)),
                ),
              ),
            ),
            todos.length
              ? h("div", { className: "dfy-todo-list" },
                ...(open.length ? open.map(todoCard) : [h("p", { key: "no-open", className: "dfy-muted", style: { padding: "6px 10px" } }, "当前筛选下暂无待处理待办")]),
                done.length > 0 && h("details", { className: "dfy-details dfy-todo-group" },
                  h("summary", { className: "dfy-summary" }, "已完成 " + done.length + " 项 · 展开可重开"),
                  h("div", { className: "dfy-details-body", style: { padding: 0, gap: 0 } }, ...done.map(todoCard))),
                dismissed.length > 0 && h("details", { className: "dfy-details dfy-todo-group" },
                  h("summary", { className: "dfy-summary" }, "与我无关 / 已忽略 " + dismissed.length + " 项 · 展开可恢复"),
                  h("div", { className: "dfy-details-body", style: { padding: 0, gap: 0 } }, ...dismissed.map(todoCard))))
              : h("p", { className: "dfy-empty" }, "暂无待办事项"),
          ),
        ),

        // Bottom row: memory approval and a compact desktop notification list.
        h("div", { key: "board-bottom", className: "dfy-grid-2" },
          h("section", { className: "dfy-section", tabIndex: -1, "data-section": "memories" },
            h("div", { className: "dfy-section-head" },
              h("h3", { className: "dfy-h3" }, "复盘记忆审批", badge(String(s.pending_memories.length), s.pending_memories.length ? "dfy-badge-warn" : "")),
              h("p", { className: "dfy-muted" }, "仅经你确认的复盘才会写入精选记忆库"),
            ),
            s.pending_memories.length
              ? h("div", { className: "dfy-stack" }, ...s.pending_memories.map(m => h("div", { key: m.candidate_id, className: "dfy-card" },
                h("div", null, m.content),
                h("div", { className: "dfy-actions" },
                  btn("确认", () => void save("memory-review", { action: "confirm", candidate_id: m.candidate_id }), "dfy-btn-sm dfy-btn-ok"),
                  btn("驳回", () => void save("memory-review", { action: "reject", candidate_id: m.candidate_id }), "dfy-btn-sm dfy-btn-danger"),
                ),
              )))
              : h("p", { className: "dfy-empty" }, "暂无待审批复盘记忆"),
            ...s.reviewed_memories.map(m => {
              const state = m.status === "rejected" ? "已驳回" : ({
                upserted: "已入库", deleted: "已撤销", pending_delete: "撤销中", failed_delete: "撤销失败", failed_upsert: "投递失败",
              } as Record<string,string>)[m.remote_status ?? ""] ?? "已确认 · 投递中";
              return h("div", { key: m.candidate_id, className: "dfy-summary-meta" },
                badge(state, state === "已入库" ? "dfy-badge-ok" : "dfy-badge-warn"), m.title, bj(m.decided_at));
            }),
          ),

          h("section", { className: "dfy-section", tabIndex: -1, "data-section": "desktop" },
            h("div", { className: "dfy-section-head" },
              h("h3", { className: "dfy-h3" }, "桌面通知", badge(String(s.desktop_items.length))),
              h("p", { className: "dfy-muted" }, "最近推送至桌面的紧急提醒"),
            ),
            s.desktop_items.length
              ? h("div", { className: "dfy-notice-list" },
                ...visibleDesktop.map((item, i) => h("div", { key: item.item_id ?? i, className: "dfy-notice-row",
                  "data-desktop-item": item.event_id ?? String(i), "data-read": !!item.read_at },
                  item.title && h("strong", null, item.title),
                  h("p", { title: item.body }, item.body),
                  item.created_at && h("small", null, bj(item.created_at)),
                  item.read_at
                    ? h("span", { className: "dfy-dot", "data-tone": "ok" }, "已读")
                    : (item.event_id && item.version != null
                      ? h("button", { type: "button", className: "dfy-btn dfy-btn-sm dfy-btn-ghost", "data-desktop-read": item.event_id,
                        onClick: () => void save("desktop/read", { event_id: item.event_id, version: item.version }) }, "标为已读")
                      : h("span", { className: "dfy-dot", "data-tone": "warn" }, "未读")),
                )),
                orderedDesktop.length > 12 && h("div", { className: "dfy-actions", style: { paddingTop: "6px" } },
                  btn(showAllDesktop ? "收起较早通知" : "展开全部 " + orderedDesktop.length + " 条通知",
                    () => setShowAllDesktop(v => !v), "dfy-btn-sm dfy-btn-ghost")))
              : h("p", { className: "dfy-empty" }, "暂无桌面通知记录"),
          ),
        ),
      ].filter(Boolean);
    }

    function renderPolicies(s: OverviewPayload) {
      const groupMap = new Map(s.groups.map(g => [g.group_id, g.name]));
      const q = policyQuery.trim().toLowerCase();
      const trashCount = s.policies.filter(p => p.trashed).length;
      const discoveries = s.policies.filter(p => !p.trashed && p.discovery_acknowledged === 0);
      const viewCount = trashView ? trashCount : discoveryView ? discoveries.length : s.policies.length - trashCount;
      function switchView(next: PolicyView) {
        if (next === policyView) return;
        setPolicyView(next);
        setSelected(new Set());
        setPolicyQuery("");
        setPlatformFilter("all");
        setTypeFilter("all");
        setMonitorFilter("all");
        setTierFilter("all");
      }
      const filteredPolicies = s.policies.filter(p => {
        if (trashView ? !p.trashed : discoveryView ? (!!p.trashed || p.discovery_acknowledged !== 0) : !!p.trashed) return false;
        if (typeFilter !== "all" && p.conversation_type !== typeFilter) return false;
        if (monitorFilter !== "all" && monitored(p) !== (monitorFilter === "on")) return false;
        if (platformFilter !== "all" && p.platform !== platformFilter) return false;
        if (tierFilter === "fast" && p.tier !== "5m" && p.tier !== "10m") return false;
        if (tierFilter === "slow" && p.tier !== "30m" && p.tier !== "3h") return false;
        if (tierFilter === "daily" && p.tier !== "daily") return false;
        if (tierFilter === "archive_only" && p.tier !== "archive_only") return false;
        if (q && !(p.display_name.toLowerCase().includes(q) || p.scope_key.toLowerCase().includes(q) ||
          p.group_ids.some(id => (groupMap.get(id) ?? "").toLowerCase().includes(q)))) return false;
        return true;
      });

      const visibleKeys = new Set(filteredPolicies.map(p => p.scope_key));
      const targets = s.policies.filter(p => selected.has(p.scope_key));
      const outside = targets.filter(p => !visibleKeys.has(p.scope_key)).length;
      const names = new Map(s.policies.map(p => [p.scope_key, p.display_name]));
      const reasons: Record<string,string> = { onebot_6201_disconnected: "QQ 主号连接中断", no_screen_overlap: "画面衔接断开", collector_pause: "采集暂停空窗",
        window_unavailable: "采集窗口不可用", sleep_gap: "设备休眠空窗", disconnect: "连接中断",
        connection_lost: "连接中断", collector_restart: "采集器重启", ocr_failed: "画面识别失败" };
      const gaps = Map.groupBy(s.gaps, g => JSON.stringify([g.platform, g.account_id, g.scope_key, g.reason]));
      const normalBudget = s.default_token_limits?.normal ?? 15000;
      const importantBudget = s.default_token_limits?.important ?? 30000;

      function applyPreset(p: import("@dafeiyu/contracts").ConversationPolicy, preset: "important" | "normal" | "daily" | "archive") {
        const map = {
          important: { tier: "5m", delay_s: 300, daily_run_hhmm: null, daily_token_limit: importantBudget, allow_extract: true },
          normal: { tier: "30m", delay_s: 1800, daily_run_hhmm: null, daily_token_limit: normalBudget, allow_extract: true },
          daily: { tier: "daily", delay_s: 0, daily_run_hhmm: "21:30", daily_token_limit: normalBudget, allow_extract: true },
          archive: { tier: "archive_only", delay_s: 0, daily_run_hhmm: null, daily_token_limit: p.daily_token_limit, allow_extract: false },
        }[preset];
        void save("policy", { ...p, ...map });
      }

      function pills(options: string[][], value: string, change: (v: string) => void) {
        return h("div", { className: "dfy-pills dfy-seg" }, ...options.map(([k,label]) =>
          h("button", { key:k, type:"button", "aria-pressed": value === k, className: "dfy-pill" +
            (value === k ? " dfy-pill-active" : ""), onClick: () => change(k) }, label)));
      }
      const discoverySection = policyView === "normal" && discoveries.length > 0 && h("section", { key:"discoveries", className:"dfy-section dfy-section-compact dfy-section-warn" },
          h("div", { className:"dfy-section-head" },
            h("h3", { className:"dfy-h3" }, "新发现会话", badge(String(discoveries.length))),
            btn("进入待处理视图批量管理", () => jump({ section: "policies", view: "discoveries" }), "dfy-btn-sm")),
          ...discoveries.map(p => h("div", { key:p.scope_key, className:"dfy-section-head" },
            h("span", { className:"dfy-summary-main" }, typeBadge(p), p.display_name, "接收账号 " + p.account_id,
              badge(monitored(p) ? "监控中" : "仅归档 · 0 Token")),
            h("div", { className:"dfy-actions" },
              btn("已知晓", () => void save("policy-ack", { scope_key:p.scope_key })),
              !monitored(p) && btn("开启监控", () => void save("policy-monitor", { scope_key:p.scope_key, enabled:true })),
              btn("扔进垃圾桶", () => void changeTrash([p.scope_key], true))))));
      // Gap groups stay direct children of this section, never inside a folding wrapper.
      const gapSection = h("section", { key: "gaps", tabIndex: -1, "data-section":"gaps", className: "dfy-section dfy-section-compact" + (s.gaps.length ? " dfy-section-alert" : "") },
          h("div", { className: "dfy-section-head" },
            h("h3", { className: "dfy-h3" }, "采集断档"),
            h("div", { className: "dfy-actions" },
              s.gaps.length ? badge(gaps.size + " 组 · " + s.gaps.length + " 条告警", "dfy-badge-err") : h("span", { className: "dfy-dot", "data-tone": "ok" }, "无未读断档"),
              s.gaps.length > 0 && btn("全部已阅", () => void save("gaps-ack", { all: true }), "dfy-btn-sm"),
            ),
          ),
          h("p", { className: "dfy-muted" }, "以下均为北京时间。已阅只收起告警，不能证明采集已恢复或消息已补齐。"),
          wechat?.pending_count == null ? badge("微信待传状态未知", "dfy-badge-warn")
            : wechat.pending_count > 0 && h("div", { className: "dfy-card" },
              badge("微信待传 " + wechat.pending_count, "dfy-badge-warn"),
              " 消息尚未确认入库。" + (wechat.pending_unverified_count ? "其中 " + wechat.pending_unverified_count + " 条因免打扰状态待核实而挂起。" : "")),
          ...[...gaps].map(([key, rows]) => {
            const sorted = rows.sort((a,b) => b.gap_end_at.localeCompare(a.gap_end_at));
            const g = sorted[0]!;
            const name = g.scope_key ? names.get(g.scope_key) ?? g.scope_key : g.account_id;
            return h("details", { key, className: "dfy-details" },
              h("summary", { className: "dfy-summary" },
                h("strong", { style: { color: "#c03932" } }, "断档 · " + name + " · " + (reasons[g.reason] ?? "采集中断，原因待核对")),
                badge(sorted.length + " 次", "dfy-badge-err"), "最近 " + bj(g.gap_end_at)),
              h("div", { className: "dfy-details-body" },
                h("div", { className: "dfy-actions" }, (g.platform === "wechat" ? "微信" : "QQ") + " · 接收账号 " + g.account_id,
                  sorted.length > 1 && btn("本组已阅", () => void save("gaps-ack", { gap_ids: sorted.map(row => row.gap_id) }))),
                ...sorted.map(row => h("div", { key: row.gap_id, className: "dfy-actions" },
                  bj(row.gap_start_at) + " 至 " + bj(row.gap_end_at),
                  btn("已阅", () => void save("gaps-ack", { gap_id: row.gap_id }), "dfy-btn-sm")))));
          }),
        );
      const backlogSection = s.backlog.length > 0 && h("section", { key: "backlog", className: "dfy-section dfy-section-compact dfy-section-warn" },
          h("div", { className: "dfy-section-head" },
            h("h3", { className: "dfy-h3" }, "积压治理", badge(s.backlog.length + " 个会话待处理", "dfy-badge-warn")),
            h("p", { className: "dfy-muted" }, "高积压或预算耗尽暂停时可临时扩容、快进跳过或转仅归档"),
          ),
          h("div", { className: "dfy-stack" }, ...s.backlog.map(a => h("div", { key: a.scope_key, className: "dfy-card" },
            h("div", { className: "dfy-summary-main" }, badge(a.backlog_count + " 条积压", "dfy-badge-warn"), a.scope_key),
            form("执行", [
              fieldSelect("action", "动作", [["boost_budget", "追加预算"], ["fast_forward", "快进跳过"], ["archive_only", "转为仅归档"]]),
              fieldInput("extra", "增加预算", "1000"),
            ], f => void save("backlog-action", { scope_key: a.scope_key, action: f.get("action"), extra_tokens: Number(f.get("extra")) })),
          ))),
        );
      const windowSection = h("section", { key: "wechat-window", tabIndex: -1, "data-section":"wechat", className: "dfy-section", "aria-label": "微信窗口控制" },
          h("div", { className: "dfy-section-head" },
            h("h3", { className: "dfy-h3" }, "微信窗口", badge(windowLabel)),
            wechat?.collector_status === "receiver_not_found" && badge("等待接收号", "dfy-badge-warn")),
          h(WechatDiagnostics, { wechat, health: s.inbox_health }),
          h("div", { className: "dfy-actions" }, windowButton("拉到主屏", "to_primary"),
            windowButton("移到虚拟离屏", "to_offscreen"),
            h("label", null, h("input", { type: "checkbox", checked: wechat?.taskbar_toggle_enabled ?? true,
              disabled: windowBusy || !wechat?.available, onChange: (e: { currentTarget: HTMLInputElement }) =>
                void moveWindow("set_taskbar_toggle", e.currentTarget.checked) }), "点击任务栏自动切换主屏/离屏")));
      const groupSection = h("section", { key: "groups", className: "dfy-section" },
          h("div", { className: "dfy-section-head" },
            h("h3", { className: "dfy-h3" }, "主题域", badge(String(s.groups.length))),
            h("p", { className: "dfy-muted" }, "一个会话可关联多个专题。统筹按每个事项的内容归类。"),
          ),
          s.groups.length
            ? h("div", { className: "dfy-group-grid" }, ...s.groups.map(g => h("div", { key: g.group_id, className: "dfy-card" },
              h("div", { className: "dfy-section-head" },
                h("strong", null, g.name),
                badge(g.topic_kind, "dfy-badge-brand"),
              ),
              h("div", { className: "dfy-section-head" },
                h("span", { className: "dfy-dot", "data-tone": g.board_enabled ? "ok" : undefined }, g.board_enabled ? "大黑板已开启" : "大黑板已关闭"),
                btn(g.board_enabled ? "关闭大黑板" : "开启大黑板", () => void save("group", { ...g, board_enabled: !g.board_enabled }), "dfy-btn-sm dfy-btn-ghost"),
              ),
            )))
            : h("p", { className: "dfy-empty" }, "暂未创建主题域（如社团、课程、科研、工作）"),
          form("新增主题域", [
            fieldInput("name", "主题域名称", "", true, "例如：三创茶艺协会"),
            fieldInput("kind", "类型", "", true, "社团 / 课程 / 项目"),
          ], f => void save("group", {
            group_id: "gp_" + crypto.randomUUID(), name: f.get("name"), topic_kind: f.get("kind"), board_enabled: true, description: null,
          })),
        );
      return [
        // Compact pending zone on top, the session list in the middle, window and topic domains side by side below.
        h("div", { key: "pending", className: "dfy-pending-zone" }, discoverySection, gapSection, backlogSection),

        h("section", { key: "policies", tabIndex: -1, "data-section":"policies", className: "dfy-section" },
          h("div", { className: "dfy-section-head" },
            h("h3", { className: "dfy-h3" }, "会话策略与倒计时", badge(filteredPolicies.length + " / " + viewCount)),
            h("p", { className: "dfy-muted" }, "按名称、平台或监控状态查找会话"),
          ),
          h("div", { className: "dfy-toolbar-2" },
            h("div", { className: "dfy-toolbar-row" },
              h("div", { className: "dfy-pills dfy-seg", role: "group", "aria-label": "会话列表视图" },
                h("button", { key: "normal", type: "button", "aria-pressed": policyView === "normal",
                  className: "dfy-pill" + (policyView === "normal" ? " dfy-pill-active" : ""), onClick: () => switchView("normal") },
                  "正常列表 (" + (s.policies.length - trashCount) + ")"),
                h("button", { key: "discoveries", type: "button", "aria-pressed": discoveryView,
                  className: "dfy-pill" + (discoveryView ? " dfy-pill-active" : ""), onClick: () => switchView("discoveries") },
                  "待处理新发现 (" + discoveries.length + ")"),
                h("button", { key: "trash", type: "button", "aria-pressed": trashView,
                  className: "dfy-pill" + (trashView ? " dfy-pill-active" : ""), onClick: () => switchView("trash") },
                  h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
                    strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, style: { verticalAlign: "middle", marginRight: 4 } },
                    h("path", { d: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" })),
                  "垃圾桶 (" + trashCount + ")")),
              h("input", {
                className: "dfy-input dfy-search-input", type: "search", value: policyQuery,
                placeholder: "搜索名称、会话编号或主题域…",
                onChange: (e: { currentTarget: HTMLInputElement }) => setPolicyQuery(e.currentTarget.value),
              })),
            h("div", { className: "dfy-toolbar-row" },
              pills([["all","全部"],["group","群聊"],["private","私聊"]], typeFilter, setTypeFilter),
              !trashView && pills([["all","全部状态"],["on","监控中"],["off","未监控"]], monitorFilter, setMonitorFilter),
              h("div", { className: "dfy-pills dfy-seg" },
                ...([["all", "全平台"], ["qq", "QQ"], ["wechat", "微信"]] as const).map(([k, lbl]) =>
                  h("button", {
                    key: k, type: "button",
                    className: "dfy-pill" + (platformFilter === k ? " dfy-pill-active" : ""),
                    onClick: () => setPlatformFilter(k),
                  }, lbl)),
              ),
              !trashView && h("div", { className: "dfy-pills dfy-seg" },
                ...([["all", "全部档位"], ["fast", "高频 5m/10m"], ["slow", "常规 30m/3h"], ["daily", "每日定时"], ["archive_only", "仅归档"]] as const).map(([k, lbl]) =>
                  h("button", {
                    key: k, type: "button",
                    className: "dfy-pill" + (tierFilter === k ? " dfy-pill-active" : ""),
                    onClick: () => setTierFilter(k),
                  }, lbl)),
              ))),
          discoveryView && h("p", { className: "dfy-card" }, "这里集中列出所有新发现、尚未分类的微信与 QQ 会话（默认仅归档、0 Token）。可单条处理或勾选后批量开启监控、标记已知晓，或扔进垃圾桶（微信会话将自动同步至采集黑名单，不再点击扫描）。"),
          trashView && h("p", { className: "dfy-card" }, "垃圾桶内不监控、不提醒，微信会话同步加入采集黑名单不再点击扫描。移出后保持仅归档并自动解除微信黑名单，已有积压不会清空，重新开启监控后按所选档位处理。"),
          h("div", { className: "dfy-actions dfy-batchbar", "data-active": selected.size > 0 },
            btn("全选当前筛选（" + filteredPolicies.length + "）", () => selectPolicies(filteredPolicies.map(p => p.scope_key)), "dfy-btn-sm"),
            btn("反选", () => selectPolicies(filteredPolicies.map(p => p.scope_key), true), "dfy-btn-sm dfy-btn-ghost"),
            btn("清空选择", () => setSelected(new Set()), "dfy-btn-sm dfy-btn-ghost"),
            discoveryView && selected.size > 0 && btn("批量开启监控（已选 " + selected.size + "）",
              () => void applyBatch({ monitoring: "enable", discovery_acknowledged: true }), "dfy-btn-sm dfy-btn-ok"),
            discoveryView && selected.size > 0 && btn("批量标记已知晓（已选 " + selected.size + "）",
              () => void applyBatch({ discovery_acknowledged: true }), "dfy-btn-sm"),
            selected.size > 0 && btn((trashView ? "批量移出垃圾桶" : "扔进垃圾桶") + "（已选 " + selected.size + "）",
              () => void changeTrash([...selected], !trashView), "dfy-btn-sm dfy-btn-primary"),
            badge("已选 " + selected.size + " 项", "dfy-badge-brand")),
          targets.length > 0 && h("div", { className: "dfy-selected", "aria-label": "批量操作目标" },
            h("strong", null, "即将操作 " + targets.length + " 个会话 · 当前筛选外 " + outside + " 个"),
            ...targets.map(p => h("div", { key: p.scope_key },
              !visibleKeys.has(p.scope_key) && badge("筛选外", "dfy-badge-warn"), typeBadge(p), " " + p.display_name + " · " +
                p.conversation_id + " · 接收账号 " + p.account_id + " · 积压 " + p.backlog_count,
              btn("取消选择", () => selectPolicies([p.scope_key], true), "dfy-btn-ghost dfy-btn-sm")))),
          !trashView && selected.size > 0 && h(BatchPolicyForm, { count: selected.size, groups: s.groups, normal: normalBudget, important: importantBudget, apply: applyBatch }),
          filteredPolicies.length
            ? h("div", { className: "dfy-stack" }, ...filteredPolicies.slice(0, visible).map(p => h("details", {
              key: p.scope_key, tabIndex: -1, className: "dfy-details", "data-scope": p.scope_key,
              onToggle: (e: {currentTarget: HTMLDetailsElement}) => {
                const open = e.currentTarget.open;
                setOpenCards(old => old.includes(p.scope_key) === open ? old : open ? [...old,p.scope_key] : old.filter(k => k !== p.scope_key));
              } },
              h("summary", { className: "dfy-summary dfy-policy-summary" },
                h("span", { className: "dfy-summary-main" },
                  h("input", { type: "checkbox", "aria-label": "选择 " + p.display_name, checked: selected.has(p.scope_key),
                    onClick: (e: Event) => e.stopPropagation(), onChange: () => selectPolicies([p.scope_key], true) }),
                  typeBadge(p), badge("接收账号 " + p.account_id),
                  h("span", { className: "dfy-policy-name" }, h("strong", null, p.display_name), p.display_name !== p.conversation_id &&
                    h("small", { className: "dfy-muted", style: {display:"block",fontFamily:"var(--dfy-mono)"} }, p.conversation_id)),
                  p.group_ids.length ? p.group_ids.map(id => h("span", { key: id }, badge(groupMap.get(id) ?? id, "dfy-badge-brand"))) : badge("无关联专题"),
                  p.alias_of_scope_key && badge("已合并别名", "dfy-badge-warn"),
                ),
                h("span", { className: "dfy-summary-meta" },
                  badge(tierLabels[p.tier] ?? p.tier, p.tier === "archive_only" ? "" : p.tier === "5m" || p.tier === "10m" ? "dfy-badge-ok" : "dfy-badge-brand"),
                  p.trashed ? badge("已扔进垃圾桶") : badge(monitored(p) ? "监控中" : "未监控", monitored(p) ? "dfy-badge-ok" : ""),
                  !p.trashed && discoveryView && h("button", { type: "button", className: "dfy-btn dfy-btn-sm", onClick: (e: Event) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void save("policy-ack", { scope_key: p.scope_key });
                  } }, "标记已知晓"),
                  !p.trashed && btn(monitored(p) ? "关闭监控" : "开启监控", () =>
                    void save("policy-monitor", { scope_key:p.scope_key, enabled:!monitored(p) }), "dfy-btn-sm"),
                  h("button", { type: "button", className: "dfy-btn dfy-btn-sm", onClick: (e: Event) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void changeTrash([p.scope_key], !p.trashed);
                  }, title: p.trashed ? "移出后保持仅归档，积压在开启监控后处理" : undefined }, p.trashed ? "移出垃圾桶" : "扔进垃圾桶"),
                  badge("预算 " + (p.daily_token_limit === null ? "无上限" : fmtInt(p.daily_token_limit))),
                  p.backlog_count > 0 && badge("积压 " + p.backlog_count, "dfy-badge-warn"),
                  p.scheduled_fire_at ? h(Countdown, { at: p.scheduled_fire_at }) : h("span", { className: "dfy-muted" }, "无待处理窗口"),
                ),
              ),
              p.trashed && h("div", { className: "dfy-details-body" }, "移入时间 · " + bj(p.trashed_at) + " 北京时间"),
              !p.trashed && openCards.includes(p.scope_key) && h("div", { className: "dfy-details-body" },
                h("div", { className: "dfy-actions" },
                  h("span", { className: "dfy-muted" }, "一键快捷配置："),
                  btn("重要会话（5m · " + importantBudget + "）", () => applyPreset(p, "important"), "dfy-btn-sm dfy-btn-ghost"),
                  btn("普通会话（30m · " + normalBudget + "）", () => applyPreset(p, "normal"), "dfy-btn-sm dfy-btn-ghost"),
                  btn("闲聊省钱（每日 21:30）", () => applyPreset(p, "daily"), "dfy-btn-sm dfy-btn-ghost"),
                  monitored(p) && btn("仅归档（0 Token）", () => applyPreset(p, "archive"), "dfy-btn-sm dfy-btn-ghost"),
                ),
                h(PolicyForm, { key:p.policy_version, p, groups:s.groups, save, normal:normalBudget, important:importantBudget }),
                form("保存改名或合并", [
                  fieldInput("name", "显示名称/备注", p.display_name),
                  fieldSelect("alias", "合并至", [
                    ["", "独立会话视图"],
                    ...s.policies.filter(t => !t.trashed && t.scope_key !== p.scope_key && t.platform === p.platform && t.account_id === p.account_id && t.conversation_type === p.conversation_type).map(t => [t.scope_key, t.display_name] as [string, string]),
                  ], p.alias_of_scope_key ?? ""),
                ], f => void save("alias", {
                  scope_key: p.scope_key, display_name: f.get("name"), alias_of_scope_key: f.get("alias") || null,
                }), "dfy-btn-sm"),
              ),
            )))
            : h("p", { className: "dfy-empty" }, discoveryView && !policyQuery && platformFilter === "all" && typeFilter === "all" && monitorFilter === "all" && tierFilter === "all"
              ? "当前没有待处理的新发现会话，后续新群或新私聊收到首条消息时会自动出现在这里"
              : "没有匹配当前筛选条件的会话"),
          visible < filteredPolicies.length && btn("显示更多", () => setVisible(n => n + 40)),
        ),
        h("div", { key: "bottom", className: "dfy-grid-2" }, windowSection, groupSection),
      ].filter(Boolean);
    }

    function renderRoster() {
      return [
        h("section", { key: "roster-list", className: "dfy-section" },
          h("div", { className: "dfy-section-head" },
            h("h3", { className: "dfy-h3" }, "人员名册", badge(people.length + " 人")),
            form("查询", [h("label", { className: "dfy-field" }, "姓名或组织", h("input", {
              className: "dfy-input", name: "q", value: rosterQuery, placeholder: "输入姓名或社团/课程",
              onChange: (e: { currentTarget: HTMLInputElement }) => setRosterQuery(e.currentTarget.value),
            }))], () => setFilter(rosterQuery.trim())),
          ),
          filter && h("div", { className: "dfy-actions" }, "搜索「" + filter + "」",
            btn("清空搜索", () => { setRosterQuery(""); setFilter(""); }, "dfy-btn-sm")),
          rosterLoaded !== filter ? h("p", { className: "dfy-muted" }, "正在查询名册…") : people.length
            ? h("div", { className: "dfy-roster-grid" }, ...people.map(p => h("details", { key: p.person_id, className: "dfy-details" },
              h("summary", { className: "dfy-summary" },
                h("span", { className: "dfy-summary-main" },
                  p.display_name,
                  p.is_owner && badge("本人", "dfy-badge-ok"),
                ),
                p.identities?.some(i => !i.confirmed) && badge("来源未确认", "dfy-badge-warn"),
                badge(p.org_name || "未分组", "dfy-badge-brand"),
              ),
              h("div", { className: "dfy-details-body" },
                h("div", { className: "dfy-pills" },
                  ...(p.identities?.length
                    ? p.identities.map((i, idx) => h("span", { key: idx, className: "dfy-badge " + (i.platform === "qq" ? "dfy-badge-qq" : "dfy-badge-wx") },
                      (i.platform === "wechat" ? "微信" : "QQ") + " · " + i.external_sender_id + (i.confirmed ? " · 已确认" : " · 来源未确认"),
                      !i.confirmed && h("button", { type: "button", className: "dfy-btn dfy-btn-sm", style: { marginLeft: "4px", padding: "1px 6px" },
                        onClick: () => void save("roster-action", { action: "confirm_identity", platform: i.platform, account_id: i.account_id, external_sender_id: i.external_sender_id })
                          .then(() => refresh(n => n + 1)) }, "确认")))
                    : [h("span", { key: "none", className: "dfy-muted" }, "暂无已绑定账号")]),
                ),
                p.roles?.length
                  ? h("div", { className: "dfy-pills" }, ...p.roles.map((r, idx) => h("span", { key: idx, className: "dfy-badge dfy-badge-ok" }, r.role_title)))
                  : h("p", { className: "dfy-muted" }, "暂无角色标签"),
                h("div", { className: "dfy-actions" },
                  btn(p.is_owner ? "取消本人标记" : "设为本人", () => void save("roster-action", { action: "set_owner", person_id: p.person_id, is_owner: !p.is_owner })
                    .then(() => refresh(n => n + 1)), "dfy-btn-sm"),
                  people.length > 1 && form("合并到已有人员", [
                    fieldSelect("target", "合并至", people.filter(o => o.person_id !== p.person_id).map(o => [o.person_id, o.display_name + (o.is_owner ? "（本人）" : "")])),
                  ], f => void save("roster-action", { action: "merge_person", source_person_id: p.person_id, target_person_id: String(f.get("target")) })
                    .then(() => refresh(n => n + 1)), "dfy-btn-sm"),
                ),
              ),
            )))
            : h("p", { className: "dfy-empty" }, filter ? "未找到匹配人员" : "暂无人员记录，可在下方导入 CSV 或 JSON 名册以提升同名消歧准确度"),
        ),

        h("section", { key: "roster-import", className: "dfy-section" },
          h("div", { className: "dfy-section-head" },
            h("h3", { className: "dfy-h3" }, "导入名册"),
            h("p", { className: "dfy-muted" }, "支持批量粘贴社团通讯录 CSV 或 JSON，明确绑定同名人员的 QQ / 微信身份"),
          ),
          form("导入", [
            fieldSelect("format", "格式", [["csv", "CSV"], ["json", "JSON"]]),
            h("textarea", {
              className: "dfy-textarea", name: "content", required: true,
              "aria-label": "名册内容", placeholder: "粘贴 CSV 或 JSON 名册内容…",
            }),
          ], f => void save("roster-import", { format: f.get("format"), content: f.get("content") })),
        ),
      ];
    }

    function renderUsage(s: OverviewPayload) {
      const names: Record<string, string> = {
        group_notes: "会话速记", coordination: "统筹", soul_wakeup: "Soul 唤醒", soul_chat: "Soul 自由问答",
      };
      const headers = ["会话", "结算", "输入", "输出", "命中率", "回执覆盖率", ...(fullUsage ? ["预占", "缓存命中", "缓存未命中", "Flash 离峰（元）"] : [])];
      const policyNames = new Map((s.policy_names ?? s.policies ?? []).map(p => [p.scope_key, p.display_name]));

      const totals = aggregateTokens(s.tokens);
      const days = new Map<string, { slots:string[]; cost:number | null }>();
      for (const row of warnings) {
        const day = days.get(row.biz_date_bj) ?? { slots:[], cost:null };
        if (row.low_hit_rate !== null) day.slots.push((names[row.slot_role] ?? row.slot_role) + " " + fmtPct(row.low_hit_rate));
        day.cost = row.daily_flash_offpeak_cny;
        days.set(row.biz_date_bj, day);
      }
      const price = (factor: number) => totals.cost === null ? "—" : "¥" + (totals.cost * factor).toFixed(4);
      return [
        h("section", { key:"usage-summary", className:"dfy-section" },
          h("div", { className:"dfy-section-head" }, h("h3", {className:"dfy-h3"}, "今日用量摘要"),
            badge("结算 " + fmtInt(totals.settled) + " Token", "dfy-badge-brand")),
          h("p", null, "输入 " + fmtInt(totals.prompt) + " · 输出 " + fmtInt(totals.completion) +
            " · 全模型缓存命中率 " + fmtPct(totals.hitRate) + " · 回执覆盖 " +
            fmtPct(totals.receipts ? totals.covered / totals.receipts : null) + "（" + totals.covered + "/" + totals.receipts + "）"),
          h("div", {className:"dfy-bar-track"}, h("div", { className:"dfy-bar-fill", style:{width:((totals.hitRate ?? 0)*100)+"%"} })),
          ...s.model_cache.map(r => h("p", { key: r.model, className: "dfy-muted" },
            r.model + " · 缓存命中率 " + fmtPct(cacheRate(r)) + " · " + fmtInt(r.hits) + " / " + fmtInt(r.inputs) + " 个完整回执输入 Token")),
          h("p", { className:"dfy-muted" }, "Flash 离峰 " + price(1) + " · 高峰 2× 参考 " + price(2))),
        s.coord_thread && h("section", { key: "coord", className: "dfy-section" },
          h("h3", { className: "dfy-h3" }, "统一统筹上下文"),
          h("p", null, "第 " + s.coord_thread.generation + " 代 · 已延续 " + s.coord_thread.turn_count + " / " +
            s.coord_thread.max_turns + " 轮 · 最近前缀约 " + fmtInt(s.coord_thread.last_prompt_tokens) + " / " +
            fmtInt(s.coord_thread.max_prompt_tokens) + " tokens"),
          h("button", { type: "button", className: "dfy-btn dfy-btn-sm", onClick: () => void save("coord-reset", {}) }, "重置统筹上下文")),
        days.size > 0 && h("section", {key:"usage-warning", className:"dfy-section dfy-section-warn", role:"status"},
          h("h3", {className:"dfy-h3"}, "0-Token 本地用量提醒"),
          ...[...days].map(([date, day]) => h("div", {key:date}, h("strong", null, date),
            day.slots.length > 0 && h("p", null, "缓存命中率低于 40%（至少 3 笔完整回执） · " + day.slots.join("、")),
            day.cost !== null && h("p", null, "当日 Flash 离峰折算已达 ¥" + day.cost.toFixed(4) + "（提醒额度 ¥0.50）")))),
        h("section", { key: "tokens", className: "dfy-section" },
          h("div", { className: "dfy-section-head" },
            h("h3", { className: "dfy-h3" }, "今日 Token 账本（北京时间）"),
            btn(fullUsage ? "收起明细列" : "展开明细列", () => setFullUsage(v => !v), "dfy-btn-sm"),
          ),
          h("p", { className: "dfy-muted" },
            "各 token 列合计已知值。命中率和费用按完整回执计算，覆盖率为完整笔数占已结算笔数的比例。缺失项显示 —，高峰参考价为表内金额的两倍。"),
          h("div", { className: "dfy-stack" }, ...Object.entries(s.tokens).map(([slot, rows]) =>
            h("div", { key: slot, className: "dfy-card" },
              h("h4", { className: "dfy-h4" },
                names[slot] ?? slot,
                badge(rows.length + " 条记录"),
              ),
              rows.length
                ? h("div", { className: "dfy-table-wrap" },
                  h("table", { className: "dfy-table" },
                    h("thead", null, h("tr", null, ...headers.map((label, idx) =>
                      h("th", { key: label, scope: "col", className: idx > 0 ? "dfy-num" : undefined }, label)))),
                    h("tbody", null, ...rows.map(r => {
                      const label = policyNames.get(r.scope_key) ?? (slot === "soul_chat" ? "主会话 · " + r.scope_key.slice(-8) : r.scope_key);
                      const hitCls = r.cache_hit_rate == null ? "" : r.cache_hit_rate >= 0.6 ? "dfy-badge-ok" : r.cache_hit_rate >= 0.3 ? "dfy-badge-brand" : "dfy-badge-warn";
                      const cells = [
                        h("span", { title: r.scope_key }, fullUsage && label !== r.scope_key ? label + " (" + r.scope_key + ")" : label),
                        r.settled_tokens, r.prompt_tokens, r.completion_tokens,
                        r.cache_hit_rate == null ? "—" : badge(fmtPct(r.cache_hit_rate), hitCls),
                        fmtPct(r.coverage_rate) + (r.receipt_count ? " (" + r.covered_count + "/" + r.receipt_count + ")" : ""),
                        ...(fullUsage ? [r.reserved_tokens, r.cache_hit_tokens, r.cache_miss_tokens, r.flash_offpeak_cny?.toFixed(6)] : []),
                      ];
                      return h("tr", { key: r.scope_key }, ...cells.map((v, i) =>
                        h("td", { key: headers[i], className: i > 0 ? "dfy-num" : undefined }, v ?? "—")));
                    })),
                  ),
                )
                : h("p", { className: "dfy-muted" }, "暂无记录"),
            ))),
        ),

        h("section", { key: "outbox", className: "dfy-section" },
          h("div", { className: "dfy-section-head" },
            h("h3", { className: "dfy-h3" }, "ClawBot 投递", badge(String(s.outbox.length))),
            h("p", { className: "dfy-muted" }, "结果未知最多自动补发一次。平台接收后，主人是否已读仍未知。"),
          ),
          s.outbox.length
            ? h("div", { className: "dfy-stack" }, ...s.outbox.map(o => {
              const meta = outboxMeta[o.status] ?? { label: "状态未知", cls: "" };
              const reason = exhausted(o) ? o.last_error_msg?.split("。")[1] : o.last_error_code;
              const reasons: Record<string,string> = { segment_rejected: "消息段发送失败", context_expired: "会话上下文已失效",
                request_timeout: "平台响应超时", connection_failed: "平台连接失败", rate_limited: "平台限流",
                platform_failure: "未取得平台回执", unknown_failure: "未取得明确回执", lease_expired: "发送租约已过期",
                interrupted: "提交被中断" };
              return h("details", { key: o.delivery_id, className: "dfy-details" },
                h("summary", { className: "dfy-summary" },
                  h("span", { className: "dfy-summary-main" },
                    badge(meta.label, meta.cls),
                    o.event_id + " v" + o.version,
                  ),
                  h("span", { className: "dfy-summary-meta" },
                    badge("尝试 " + o.attempt + " 次"),
                    exhausted(o) && badge("重试已耗尽 · 已停止自动补发", "dfy-badge-err"),
                    badge("已读未知"),
                  ),
                ),
                h("div", { className: "dfy-details-body" },
                  o.last_error_code && h("span", null, "原因码 " + o.last_error_code +
                    (reason && Object.hasOwn(reasons, reason) ? " · " + reasons[reason] + " (" + reason + ")" : "")),
                  h("p", { style: { margin: 0, color: "var(--dfy-text-2)" } }, o.body)),
              );
            }))
            : h("p", { className: "dfy-empty" }, "暂无 ClawBot 主动投递记录"),
        ),
      ];
    }

    function renderActivities() {
      const data = activitiesData;
      const phone = data?.phone;
      const running = data?.tasks.filter(t => t.status === "running") ?? [];
      const statusBadge = (st: string) => {
        const map: Record<string, [string, string]> = {
          running: ["运行中", "dfy-badge-brand"],
          completed: ["已完成", "dfy-badge-ok"],
          failed: ["失败", "dfy-badge-err"],
          cancelled: ["已取消", "dfy-badge-warn"],
        };
        const [label, cls] = map[st] ?? [st, ""];
        return badge(label, cls);
      };
      async function dispatchPhone(formData: FormData) {
        const goal = String(formData.get("goal") || "").trim();
        const instructions = String(formData.get("instructions") || "").trim();
        const maxSteps = Number(formData.get("max_steps") || 25);
        if (!goal || activityBusy) return;
        setActivityBusy(true);
        try {
          await request("activities/dispatch", {
            activity_type: "phone",
            goal,
            ...(instructions ? { instructions } : {}),
            max_steps: Number.isFinite(maxSteps) && maxSteps > 0 ? Math.floor(maxSteps) : 25,
          });
          setFeedback({ text: "已向专职手机会话派活（独立上下文运行，不阻塞主对话）", isError: false });
          refresh(n => n + 1);
        } catch (e) {
          setFeedback({ text: String(e), isError: true });
        } finally {
          setActivityBusy(false);
        }
      }
      async function cancelActivity(taskId: string) {
        setActivityBusy(true);
        try {
          await request("activities/cancel", { task_id: taskId });
          setFeedback({ text: "已取消任务并释放手机锁", isError: false });
          refresh(n => n + 1);
        } catch (e) {
          setFeedback({ text: String(e), isError: true });
        } finally {
          setActivityBusy(false);
        }
      }
      async function wakePhone() {
        try {
          await request("phone/wake", {});
          setPreviewTick(n => n + 1);
          setFeedback({ text: "已唤醒手机并开启插电常亮", isError: false });
        } catch (e) {
          setFeedback({ text: String(e), isError: true });
        }
      }
      return [
        h(PhoneNotifications, { key: "notifications", revision }),
        h("section", { key: "phone-status", className: "dfy-section" },
          h("div", { className: "dfy-section-head" },
            h("h3", { className: "dfy-h3" }, "华为手机与实时画面",
              phone?.online ? badge("在线 · " + (phone.serial ?? ""), "dfy-badge-ok") : badge(phone?.ok ? "设备离线" : "服务离线", "dfy-badge-warn")),
            h("div", { className: "dfy-actions" },
              btn("唤醒亮屏", () => void wakePhone(), "dfy-btn-sm"),
              h("button", { type: "button", className: "dfy-btn dfy-btn-sm", disabled: !phone?.online || refreshing,
                "aria-busy": refreshing, onClick: () => setPreviewTick(n => n + 1) }, refreshing ? "正在刷新…" : "刷新画面"),
            ),
          ),
          !phone?.online
            ? h("p", { className: "dfy-muted" },
              phone?.ok ? "手机服务在线，设备未连接。请检查手机与电脑的连接。"
                : "手机服务未启动或暂时不可用" + (phone?.error ? "（" + phone.error + "）" : "") +
                  "。请在工作台顶部「后台服务」启动手机适配器。")
            : h("div", { style: { display: "flex", gap: "18px", flexWrap: "wrap", alignItems: "flex-start" } },
              frame && h("img", { src: frame.url, alt: "手机实时画面",
                style: { width: "220px", borderRadius: "10px", border: "1px solid var(--dfy-border-strong)", background: "#000" } }),
              h("div", { style: { flex: "1 1 300px", display: "flex", flexDirection: "column", gap: "10px" } },
                h("div", { role: "status", className: "dfy-actions" },
                  refreshing && badge("正在获取新画面…", "dfy-badge-brand"),
                  frame && (refreshing || previewError || (frame.at && frameNow - Date.parse(frame.at) > 15000)
                    ? badge("旧帧", "dfy-badge-warn") : frame.at && Number.isFinite(Date.parse(frame.at))
                      ? badge("最新帧", "dfy-badge-ok") : badge("帧时间未知")),
                  frame && "拍摄于 " + bj(frame.at) + " 北京时间",
                  previewError && h("span", { className: "dfy-status-err" }, previewError)),
                h("p", { className: "dfy-muted", style: { margin: 0 } },
                  "分辨率：" + (phone.screen_size ? phone.screen_size.join("×") : "—") +
                  " · 活跃租约：" + (data?.leases.length ? data.leases.map(l => l.resource_key + " (" + l.task_id + ")").join("、") : "空闲")),
                h("div", { className: "dfy-card" },
                  h("h4", { className: "dfy-h4" }, "手动给专职手机会话派活"),
                  h("form", {
                    className: "dfy-form",
                    onSubmit: (e: { preventDefault(): void; currentTarget: HTMLFormElement }) => {
                      e.preventDefault();
                      void dispatchPhone(new FormData(e.currentTarget));
                    },
                  },
                    fieldInput("goal", "活动目标", "", true, "例如：打开B站刷一会儿科技视频并总结3个有意思的"),
                    fieldInput("instructions", "补充说明（可选）", "", false, "例如：看完记得回桌面"),
                    h("label", { className: "dfy-field" }, "最大步数",
                      h("input", { className: "dfy-input", type: "number", name: "max_steps", min: 1, max: 80, defaultValue: 25 })),
                    h("button", { type: "submit", className: "dfy-btn dfy-btn-primary dfy-btn-sm", disabled: activityBusy || running.length > 0 },
                      running.length > 0 ? "手机占用中…" : "派发给手机会话"),
                  ),
                ),
              ),
            ),
        ),
        h("section", { key: "activity-tasks", className: "dfy-section" },
          h("div", { className: "dfy-section-head" },
            h("h3", { className: "dfy-h3" }, "专职活动任务记录", badge(String(data?.tasks.length ?? 0))),
            h("p", { className: "dfy-muted" }, "1+2 混合架构：Soul 通过 dafeiyu_activity_dispatch 派活，专职 Session 独立执行并完工回报"),
          ),
          data?.tasks.length
            ? h("div", { className: "dfy-stack" }, ...data.tasks.map(t =>
              h("div", { key: t.task_id, className: "dfy-card" },
                h("div", { className: "dfy-section-head" },
                  h("strong", null, t.goal),
                  h("div", { className: "dfy-actions" },
                    statusBadge(t.status),
                    badge(t.steps_used + " / " + t.max_steps + " 步"),
                    t.urgent_flag && badge("紧急汇报", "dfy-badge-err"),
                    t.status === "running" && btn("停止任务", () => void cancelActivity(t.task_id), "dfy-btn-sm"),
                  ),
                ),
                t.result_summary && h("p", { style: { margin: "6px 0 0", color: "var(--dfy-text-2)" } }, t.result_summary),
                t.error_message && h("p", { style: { margin: "6px 0 0", color: "var(--dfy-err)" } }, t.error_message),
              )))
            : h("p", { className: "dfy-empty" }, "还没有活动任务。你可以直接在大肥鱼对话里让它玩手机，或在上方手动派活。"),
        ),
        h("section", { key: "activity-diaries", className: "dfy-section" },
          h("div", { className: "dfy-section-head" },
            h("h3", { className: "dfy-h3" }, "活动日记（只读共享记忆 · 日终精选沉淀）", badge(String(data?.diaries.length ?? 0))),
          ),
          data?.diaries.length
            ? h("div", { className: "dfy-stack" }, ...data.diaries.map(d =>
              h("div", { key: d.diary_id, className: "dfy-card" },
                h("div", { className: "dfy-section-head" },
                  h("strong", null, d.biz_date_bj + " · " + d.title),
                  d.reported_to_soul ? badge("已报主灵魂", "dfy-badge-ok") : badge("待主灵魂阅读", "dfy-badge-brand"),
                ),
                h("p", { style: { margin: "6px 0 0", color: "var(--dfy-text-2)" } }, d.summary),
                d.highlights.length > 0 && h("ul", { style: { margin: "6px 0 0 18px", color: "var(--dfy-text-2)" } },
                  ...d.highlights.map((item, idx) => h("li", { key: idx }, item))),
              )))
            : h("p", { className: "dfy-empty" }, "暂无活动日记"),
        ),
      ];
    }

    // Settings deep links scroll past the header. Keep their return action on the sticky tab bar.
    const returnToSpace = intent && navigation?.inside() && h("div", { className: "dfy-actions", "data-soul-navigation": true },
            btn("← 返回空间", () => void navigation?.enter(false).catch(error =>
              setFeedback({ text: String(error), isError: true })), "dfy-btn-primary"));
    return h("section", { className: "dfy-root", "data-tab": scopes[tab], ref: panel },
      h("div", { className: "dfy-container" },
        failure && h("p", { role: "alert" }, failure),
        h("header", { className: "dfy-header" },
          tab !== 5 && tab !== 6 && returnToSpace,
          h("div", { className: "dfy-brand-block" },
            h("div", { className: "dfy-logo" }, h(FishIcon, { size: 20 })),
            h("h2", { className: "dfy-title" }, "大肥鱼"),
          ),
          h("div", { className: "dfy-actions" },
            windowButton(windowLabel + (mode === "primary" ? " · 移到离屏" : " · 拉到主屏"), "toggle"),
            tab !== 0 && btn("打开主会话", () => void openMain(false), "dfy-btn-primary"),
            tab !== 0 && btn(savedSoul?.auto_inject_ledger_on_renew === false ? "新建 Soul 对话" : "从台账新建主会话", () => void openMain(true)),
            tab !== 0 && btn("刷新", () => refresh(n => n + 1), "dfy-btn-ghost"),
          ),
        ),

        // Tabs come right after the header and stay pinned while the page scrolls.
        h("div", { className: "dfy-nav-bar" },
          (tab === 5 || tab === 6) && returnToSpace,
          h("nav", { className: "dfy-tabs", "aria-label": "管理面板" },
            ...tabs.map((label, i) => h("button", {
              key: label, type: "button", className: "dfy-tab",
              "aria-pressed": tab === i, onClick: () => selectTab(i),
            }, label)),
          ),
          h("p", {
            role: "status",
            className: "dfy-status" + (feedback.text ? (" dfy-status-box" + (feedback.isError ? " dfy-status-err" : "")) : ""),
          }, feedback.text),
        ),

        // One instance keeps its state across tabs. The board and session tabs show the full health grid.
        h(ServiceControls, { wechat, health:snapshot?.inbox_health, jump, outbox: snapshot?.outbox ?? [],
          compact: tab !== 1 && tab !== 2, reload: () => refresh(n => n + 1) }),

        (tab === 1 || tab === 2 || tab === 4) && snapshot && snapshot.tokens && renderKpis(snapshot),

        ...(tab === 0 ? [h(SoulChat, { key: chatRevision, bound: !!snapshot?.binding,
          openSettings: () => selectTab(6, "soul"),
          openBoard: (section: "todos" | "conflicts") => jump({ section: section === "conflicts" ? "board-conflicts" : "board-todos" }),
          settingsRevision, settingsChanged, savedSoul, settingsLoaded: setSavedSoul,
          renew: () => openMain(true), refreshOverview: () => refresh(n => n + 1) })] : tab === 3 ? renderRoster() : tab === 5 ? renderActivities()
          : tab === 7 ? [h(RoomPanel, { key: "home" })] : tab === 6 ? [h(SettingsCenter, { key: "settings-center", initialSection, settingsChanged, refreshOverview: () => refresh(n => n + 1) })] : ready && snapshot
          ? tab === 1 ? renderBoard(snapshot) : tab === 2 ? renderPolicies(snapshot) : renderUsage(snapshot)
          : [h("div", { key: "loading", className: "dfy-empty" }, "正在读取大肥鱼台账…")]),
      ),
    );
  }

  type SoulMetaPayload = {
    session_id: string | null;
    preset_id: string;
    persona_name: string;
    active_proactive_count: number;
    pending_draft_count: number;
    mood_label: string | null;
    energy: number | null;
    unread_gaps: number;
    unread_urgent: number;
  };

  function SoulDockWidget({ openTab }: { openTab: (idx: number) => void }) {
    ensureStyles();
    const hostRef = useRef<HTMLSpanElement | null>(null);
    const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
    const [meta, setMeta] = useState<SoulMetaPayload | null>(null);

    useEffect(() => {
      const owner = hostRef.current?.closest?.("[data-conversation-content]");
      const readSession = () => {
        const host = hostRef.current?.closest?.("[data-conversation-content]") ?? owner;
        const sid = host?.getAttribute("data-conversation-session") ?? null;
        setActiveSessionId(old => old === sid ? old : sid);
      };
      readSession();
      const observer = new MutationObserver(readSession);
      if (owner) observer.observe(owner, { attributes: true, attributeFilter: ["data-conversation-session"] });
      return () => observer.disconnect();
    }, []);

    useEffect(() => {
      const abort = new AbortController();
      const poll = () => {
        if (document.hidden) return;
        void request<SoulMetaPayload>("soul-meta", undefined, abort.signal)
          .then(data => { if (!abort.signal.aborted) setMeta(data); })
          .catch(() => {});
      };
      poll();
      const timer = setInterval(poll, 20000);
      return () => { clearInterval(timer); abort.abort(); };
    }, [activeSessionId]);

    const isSoulSession = Boolean(activeSessionId && meta?.session_id && activeSessionId === meta.session_id);
    if (isSoulSession) return null;
    return h("span", { ref: hostRef, style: { display: "inline-flex", alignItems: "center" } },
      h("button", { type: "button", className: "dfy-dock-btn", onClick: () => openTab(1) },
        h(FishIcon, { size: 14 }), "打开大肥鱼台账"));
  }

  return {
    inject: ["slots", "layout"],
    apply(ctx: PanelClient) {
      const id = "dafeiyu";
      const openPanel = () => ctx.layout.selectPanel(id);
      const safeService = <T = unknown>(source: PanelClient | undefined, name: string): T | undefined => {
        if (!source) return undefined;
        try {
          const viaGet = typeof source.get === "function" ? source.get<T>(name) : undefined;
          if (viaGet !== undefined) return viaGet;
        } catch {}
        try {
          return (source as unknown as Record<string, unknown>)[name] as T | undefined;
        } catch {
          return undefined;
        }
      };
      const optionalServices = new Map<string, unknown>();
      const bindOptional = (name: string) => {
        const direct = safeService(ctx, name);
        if (direct !== undefined) optionalServices.set(name, direct);
        if (typeof ctx.inject === "function") {
          try {
            ctx.inject([name], scope => {
              const svc = safeService(scope, name);
              if (svc !== undefined) {
                optionalServices.set(name, svc);
                if (typeof window !== "undefined") {
                  window.dispatchEvent(new CustomEvent("dafeiyu:vizor-services-ready", { detail: { name } }));
                }
              }
            });
          } catch {}
        }
      };
      for (const svcName of ["uiWorkspace", "sessions", "remote.pluginManager", "pluginNavigation"]) {
        bindOptional(svcName);
      }
      const getService = <T = unknown>(name: string): T | undefined => {
        if (optionalServices.has(name)) return optionalServices.get(name) as T;
        return safeService<T>(ctx, name);
      };
      const mainSession = async (signal?: AbortSignal) => {
        const timeout = AbortSignal.timeout(15000);
        const res = await request<{ session_id: string }>("main-session", { renew: false },
          signal ? AbortSignal.any([signal, timeout]) : timeout);
        signal?.throwIfAborted();
        window.dispatchEvent(new CustomEvent("dafeiyu:soul-session-updated", { detail: res }));
        return res.session_id;
      };
      openNativeSessionHook = async () => {
        if (navigation?.canEnter()) return navigation.enter(false);
        const sessionId = await mainSession();
        await getService<PanelClient["uiWorkspace"]>("uiWorkspace")?.openSession?.(sessionId);
      };
      const failedIntents = new WeakSet<WorkbenchIntent>();
      const prevIntentMap = new WeakMap<WorkbenchIntent, WorkbenchIntent | undefined>();
      const openWorkbenchTab = (tab: number, section: SettingsTarget = "models", anchor?: WorkbenchIntent["anchor"]): boolean | Promise<boolean> => {
        const intent: WorkbenchIntent = { tab, section, ...(anchor && { anchor }) };
        prevIntentMap.set(intent, workbenchIntent);
        const rollback = () => {
          failedIntents.add(intent);
          if (workbenchIntent !== intent) return;
          let next = prevIntentMap.get(intent);
          while (next && failedIntents.has(next)) next = prevIntentMap.get(next);
          workbenchIntent = next;
        };
        if (openTabHook) openTabHook(intent);
        else workbenchIntent = intent;
        try {
          const result = openPanel() as unknown;
          if (result && typeof (result as PromiseLike<unknown>).then === "function") {
            return Promise.resolve(result).then(() => true, () => { rollback(); return false; });
          }
          return true;
        } catch {
          rollback();
          return false;
        }
      };
      const dockButton = () => h(SoulDockWidget, { openTab: openWorkbenchTab });
      const settingsView = () => {
        ensureStyles();
        return h("div", { className: "dfy-settings-card" },
          h("div", { style: { display: "flex", alignItems: "center", gap: "10px" } },
            h(FishIcon, { size: 20 }),
            h("div", null,
              h("div", { style: { fontWeight: 600, fontSize: "13.5px" } }, "大肥鱼消息与日程中枢"),
              h("div", { style: { fontSize: "12px", opacity: 0.72 } }, "管理主题域、群提取策略、人员名册与 DeepSeek 缓存账本"),
            ),
          ),
          h("div", { className: "dfy-actions" },
            h("button", { type: "button", className: "dfy-btn dfy-btn-sm", onClick: () => openWorkbenchTab(6) }, "模型与提醒设置"),
            h("button", { type: "button", className: "dfy-btn dfy-btn-primary dfy-btn-sm", onClick: () => openWorkbenchTab(1) }, "打开大肥鱼台账"),
          ),
        );
      };
      const slots: [string, object, (props?: { size?: number }) => unknown][] = [
        ["sidebar.panellist", { id, label: () => "大肥鱼", order: 50 }, props => h(FishIcon, { size: typeof props?.size === "number" ? props.size : 18 })],
        ["main", { key: id }, Main],
        ["settings.section", { id, label: () => "大肥鱼", order: 50 }, settingsView],
        ["conversation.composer.dock", { id, order: 50 }, dockButton],
      ];
      for (const [name, options, view] of slots) {
        ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, view));
      }
      // Mount Soul-scoped VIZOR 3D Space strictly on conversation.hero.frame (0 impact on Work sessions!)
      try {
        const vizor = typeof window !== "undefined" ? window.__DFY_INIT_VIZOR__?.(hostReact) : undefined;
        if (vizor) {
          vizor.mountVizorCss(ctx);
          navigation = vizor.createSoulNavigation(ctx, getService, mainSession);
          const HeroFrame = vizor.createVizorHeroFrame(ctx, { navigation, openWorkbenchTab, getService });
          ctx.slots.inject("conversation.hero.frame", () => {
            const dispose = ctx.slots.register({ name: "conversation.hero.frame", id: "dafeiyu-soul-vizor" }, HeroFrame);
            navigation?.frameReady();
            return dispose;
          });
        }
      } catch {
        // Fallback silently to classic workbench if host does not provide conversation.hero.frame
      }
    },
  };
} });
