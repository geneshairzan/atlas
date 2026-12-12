package httpx

import (
	"container/list"
	"math"
	"strconv"
	"sync"
	"time"
)

// RateLimiter is an in-memory sliding-window limiter (two-window weighted counter), per process.
// Port of app/frontend/src/lib/ratelimit.ts; denied requests are not counted.
type RateLimiter struct {
	Limit   int
	Window  time.Duration
	MaxKeys int
	Now     func() time.Time

	mu      sync.Mutex
	entries map[string]*list.Element
	lru     *list.List // front = most recent
}

type rlEntry struct {
	key         string
	windowStart int64
	curr, prev  float64
}

type RateLimitResult struct {
	Allowed       bool
	Limit         int
	Remaining     int
	ResetSec      int
	RetryAfterSec int
}

func (r RateLimitResult) Headers() map[string]string {
	h := map[string]string{
		"X-RateLimit-Limit":     strconv.Itoa(r.Limit),
		"X-RateLimit-Remaining": strconv.Itoa(r.Remaining),
		"X-RateLimit-Reset":     strconv.Itoa(r.ResetSec),
	}
	if !r.Allowed {
		h["Retry-After"] = strconv.Itoa(r.RetryAfterSec)
	}
	return h
}

type RateLimitError struct{ Result RateLimitResult }

func (e *RateLimitError) Error() string { return "Rate limit exceeded" }

func NewRateLimiter(limit int) *RateLimiter {
	return &RateLimiter{Limit: limit, Window: time.Minute, MaxKeys: 10_000, Now: time.Now}
}

func (l *RateLimiter) Check(key string) RateLimitResult {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.entries == nil {
		l.entries, l.lru = map[string]*list.Element{}, list.New()
	}
	W := l.Window.Milliseconds()
	now := l.Now().UnixMilli()
	cw := (now / W) * W
	ceilSec := func(ms float64) int { return int(math.Ceil(ms / 1000)) }
	if l.Limit <= 0 {
		return RateLimitResult{Allowed: true, ResetSec: ceilSec(float64(cw + W - now))}
	}

	var e *rlEntry
	if el, ok := l.entries[key]; ok {
		e = el.Value.(*rlEntry)
		l.lru.MoveToFront(el)
	} else {
		e = &rlEntry{key: key, windowStart: cw}
		l.entries[key] = l.lru.PushFront(e)
	}
	if e.windowStart != cw {
		if e.windowStart == cw-W {
			e.prev = e.curr
		} else {
			e.prev = 0
		}
		e.curr, e.windowStart = 0, cw
	}
	for len(l.entries) > l.MaxKeys {
		old := l.lru.Back()
		l.lru.Remove(old)
		delete(l.entries, old.Value.(*rlEntry).key)
	}

	elapsed := float64(now-cw) / float64(W)
	estimated := e.prev*(1-elapsed) + e.curr
	resetSec := max(1, ceilSec(float64(cw+W-now)))
	limit := float64(l.Limit)
	if estimated+1 > limit {
		var waitMs float64
		if e.curr+1 > limit {
			waitMs = float64(cw + W - now)
		} else {
			t := float64(cw) + float64(W)*(1-(limit-1-e.curr)/e.prev)
			waitMs = t - float64(now)
		}
		return RateLimitResult{Limit: l.Limit, ResetSec: resetSec, RetryAfterSec: max(1, ceilSec(waitMs))}
	}
	e.curr++
	return RateLimitResult{Allowed: true, Limit: l.Limit, Remaining: max(0, int(math.Floor(limit-(estimated+1)))), ResetSec: resetSec}
}

func envInt(name string, dflt int) int {
	v := Env(name)
	if v == "" {
		return dflt
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || math.IsInf(f, 0) || math.IsNaN(f) {
		return dflt
	}
	return int(math.Floor(f))
}

var (
	limitersOnce sync.Once
	readLimiter  *RateLimiter
	writeLimiter *RateLimiter
)

// EnforceLimit counts one request for key against the read or write budget
// (RATE_LIMIT_READ_PER_MIN default 600, RATE_LIMIT_WRITE_PER_MIN default 120).
func EnforceLimit(kind, key string) error {
	limitersOnce.Do(func() {
		readLimiter = NewRateLimiter(envInt("RATE_LIMIT_READ_PER_MIN", 600))
		writeLimiter = NewRateLimiter(envInt("RATE_LIMIT_WRITE_PER_MIN", 120))
	})
	l := readLimiter
	if kind == "write" {
		l = writeLimiter
	}
	if r := l.Check(kind + ":" + key); !r.Allowed {
		return &RateLimitError{Result: r}
	}
	return nil
}

// ResetLimiters drops the read/write limiters so the next call re-reads RATE_LIMIT_* (tests).
func ResetLimiters() { limitersOnce = sync.Once{} }
