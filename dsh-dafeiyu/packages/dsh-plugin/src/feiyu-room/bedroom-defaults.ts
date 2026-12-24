import type { Flow, FlowNode, Weather, Role } from "./bedroom-types.js";

export const actions = ["pet", "poke", "feed", "play", "sleep", "wake", "lamp", "weather", "talk"];
export const weathers: Weather[] = ["auto", "rain", "clear", "snow", "day"];
export const builtinId = "builtin-bedroom";
export const once = (node: FlowNode) => !node.loop || node.role === "action" || node.role === "transition";
export const waiting = (flow: Flow) => flow.nodes.find(n => n.role === "wait" && n.loop)!;

export function defaults(): Flow {
  function pose(id: string, label: string, role: Role, prompt_bubble: string, x: number, y: number): FlowNode {
    return { id, label, role, media_kind: "builtin", src: "scenes/pose-" + id.replace("_", "-") + ".webp",
      loop: role !== "action", lamp_default: id.startsWith("desk"), prompt_bubble, x, y };
  }
  return {
    theme_id: builtinId, theme_name: "深夜大肥鱼（单间卧室）", crossfade_ms: 450, show_bubble: true, auto_sync: true,
    nodes: [
      pose("bed_rest", "躺床发呆", "wait", "听着窗外雨声发会儿呆～", 70, 180),
      pose("bed_phone", "趴床玩手机", "phone", "拿起手机看看消息～", 330, 50),
      pose("desk_work", "书桌办公", "work", "开台灯坐书桌前认真干活啦", 330, 185),
      pose("desk_study", "书桌写手账", "study", "开盏暖灯，把今天的小事记进手账本～", 330, 455),
      pose("desk_alert", "要紧提醒", "alert", "主人，这边有要紧提醒要看～", 330, 320),
      pose("bed_sleep", "盖被安睡", "sleep", "盖好被子睡一会儿，晚安…", 600, 100),
      { ...pose("bed_happy", "开心互动", "action", "嘿嘿，谢谢主人陪我玩！", 600, 265), duration_sec: 5 },
    ],
    edges: [
      ...["bed_phone", "desk_work", "desk_alert", "bed_sleep", "bed_happy"].map(to => ["bed_rest", to]),
      ["bed_happy", "bed_rest"], ["desk_work", "bed_rest"], ["bed_phone", "desk_work"],
      ["bed_phone", "bed_rest"], ["desk_alert", "desk_work"], ["bed_sleep", "bed_rest"],
      ["bed_rest","desk_study"], ["desk_study","bed_rest"], ["desk_work","desk_study"], ["desk_study","desk_work"],
    ].map(([from, to], i) => ({ id: "edge_" + i, from, to, label: "" })),
    hotspots: [
      { id: "bed", label: "大肥鱼 / 小床", x: .16, y: .36, w: .42, h: .40, action_type: "interact", interact_action: "pet" },
      { id: "desk", label: "书桌与电脑", x: .67, y: .26, w: .24, h: .38, action_type: "desk_drawer" },
      { id: "lamp", label: "暖光台灯", x: .645, y: .04, w: .085, h: .22, action_type: "lamp" },
      { id: "window", label: "窗外天气与昼夜", x: .13, y: 0, w: .35, h: .35, action_type: "weather" },
      { id: "corkboard", label: "软木板留言与待办墙", x: .54, y: 0, w: .1, h: .24, action_type: "board" },
      { id: "whale", label: "书架小蓝鲸摆件", x: .74, y: 0, w: .17, h: .15, action_type: "bubble", bubble: "书架上的小蓝鲸是我的吉祥物哦～" },
      { id: "nightstand", label: "床头柜日记与水杯", x: .10, y: .78, w: .17, h: .20, action_type: "diary" },
      { id: "plant", label: "墙角小绿植与漫画架", x: .87, y: .62, w: .13, h: .32, action_type: "bubble", bubble: "给墙角的小绿植松松土，叶子绿油油的～" },
    ],
    quick_actions: [
      { id: "work", label: "回书桌办公", node_id: "desk_work" },
      { id: "study", label: "书桌写手账", node_id: "desk_study" },
      { id: "phone", label: "趴床玩手机", node_id: "bed_phone" },
      { id: "sleep", label: "盖被安睡", node_id: "bed_sleep" },
      { id: "lamp", label: "开关台灯", action: "lamp" },
      { id: "today", label: "今日安排播报", send_to_soul: "今天有哪些安排和我需要完成的待办？请按时间简短播报。" },
    ],
    auto_rules: [
      { id: "journal", name: "整理速记", enabled: true, trigger: "journal_settle", node_id: "desk_study" },
      { id: "remember", name: "记下小事", enabled: true, trigger: "memory_write", node_id: "desk_study" },
      { id: "device", name: "电脑操作", enabled: true, trigger: "device_operating", node_id: "desk_work" },
      { id: "late", name: "深夜闲下来", enabled: true, trigger: "late_idle", node_id: "bed_sleep" },
      { id: "busy", name: "主会话工作", enabled: true, trigger: "soul_busy", node_id: "desk_work" },
      { id: "phone", name: "使用手机", enabled: true, trigger: "phone_activity", node_id: "bed_phone" },
      { id: "urgent", name: "查看要紧提醒", enabled: true, trigger: "urgent_notice", node_id: "desk_alert" },
      { id: "quiet", name: "免打扰时休息", enabled: true, trigger: "quiet_hours", node_id: "bed_sleep" },
      { id: "idle", name: "空闲", enabled: true, trigger: "idle", node_id: "bed_rest" },
    ],
  };
}
