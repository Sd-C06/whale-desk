import { createHash } from "node:crypto";
import { invalid } from "./errors.js";
import type { ScopeIdentity } from "./types.js";

export type PythonJsonValue = null | boolean | number | bigint | string | readonly PythonJsonValue[]
  | { readonly [key: string]: PythonJsonValue };

// Python JSON defaults use spaces after commas and colons, preserve insertion order,
// and emit Unicode literally. JS safe integral numbers represent Python ints.
export function pythonJsonDumps(value: PythonJsonValue): string {
  if (typeof value === "string") {
    if (!value.isWellFormed()) invalid("Unpaired surrogate cannot be encoded as Python UTF-8");
    return JSON.stringify(value);
  }
  if (typeof value === "bigint") return String(value);
  if (value === null || typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) invalid("Expected a finite JSON number");
    if (Object.is(value, -0)) return "-0.0";
    if (Number.isSafeInteger(value)) return String(value);
    // Python float repr uses scientific notation below 1e-4 or from 1e16.
    const [digits, exp] = value.toExponential().split("e");
    const exponent = Number(exp);
    if (exponent < -4 || exponent >= 16)
      return digits + "e" + (exponent < 0 ? "-" : "+") + String(Math.abs(exponent)).padStart(2, "0");
    return Number.isInteger(value) ? String(value) + ".0" : String(value);
  }
  if (Array.isArray(value)) return "[" + Array.from(value, pythonJsonDumps).join(", ") + "]";
  if (typeof value !== "object") invalid("Unsupported Python JSON value");
  return "{" + Object.entries(value).map(([k, v]) => pythonJsonDumps(k) + ": " + pythonJsonDumps(v)).join(", ") + "}";
}

type LegacyIdentity = ScopeIdentity & { message_id: string };
export function legacyIdentityBytes(id: LegacyIdentity): Buffer {
  const identity = [id.platform, id.account_id, id.conversation_type, id.conversation_id, id.message_id];
  if (!identity.every(part => typeof part === "string")) invalid("Missing legacy string identity component");
  return Buffer.from(pythonJsonDumps(identity), "utf8");
}
function recordId(platform: "qq" | "wechat", id: LegacyIdentity): string {
  if (id.platform !== platform) invalid("Unexpected platform for legacy hash");
  return platform + "-" + createHash("sha256").update(legacyIdentityBytes(id)).digest("hex");
}
export const computeLegacyQqRecordId = (id: LegacyIdentity): string => recordId("qq", id);
export const computeLegacyWechatRecordId = (id: LegacyIdentity): string => recordId("wechat", id);
