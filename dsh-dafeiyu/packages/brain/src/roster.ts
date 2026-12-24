import {
  assertId,
  assertSourceRef,
  assertText,
  invalid,
  type ArchivedRecord,
  type RosterPerson,
  type RosterIdentity,
  type SqliteTx,
} from "@dafeiyu/contracts";
import { dirty, id, json } from "./shared.js";

type Fact = NonNullable<RosterPerson["facts"]>[number];
export function putFact(tx: SqliteTx, person: string, f: Fact) {
  assertSourceRef(f.source_ref);
  assertText(f.content, "content");
  const kind = f.fact_type === "role" ? "factual_role" : f.fact_type;
  if (!["factual_role", "communication_pref", "subjective_note"].includes(kind)) invalid("Invalid profile type");
  tx.prepare("INSERT OR IGNORE INTO brain_member_profiles VALUES (?,?,?,?,?,?,?)").run(
    person,
    kind,
    f.content,
    f.source_ref.namespace,
    f.source_ref.record_id,
    JSON.stringify(f.source_ref),
    f.evidence_status,
  );
}
function csv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += c;
        i++;
      } else quoted = !quoted;
    } else if (!quoted && c === ",") {
      row.push(cell);
      cell = "";
    } else if (!quoted && c === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (quoted) invalid("Unclosed CSV quote");
  if (cell || row.length) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }
  const header = rows.shift() ?? [];
  return rows
    .filter((r) => r.some(Boolean))
    .map((r) => {
      if (r.length !== header.length) invalid("CSV row length differs from header");
      return Object.fromEntries(header.map((h, i) => [h.trim(), r[i]]));
    });
}
function flag(v: unknown, defaultValue: boolean) {
  if (v === undefined || v === "") return defaultValue;
  if ([true, "true", "1", 1].includes(v as string)) return true;
  if ([false, "false", "0", 0].includes(v as string)) return false;
  return invalid("Invalid roster flag");
}
function identityKey(i: RosterIdentity) {
  return id("ri_", i.platform, i.account_id, i.external_sender_id);
}
function putIdentity(tx: SqliteTx, person: string, i: RosterIdentity) {
  if (!["qq", "wechat", "clawbot"].includes(i.platform)) invalid("Invalid roster platform");
  for (const key of ["external_sender_id", "account_id", "display_name"] as const) assertText(i[key], key);
  const key = identityKey(i);
  const old = tx.prepare("SELECT person_id,confirmed FROM brain_roster_identities WHERE identity_id=?").get(key);
  if (old && old.person_id !== person) {
    if (old.confirmed || !i.confirmed) invalid("Identity already assigned to a different person");
    // Only a newly confirmed explicit mapping can adopt an observed identity.
    const observed = id("ps_", key);
    if (old.person_id !== observed) invalid("Explicit roster identity needs reconciliation");
    tx.prepare("UPDATE OR IGNORE brain_member_profiles SET person_id=? WHERE person_id=?").run(person, observed);
    tx.prepare("DELETE FROM brain_member_profiles WHERE person_id=?").run(observed);
    tx.prepare("UPDATE brain_shared_todos SET assignee_person_id=? WHERE assignee_person_id=?").run(
      person,
      observed,
    );
    tx.prepare("DELETE FROM brain_identity_suggestions WHERE candidate_identity_id=? OR target_person_id=?").run(
      key,
      observed,
    );
  }
  tx.prepare(
    `INSERT INTO brain_roster_identities VALUES (?,?,?,?,?,?,?) ON CONFLICT(identity_id) DO UPDATE SET
    person_id=excluded.person_id,display_name=excluded.display_name,confirmed=MAX(confirmed,excluded.confirmed)`,
  ).run(key, person, i.platform, i.account_id, i.external_sender_id, i.display_name, Number(i.confirmed));
  if (old && old.person_id !== person)
    tx.prepare("DELETE FROM brain_roster_people WHERE person_id=?").run(old.person_id);
}

