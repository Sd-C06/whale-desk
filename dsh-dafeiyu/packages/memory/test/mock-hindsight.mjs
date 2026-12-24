import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";

export async function mockHindsight(t) {
  const banks = new Map(), requests = [];
  const mock = { banks, requests, intercept: null };
  const server = createServer(async (req, res) => {
    const reply = (code, value) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(value));
    try {
      const bytes = [];
      for await (const chunk of req) bytes.push(chunk);
      const body = bytes.length ? JSON.parse(Buffer.concat(bytes)) : undefined;
      const [, v1, tenant, banksPath, rawBank, resource, rawId] = req.url.split("/");
      const bank = rawBank && decodeURIComponent(rawBank), id = rawId && decodeURIComponent(rawId);
      const request = { method: req.method, path: req.url, bank, resource, id, body };
      requests.push(request);
      if (await mock.intercept?.(request, reply, res)) return;
      if (req.url === "/health") return reply(200, { status: "healthy" });
      if (req.url === "/version") return reply(200, { api_version: "1.1.0" });
      if (req.url.startsWith("/v1/default/banks?")) {
        const query = new URL(req.url, "http://localhost").searchParams.get("q");
        const matches = [...banks.keys()].filter(name => name.includes(query)).map(bank_id => ({ bank_id }));
        return reply(200, { total: matches.length, banks: matches });
      }
      assert.deepEqual([v1, tenant, banksPath], ["v1", "default", "banks"]);
      const state = banks.get(bank) ?? { docs: new Map(), overrides: {} };
      if (!banks.has(bank)) {
        if (req.method === "GET" || req.method === "DELETE") return reply(404, { detail: "Bank not found" });
        if (!(resource === "memories" && id === "recall")) banks.set(bank, state);
      }
      if (!resource && req.method === "PUT") return reply(200, { bank_id: bank });
      if (resource === "stats?refresh=true" && req.method === "GET") {
        return reply(200, { bank_id: bank, total_documents: state.docs.size, total_nodes: state.docs.size,
          operations_by_status: {}, last_memory_write_at: null });
      }
      if (resource === "config") {
        if (req.method === "PATCH") {
          assert.deepEqual(body, { updates: { retain_extraction_mode: "chunks" } });
          Object.assign(state.overrides, body.updates);
        } else assert.equal(req.method, "GET");
        return reply(200, { bank_id: bank, config: { retain_extraction_mode: "concise", ...state.overrides }, overrides: state.overrides });
      }
      if (resource === "memories" && req.method === "POST") {
        if (id === "recall") {
          assert.equal(typeof body.query, "string");
          if (body.types) assert.deepEqual(body.types, ["world", "experience"]);
          const matches = [...state.docs.values()].filter(doc =>
            (!body.tags || body.tags.every(tag => doc.tags.includes(tag))) &&
            (doc.original_text.includes(body.query) || body.query === "想参加茶艺社的复盘，该去哪里？"));
          return reply(200, { results: matches.map(doc => ({
            id: doc.id + "-fact", document_id: doc.id, text: doc.original_text, metadata: doc.document_metadata,
          })) });
        }
        assert.equal(body.async, false);
        assert.equal(body.items.length, 1);
        const [item] = body.items;
        assert.ok(["replace", "append"].includes(item.update_mode));
        const existing = state.docs.get(item.document_id)?.original_text;
        state.docs.set(item.document_id, { id: item.document_id, bank_id: bank, tags: item.tags,
          original_text: existing && item.update_mode === "append" ? existing + "\n" + item.content : item.content,
          document_metadata: item.metadata, memory_unit_count: 1 });
        return reply(200, { success: true, bank_id: bank, async: false, items_count: 1 });
      }
      if (resource === "documents") {
        const doc = state.docs.get(id);
        if (!doc) return reply(404, { detail: "Document not found" });
        if (req.method === "GET") return reply(200, doc);
        if (req.method === "DELETE") {
          state.docs.delete(id);
          return reply(200, { success: true, document_id: id, message: "Document deleted", memory_units_deleted: 1 });
        }
      }
      return reply(404, { detail: "Unknown endpoint" });
    } catch (err) { reply(500, { detail: String(err) }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return Object.assign(mock, { url: "http://127.0.0.1:" + server.address().port });
}
