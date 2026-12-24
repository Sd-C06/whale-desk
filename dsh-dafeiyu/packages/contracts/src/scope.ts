import { invalid } from "./errors.js";
import type { ScopeIdentity } from "./types.js";

export function assertScopeIdentity(value: unknown): asserts value is ScopeIdentity {
  if (!value || typeof value !== "object") invalid("Missing conversation identity");
  const id = value as Partial<ScopeIdentity>;
  if (!(id.platform === "qq" || id.platform === "wechat" || id.platform === "clawbot")
      || !(id.conversation_type === "private" || id.conversation_type === "group")
      || typeof id.account_id !== "string" || !id.account_id
      || typeof id.conversation_id !== "string" || !id.conversation_id) invalid("Invalid conversation identity");
}

export function encodeScopeKey(id: ScopeIdentity): string {
  assertScopeIdentity(id);
  try {
    return [id.platform, id.account_id, id.conversation_type, id.conversation_id].map(encodeURIComponent).join("|");
  } catch { return invalid("Scope contains invalid Unicode"); }
}

export function decodeScopeKey(scope_key: string): ScopeIdentity {
  if (typeof scope_key !== "string") invalid("Expected a scope key");
  let parts: string[];
  try { parts = scope_key.split("|").map(decodeURIComponent); }
  catch { return invalid("Invalid percent encoding in scope key"); }
  if (parts.length !== 4) invalid("Expected four scope components");
  const [platform, account_id, conversation_type, conversation_id] = parts;
  const id = { platform, account_id, conversation_type, conversation_id };
  assertScopeIdentity(id);
  return id;
}
