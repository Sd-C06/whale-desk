export type Role = "wait" | "phone" | "study" | "work" | "sleep" | "alert" | "action" | "transition";
export type Weather = "auto" | "rain" | "clear" | "snow" | "day";
export type Trigger = "journal_settle" | "memory_write" | "device_operating" | "late_idle" | "soul_busy" | "phone_activity" | "urgent_notice" | "quiet_hours" | "time_range" | "idle";
export interface FlowNode {
  id: string; label: string; role: Role; media_kind: "builtin" | "image" | "video"; src: string;
  loop: boolean; duration_sec?: number; lamp_default?: boolean; prompt_bubble?: string; x: number; y: number;
}
export interface Edge { id: string; from: string; to: string; label: string }
export interface Hotspot {
  id: string; label: string; x: number; y: number; w: number; h: number;
  action_type: "interact" | "node" | "lamp" | "weather" | "board" | "desk_drawer" | "diary" | "soul" | "bubble";
  target_node?: string; interact_action?: string; bubble?: string; send_to_soul?: string;
}
export interface Behaviors {
  auto_sync: boolean;
  quick_actions: { id: string; label: string; icon?: string; node_id?: string; action?: string; say?: string; send_to_soul?: string }[];
  auto_rules: { id: string; name: string; enabled: boolean; trigger: Trigger; start_hhmm?: string; end_hhmm?: string; node_id: string; say?: string }[];
}
export interface Flow extends Behaviors {
  theme_id: string; theme_name: string; crossfade_ms: number; show_bubble: boolean;
  nodes: FlowNode[]; edges: Edge[]; hotspots: Hotspot[];
}
export interface Bedroom {
  current_node_id: string; prev_node_id: string | null; node_entered_at: number; node_advance_at: number | null;
  updated_at: number; lamp: boolean; weather: Weather; mood: string; energy: number; happiness: number;
  affection: number; visits: number; last_visit_at: number; manual_until: number;
  bubble: { text: string; until: number } | null;
  notes: { at: number; text: string }[]; events: { at: number; action: string; node_id: string }[];
  route?: string[];
  route_say?: string;
  route_trigger?: Trigger;
  greeted?: string;
  alert_seen?: { count:number; last_id?:number; until:number; again:number };
  last_interaction_at?: number;
  last_active_at?: number;
}
