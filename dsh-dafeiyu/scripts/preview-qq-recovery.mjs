import { assertCaptureGap, computeLegacyQqRecordId, normalizeAdapterMessage } from "@dafeiyu/contracts";

// Read-only prototype. Input is an already closed 6201 observation gap and adapter messages.
// OneBot timestamps have second precision. Include both boundary seconds and deduplicate by
// archive identity, never by timestamp or the order of message IDs.
export function previewQqRecovery(archive, gap, candidates) {
  assertCaptureGap(gap);
  if (gap.platform !== "qq" || gap.reason !== "onebot_6201_disconnected" || gap.scope_key)
    throw new Error("Expected a main-account connection gap");
  const first = Math.floor(Date.parse(gap.gap_start_at) / 1000);
  const last = Math.floor(Date.parse(gap.gap_end_at) / 1000);
  const seen = new Set();
  const result = { missing: [], archived: [], repeated: 0, excluded: 0, unresolved: [] };
  for (const candidate of candidates) {
    const { sequence_authoritative, ...input } = candidate;
    const message = normalizeAdapterMessage(input);
    const second = Math.floor(Date.parse(message.occurred_at) / 1000);
    if (message.platform !== "qq" || message.account_id !== gap.account_id ||
        !message.sender_id || message.sender_id === gap.account_id || second < first || second > last) {
      result.excluded++;
      continue;
    }
    const record_id = computeLegacyQqRecordId(message);
    if (seen.has(record_id)) {
      result.repeated++;
      continue;
    }
    seen.add(record_id);
    const ref = { namespace: "qq-inbox", record_id };
    const { status, record } = archive.verifyRecordById(ref);
    // A reply can create an extra private-message cache row under its quoted ID.
    // It is not evidence of another incoming event. Preserve it for inspection.
    if (status === "not_found" && (sequence_authoritative === 0 || sequence_authoritative === false))
      result.unresolved.push({ ...ref, status: "unconfirmed_sequence" });
    else if (status === "not_found") result.missing.push(ref);
    else if (status === "found_exact" && record.sender_id === message.sender_id &&
             record.occurred_at === message.occurred_at) result.archived.push({ ...ref, revision: record.revision });
    else result.unresolved.push({ ...ref, status });
  }
  return result;
}
