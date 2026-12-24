import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { invalid } from "@dafeiyu/contracts";
import { builtinId, defaults } from "./bedroom-defaults.js";
import type { Flow, FlowNode, Role } from "./bedroom-types.js";
import { assets, BedroomStore, decode, fileAt, folder, iconPath, mediaKind, mediaName, readJson, scenes, validate, word, writeJson } from "./bedroom-store.js";

const maxBytes = 80 * 1024 * 1024;
const coverName = /^cover\.(webp|png|jpe?g)$/i;
function checkName(name: string) {
  if (name === "theme.json" || name === "videos/" || coverName.test(name)) return;
  if (!name.startsWith("videos/")) invalid("主题包仅支持 theme.json、封面与 videos 下的素材");
  mediaName(name.slice(7));
}
function limit(count: number, bytes: number) {
  if (count > 200 || bytes > maxBytes) invalid("每个主题包限 200 个文件，解压后最多 80 MiB");
}

// Classic single-disk ZIP. Central directory sizes also cover streaming writers with data descriptors.
export function zip(files: Map<string, Buffer>, compress = true) {
  for (const name of files.keys()) checkName(name);
  return writeZip(files,compress);
}

export function wallpaperZip() {
  const project = "wallpaper-engine/dafeiyu-bedroom";
  const dir = [join(assets,"../../..",project), join(import.meta.dirname,"..",project),
    join(assets,"..",project), join(process.cwd(),project), join(process.cwd(),"dsh-dafeiyu",project)]
    .find(base=>existsSync(join(base,"project.json"))) ?? invalid("未找到 Wallpaper Engine 工程，请重新构建插件");
  const entries: [string, string][] = [];
  for (const name of ["project.json","preview.jpg","index.html","app.js","style.css","reactions.js","motion-player.js", ...scenes]) {
    const path = fileAt(name.startsWith("scenes/") ? folder(dir,"scenes") : dir, name.split("/").at(-1)!);
    if (!path) invalid("壁纸工程缺少文件 "+name);
    entries.push([name, path]);
  }
  const motionDir = join(dir, "motion");
  if (existsSync(motionDir)) {
    const manifestPath = fileAt(motionDir, "manifest.js");
    const allowed = new Set<string>();
    if (manifestPath) {
      entries.push(["motion/manifest.js", manifestPath]);
      const text = readFileSync(manifestPath, "utf8");
      for (const m of text.matchAll(/motion\/([a-z0-9._-]+\.(?:webm|mp4))/gi)) allowed.add(m[1]);
    }
    for (const entry of readdirSync(motionDir, { withFileTypes: true })) {
      if (!entry.isFile() || entry.name === "manifest.js" || !/\.(mp4|webm)$/i.test(entry.name)) continue;
      if (allowed.size && !allowed.has(entry.name)) continue;
      const path = fileAt(motionDir, entry.name);
      if (path) entries.push(["motion/" + entry.name, path]);
    }
  }
  let planned = 0;
  for (const [, path] of entries) limit(entries.length, planned += statSync(path).size);
  const files = new Map<string, Buffer>();
  for (const [name, path] of entries) files.set(name, readFileSync(path));
  return writeZip(files,true);
}

function writeZip(files: Map<string, Buffer>, compress: boolean) {
  const chunks: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0, total = 0;
  for (const [name, data] of files) {
    limit(files.size, total += data.length);
    const filename = Buffer.from(name);
    const alreadyPacked = /\.(mp4|webm|webp|jpe?g|png)$/i.test(name);
    const zipped = compress && !alreadyPacked ? deflateRawSync(data, { level: 1 }) : data;
    const body = zipped.length < data.length ? zipped : data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(body === data ? 0 : 8, 8);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    chunks.push(local, filename, body);
    directory.push(central, filename);
    offset += local.length + filename.length + body.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.reduce((sum, b) => sum + b.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...directory, end]);
}

