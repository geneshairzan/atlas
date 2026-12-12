import { afterEach, describe, expect, it } from "vitest";
import { enforceApiLimit, RateLimitError, RateLimiter, rateLimitHeaders, rateLimitResponse, resetApiLimiters } from "../../src/lib/ratelimit";

const clock = (start = 1_000_000_000_000) => {
  let t = start;
  return { now: () => t, set: (v: number) => (t = v), add: (ms: number) => (t += ms) };
};

describe("RateLimiter", () => {
  it("allows up to the limit in one window, then denies", () => {
    const c = clock(60_000 * 1000); // window-aligned
    const rl = new RateLimiter({ limit: 3, now: c.now });
    expect([1, 2, 3].map(() => rl.check("k").allowed)).toEqual([true, true, true]);
    const denied = rl.check("k");
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
    expect(denied.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(denied.retryAfterSec).toBeLessThanOrEqual(60);
  });

  it("counts remaining down", () => {
    const c = clock(60_000 * 1000);
    const rl = new RateLimiter({ limit: 5, now: c.now });
    expect(rl.check("k").remaining).toBe(4);
    expect(rl.check("k").remaining).toBe(3);
  });

  it("keys are independent", () => {
    const c = clock(60_000 * 1000);
    const rl = new RateLimiter({ limit: 1, now: c.now });
    expect(rl.check("a").allowed).toBe(true);
    expect(rl.check("b").allowed).toBe(true);
    expect(rl.check("a").allowed).toBe(false);
  });

  it("slides: previous window weighs in, then decays", () => {
    const W = 60_000;
    const c = clock(W * 1000);
    const rl = new RateLimiter({ limit: 10, windowMs: W, now: c.now });
    for (let i = 0; i < 10; i++) expect(rl.check("k").allowed).toBe(true);
    // Start of next window: previous 10 still count fully -> denied.
    c.set(W * 1001 + 1);
    expect(rl.check("k").allowed).toBe(false);
    // Halfway: previous counts ~5 -> about 4 more allowed.
    c.set(W * 1001 + W / 2);
    let allowed = 0;
    while (rl.check("k").allowed) allowed++;
    expect(allowed).toBeGreaterThanOrEqual(4);
    expect(allowed).toBeLessThanOrEqual(5);
    // Two windows later: clean slate.
    c.set(W * 1003);
    let fresh = 0;
    while (rl.check("k").allowed) fresh++;
    expect(fresh).toBe(10);
  });

  it("retryAfter is honest: retrying after it is allowed", () => {
    const W = 60_000;
    const c = clock(W * 1000);
    const rl = new RateLimiter({ limit: 4, windowMs: W, now: c.now });
    for (let i = 0; i < 4; i++) rl.check("k");
    c.set(W * 1001 + 10_000);
    const d = rl.check("k");
    expect(d.allowed).toBe(false);
    c.add(d.retryAfterSec * 1000);
    expect(rl.check("k").allowed).toBe(true);
  });

  it("denied requests do not consume budget", () => {
    const c = clock(60_000 * 1000);
    const rl = new RateLimiter({ limit: 1, now: c.now });
    rl.check("k");
    for (let i = 0; i < 5; i++) rl.check("k");
    c.add(60_000 * 2);
    expect(rl.check("k").allowed).toBe(true);
  });

  it("evicts least recently used keys beyond maxKeys", () => {
    const c = clock(60_000 * 1000);
    const rl = new RateLimiter({ limit: 1, maxKeys: 2, now: c.now });
    rl.check("a");
    rl.check("b");
    rl.check("a"); // a is now most recent (denied, still touched)
    rl.check("c"); // evicts b
    expect(rl.size).toBe(2);
    expect(rl.check("b").allowed).toBe(true); // b forgotten -> fresh (evicts a)
  });

  it("limit 0 disables", () => {
    const rl = new RateLimiter({ limit: 0 });
    for (let i = 0; i < 1000; i++) expect(rl.check("k").allowed).toBe(true);
  });
});

describe("headers and response", () => {
  it("429 response carries Retry-After and X-RateLimit-*", async () => {
    const c = clock(60_000 * 1000);
    const rl = new RateLimiter({ limit: 1, now: c.now });
    rl.check("k");
    const r = rl.check("k");
    const h = rateLimitHeaders(r);
    expect(h["Retry-After"]).toBe(String(r.retryAfterSec));
    expect(h["X-RateLimit-Limit"]).toBe("1");
    expect(h["X-RateLimit-Remaining"]).toBe("0");
    const res = rateLimitResponse(new RateLimitError(r));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe(String(r.retryAfterSec));
    expect(res.headers.get("x-ratelimit-reset")).toBeTruthy();
    expect((await res.json()).error.code).toBe("rate_limited");
  });
});

describe("enforceApiLimit (env-configured)", () => {
  afterEach(() => {
    delete process.env.RATE_LIMIT_READ_PER_MIN;
    delete process.env.RATE_LIMIT_WRITE_PER_MIN;
    resetApiLimiters();
  });

  it("uses separate read and write budgets from env", () => {
    process.env.RATE_LIMIT_READ_PER_MIN = "2";
    process.env.RATE_LIMIT_WRITE_PER_MIN = "1";
    resetApiLimiters();
    enforceApiLimit("read", "token:x");
    enforceApiLimit("read", "token:x");
    expect(() => enforceApiLimit("read", "token:x")).toThrow(RateLimitError);
    enforceApiLimit("write", "token:x");
    expect(() => enforceApiLimit("write", "token:x")).toThrow(RateLimitError);
    enforceApiLimit("read", "ip:1.2.3.4");
  });

  it("defaults are 600 read and 120 write", () => {
    resetApiLimiters();
    for (let i = 0; i < 120; i++) enforceApiLimit("write", "w");
    expect(() => enforceApiLimit("write", "w")).toThrow(RateLimitError);
    for (let i = 0; i < 600; i++) enforceApiLimit("read", "r");
    expect(() => enforceApiLimit("read", "r")).toThrow(RateLimitError);
  });
});
