import { beforeEach, describe, expect, it } from "vitest";
import { __rateLimitSizeForTests, __resetRateLimitForTests, takeToken } from "../rate-limit";

const opts = { max: 10, windowMs: 60_000 };
beforeEach(() => __resetRateLimitForTests());

describe("takeToken", () => {
  it("lets 10 through and refuses the 11th with a wait between 1 and 60 seconds", () => {
    for (let i = 0; i < 10; i++) expect(takeToken("k", opts, 1000 + i)).toEqual({ ok: true });
    const r = takeToken("k", opts, 1010);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(r.retryAfterSeconds).toBeLessThanOrEqual(60);
    }
  });
  it("keeps keys independent", () => {
    for (let i = 0; i < 10; i++) takeToken("a", opts, 0);
    expect(takeToken("a", opts, 1).ok).toBe(false);
    expect(takeToken("b", opts, 1).ok).toBe(true);
  });
  it("starts a new window after the old one ends", () => {
    for (let i = 0; i < 10; i++) takeToken("a", opts, 0);
    expect(takeToken("a", opts, 59_999).ok).toBe(false);
    expect(takeToken("a", opts, 60_001)).toEqual({ ok: true });
  });
  it("prunes stale keys so memory does not grow", () => {
    for (let i = 0; i < 500; i++) takeToken(`k${i}`, opts, 0);
    takeToken("fresh", opts, 200_000);
    expect(__rateLimitSizeForTests()).toBe(1);
  });
});
