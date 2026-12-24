import { existsSync, readdirSync } from "node:fs";
import { open } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { DafeiyuError } from "@dafeiyu/contracts";
import type { Host } from "../host.js";
import { object } from "../tools.js";
import { actions } from "./bedroom-defaults.js";
import type { Behaviors, Flow } from "./bedroom-types.js";
import { assets, fileAt, mediaName, word } from "./bedroom-store.js";
import type { FeiyuRoomService } from "./feiyu-room-service.js";
import { wallpaperZip } from "./theme-zip.js";

const base = "/api/dafeiyu/feiyu-room/";
const types: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8", ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".mp4": "video/mp4", ".webm": "video/webm", ".wav": "audio/wav", ".mp3": "audio/mpeg",
  ".md": "text/markdown; charset=utf-8", ".json": "application/json",
};
async function asset(path: string | null, req: Request) {
  if (!path) return Response.json({ ok: false, error: "未找到素材" }, { status: 404 });
  const file = await open(path);
  try {
    const { size } = await file.stat();
    const headers = new Headers({ "Content-Type": types[extname(path).toLowerCase()] ?? "application/octet-stream",
      "Cache-Control": "private, no-cache", "Accept-Ranges": "bytes" });
    const range = req.headers.get("range");
    let start = 0, end = size - 1;
    if (range) {
      const parts = /^bytes=(\d*)-(\d*)$/i.exec(range);
      if (parts) {
        start = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]));
        if (parts[1] && parts[2]) end = Math.min(end, Number(parts[2]));
      }
      if (!parts || start > end) return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
      headers.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
    }
    const buffer = new Uint8Array(end - start + 1);
    for (let offset = 0; offset < buffer.length;) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, start + offset);
      if (!bytesRead) throw new Error("素材读取中断");
      offset += bytesRead;
    }
    headers.set("Content-Length", String(buffer.length));
    return new Response(buffer, { status: range ? 206 : 200, headers });
  } finally { await file.close(); }
}

export function registerRoomRoutes(ctx: Host, room: FeiyuRoomService) {
  const { store, themes } = room;
  function register(path: string, methods: string[], fetch: (req: Request) => Promise<Response>) {
    ctx.connection.fetch.register({ path: base + path, methods, requestBody: "buffered", fetch });
  }
  // DSH 0.2.1-rc.2 matches exact paths and disallows empty segments.
  register("room", ["GET"], async req => Response.redirect(new URL(base + "room/index.html", req.url), 302));
  for (const entry of readdirSync(assets, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    register("room/" + relative(assets, file).split(sep).join("/"), ["GET"], req => asset(file, req));
  }
  const motionDir = [
    join(assets, "motion"),
    join(import.meta.dirname, "../wallpaper-engine/dafeiyu-bedroom/motion"),
    join(assets, "../../..", "wallpaper-engine/dafeiyu-bedroom/motion"),
  ].find(dir => existsSync(dir));
  if (motionDir && motionDir !== join(assets, "motion")) {
    for (const entry of readdirSync(motionDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      register("room/motion/" + relative(motionDir, file).split(sep).join("/"), ["GET"], req => asset(file, req));
    }
  }
  function api(path: string, methods: string[], handler: (a: Record<string, unknown>, req: Request) => unknown) {
    register("api/" + path, methods, async req => {
      try {
        const args = req.method === "GET" ? Object.fromEntries(new URL(req.url).searchParams) : object(await req.json());
        const data = await handler(args, req);
        return data instanceof Response ? data : Response.json(data, { headers: { "cache-control": "no-store" } });
      } catch (error) {
        const status = error instanceof SyntaxError || (error instanceof DafeiyuError && error.code === "INVALID_ARGUMENT") ? 400
          : error instanceof DafeiyuError && error.code === "SESSION_BUSY" ? 409 : 500;
        return Response.json({ ok: false, error: error instanceof DafeiyuError ? error.message :
          status === 400 ? "请核对房间配置或主题包格式" : "房间暂时无法完成操作，请检查存档或主会话状态" }, { status });
      }
    });
  }
  api("home/state", ["GET"], async () => (await room.home()).home);
  api("home/act", ["POST"], async input => ({ ok: true, ...await room.home(input) }));
  api("flow/ended", ["POST"], async input => ({ ok: true, ...await room.home(undefined, input) }));
  api("room/chat", ["POST"], input => room.chat(input));
  api("status", ["GET"], () => room.status());
  api("flow", ["GET","POST"], (input, req) => {
    const config = req.method === "GET" ? store.read(true) : room.saveFlow((input.config ?? input) as Flow);
    return { ok: true, config, media: store.list(config.theme_id) };
  });
  api("behaviors", ["GET","POST"], (input, req) => {
    const flow = store.read(true);
    if (req.method === "POST") {
      const { auto_sync, quick_actions, auto_rules } = (input.config ?? input) as Behaviors;
      room.saveFlow(Object.assign(flow, { auto_sync, quick_actions, auto_rules }));
    }
    const { auto_sync, quick_actions, auto_rules } = flow;
    return { ok: true, config: { auto_sync, quick_actions, auto_rules }, actions,
      destinations: flow.nodes.map(({ id, label }) => ({ id, label })) };
  });
  api("media/list", ["GET"], () => ({ ok: true, media: store.list(store.read().theme_id) }));
  api("media/upload", ["POST"], a => ({ ok: true, ...store.upload(a.filename, a.data_base64) }));
  api("media/delete", ["POST"], a => { store.remove(a.file ?? a.filename); return { ok: true }; });
  api("custom-asset", ["GET"], (a, req) => asset(fileAt(store.custom(), mediaName(a.file)), req));
  api("theme-asset", ["GET"], (a, req) => {
    const id = word(a.theme, "主题");
    const name = word(a.file, "素材", 200);
    if (/^cover\.(png|jpe?g|webp)$/i.test(name)) return asset(fileAt(store.theme(id), name), req);
    return asset(store.path("videos/" + mediaName(name.replace(/^videos\//, "")), id), req);
  });
  api("themes", ["GET"], () => ({ ok: true, current: store.read().theme_id, themes: themes.list() }));
  api("themes/apply", ["POST"], a => ({ ok: true, config: room.saveFlow(themes.get(word(a.theme_id, "主题")), true) }));
  api("themes/import", ["POST"], a => {
    const { theme_id, theme_name } = themes.import(a.filename, a.data_base64);
    return { ok: true, theme_id, theme_name };
  });
  api("themes/export", ["GET"], () => new Response(new Uint8Array(themes.export(store.read())), { headers: {
    "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="dafeiyu-bedroom.zip"', "Cache-Control": "no-store",
  } }));
  api("wallpaper/export", ["GET"], () => new Response(new Uint8Array(wallpaperZip()), { headers: {
    "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="dafeiyu-wallpaper-engine.zip"', "Cache-Control": "no-store",
  } }));
  api("themes/delete", ["POST"], a => { themes.remove(word(a.theme_id, "主题")); return { ok: true }; });
}