export function unzip(buf: Buffer) {
  const bad = () => invalid("无法读取 ZIP，请核对主题包格式与文件完整性");
  const u16 = (p: number) => buf.readUInt16LE(p), u32 = (p: number) => buf.readUInt32LE(p);
  const files = new Map<string, Buffer>(), names = new Set<string>();
  let end = buf.length - 22;
  while (end >= 0 && end >= buf.length - 65557 && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== buf.length)) end--;
  if (end < 0 || end < buf.length - 65557 || u32(end + 4) || u16(end + 8) !== u16(end + 10)) bad();
  const count = u16(end + 10), central = u32(end + 16);
  if (central + u32(end + 12) !== end) bad();
  let pos = central, total = 0;
  limit(count, total);
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50 || (u16(pos + 8) & 1) || (u16(pos + 40) & 0xf000) === 0xa000) bad();
    const method = u16(pos + 10), packed = u32(pos + 20), size = u32(pos + 24), local = u32(pos + 42);
    limit(count, total += size);
    const name = buf.toString("utf8", pos + 46, pos + 46 + u16(pos + 28));
    checkName(name);
    if (names.has(name.toLowerCase()) || local + 30 > central || u32(local) !== 0x04034b50 ||
        method !== u16(local + 8) || ![0,8].includes(method) || (u16(local + 6) & 1) ||
        name !== buf.toString("utf8", local + 30, local + 30 + u16(local + 26))) bad();
    names.add(name.toLowerCase());
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    if (start + packed > central) bad();
    const data = buf.subarray(start, start + packed);
    let raw: Buffer;
    try { raw = method === 8 ? inflateRawSync(data, { maxOutputLength: Math.max(1, size) }) : data; }
    catch { return bad(); }
    if (raw.length !== size || crc32(raw) !== u32(pos + 16)) bad();
    if (name !== "videos/") files.set(name, raw);
    pos += 46 + u16(pos + 28) + u16(pos + 30) + u16(pos + 32);
  }
  if (pos !== end || !files.has("theme.json")) bad();
  return files;
}

interface FishNode {
  id: string; role: string; label?: string; loop?: boolean; video?: string; media_id?: string;
  x?: number; y?: number; duration?: number; prompt_bubble?: string;
}
interface FishConfig {
  flow: { nodes: FishNode[]; edges?: Flow["edges"] };
  library?: { id: string; video: string; duration?: number }[];
  settings?: { crossfade_ms?: number };
}
function fishFlow(config: FishConfig): Flow {
  const flow = defaults();
  const library = new Map((config.library ?? []).map(item => [item.id, item]));
  const roles: Record<string, Role> = { study:"study", wait: "wait", phone: "phone", both: "work", work: "work",
    both_done: "work", work_done: "work", transition: "transition", action: "action", sleep: "sleep", alert: "alert" };
  flow.nodes = config.flow.nodes.map((n, i): FlowNode => {
    const item = n.media_id && library.get(n.media_id) || undefined;
    const src = item?.video || n.video || "";
    const role = roles[n.role] ?? "action";
    const duration = n.duration || item?.duration;
    return { id: n.id, label: n.label || n.id, role, src, media_kind: mediaKind(src),
      loop: n.role?.endsWith("_done") ? false : n.loop ?? (role !== "action" && role !== "transition"),
      x: Math.max(0, n.x ?? 60 + i % 3 * 245), y: Math.max(0, n.y ?? 60 + Math.floor(i / 3) * 125),
      duration_sec: duration || undefined, prompt_bubble: n.prompt_bubble };
  });
  flow.edges = (config.flow.edges ?? []).map((e, i) => ({ id: e.id || "e" + i, from: e.from, to: e.to, label: e.label || "" }));
  flow.crossfade_ms = Math.min(2000, Math.max(0, config.settings?.crossfade_ms ?? 450));
  flow.hotspots = [];
  flow.quick_actions = flow.nodes.slice(0, 20).map(n => ({ id: n.id, label: n.label.slice(0, 40), node_id: n.id }));
  const triggers = { memory_write:"study", journal_settle:"study", device_operating:"work", late_idle:"sleep", soul_busy: "work", phone_activity: "phone", urgent_notice: "alert", quiet_hours: "sleep", idle: "wait", time_range: "" };
  flow.auto_rules = flow.auto_rules.flatMap(rule => {
    const n = flow.nodes.find(n => n.role === triggers[rule.trigger] && n.loop);
    return n ? [{ ...rule, node_id: n.id }] : [];
  });
  return flow;
}

