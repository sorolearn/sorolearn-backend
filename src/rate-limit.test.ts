import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { clientIp, createFixedWindowLimiter } from "./rate-limit.js";

describe("createFixedWindowLimiter", () => {
  const MIN = 60_000;

  it("allows up to max hits per window, then reports when to retry", () => {
    const limiter = createFixedWindowLimiter({ max: 2, windowMs: MIN });

    expect(limiter.hit("a", 0)).toEqual({ allowed: true });
    expect(limiter.hit("a", 1_000)).toEqual({ allowed: true });
    expect(limiter.hit("a", 15_000)).toEqual({ allowed: false, retryAfterSeconds: 45 });
  });

  it("rounds Retry-After up so clients never retry early", () => {
    const limiter = createFixedWindowLimiter({ max: 1, windowMs: MIN });
    limiter.hit("a", 0);

    expect(limiter.hit("a", 59_999)).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });

  it("starts a fresh window once the old one has passed", () => {
    const limiter = createFixedWindowLimiter({ max: 1, windowMs: MIN });

    expect(limiter.hit("a", 0).allowed).toBe(true);
    expect(limiter.hit("a", 59_999).allowed).toBe(false);
    expect(limiter.hit("a", 60_000).allowed).toBe(true);
  });

  it("tracks keys independently", () => {
    const limiter = createFixedWindowLimiter({ max: 1, windowMs: MIN });

    expect(limiter.hit("a", 0).allowed).toBe(true);
    expect(limiter.hit("b", 0).allowed).toBe(true);
    expect(limiter.hit("a", 0).allowed).toBe(false);
  });

  it("forgets expired keys so memory doesn't grow with every client ever seen", () => {
    const limiter = createFixedWindowLimiter({ max: 1, windowMs: MIN });
    for (let i = 0; i < 1000; i++) limiter.hit(`ip-${i}`, 0);
    expect(limiter.size).toBe(1000);

    limiter.hit("late", 2 * MIN);

    expect(limiter.size).toBe(1);
  });
});

describe("createFixedWindowLimiter sweeps", () => {
  it("never resets a client whose window is still open", () => {
    const limiter = createFixedWindowLimiter({ max: 1, windowMs: 60_000 });
    limiter.hit("old", 0);
    limiter.hit("blocked", 30_000);

    // This hit triggers a sweep: "old" has expired, "blocked" has not.
    limiter.hit("other", 60_000);

    expect(limiter.size).toBe(2);
    expect(limiter.hit("blocked", 60_001)).toEqual({ allowed: false, retryAfterSeconds: 30 });
  });
});

describe("clientIp", () => {
  async function ipFor(hops: number, forwardedFor?: string) {
    const app = new Hono().get("/", (c) => c.text(clientIp(c, hops)));
    const headers: Record<string, string> = forwardedFor ? { "X-Forwarded-For": forwardedFor } : {};
    const res = await app.request("/", { headers });
    return res.text();
  }

  it("ignores X-Forwarded-For when no proxy is trusted", async () => {
    expect(await ipFor(0, "9.9.9.9")).toBe("unknown");
  });

  it("takes the entry the trusted proxy appended, not ones the client sent", async () => {
    // The client sent "6.6.6.6"; our one proxy appended the real address.
    expect(await ipFor(1, "6.6.6.6, 203.0.113.7")).toBe("203.0.113.7");
  });

  it("counts back one entry per trusted proxy", async () => {
    expect(await ipFor(2, "6.6.6.6, 203.0.113.7, 10.0.0.2")).toBe("203.0.113.7");
  });

  it("falls back to the socket address when the header is missing or too short", async () => {
    expect(await ipFor(1)).toBe("unknown");
    expect(await ipFor(3, "203.0.113.7, 10.0.0.2")).toBe("unknown");
  });
});
