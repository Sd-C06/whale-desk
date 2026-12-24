import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Host, WebServerRoute, WebServerService } from "./host.js";
// @ts-expect-error ESM helper copied from vizor-community-ui (GPL-3.0-only)
import { installSystemRoutes } from "./vizor-system.mjs";

const MEDIA_ROUTE = "/api/dsh-skin-vizor/media";
const SKILLS_ROUTE = "/api/dsh-skin-vizor/skills";
const PLUGINS_ROUTE = "/api/dsh-skin-vizor/plugins";

const MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

function resolveMediaDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "vizor-media"),
    resolve(here, "../vizor-src/src/media"),
  ];
  return candidates.find(dir => existsSync(dir)) ?? candidates[0];
}

function isLoopback(req: IncomingMessage): boolean {
  const addr = String(req?.socket?.remoteAddress || "");
  return addr === "" || addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function safeMediaPath(mediaDir: string, requested: string): string | undefined {
  const trimmed = String(requested || "").replace(/^\/+/, "");
  if (!trimmed || trimmed.includes("\0")) return undefined;
  const full = normalize(join(mediaDir, trimmed));
  const root = mediaDir.endsWith(sep) ? mediaDir : mediaDir + sep;
  if (!full.startsWith(root)) return undefined;
  return full;
}

function mediaRoute(mediaDir: string): WebServerRoute {
  return {
    kind: "prefix",
    path: MEDIA_ROUTE,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      if (!isLoopback(req)) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("loopback only");
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "content-type": "text/plain; charset=utf-8" });
        res.end("method not allowed");
        return;
      }
      let pathname: string;
      try {
        pathname = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
      } catch {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        res.end("bad request");
        return;
      }
      const file = safeMediaPath(mediaDir, pathname.slice(MEDIA_ROUTE.length));
      if (!file || !existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }
      const info = statSync(file);
      const type = MIME[extname(file).toLowerCase()] || "application/octet-stream";
      const range = req.headers.range;
      if (range !== undefined) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
        if (match !== null) {
          const rawStart = match[1] === "" ? info.size - Number(match[2]) : Number(match[1]);
          const rawEnd = match[1] === "" || match[2] === "" ? info.size - 1 : Number(match[2]);
          const start = Math.max(0, Math.min(rawStart, info.size - 1));
          const end = Math.max(start, Math.min(rawEnd, info.size - 1));
          res.writeHead(206, {
            "content-type": type,
            "content-range": `bytes ${start}-${end}/${info.size}`,
            "accept-ranges": "bytes",
            "content-length": end - start + 1,
            "cache-control": "public, max-age=3600",
          });
          if (req.method === "HEAD") {
            res.end();
            return;
          }
          createReadStream(file, { start, end }).pipe(res);
          return;
        }
      }
      res.writeHead(200, {
        "content-type": type,
        "content-length": info.size,
        "accept-ranges": "bytes",
        "cache-control": "public, max-age=3600",
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      createReadStream(file).pipe(res);
    },
  };
}

function parseSkillFrontmatter(text: string, fallbackName: string) {
  const meta = { name: fallbackName, description: "" };
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (fm) {
    for (const line of fm[1].split(/\r?\n/)) {
      const m = /^\s*([a-zA-Z0-9_-]+)\s*:\s*(.+?)\s*$/.exec(line);
      if (!m) continue;
      const k = m[1].toLowerCase();
      const v = m[2].replace(/^['"]|['"]$/g, "");
      if (k === "name") meta.name = v;
      if (k === "description") meta.description = v;
    }
  }
  return meta;
}

function discoverLocalSkills() {
  const roots = [
    process.env.DSH_HOME ? join(process.env.DSH_HOME, "skills") : null,
    join(homedir(), ".dsh", "skills"),
    join(homedir(), ".agents", "skills"),
  ].filter((x): x is string => Boolean(x));

  const seen = new Set<string>();
  const skills: Record<string, unknown>[] = [];
  for (const dir of roots) {
    if (!existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillFile = join(dir, entry.name, "SKILL.md");
      if (!existsSync(skillFile)) continue;
      try {
        const content = readFileSync(skillFile, "utf8").slice(0, 4096);
        const parsed = parseSkillFrontmatter(content, entry.name);
        if (seen.has(parsed.name)) continue;
        seen.add(parsed.name);
        skills.push({
          name: parsed.name,
          description: parsed.description,
          provider: "filesystem",
          groupTitle: "用户技能",
          userInvocable: true,
          modelInvocable: true,
        });
      } catch {
        // Ignore unreadable skill files
      }
    }
  }
  return skills;
}

function skillsRoute(): WebServerRoute {
  return {
    kind: "prefix",
    path: SKILLS_ROUTE,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify(body));
      };
      if (!isLoopback(req)) return send(403, { error: "loopback only" });
      if (req.method !== "GET") return send(405, { error: "GET only" });
      try {
        return send(200, { groups: [{ title: "用户技能", skills: discoverLocalSkills() }] });
      } catch (e) {
        return send(500, { error: e instanceof Error ? e.message : String(e) });
      }
    },
  };
}

