import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { assertInteger, assertUtcIso, invalid, type PagedSearchResult, type SearchQuery } from "@dafeiyu/contracts";
import { readRecord, transaction } from "./schema.js";

function grams(run: string): string[] {
  const chars = [...run];
  return chars.length === 1 ? chars : chars.slice(1).map((ch, i) => chars[i] + ch);
}
export function tokenizeChinese2Gram(text: string): string[] {
  const tokens = new Set<string>();
  for (const run of text.match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) ?? []) {
    const parts = /^\p{Script=Han}/u.test(run) ? grams(run) : [run];
    for (const token of parts) tokens.add(token.normalize("NFKC").toLowerCase());
  }
  return [...tokens];
}

// A substring can begin/end inside a word or a Han run. Only require tokens that
// must exist in every containing document. instr() checks the entire raw query.
function matchQuery(q: string): string | null {
  const tokens = new Set<string>();
  for (const match of q.matchAll(/\p{Script=Han}{2,}/gu))
    for (const token of grams(match[0])) tokens.add(token.normalize("NFKC").toLowerCase());
  for (const match of q.matchAll(/(?<=[^\p{L}\p{N}])[A-Za-z0-9]+(?=[^\p{L}\p{N}])/gu))
    tokens.add(match[0].toLowerCase());
  return tokens.size ? [...tokens].slice(0, 32).map(t => '"' + t.replaceAll('"', '""') + '"').join(" AND ") : null;
}

export class SearchIndex {
  constructor(private db: DatabaseSync, private enabled: boolean) {
    db.function("archive_lower", { deterministic: true }, value => String(value ?? "").toLowerCase());
    db.function("archive_tokens", { deterministic: true }, text => tokenizeChinese2Gram(String(text)).join(" "));
    transaction(db, true, () => {
      if (enabled) db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS search_idx.fts_docs USING fts5(
          namespace UNINDEXED, record_id UNINDEXED, scope_key UNINDEXED, occurred_at UNINDEXED, tokens, tokenize='unicode61');
        CREATE TABLE IF NOT EXISTS search_idx.checkpoint(slot INTEGER PRIMARY KEY, seq INTEGER NOT NULL, token TEXT NOT NULL);
        INSERT INTO search_idx.fts_docs(fts_docs,rank) VALUES('secure-delete',1);
      `);
      this.sync();
    });
  }

  private tip() {
    return this.db.prepare("SELECT seq,change_token FROM record_changes ORDER BY seq DESC LIMIT 1").get();
  }
  private checkpoint() { return this.db.prepare("SELECT seq,token FROM search_idx.checkpoint WHERE slot=1").get(); }
  private current() {
    const checkpoint = this.checkpoint(), tip = this.tip();
    return checkpoint && checkpoint.seq === (tip?.seq ?? 0) && checkpoint.token === (tip?.change_token ?? "");
  }

  // Called inside the archive writer's transaction. WAL commits across attached
  // files can split on power loss. The change token distinguishes divergent tips.
  sync() {
    const db = this.db;
    if (!this.enabled && !db.prepare("SELECT 1 FROM search_idx.sqlite_schema WHERE name='checkpoint'").get()) return;
    if (this.current()) return;
    const checkpoint = this.checkpoint();
    const tip = this.tip();
    const append = `INSERT INTO search_idx.fts_docs(rowid,namespace,record_id,scope_key,occurred_at,tokens)
      SELECT rowid,namespace,id,scope_key,occurred_at,archive_tokens(text) FROM records WHERE deleted_at IS NULL`;
    const replay = checkpoint && (checkpoint.seq === 0 || db.prepare(
      "SELECT 1 FROM record_changes WHERE seq=? AND change_token=?").get(checkpoint.seq, checkpoint.token));
    if (replay) {
      const changed = "SELECT docid FROM record_changes WHERE seq>?";
      db.prepare("DELETE FROM search_idx.fts_docs WHERE rowid IN (" + changed + ")").run(checkpoint.seq);
      db.prepare(append + " AND rowid IN (" + changed + ")").run(checkpoint.seq);
    } else {
      db.exec("DELETE FROM search_idx.fts_docs");
      db.exec(append);
    }
    db.prepare("INSERT OR REPLACE INTO search_idx.checkpoint VALUES (1,?,?)").run(tip?.seq ?? 0, tip?.change_token ?? "");
  }

  search(query: SearchQuery): PagedSearchResult {
    assertInteger(query.limit, "limit", 1);
    if (query.since_iso !== undefined) assertUtcIso(query.since_iso);
    if (query.until_iso !== undefined) assertUtcIso(query.until_iso);
    const desc = query.order === "desc";
    const clauses = ["r.deleted_at IS NULL", "r.scope_key IN (SELECT value FROM json_each(?))"];
    const args: SQLInputValue[] = [JSON.stringify(query.scope_keys)];
    const match = this.enabled && query.q ? matchQuery(query.q) : null;
    if (match) {
      clauses.push("r.rowid IN (SELECT rowid FROM search_idx.fts_docs WHERE fts_docs MATCH ?)");
      args.push(match);
    }
    if (query.since_iso) { clauses.push("r.occurred_at>=?"); args.push(query.since_iso); }
    if (query.until_iso) { clauses.push("r.occurred_at<?"); args.push(query.until_iso); }
    if (query.sender_id) { clauses.push("r.sender_id=?"); args.push(query.sender_id); }
    if (query.sender) {
      const match = ["instr(archive_lower(r.sender_id),?)>0", "instr(archive_lower(r.sender_name),?)>0"];
      args.push(query.sender.toLowerCase(), query.sender.toLowerCase());
      if (query.sender_identities?.length) {
        match.push(`(r.platform,r.account_id,r.sender_id) IN (SELECT value->>'platform',value->>'account_id',
          value->>'external_sender_id' FROM json_each(?))`);
        args.push(JSON.stringify(query.sender_identities));
      }
      clauses.push("(" + match.join(" OR ") + ")");
    }
    if (query.q) { clauses.push("instr(r.text,?)>0"); args.push(query.q); }
    const from = " FROM records r WHERE " + clauses.join(" AND ");
    let after = "";
    const pageArgs = [...args];
    if (query.cursor !== undefined) {
      let key: unknown;
      try { key = JSON.parse(Buffer.from(query.cursor, "base64url").toString()); } catch { invalid("Invalid search cursor"); }
      if (!Array.isArray(key) || key.length !== 2 || !key.every(k => typeof k === "string")) invalid("Invalid search cursor");
      assertUtcIso(key[0]);
      after = desc ? " AND (r.occurred_at,r.id)<(?,?)" : " AND (r.occurred_at,r.id)>(?,?)";
      pageArgs.push(key[0], key[1]);
    }
    const page = (): PagedSearchResult => {
      const total_matched = Number(this.db.prepare("SELECT count(*) n" + from).get(...args)!.n);
      const order = desc ? "r.occurred_at DESC,r.id DESC" : "r.occurred_at,r.id";
      const rows = this.db.prepare("SELECT r.body_json" + from + after + " ORDER BY " + order + " LIMIT ?")
        .all(...pageArgs, query.limit + 1);
      const items = rows.slice(0, query.limit).map(readRecord);
      const last = items.at(-1);
      const next_cursor = last && rows.length > query.limit
        ? Buffer.from(JSON.stringify([last.occurred_at, last.record_id])).toString("base64url") : null;
      return { items, total_matched, next_cursor };
    };
    const result = transaction(this.db, false, () => !match || this.current() ? page() : null);
    return result ?? transaction(this.db, true, () => { this.sync(); return page(); });
  }
}
