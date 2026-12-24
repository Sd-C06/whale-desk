import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { invalid } from "@dafeiyu/contracts";
import { actions, builtinId, defaults, waiting, weathers } from "./bedroom-defaults.js";
import type { Bedroom, Flow } from "./bedroom-types.js";

export const assets = join(import.meta.dirname, "../../room-assets");
export const mediaPattern = /\.(mp4|webm|png|jpe?g|webp)$/i;
export const mediaKind = (src: string) => /\.(mp4|webm)$/i.test(src) ? "video" : "image";
export const scenes = readdirSync(join(assets, "scenes")).map(name => "scenes/" + name);

export function safeName(name: unknown): string {
  if (typeof name !== "string" || !name || name.length > 180 || name.includes("..") ||
      /[\/\\:*?"<>|\x00-\x1f]|[ .]$|^\.$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name))
    invalid("请核对素材文件名");
  return name;
}
export function mediaName(name: unknown) {
  const file = safeName(name);
  if (!mediaPattern.test(file)) invalid("素材格式应为 MP4、WebM、PNG、JPEG 或 WebP");
  return file;
}
export function iconPath(icon?: string) {
  if (!icon || !/\.png$/i.test(icon)) return;
  return icon.startsWith("videos/") ? "videos/" + mediaName(icon.slice(7)) : "custom-assets/" + mediaName(icon);
}
export function folder(parent: string, name: string, create = false) {
  const path = join(parent, safeName(name));
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) invalid("素材目录不可用");
  if (!stat && create) mkdirSync(path, { recursive: true });
  return path;
}
export function fileAt(root: string, name: unknown) {
  const path = join(root, safeName(name));
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() ? path : null;
}
export function decode(value: unknown, limit: number) {
  if (typeof value !== "string" || !value || value.length > Math.ceil(limit / 3) * 4) invalid("文件为空或超过大小限制");
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length || bytes.length > limit) invalid("文件为空或超过大小限制");
  return bytes;
}
export function writeJson(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, path);
  } finally { rmSync(tmp, { force: true }); }
}
export function readJson(path: string) {
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
}
function legacy(path: string) {
  try { return readJson(path) ?? {}; } catch { return {}; }
}
export function word(value: unknown, label: string, max = 160): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) invalid(label + "请填写 1 至 " + max + " 字");
  return value.trim();
}
function flag(value: unknown) {
  if (typeof value !== "boolean") invalid("请核对开关设置");
  return value;
}
function number(value: unknown, max: number, min = 0) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)
    invalid("数值应在 " + min + " 到 " + max + " 之间");
  return value;
}
function items<T extends { id: string }>(values: T[], max: number, check: (item: T) => void) {
  if (!Array.isArray(values) || values.length > max) invalid("请提供列表，最多 " + max + " 项");
  const ids = new Set<string>();
  for (const item of values) {
    const id = word(item?.id, "标识", 128);
    if (id !== item.id || ids.has(id)) invalid("列表内的标识必须唯一且首尾无空格");
    ids.add(id);
    check(item);
  }
}
export function validate(flow: Flow): Flow {
  if (!flow || typeof flow !== "object") invalid("请提供房间配置");
  safeName(flow.theme_id);
  word(flow.theme_name, "主题名");
  number(flow.crossfade_ms, 2000);
  flag(flow.auto_sync); flag(flow.show_bubble);
  const ids = new Set<string>();
  const target = (id?: string) => { if (!id || !ids.has(id)) invalid("找不到目标节点 " + (id || "")); };
  items(flow.nodes, flow.nodes?.some(n=>n.id==="desk_study") ? 31 : 30, n => {
    word(n.label, "节点名");
    if (!["wait","phone","study","work","sleep","alert","action","transition"].includes(n.role)) invalid("未知节点角色");
    flag(n.loop);
    if (n.lamp_default !== undefined) flag(n.lamp_default);
    if (n.prompt_bubble) word(n.prompt_bubble, "节点气泡");
    if (n.duration_sec !== undefined) number(n.duration_sec, 86400, .01);
    number(n.x, 10000); number(n.y, 10000);
    if (n.media_kind === "builtin") {
      if (!scenes.includes(n.src)) invalid("请选择内置场景");
    } else {
      const [group, name, ...tail] = word(n.src, "素材路径", 200).split("/");
      if (!["custom-assets", "videos"].includes(group) || tail.length || mediaKind(mediaName(name)) !== n.media_kind)
        invalid("节点素材与类型不匹配");
    }
    ids.add(n.id);
  });
  if (!waiting(flow)) invalid("画布须保留一个循环等待节点");
  items(flow.edges, 60 + Math.min(4,flow.edges?.filter(e=>[e.from,e.to].includes("desk_study")).length ?? 0), e => {
    target(e.from); target(e.to);
    if (e.label) word(e.label, "连线名称");
  });
  items(flow.hotspots, 24, h => {
    word(h.label, "热区名");
    number(h.x, 1); number(h.y, 1); number(h.w, 1, .001); number(h.h, 1, .001);
    if (h.x + h.w > 1.000001 || h.y + h.h > 1.000001) invalid("热区超出画面");
    if (!["interact","node","lamp","weather","board","diary","desk_drawer","soul","bubble"].includes(h.action_type)) invalid("未知热区动作");
    if (h.action_type === "node") target(h.target_node);
    if (h.action_type === "interact" && !actions.includes(h.interact_action ?? "")) invalid("请指定互动");
    if (h.action_type === "soul") word(h.send_to_soul, "主会话指令", 1000);
    if (h.action_type === "bubble" || (h.action_type === "interact" && h.interact_action === "talk")) word(h.bubble, "热区台词");
  });
  items(flow.quick_actions, 20, q => {
    word(q.label, "按钮名", 40);
    if (q.node_id) target(q.node_id);
    if (q.icon) iconPath(word(q.icon, "图标"));
    if (q.action && !actions.includes(q.action)) invalid("不支持的互动");
    if (q.send_to_soul) word(q.send_to_soul, "主会话指令", 1000);
    if (q.say || q.action === "talk") word(q.say, "台词");
    if (!(q.node_id || q.say || q.action || q.send_to_soul)) invalid("请选择按钮动作");
  });
  items(flow.auto_rules, 20, r => {
    target(r.node_id); flag(r.enabled); word(r.name, "规则名");
    if (r.say) word(r.say, "台词");
    if (!["journal_settle","memory_write","device_operating","late_idle","soul_busy","phone_activity","urgent_notice","quiet_hours","time_range","idle"].includes(r.trigger)) invalid("未知触发条件");
    if (r.trigger === "time_range") {
      const valid = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
      if (!valid.test(r.start_hhmm ?? "") || !valid.test(r.end_hhmm ?? "") || r.start_hhmm === r.end_hhmm)
        invalid("请按 HH:mm 填写不同的开始与结束时间");
    }
  });
  return flow;
}

