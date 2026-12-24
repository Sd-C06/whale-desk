import { open } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import type { GatewayServerOptions } from "@dafeiyu/contracts";

const mediaFile = /^[^/\\:\x00-\x1f]+\.(webp|png|jpe?g|mp4|webm)$/i;

function visualState(view: Record<string,unknown> | null) {
  if (!view) return { ok:true, enabled:false, online:false };
  const text = (v:unknown) => typeof v === "string" ? v : "";
  const number = (v:unknown) => typeof v === "number" && Number.isFinite(v) ? v : 0;
  const counts = view.counts as Record<string,unknown> | undefined;
  const senses = Array.isArray(view.senses) ? view.senses
    .filter(s=>["see","hear","voice"].includes(s?.sense) && ["absent","available","active","muted","error"].includes(s.state))
    .map(({sense,state})=>({sense,state})) : [];
  const visualPose = view.visual_pose === "desk_neutral" ? "desk_neutral" : "";
  const switchPriority = view.switch_priority === "foreground" || view.switch_priority === "manual" ? view.switch_priority : "normal";
  return {
    ok:true, enabled:true, online:true, service:"dafeiyu-wallpaper",
    theme_id:text(view.theme_id), theme_name:text(view.theme_name), node_id:text(view.node_id), node_label:text(view.node_label),
    ...(visualPose ? { visual_pose: visualPose, visual_since: number(view.visual_since) } : {}),
    switch_priority: switchPriority,
    role:text(view.role), media_kind:text(view.media_kind), src:text(view.src), media_url:text(view.media_url),
    lamp:view.lamp === true, weather:text(view.weather), mood:number(view.mood), mood_label:text(view.mood_label),
    energy:number(view.energy), affection:number(view.affection), status_text:text(view.status_text), bubble:text(view.bubble),
    phone_ping_seq:number(view.phone_ping_seq), phone_ping_until:number(view.phone_ping_until), unread:number(view.unread),
    counts:{ matters:number(counts?.matters), todos:number(counts?.todos), pending:number(counts?.pending), backlog:number(counts?.backlog) },
    senses, diary_preview:[...text(view.diary_preview)].slice(0,120).join(""), crossfade_ms:number(view.crossfade_ms), now:number(view.now),
  };
}

async function streamMedia(request:IncomingMessage, response:ServerResponse, path:string, type:string) {
  const file = await open(path);
  try {
    const { size } = await file.stat();
    const range = request.headers.range;
    let start = 0, end = size-1;
    response.setHeader("Accept-Ranges","bytes");
    if (range !== undefined) {
      const parts = /^bytes=(\d*)-(\d*)$/i.exec(range);
      if (parts) {
        start = parts[1] ? Number(parts[1]) : Math.max(0,size-Number(parts[2]));
        if (parts[1] && parts[2]) end = Math.min(end,Number(parts[2]));
      }
      if (!parts || start > end) {
        response.writeHead(416,{"Content-Range":"bytes */"+size}).end();
        return;
      }
      response.setHeader("Content-Range","bytes "+start+"-"+end+"/"+size);
    }
    response.writeHead(range ? 206 : 200,{"Content-Type":type,"Content-Length":end-start+1});
    if (!size) response.end();
    else await pipeline(file.createReadStream({start,end}),response);
  } finally { await file.close(); }
}

// Optional Web wallpaper endpoints are separate from the authenticated adapter contract.
export async function serveWallpaper(req:IncomingMessage, res:ServerResponse, opts:GatewayServerOptions) {
  const path = req.url!.split("?")[0];
  const state = path === "/api/wallpaper/state" && opts.wallpaper_state;
  const media = path === "/api/wallpaper/media" && opts.wallpaper_media;
  if ((!state && !media) || !["GET","OPTIONS"].includes(req.method ?? "")) return false;
  res.setHeader("Access-Control-Allow-Origin","*");
  res.setHeader("Access-Control-Allow-Methods","GET, OPTIONS");
  res.setHeader("Cache-Control","no-store");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Headers","Range");
    res.writeHead(204).end();
    return true;
  }
  try {
    if (state) {
      const body = visualState(await state());
      res.writeHead(200,{"Content-Type":"application/json; charset=utf-8"}).end(JSON.stringify(body));
    } else if (media) {
      const q = new URL(req.url!, "http://127.0.0.1").searchParams;
      const file = q.get("file") ?? "", theme = q.get("theme") ?? undefined;
      const asset = mediaFile.test(file) && !file.includes("..") ? await media({file,theme}) : null;
      if (!asset) res.writeHead(404).end();
      else await streamMedia(req,res,asset.path,asset.content_type);
    }
  } catch {
    if (res.headersSent) res.destroy();
    else res.writeHead(state ? 503 : 404).end();
  }
  return true;
}
