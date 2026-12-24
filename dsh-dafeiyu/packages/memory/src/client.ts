import { assertText, DafeiyuError, invalid, type CuratedDocument, type RecallQuery } from "@dafeiyu/contracts";

type JsonObject = Record<string, unknown>;
function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function malformed(operation: string): never {
  throw new DafeiyuError("UPSTREAM_UNAVAILABLE", "Invalid Hindsight response for " + operation, true);
}
export function segment(id: string): string {
  assertText(id, "Hindsight path segment");
  if (id === "." || id === ".." || /[/\\\u0000-\u001f]/u.test(id)) invalid("Invalid Hindsight path segment");
  return encodeURIComponent(id);
}
function localOrigin(url: string): string {
  const match = /^http:\/\/127\.0\.0\.1:([0-9]{1,5})\/?$/.exec(url);
  const port = Number(match?.[1]);
  if (!match || port < 1 || port > 65535 || port === 8888) invalid("Expected a dedicated HTTP port on 127.0.0.1");
  return "http://127.0.0.1:" + port;
}

// Internal transport. The public memory service binds it to one active bank.
export class HindsightClient {
  private readonly base: string;
  constructor(url: string, readonly bank: string, private readonly send: typeof fetch = fetch) {
    this.base = localOrigin(url) + "/v1/default/banks/" + segment(bank);
  }

  private async request(method: string, path: string, body?: JsonObject, allowMissing = false): Promise<JsonObject | null> {
    let response: Response;
    try {
      response = await this.send(this.base + path, {
        method, redirect: "error", signal: AbortSignal.timeout(180_000),
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (allowMissing && response.status === 404) return null;
        throw new DafeiyuError("UPSTREAM_UNAVAILABLE", "Hindsight HTTP " + response.status,
          response.status >= 500 || [408, 409, 429].includes(response.status), { http_status: response.status });
      }
      const result: unknown = await response.json();
      if (!object(result)) malformed(method + " " + path);
      return result;
    } catch (error) {
      if (error instanceof DafeiyuError) throw error;
      throw new DafeiyuError("UPSTREAM_UNAVAILABLE", "Hindsight request or response body unavailable", true);
    }
  }

  async retain(doc: CuratedDocument, mode: "replace" | "append") {
    if (mode !== "replace" && mode !== "append") invalid("Invalid update_mode");
    const result = await this.request("POST", "/memories", {
      async: false,
      items: [{ document_id: doc.document_id, content: doc.content, update_mode: mode,
        metadata: { content_version: String(doc.content_version), category: doc.category },
        tags: ["category:" + doc.category] }],
    });
    if (result?.success !== true || result.async !== false ||
        result.bank_id !== this.bank || result.items_count !== 1) malformed("retain");
    return result;
  }

  async document(id: string) {
    const result = await this.request("GET", "/documents/" + segment(id), undefined, true);
    if (!result) return null;
    if (result.bank_id !== this.bank || result.id !== id || typeof result.original_text !== "string") malformed("document");
    const metadata = object(result.document_metadata) ? result.document_metadata : {};
    return { content: result.original_text, version: metadata.content_version,
      category: metadata.category, memoryUnits: result.memory_unit_count };
  }

  async delete(id: string) {
    const result = await this.request("DELETE", "/documents/" + segment(id), undefined, true);
    if (result && (result.success !== true || result.document_id !== id)) malformed("delete");
  }

  async recall(query: RecallQuery) {
    const result = await this.request("POST", "/memories/recall", {
      query: query.q, types: ["world", "experience"],
      ...(query.category && { tags: ["category:" + query.category], tags_match: "all_strict" }),
    });
    if (!Array.isArray(result?.results)) malformed("recall");
    return result.results.flatMap((fact: unknown) => {
      if (!object(fact) || typeof fact.text !== "string") malformed("recall fact");
      if (typeof fact.document_id !== "string") return [];
      return [{ id: fact.document_id, text: fact.text,
        version: object(fact.metadata) ? fact.metadata.content_version : undefined }];
    });
  }

  async configureChunks() {
    const result = await this.request("PATCH", "/config", { updates: { retain_extraction_mode: "chunks" } });
    if (result?.bank_id !== this.bank || !object(result.config) || result.config.retain_extraction_mode !== "chunks" ||
        !object(result.overrides) || result.overrides.retain_extraction_mode !== "chunks") malformed("bank config");
  }

  async canInitializeChunks() {
    const settings = await this.request("GET", "/config", undefined, true);
    if (!settings) return true; // PATCH creates a missing bank in Hindsight 1.1.0.
    if (settings.bank_id !== this.bank || !object(settings.config) || !object(settings.overrides) ||
        typeof settings.config.retain_extraction_mode !== "string") malformed("bank config");
    const override = settings.overrides.retain_extraction_mode;
    if (override != null) {
      if (override !== settings.config.retain_extraction_mode) malformed("bank extraction override");
      return false;
    }

    // A new local profile can also point at an existing remote bank. Only adopt an unused one.
    const stats = await this.request("GET", "/stats?refresh=true");
    if (stats?.bank_id !== this.bank || !Number.isInteger(stats.total_documents) ||
        !Number.isInteger(stats.total_nodes) || !object(stats.operations_by_status)) malformed("bank stats");
    return stats.total_documents === 0 && stats.total_nodes === 0 && stats.last_memory_write_at == null &&
      Object.values(stats.operations_by_status).every(count => count === 0);
  }
}
