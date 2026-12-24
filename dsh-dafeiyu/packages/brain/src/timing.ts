import type { MatterConflict, MatterField, SqliteTx } from "@dafeiyu/contracts";
import { id } from "./shared.js";

export function modelTimestamp(value: unknown): string | null {
  // Accept millisecond instants in the same operational range as formatted dates, never Unix seconds.
  const instant = (ms: number) => Number.isSafeInteger(ms) && ms >= Date.UTC(2000, 0) && ms < Date.UTC(2100, 0)
    ? new Date(ms).toISOString() : null;
  if (typeof value === "number") return instant(value);
  if (typeof value !== "string") return null;
  if (/^\d+$/.test(value.trim())) return instant(Number(value));
  const parts = /^(\d{4}-\d\d-\d\d)[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d+))?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/.exec(value.trim());
  if (!parts) return null;
  const [, date, hour, minute, second, fraction, zone] = parts;
  const millis = (fraction ?? "").slice(0, 3).padEnd(3, "0");
  const local = `${date}T${hour}:${minute}:${second ?? "00"}.${millis}`;
  // Round-trip the calendar date before applying the offset (Date rolls February 30 into March).
  const wall = new Date(local + "Z");
  if (!Number.isFinite(wall.getTime()) || wall.toISOString() !== local + "Z") return null;
  return instant(Date.parse(local + (zone ?? "+08:00")));
}

export function timingConflict(tx: SqliteTx, matterId: string, fields: MatterField[]): MatterConflict | null {
  const start = fields.find((f) => f.field_name === "start_time");
  const entry = fields.find((f) => f.field_name === "entry_time");
  const valid = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  if (!start || !entry || !valid(start.value) || !valid(entry.value)) return null;
  const conflictId = id("cf_", matterId, "entry_after_start");
  const status = entry.value > start.value ? "open" : "resolved";
  if (
    status === "resolved" &&
    !tx.prepare("SELECT 1 FROM brain_matter_conflicts WHERE conflict_id=? AND status='open'").get(conflictId)
  )
    return null;
  return {
    conflict_id: conflictId,
    matter_id: matterId,
    field_name: "entry_time",
    status,
    description: `开场 ${start.value}，进场 ${entry.value}${status === "open" ? "，进场晚于开场，请核对。" : "，时间顺序已确认。"}`,
    source_refs: [start.source_ref, entry.source_ref],
  };
}
