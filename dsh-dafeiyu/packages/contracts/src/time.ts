import { invalid } from "./errors.js";

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };
export const nowUtcIso = (clock: Clock = systemClock): string => clock.now().toISOString();

export function assertUtcIso(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
      || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    invalid("Expected a UTC timestamp with millisecond precision");
  }
}

export function toBeijingDate(utcIso: string): string {
  assertUtcIso(utcIso);
  return new Date(Date.parse(utcIso) + 8 * 3600_000).toISOString().slice(0, 10);
}
