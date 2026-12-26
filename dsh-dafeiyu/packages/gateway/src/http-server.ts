import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import {
  assertCaptureGap, assertConversationMetadata, assertInteger, assertText, DafeiyuError, invalid,
  normalizeAdapterMessage, normalizePhoneNotification, nowUtcIso,
  type AdapterHttpContract, type GatewayServer, type GatewayServerOptions, type OutboxResultRequest, type OwnerInboundResult,
} from "@dafeiyu/contracts";
import { SqliteOutbox } from "./outbox.js";
import { bearerGate } from "./auth.js";
import { serveWallpaper } from "./wallpaper.js";

async function readObject(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1024 * 1024) invalid("Request body too large");
    chunks.push(chunk);
  }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { invalid("Invalid JSON"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("Expected JSON object");
  return value as Record<string, unknown>;
}

// BF65 uses json.dumps(..., separators=(',', ':')) with ASCII escaping.
function legacyRequestId(account: string, sender: string, message: string) {
  const identity = JSON.stringify([account, sender, message]).replace(/[\u007f-\uffff]/g,
    char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
  return "clawbot-" + createHash("sha256").update(identity).digest("hex");
}

const healthPath = "/api/health";
const postPaths = ["/api/ingest/conversation-metadata", "/api/ingest/messages", "/api/ingest/capture-gap", "/api/clawbot/binding",
  "/api/ingest/phone-notifications", "/api/clawbot/message", "/api/clawbot/outbox/claim", "/api/clawbot/outbox/result"] as const;
const postRoutes = new Set<string>(postPaths);
type GatewayRoute = `GET ${typeof healthPath}` | "GET /api/sources/:namespace/:id" | `POST ${typeof postPaths[number]}`;
type AssertNoDifference<T extends never> = T;
type RouteDifference = AssertNoDifference<Exclude<GatewayRoute, keyof AdapterHttpContract> | Exclude<keyof AdapterHttpContract, GatewayRoute>>;
type OkBody<K extends keyof AdapterHttpContract> = Extract<AdapterHttpContract[K]["response"], { status: 200 }>["body"];
const notFound = [404, { error: { code: "not_found", message: "Not found" } }] as const;

export function createGatewayServer(opts: GatewayServerOptions): GatewayServer {
  if (opts.host !== "127.0.0.1") invalid("Expected IPv4 loopback");
  assertInteger(opts.port, "port");
  if (opts.port > 65535) invalid("Invalid port");
  const authorize = bearerGate(opts.owner_bearer_token, opts.clawbot_bearer_token);
  const bridge = opts.owner_chat_bridge;
  const outbox = opts.outbox;
  const channels = outbox instanceof SqliteOutbox ? outbox.channels : undefined;
  const pending = new Map<string, Promise<OwnerInboundResult>>();
  const instance = randomUUID();

  function requireBinding(account: string, owner: string) {
    const binding = bridge.getBinding();
    if (!binding || binding.account_id !== account || binding.owner_id !== owner)
      throw new DafeiyuError("FORBIDDEN_BINDING", "Expected the bound owner and account", false);
    channels?.sync(binding);
    return binding;
  }

  async function route(request: IncomingMessage): Promise<readonly [number, unknown]> {
    const path = (request.url ?? "").split("?")[0];
    if (request.method === "GET" && path === healthPath)
      return [200, { service: "bf65-console", pid: process.pid, instance } satisfies OkBody<"GET /api/health">];
    const source = request.method === "GET" && /^\/api\/sources\/([^/]+)\/([^/]+)$/.exec(path);
    if (!source && !(request.method === "POST" && postRoutes.has(path))) return notFound;
    authorize(request, path);
    if (source) {
      let namespace: string, id: string;
      try { namespace = decodeURIComponent(source[1]); id = decodeURIComponent(source[2]); }
      catch { return invalid("Invalid source path"); }
      const record = opts.archive.getRecord(namespace, id);
      if (!record) return notFound;
      const { text, record_id, scope_key, revision, archived_at, namespace: sourceNamespace, ...message } = record;
      const namedMember = message.platform === "wechat" && message.conversation_type === "group"
        && message.sender_id?.startsWith("wechat-member-");
      return [200, { ...record, id: record_id, kind: `${message.platform}-message`,
        ...message.platform === "wechat" && { display_name: message.conversation_title ?? "" },
        metadata: { ...message, event_type: "message", direction: "inbound", received_at: archived_at,
          ...namedMember && { sender_id_type: "display_name" } } } satisfies OkBody<"GET /api/sources/:namespace/:id">];
    }
    const body = await readObject(request);
    switch (path) {
      case "/api/ingest/conversation-metadata": {
        if (!opts.onConversationMetadata) return notFound;
        if (!Array.isArray(body.items)) invalid("Expected items array");
        const items = body.items.map(item => { assertConversationMetadata(item); return item; });
        opts.onConversationMetadata(items);
        return [200, { count: items.length } satisfies OkBody<"POST /api/ingest/conversation-metadata">];
      }
      case "/api/ingest/messages": {
        const result = opts.archive.ingestMessage(normalizeAdapterMessage(body));
        return [result.status === "created" ? 201 : 200, result];
      }
      case "/api/ingest/phone-notifications": {
        if (!opts.archive.ingestPhoneNotification) return notFound;
        const result = opts.archive.ingestPhoneNotification(normalizePhoneNotification(body));
        return [result.status === "created" ? 201 : 200, result];
      }
      case "/api/ingest/capture-gap":
        assertCaptureGap(body);
        return [201, opts.archive.recordCaptureGap(body)];
      case "/api/clawbot/binding": {
        const { account_id, owner_id } = body;
        assertText(account_id, "account_id"); assertText(owner_id, "owner_id");
        const result = await bridge.bindOwnerChannel({ account_id, owner_id });
        requireBinding(account_id, owner_id);
        return [200, result];
      }
      case "/api/clawbot/message": {
        const { account_id, sender_id, message_id, text } = body;
        assertText(account_id, "account_id"); assertText(sender_id, "sender_id");
        if (body.chat_type !== "private") throw new DafeiyuError("FORBIDDEN_BINDING", "Expected a private message", false);
        const binding = requireBinding(account_id, sender_id);
        assertText(message_id, "message_id"); assertText(text, "text");
        const request_id = body.request_id === undefined ? legacyRequestId(account_id, sender_id, message_id) : body.request_id;
        assertText(request_id, "request_id");
        outbox.wakeWaitingContextForOwner(account_id, sender_id, nowUtcIso(opts.clock));
        const cached = channels?.reply(binding, request_id);
        if (cached) return [200, cached];
        const key = JSON.stringify([account_id, sender_id, binding.binding_version, request_id]);
        const running = pending.get(key);
        if (running) return [200, await running];
        const turn = bridge.sendOwnerMessage({ account_id, sender_id, message_id, text, request_id }).then(reply => {
          if (!reply?.ok || reply.request_id !== request_id || !reply.session_id || typeof reply.reply !== "string" || !reply.reply.trim())
            throw new DafeiyuError("UPSTREAM_UNAVAILABLE", "Owner turn returned no matching reply", true);
          if (requireBinding(account_id, sender_id).binding_version !== binding.binding_version)
            throw new DafeiyuError("FORBIDDEN_BINDING", "Owner binding changed during the turn", false);
          channels?.save(binding, reply);
          return reply;
        }).finally(() => pending.delete(key));
        pending.set(key, turn);
        return [200, await turn];
      }
      case "/api/clawbot/outbox/claim": {
        const { account_id, owner_id, limit } = body;
        assertText(account_id, "account_id"); assertText(owner_id, "owner_id"); assertInteger(limit, "limit", 1);
        requireBinding(account_id, owner_id);
        // A non-text or locally deduplicated inbound event also refreshes
        // WeixinOC's context, without starting a new owner chat turn.
        if (request.headers["x-clawbot-context-ready"] === "1")
          outbox.wakeWaitingContextForOwner(account_id, owner_id, nowUtcIso(opts.clock));
        return [200, { items: outbox.claimOutbox({ account_id, owner_id, limit }) }];
      }
      case "/api/clawbot/outbox/result":
        return [200, outbox.reportOutboxResult(body as unknown as OutboxResultRequest)];
      default: return notFound;
    }
  }

  const server = createServer(async (request, response) => {
    if (request.url?.startsWith("/api/wallpaper/") && await serveWallpaper(request,response,opts)) return;
    let status: number, body: unknown;
    try { [status, body] = await route(request); }
    catch (err) {
      const error = err instanceof DafeiyuError ? err : new DafeiyuError("UPSTREAM_UNAVAILABLE", "Upstream request failed", true);
      const codes = { INVALID_ARGUMENT: 400, UNAUTHORIZED: 401, FORBIDDEN_BINDING: 403, SESSION_BUSY: 409, CONFLICT: 409,
        AMBIGUOUS_TARGET: 409, BUDGET_EXCEEDED: 409, UPSTREAM_UNAVAILABLE: 502, STORAGE_ERROR: 502 };
      status = codes[error.code];
      body = { error: { code: error.code.toLowerCase(), message: error.message, retryable: error.retryable } };
    }
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    response.end(JSON.stringify(body));
  });
  return {
    start: () => new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(opts.port, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    }),
    close: () => new Promise<void>((resolve, reject) => {
      if (!server.listening) return resolve();
      server.close(err => err ? reject(err) : resolve());
    }),
    address() {
      const addr = server.address();
      return addr && typeof addr === "object" ? { host: "127.0.0.1", port: addr.port } : null;
    },
  };
}