export class ThemeLibrary {
  constructor(private store: BedroomStore) {}
  get(id: string) {
    if (id === builtinId) return defaults();
    const path = fileAt(this.store.theme(id), "theme.json");
    if (!path) invalid("未找到该主题");
    return validate(readJson(path));
  }
  list() {
    const path = this.store.themes();
    const ids = existsSync(path) ? readdirSync(path, { withFileTypes: true }).filter(f => f.isDirectory() && f.name.startsWith("theme-")).map(f => f.name) : [];
    return [builtinId, ...ids].map(theme_id => {
      const { theme_name, nodes } = this.get(theme_id);
      const cover = theme_id === builtinId ? "scenes/pose-bed-rest.webp" :
        readdirSync(this.store.theme(theme_id)).find(f => coverName.test(f));
      return { theme_id, theme_name, node_count: nodes.length, cover };
    });
  }
  import(filename: unknown, data: unknown) {
    if (typeof filename !== "string" || !/\.(zip|fishtheme)$/i.test(filename)) invalid("请选择 ZIP 或 fishtheme 主题包");
    const files = unzip(decode(data, maxBytes + 1024 * 1024));
    const source = JSON.parse(files.get("theme.json")!.toString("utf8").replace(/^\uFEFF/, ""));
    const id = "theme-" + randomUUID();
    let config: Flow;
    try {
      config = source.config?.flow ? fishFlow(source.config) : source.config ?? source;
      config.theme_id = id;
      config.theme_name = word(source.meta?.name || config.theme_name || filename.replace(/\.[^.]+$/, ""), "主题名");
      validate(config);
    } catch { return invalid("主题配置不完整，请检查节点、媒体和循环等待节点"); }
    for (const n of config.nodes) if (n.media_kind !== "builtin" && (!n.src.startsWith("videos/") || !files.has(n.src)))
      invalid("主题包缺少素材，节点为「" + n.label + "」");
    for (const q of config.quick_actions) {
      const src = iconPath(q.icon);
      if (src && (!src.startsWith("videos/") || !files.has(src))) invalid("主题包缺少按钮图标「" + q.label + "」");
    }
    const root = this.store.themes(true);
    const tmp = join(root, "." + id);
    mkdirSync(tmp);
    try {
      mkdirSync(join(tmp, "videos"));
      for (const [name, bytes] of files) if (name !== "theme.json") writeFileSync(join(tmp, name), bytes, { flag: "wx" });
      writeJson(join(tmp, "theme.json"), config);
      renameSync(tmp, join(root, id));
    } finally { rmSync(tmp, { recursive: true, force: true }); }
    return config;
  }
  export(flow: Flow) {
    const files = new Map<string, Buffer>(), paths = new Map<string, string>();
    const config = structuredClone(flow);
    let total = 0;
    const pack = (src: string) => {
      const known = paths.get(src);
      if (known) return known;
      const path = this.store.path(src, flow.theme_id) ?? invalid("找不到主题素材");
      limit(files.size + 1, total += statSync(path).size);
      const name = "videos/" + paths.size + "-" + src.split("/").pop()!.slice(-150);
      files.set(name, readFileSync(path));
      paths.set(src, name);
      return name;
    };
    for (const n of config.nodes) if (n.media_kind !== "builtin") n.src = pack(n.src);
    for (const q of config.quick_actions) {
      const src = iconPath(q.icon);
      if (src) q.icon = pack(src);
    }
    const current = this.list().find(t => t.theme_id === flow.theme_id)?.cover;
    const photo = config.nodes.find(n => n.media_kind === "image");
    const cover = current && coverName.test(current) ? current : photo ? "cover" + extname(photo.src) : "cover.webp";
    files.set(cover, current && coverName.test(current)
      ? readFileSync(fileAt(this.store.theme(flow.theme_id), current) ?? invalid("无法读取封面"))
      : photo ? files.get(photo.src)! : readFileSync(join(assets, "scenes/pose-bed-rest.webp")));
    files.set("theme.json", Buffer.from(JSON.stringify({ schema: 1, meta: { name: flow.theme_name, cover }, config })));
    return zip(files);
  }
  remove(id: string) {
    if (id === builtinId || id === this.store.read().theme_id) invalid("不能删除内置主题或使用中的主题");
    if (!/^theme-[a-f0-9-]{36}$/.test(id)) invalid("未找到该主题");
    this.get(id);
    rmSync(this.store.theme(id), { recursive: true });
  }
}