function discoverProfilePlugins() {
  const dshHome = process.env.DSH_HOME || join(homedir(), ".dsh");
  const candidates = [
    join(dshHome, "profiles", process.env.DSH_PROFILE || "desktop"),
    join(dshHome, "profiles", "desktop"),
    join(dshHome, "profiles", "web"),
  ];
  for (const dir of candidates) {
    const pkgPath = join(dir, "package.json");
    if (!existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        dsh?: { profile?: { bundles?: unknown[] } };
        dependencies?: Record<string, string>;
      };
      const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : [];
      const deps = pkg?.dependencies || {};
      const list = bundles
        .filter((b): b is string => typeof b === "string" && !b.startsWith("@deepseek-ai/"))
        .map(pkgName => {
          let meta: Record<string, unknown> = {};
          try {
            meta = JSON.parse(readFileSync(join(dir, "node_modules", ...pkgName.split("/"), "package.json"), "utf8")) as Record<string, unknown>;
          } catch {
            // Optional metadata
          }
          const authorObj = meta.author as string | { name?: string } | undefined;
          const author = typeof authorObj === "string" ? authorObj : authorObj?.name;
          return {
            name: pkgName,
            version: (typeof meta.version === "string" ? meta.version : deps[pkgName]) || "",
            enabled: true,
            displayName: (typeof meta.displayName === "string" ? meta.displayName : pkgName),
            description: (typeof meta.description === "string" ? meta.description : ""),
            publisher: author || "社区插件",
            status: "normal",
            statusLabel: "",
          };
        });
      if (list.length > 0) return list;
    } catch {
      // Ignore unreadable profiles
    }
  }
  return [];
}

function pluginsRoute(): WebServerRoute {
  return {
    kind: "prefix",
    path: PLUGINS_ROUTE,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify(body));
      };
      if (!isLoopback(req)) return send(403, { error: "loopback only" });
      if (req.method !== "GET") return send(405, { error: "GET only" });
      try {
        return send(200, { plugins: discoverProfilePlugins() });
      } catch (e) {
        return send(500, { error: e instanceof Error ? e.message : String(e) });
      }
    },
  };
}

export function registerVizorRoutes(ctx: Host): () => void {
  const server: WebServerService | undefined = ctx.get?.("webServer") ?? ctx.webServer;
  if (!server || typeof server.register !== "function") return () => {};
  const mediaDir = resolveMediaDir();
  const disposers: (() => void)[] = [];
  try {
    const disposeSys = installSystemRoutes(ctx, server);
    if (typeof disposeSys === "function") disposers.push(disposeSys);
    const d1 = server.register(mediaRoute(mediaDir));
    if (typeof d1 === "function") disposers.push(d1);
    const d2 = server.register(skillsRoute());
    if (typeof d2 === "function") disposers.push(d2);
    const d3 = server.register(pluginsRoute());
    if (typeof d3 === "function") disposers.push(d3);
  } catch (error) {
    ctx.logger.warn("注册 Soul VIZOR 回环路由失败（非致命）：" + String(error));
  }
  return () => {
    for (const dispose of disposers.reverse()) {
      try { dispose(); } catch { /* ignore */ }
    }
  };
}
