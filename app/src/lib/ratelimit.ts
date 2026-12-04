/**
 * In-memory sliding-window rate limiter (two-window weighted counter).
 * Per process: behind several app instances each instance enforces its own budget.
 */

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the current fixed window ends. */
  resetSec: number;
  /** Seconds to wait before retrying (only meaningful when not allowed). */
  retryAfterSec: number;
};

type Entry = { windowStart: number; curr: number; prev: number };

export type RateLimiterOptions = {
  /** Requests per window. 0 or less disables the limiter. */
  limit: number;
  windowMs?: number;
  /** Max tracked keys; least recently used keys are dropped first. */
  maxKeys?: number;
  now?: () => number;
};

export class RateLimiter {
  readonly limit: number;
  readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, Entry>();

  constructor(opts: RateLimiterOptions) {
    this.limit = opts.limit;
    this.windowMs = opts.windowMs ?? 60_000;
    this.maxKeys = opts.maxKeys ?? 10_000;
    this.now = opts.now ?? Date.now;
  }

  get size() {
    return this.entries.size;
  }

  /** Count one request for `key` if allowed. Denied requests are not counted. */
  check(key: string): RateLimitResult {
    const W = this.windowMs;
    const now = this.now();
    const cw = Math.floor(now / W) * W;
    if (this.limit <= 0) return { allowed: true, limit: 0, remaining: 0, resetSec: Math.ceil((cw + W - now) / 1000), retryAfterSec: 0 };

    let e = this.entries.get(key);
    if (e) this.entries.delete(key); // re-insert below: Map order = LRU order
    if (!e) e = { windowStart: cw, curr: 0, prev: 0 };
    if (e.windowStart !== cw) {
      e.prev = e.windowStart === cw - W ? e.curr : 0;
      e.curr = 0;
      e.windowStart = cw;
    }
    this.entries.set(key, e);
    while (this.entries.size > this.maxKeys) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }

    const elapsed = (now - cw) / W;
    const estimated = e.prev * (1 - elapsed) + e.curr;
    const resetSec = Math.max(1, Math.ceil((cw + W - now) / 1000));
    if (estimated + 1 > this.limit) {
      let waitMs: number;
      if (e.curr + 1 > this.limit) {
        waitMs = cw + W - now;
      } else {
        // prev * (1 - (t - cw)/W) + curr + 1 <= limit  =>  t >= cw + W * (1 - (limit - 1 - curr) / prev)
        const t = cw + W * (1 - (this.limit - 1 - e.curr) / e.prev);
        waitMs = t - now;
      }
      return { allowed: false, limit: this.limit, remaining: 0, resetSec, retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)) };
    }
    e.curr += 1;
    return {
      allowed: true,
      limit: this.limit,
      remaining: Math.max(0, Math.floor(this.limit - (estimated + 1))),
      resetSec,
      retryAfterSec: 0,
    };
  }

  reset() {
    this.entries.clear();
  }
}

export class RateLimitError extends Error {
  constructor(public result: RateLimitResult) {
    super("Rate limit exceeded");
  }
}

export function rateLimitHeaders(r: RateLimitResult): Record<string, string> {
  const h: Record<string, string> = {
    "X-RateLimit-Limit": String(r.limit),
    "X-RateLimit-Remaining": String(r.remaining),
    "X-RateLimit-Reset": String(r.resetSec),
  };
  if (!r.allowed) h["Retry-After"] = String(r.retryAfterSec);
  return h;
}

export function rateLimitResponse(e: RateLimitError): Response {
  return Response.json(
    { error: { code: "rate_limited", message: `Too many requests. Retry after ${e.result.retryAfterSec}s.`, details: { limit: e.result.limit, retry_after: e.result.retryAfterSec } } },
    { status: 429, headers: { "Cache-Control": "no-store", ...rateLimitHeaders(e.result) } },
  );
}

const envInt = (name: string, dflt: number) => {
  const v = process.env[name];
  if (v === undefined || v.trim() === "") return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : dflt;
};

type Limiters = { read: RateLimiter; write: RateLimiter };
const g = globalThis as unknown as { __dnRateLimiters?: Limiters };

/** Process-wide API limiters, configured from RATE_LIMIT_READ_PER_MIN / RATE_LIMIT_WRITE_PER_MIN. */
export function apiLimiters(): Limiters {
  if (!g.__dnRateLimiters) {
    g.__dnRateLimiters = {
      read: new RateLimiter({ limit: envInt("RATE_LIMIT_READ_PER_MIN", 600) }),
      write: new RateLimiter({ limit: envInt("RATE_LIMIT_WRITE_PER_MIN", 120) }),
    };
  }
  return g.__dnRateLimiters;
}

/** Test hook: drop the cached limiters so env changes apply. */
export function resetApiLimiters() {
  g.__dnRateLimiters = undefined;
}

/** Throws RateLimitError when `key` is over budget for `kind`. */
export function enforceApiLimit(kind: "read" | "write", key: string): RateLimitResult {
  const r = apiLimiters()[kind].check(`${kind}:${key}`);
  if (!r.allowed) throw new RateLimitError(r);
  return r;
}
