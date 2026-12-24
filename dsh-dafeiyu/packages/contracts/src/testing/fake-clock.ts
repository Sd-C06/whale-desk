import { assertUtcIso, invalid, type Clock } from "../index.js";

export class FakeClock implements Clock {
  private instant: number;
  constructor(utcIso = "2026-12-12T00:00:00.000Z") {
    assertUtcIso(utcIso);
    this.instant = Date.parse(utcIso);
  }
  now(): Date { return new Date(this.instant); }
  set(utcIso: string): void { assertUtcIso(utcIso); this.instant = Date.parse(utcIso); }
  advance(ms: number): void {
    if (!Number.isSafeInteger(ms) || ms < 0) invalid("Expected a nonnegative clock advance in milliseconds");
    this.instant += ms;
  }
}
