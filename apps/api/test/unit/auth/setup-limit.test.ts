import { describe, expect, it } from "vitest";
import { createSetupLimiter } from "../../../src/auth/setup-limit.ts";

describe("first-run setup rate limit", () => {
  it("allows ten attempts per client per minute and refills over time", () => {
    const limiter = createSetupLimiter();
    const start = 1_000_000;

    for (let attempt = 0; attempt < 10; attempt++) {
      expect(limiter.allow("192.0.2.10", start), `attempt ${attempt + 1}`).toBe(true);
    }

    expect(limiter.allow("192.0.2.10", start)).toBe(false);
    // Other clients keep their own bucket.
    expect(limiter.allow("192.0.2.11", start)).toBe(true);
    // 6 seconds refills exactly one token (10 per 60 seconds).
    expect(limiter.allow("192.0.2.10", start + 6_000)).toBe(true);
    expect(limiter.allow("192.0.2.10", start + 6_000)).toBe(false);
    expect(limiter.allow("192.0.2.10", start + 60_000)).toBe(true);
  });

  it("keeps limiter instances isolated", () => {
    const first = createSetupLimiter();
    const second = createSetupLimiter();
    const start = 2_000_000;

    for (let attempt = 0; attempt < 10; attempt++) {
      expect(first.allow("192.0.2.20", start)).toBe(true);
    }

    expect(first.allow("192.0.2.20", start)).toBe(false);
    expect(second.allow("192.0.2.20", start)).toBe(true);
  });

  it("evicts the least-recently-used bucket when the map cap is reached", () => {
    const limiter = createSetupLimiter(2);
    const start = 3_000_000;

    // Exhaust client A so we can tell when its bucket gets evicted.
    for (let attempt = 0; attempt < 10; attempt++) {
      expect(limiter.allow("192.0.2.1", start)).toBe(true);
    }

    expect(limiter.allow("192.0.2.1", start)).toBe(false);

    // Insert B and then C at capacity 2; A is least-recently-used and evicted.
    expect(limiter.allow("192.0.2.2", start + 1)).toBe(true);
    expect(limiter.allow("192.0.2.3", start + 2)).toBe(true);

    // A starts with a fresh full bucket again.
    expect(limiter.allow("192.0.2.1", start + 3)).toBe(true);
  });
});