function migrate(old: Record<string, unknown>) {
  const flow = defaults();
  if (typeof old.auto_sync === "boolean") flow.auto_sync = old.auto_sync;
  const places = new Map([["her_room/desk","desk_work"], ["her_room/bed","bed_sleep"], ["living/sofa","bed_phone"]]);
  for (const key of ["quick_actions", "auto_rules"] as const) {
    const rows = old[key];
    if (!Array.isArray(rows)) continue;
    flow[key] = [];
    // Migrate independent entries so an obsolete destination cannot discard other edits.
    for (const item of rows) {
      if (!item || item.room === "garden") continue;
      const { id, name, label, enabled, trigger, start_hhmm, end_hhmm, icon, say, send_to_soul } = item;
      const place = item.room + "/" + item.spot;
      const node_id = key === "auto_rules" && trigger === "urgent_notice" && place === "her_room/desk"
        ? "desk_alert" : places.get(place);
      const action = item.action === "water" ? "feed" : item.action === "command" ? undefined : item.action;
      const row = key === "auto_rules" ? { id, name, enabled, trigger, start_hhmm, end_hhmm, node_id, say }
        : { id, label, node_id, action, icon, say, send_to_soul };
      try { Object.assign(flow, validate({ ...flow, [key]: [...flow[key], row] })); }
      catch { /* Invalid legacy row, keep the original file intact. */ }
    }
  }
  const core = defaults();
  for (const q of core.quick_actions) {
    if (flow.quick_actions.length < 20 && ["study","phone","lamp"].includes(q.id) &&
        !flow.quick_actions.some(row => row.id === q.id)) flow.quick_actions.push(q);
  }
  for (const r of core.auto_rules) {
    if (flow.auto_rules.length >= 20 || !["journal_settle","memory_write","device_operating","late_idle","idle"].includes(r.trigger) ||
        flow.auto_rules.some(row => row.trigger === r.trigger)) continue;
    // A user rule may already have the default id for a different trigger.
    while (flow.auto_rules.some(row => row.id === r.id)) r.id += "_";
    flow.auto_rules.push(r);
  }
  return flow;
}
export class BedroomStore {
  readonly statePath: string;
  readonly configPath: string;
  constructor(readonly root: string) {
    this.statePath = join(root, "bedroom-state.json");
    this.configPath = join(root, "flow-config.json");
  }
  read(init = false): Flow {
    if (existsSync(this.configPath)) {
      const flow = validate(readJson(this.configPath));
      if (flow.theme_id !== builtinId) return flow;
      const original = defaults();
      let upgraded = false;
      const night = flow.hotspots.find(h=>h.id==="nightstand");
      if (night && night.x === .13 && night.y === .85 && night.w === .16 && night.h === .15) {
        Object.assign(night, { x: .10, y: .78, w: .17, h: .20 });
        upgraded = true;
      }
      if (!flow.nodes.some(n=>n.id==="desk_study")) {
        flow.nodes.push(original.nodes.find(n=>n.id==="desk_study")!);
        for (const edge of original.edges.filter(e=>[e.from,e.to].includes("desk_study"))) {
          if (![edge.from,edge.to].every(id=>flow.nodes.some(n=>n.id===id))) continue;
          while (flow.edges.some(e=>e.id===edge.id)) edge.id += "_";
          flow.edges.push(edge);
        }
        if (night?.action_type==="interact" && night.interact_action==="feed" && !night.bubble && !night.send_to_soul) {
          night.action_type="diary";
          delete night.interact_action;
        }
        const study = original.quick_actions.find(q=>q.id==="study")!;
        if (flow.quick_actions.length<20 && !flow.quick_actions.some(q=>q.id===study.id)) flow.quick_actions.push(study);
        for (const rule of original.auto_rules.slice(0,4)) {
          if (flow.auto_rules.length<20 && !flow.auto_rules.some(r=>r.id===rule.id || r.trigger===rule.trigger) &&
              flow.nodes.some(n=>n.id===rule.node_id)) flow.auto_rules.push(rule);
        }
        upgraded = true;
      }
      if (!upgraded) return flow;
      return init ? this.save(flow) : validate(flow);
    }
    const config = migrate(legacy(join(this.root, "custom-behaviors.json")));
    for (const q of config.quick_actions) {
      const src = iconPath(q.icon);
      if (src && !this.path(src, config.theme_id)) delete q.icon;
    }
    if (init) this.save(config);
    return config;
  }
  save(config: Flow) {
    validate(config);
    for (const n of config.nodes) if (!this.path(n.src, config.theme_id)) invalid("找不到素材，节点为「" + n.label + "」");
    for (const q of config.quick_actions) {
      const src = iconPath(q.icon);
      if (src && !this.path(src, config.theme_id)) invalid("找不到按钮「" + q.label + "」的图标");
    }
    writeJson(this.configPath, config);
    return config;
  }
  state(flow: Flow, now: number): Bedroom {
    const saved: Bedroom | undefined = existsSync(this.statePath) ? readJson(this.statePath) : undefined;
    if (saved && flow.nodes.some(n => n.id === saved.current_node_id)) {
      if (saved.bubble && saved.bubble.until <= now) saved.bubble = null;
      return saved;
    }
    const old = saved ?? legacy(join(this.root, "room-state.json"));
    const first = waiting(flow);
    return {
      current_node_id: first.id, prev_node_id: null, node_entered_at: now, node_advance_at: null, updated_at: now,
      lamp: first.lamp_default ?? false, weather: weathers.includes(old.weather) ? old.weather : "auto",
      mood: "平静", energy: 80, happiness: 80, affection: Number(old.affection) || 0, visits: Number(old.visits) || 0,
      last_visit_at: Number(old.last_visit_at ?? old.lastVisitAt) || 0, manual_until: 0,
      bubble: first.prompt_bubble ? { text: first.prompt_bubble, until: now + 6000 } : null,
      notes: Array.isArray(old.notes) ? old.notes.filter((n: Bedroom["notes"][number]) => typeof n?.text === "string").slice(-30) : [],
      events: saved?.events ?? [],
    };
  }
  custom(create = false) { return folder(this.root, "custom-assets", create); }
  themes(create = false) { return folder(this.root, "themes", create); }
  theme(id: string) { return folder(this.themes(), id); }
  path(src: string, theme: string) {
    if (scenes.includes(src)) return join(assets, src);
    const [group, name, ...tail] = src.split("/");
    if (tail.length) invalid("无效素材路径");
    const dir = group === "custom-assets" ? this.custom() : group === "videos" ? folder(this.theme(theme), "videos") : null;
    return dir ? fileAt(dir, mediaName(name)) : null;
  }
  list(id: string) {
    const list = (dir: string, prefix: string) => existsSync(dir) ? readdirSync(dir, { withFileTypes: true })
      .filter(f => f.isFile() && mediaPattern.test(f.name)).map(f => prefix + f.name) : [];
    return [...scenes, ...list(this.custom(), "custom-assets/"),
      ...(id === builtinId ? [] : list(folder(this.theme(id), "videos"), "videos/"))].map(src => ({
        src, media_kind: src.startsWith("scenes/") ? "builtin" : mediaKind(src),
      }));
  }
  upload(filename: unknown, data: unknown) {
    const name = mediaName(filename);
    const file = randomUUID().slice(0, 8) + "-" + name.slice(-120);
    const bytes = decode(data, 24 * 1024 * 1024);
    writeFileSync(join(this.custom(true), file), bytes, { flag: "wx" });
    return { src: "custom-assets/" + file, file, media_kind: mediaKind(file) };
  }
  remove(filename: unknown) {
    const file = mediaName(filename);
    const node = this.read().nodes.find(n => n.src.toLowerCase() === "custom-assets/" + file.toLowerCase());
    if (node) invalid("节点「" + node.label + "」正在使用此素材");
    const button = this.read().quick_actions.find(q => iconPath(q.icon)?.toLowerCase() === "custom-assets/" + file.toLowerCase());
    if (button) invalid("快捷按钮「" + button.label + "」正在使用此图标");
    const path = fileAt(this.custom(), file);
    if (!path) invalid("未找到素材");
    rmSync(path);
  }
}