export function importPeople(tx: SqliteTx, format: "csv" | "json", content: string) {
  const clean = content.replace(/^\uFEFF/, "");
  let rows;
  try {
    rows = format === "json" ? JSON.parse(clean) : csv(clean);
  } catch {
    return invalid("Malformed roster");
  }
  if (!Array.isArray(rows)) invalid("Expected roster array");
  for (const r of rows) {
    if (!r || typeof r !== "object") invalid("Invalid roster row");
    assertId("person", r.person_id);
    assertText(r.display_name, "display_name");
    assertText(r.org_name, "org_name");
    const old = tx.prepare("SELECT is_owner FROM brain_roster_people WHERE person_id=?").get(r.person_id);
    tx.prepare(
      `INSERT INTO brain_roster_people VALUES (?,?,?,?) ON CONFLICT(person_id) DO UPDATE SET
      display_name=excluded.display_name,org_name=excluded.org_name,is_owner=excluded.is_owner`,
    ).run(r.person_id, r.display_name, r.org_name, Number(flag(r.is_owner, Boolean(old?.is_owner))));
    const identities = r.identities ?? (r.external_sender_id ? [r] : []);
    const roles = r.roles ?? (r.role_title ? [r] : []);
    if (![identities, roles, r.facts ?? []].every(Array.isArray)) invalid("Expected roster arrays");
    for (const i of identities)
      putIdentity(tx, r.person_id, {
        ...i,
        display_name: i.display_name ?? r.display_name,
        confirmed: flag(i.confirmed, true),
      });
    for (const role of roles) {
      assertText(role.role_title, "role_title");
      assertText(role.authority_scope, "authority_scope");
      assertText(role.valid_from, "valid_from");
      tx.prepare(
        `INSERT INTO brain_roster_roles VALUES (?,?,?,?,?) ON CONFLICT DO UPDATE SET valid_to=excluded.valid_to`,
      ).run(r.person_id, role.role_title, role.authority_scope, role.valid_from, role.valid_to || null);
    }
    for (const f of r.facts ?? [])
      putFact(tx, r.person_id, { ...f, evidence_status: f.evidence_status ?? "active" });
  }
  if (rows.length) dirty(tx);
  return { imported_count: rows.length };
}
export function people(tx: SqliteTx, q: string): RosterPerson[] {
  return tx
    .prepare("SELECT * FROM brain_roster_people WHERE instr(display_name,?) OR ?='' ORDER BY person_id")
    .all(q, q)
    .map((p) => ({
      person_id: String(p.person_id),
      display_name: String(p.display_name),
      org_name: String(p.org_name),
      is_owner: Boolean(p.is_owner),
      identities: tx
        .prepare(
          "SELECT platform,account_id,external_sender_id,display_name,confirmed FROM brain_roster_identities WHERE person_id=? ORDER BY identity_id",
        )
        .all(p.person_id)
        .map((i) => ({ ...i, confirmed: Boolean(i.confirmed) }) as RosterIdentity),
      roles: tx
        .prepare(
          "SELECT role_title,authority_scope,valid_from,valid_to FROM brain_roster_roles WHERE person_id=? ORDER BY role_title",
        )
        .all(p.person_id) as unknown as RosterPerson["roles"],
      facts: tx
        .prepare("SELECT * FROM brain_member_profiles WHERE person_id=? ORDER BY fact_type,content")
        .all(p.person_id)
        .map(
          (f) =>
            ({
              fact_type: f.fact_type,
              content: f.content,
              source_ref: json(f.source_ref),
              evidence_status: f.evidence_status,
            }) as Fact,
        ),
    }));
}
export type Speaker = Pick<ArchivedRecord, "platform" | "account_id" | "sender_id" | "sender_name">;
export function lookupSpeaker(tx: SqliteTx, s: Speaker) {
  return s.sender_id
    ? tx
        .prepare(
          `SELECT i.person_id,i.confirmed,p.is_owner,p.org_name FROM brain_roster_identities i
    JOIN brain_roster_people p USING(person_id) WHERE platform=? AND account_id=? AND external_sender_id=?`,
        )
        .get(s.platform, s.account_id, s.sender_id)
    : undefined;
}
export function observeSpeaker(tx: SqliteTx, s: Speaker, org: string) {
  if (!s.sender_id) return null;
  const old = lookupSpeaker(tx, s);
  if (old) return String(old.person_id);
  const i = {
    platform: s.platform,
    account_id: s.account_id,
    external_sender_id: s.sender_id,
    display_name: s.sender_name || s.sender_id,
    confirmed: false,
  };
  const key = identityKey(i),
    person = id("ps_", key);
  tx.prepare("INSERT INTO brain_roster_people VALUES (?,?,?,0)").run(person, i.display_name, org);
  putIdentity(tx, person, i);
  tx.prepare(
    `INSERT OR IGNORE INTO brain_identity_suggestions(candidate_identity_id,target_person_id,reason)
    SELECT ?,person_id,'相同显示名称，平台身份待核对' FROM brain_roster_people WHERE display_name=? AND person_id<>?`,
  ).run(key, i.display_name, person);
  return person;
}
