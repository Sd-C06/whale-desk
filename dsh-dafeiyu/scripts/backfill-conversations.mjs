import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { readConversationCatalog } from "@dafeiyu/archive";
import { encodeScopeKey, openStateDb } from "@dafeiyu/contracts";
import { createSchedulerService } from "@dafeiyu/scheduler";

export function archiveSnapshot(root) {
  const archive = new DatabaseSync(join(root, "archive.sqlite3"), { readOnly: true });
  try {
    archive.exec("BEGIN");
    return { items: readConversationCatalog(archive),
      through: Number(archive.prepare("SELECT coalesce(max(seq),0) AS n FROM record_changes").get().n) };
  } finally { archive.close(); }
}

export function initializeHistory(tx, scope, through) {
  // The archive may be ahead of the runner. Fence only this new scope; leave unrelated pending work intact.
  const cursor = Number(tx.prepare("SELECT value FROM sched_consumer_state WHERE key='archive_cursor_seq'").get()?.value ?? 0);
  tx.prepare(`UPDATE sched_conversation_policies SET last_received_seq=?,last_processed_seq=?,historical_through_seq=?
    WHERE scope_key=?`).run(cursor, cursor, through, scope);
}

export function backfillRows(tx, scheduler, items, through) {
  let inserted = 0, renamed = 0;
  const rename = tx.prepare(`UPDATE sched_conversation_policies SET display_name=?
    WHERE scope_key=? AND display_name_custom=0 AND (trim(display_name)='' OR display_name=conversation_id)
    AND display_name<>?`);
  for (const item of items) {
    const scope_key = encodeScopeKey(item);
    if (scheduler.getPolicy(scope_key)) {
      if (item.display_name !== item.conversation_id)
        renamed += Number(rename.run(item.display_name, scope_key, item.display_name).changes);
      continue;
    }
    scheduler.syncConversationMetadata([item]);
    initializeHistory(tx, scope_key, through);
    inserted++;
  }
  return { inserted, renamed };
}

export function backfillConversations(root) {
  const db = openStateDb(join(root, "state.sqlite3"));
  try {
    let current;
    const scheduler = createSchedulerService({ state_db: { ...db,
      runInTransaction: fn => current ? fn(current) : db.runInTransaction(fn) } });
    return db.runInTransaction(tx => {
      current = tx;
      const { items, through } = archiveSnapshot(root);
      return backfillRows(tx, scheduler, items, through);
    });
  } finally { db.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: { "data-root": { type: "string" } } });
  if (!values["data-root"]) throw Error("Supply --data-root <offline DSH data copy>");
  console.log(JSON.stringify(backfillConversations(resolve(values["data-root"]))));
}
