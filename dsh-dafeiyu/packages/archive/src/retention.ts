import { realpathSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { assertInteger, DafeiyuError, invalid, type ArchiveService, type Clock, type RetentionPurgeReceipt } from "@dafeiyu/contracts";
import { appendChange, sourceRef, transaction } from "./schema.js";
import type { SearchIndex } from "./search-index.js";

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return !!rel && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

// BF65 message metadata is extensible. Only declared local attachments become
// deletion candidates. URLs and unrelated files in the directory are untouched.
export function setAttachmentRefs(db: DatabaseSync, ns: string, id: string, root: string | undefined, attachments: unknown) {
  db.prepare("INSERT OR IGNORE INTO attachment_gc SELECT path FROM attachment_refs WHERE namespace=? AND record_id=?").run(ns, id);
  db.prepare("DELETE FROM attachment_refs WHERE namespace=? AND record_id=?").run(ns, id);
  if (!root || !Array.isArray(attachments)) return;
  const add = db.prepare("INSERT OR IGNORE INTO attachment_refs VALUES(?,?,?)");
  for (const attachment of attachments) {
    const path = typeof attachment === "string" ? attachment : attachment?.local_path;
    if (typeof path !== "string" || !path || /^\w+:\/\//.test(path)) continue;
    const abs = resolve(root, path);
    if (inside(root, abs)) add.run(ns, id, process.platform === "win32" ? abs.toLowerCase() : abs);
  }
}

function drainAttachments(db: DatabaseSync, root?: string) {
  const keep = db.prepare("SELECT 1 FROM attachment_refs WHERE path=? LIMIT 1");
  const done = db.prepare("DELETE FROM attachment_gc WHERE path=?");
  for (const row of db.prepare("SELECT path FROM attachment_gc").all()) {
    const path = String(row.path);
    if (!keep.get(path)) {
      if (!root || !inside(root, path)) invalid("Pending file requires its original attachments_root");
      try {
        // Resolve parent junctions/symlinks before unlinking the final directory entry.
        const parent = realpathSync(dirname(path));
        const base = realpathSync(root);
        if (relative(base, parent) && !inside(base, parent)) invalid("Attachment parent is outside attachments_root");
        unlinkSync(path);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    done.run(path);
  }
}

function monthsBefore(date: Date, months: number) {
  const cutoff = new Date(date.getTime());
  const day = cutoff.getUTCDate();
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  const monthEnd = new Date(cutoff.getTime());
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  cutoff.setUTCDate(Math.min(day, monthEnd.getUTCDate()));
  return cutoff.toISOString();
}

export function purge(db: DatabaseSync, index: SearchIndex, root: string | undefined, clock: Clock,
  opts: Parameters<ArchiveService["runRetentionPurge"]>[0]): RetentionPurgeReceipt {
  assertInteger(opts.older_than_months, "older_than_months", 1);
  if (typeof opts.dry_run !== "boolean") invalid("Expected dry_run");
  const now = clock.now();
  const cutoff = monthsBefore(now, opts.older_than_months);
  const expired = db.prepare(`SELECT rowid AS docid, namespace,id AS record_id,scope_key,revision,occurred_at,time_source,ocr_hash
    FROM records WHERE archived_at<=? ORDER BY archived_at,id`);
  if (opts.dry_run) {
    const expired_refs = expired.all(cutoff).map(sourceRef);
    return { dry_run: true, record_count: expired_refs.length, expired_refs };
  }
  let expiredPhones = 0;
  const expired_refs = transaction(db, true, () => {
    expiredPhones = Number(db.prepare("DELETE FROM phone_notification_observations WHERE archived_at<=?").run(cutoff).changes);
    const remember = db.prepare(`INSERT INTO purge_tombstones
      (namespace,record_id,dedup_hash,purged_at,scope_key,revision,occurred_at,time_source) VALUES(?,?,?,?,?,?,?,?)`);
    const retire = db.prepare(`UPDATE ocr_dedup_fingerprints SET purged=1,first_record_id=?
      WHERE scope_key=? AND content_hash=? AND purged=0`);
    const remove = db.prepare("DELETE FROM records WHERE rowid=?");
    for (const row of expired.all(cutoff)) {
      const { namespace, record_id, scope_key, revision, occurred_at, time_source } = row;
      remember.run(namespace, record_id, record_id, now.toISOString(), scope_key, revision, occurred_at, time_source);
      if (row.ocr_hash) retire.run(record_id, scope_key, row.ocr_hash);
      appendChange(db, Number(row.docid), "purged", now.toISOString());
      setAttachmentRefs(db, String(namespace), String(record_id), root, []);
      remove.run(row.docid);
    }
    index.sync();
    return db.prepare("SELECT * FROM purge_tombstones WHERE cleanup_pending=1 ORDER BY rowid").all().map(sourceRef);
  });

  // A filesystem unlink cannot participate in the SQLite commit. Keep both
  // the paths and the receipt until cleanup succeeds; retry after a restart.
  transaction(db, true, () => drainAttachments(db, root));
  if (expired_refs.length || expiredPhones) {
    for (const schema of ["main", "search_idx"]) {
      if (db.prepare("PRAGMA " + schema + ".wal_checkpoint(TRUNCATE)").get()?.busy) {
        throw new DafeiyuError("STORAGE_ERROR", "A reader is holding the retention checkpoint", true);
      }
    }
    transaction(db, true, () => {
      const done = db.prepare("UPDATE purge_tombstones SET cleanup_pending=0 WHERE namespace=? AND record_id=?");
      for (const ref of expired_refs) done.run(ref.namespace, ref.record_id);
    });
  }
  return { dry_run: false, record_count: expired_refs.length, expired_refs };
}
