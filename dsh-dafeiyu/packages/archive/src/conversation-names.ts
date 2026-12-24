import type { DatabaseSync } from "node:sqlite";
import type { ConversationMetadata } from "@dafeiyu/contracts";

// A private title may carry a friend remark. An outgoing sender name belongs to the account itself.
export const recordName = `COALESCE(NULLIF(NULLIF(trim(json_extract(r.body_json,'$.conversation_title')),''),r.conversation_id),
  CASE WHEN r.conversation_type='private' AND r.sender_id=r.conversation_id THEN NULLIF(trim(r.sender_name),'') END)`;

export function readConversationCatalog(db: DatabaseSync, scopeKeys?: string[]): ConversationMetadata[] {
  const filter = scopeKeys ? "WHERE r.scope_key IN (SELECT value FROM json_each(?))" : "";
  return db.prepare(`WITH candidates AS (
    SELECT r.platform,r.account_id,r.conversation_type,r.conversation_id,r.scope_key,r.occurred_at,r.archived_at,r.id,
      CASE WHEN r.deleted_at IS NULL THEN ${recordName} END AS name FROM records r ${filter}
  ), ranked AS (
    SELECT *,row_number() OVER (PARTITION BY scope_key ORDER BY name IS NULL,occurred_at DESC,archived_at DESC,id DESC) AS rank
    FROM candidates
  ) SELECT platform,account_id,conversation_type,conversation_id,coalesce(name,conversation_id) AS display_name
    FROM ranked WHERE rank=1 ORDER BY scope_key`).all(...(scopeKeys ? [JSON.stringify(scopeKeys)] : [])) as unknown as ConversationMetadata[];
}
