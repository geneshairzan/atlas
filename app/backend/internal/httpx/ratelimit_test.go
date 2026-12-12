package httpx

import (
	"testing"
	"time"
)

type clock struct{ ms int64 }

func (c *clock) now() time.Time { return time.UnixMilli(c.ms) }

func newRL(limit int, c *clock) *RateLimiter {
	l := NewRateLimiter(limit)
	l.Now = c.now
	return l
}

const W = int64(60_000)

func TestLimitThenDeny(t *testing.T) {
	c := &clock{W * 1000}
	rl := newRL(3, c)
	for i := 0; i < 3; i++ {
		if !rl.Check("k").Allowed {
			t.Fatal("should allow")
		}
	}
	d := rl.Check("k")
	if d.Allowed || d.Remaining != 0 || d.RetryAfterSec < 1 || d.RetryAfterSec > 60 {
		t.Fatalf("bad deny: %+v", d)
	}
	if rl2 := newRL(5, &clock{W * 1000}); rl2.Check("k").Remaining != 4 || rl2.Check("k").Remaining != 3 {
		t.Fatal("remaining should count down")
	}
}

func TestSlidingWindow(t *testing.T) {
	c := &clock{W * 1000}
	rl := newRL(10, c)
	for i := 0; i < 10; i++ {
		rl.Check("k")
	}
	c.ms = W*1001 + 1
	if rl.Check("k").Allowed {
		t.Fatal("previous window must still count")
	}
	c.ms = W*1001 + W/2
	n := 0
	for rl.Check("k").Allowed {
		n++
	}
	if n < 4 || n > 5 {
		t.Fatalf("halfway allowed %d, want 4..5", n)
	}
	c.ms = W * 1003
	n = 0
	for rl.Check("k").Allowed {
		n++
	}
	if n != 10 {
		t.Fatalf("fresh window allowed %d", n)
	}
}

func TestRetryAfterHonest(t *testing.T) {
	c := &clock{W * 1000}
	rl := newRL(4, c)
	for i := 0; i < 4; i++ {
		rl.Check("k")
	}
	c.ms = W*1001 + 10_000
	d := rl.Check("k")
	if d.Allowed {
		t.Fatal("should deny")
	}
	c.ms += int64(d.RetryAfterSec) * 1000
	if !rl.Check("k").Allowed {
		t.Fatal("retry after Retry-After must pass")
	}
}

func TestEvictsLRUAndDisabled(t *testing.T) {
	c := &clock{W * 1000}
	rl := newRL(1, c)
	rl.MaxKeys = 2
	rl.Check("a")
	rl.Check("b")
	rl.Check("c") // evicts a
	if !rl.Check("a").Allowed {
		t.Fatal("a should be evicted and allowed again")
	}
	if off := newRL(0, c); !off.Check("k").Allowed || !off.Check("k").Allowed {
		t.Fatal("limit 0 disables")
	}
}

func TestISO(t *testing.T) {
	tm := time.Date(2026, 12, 12, 7, 8, 9, 123456789, time.FixedZone("x", 7*3600))
	if got := ISO(tm); got != "2026-12-12T00:08:09.123Z" {
		t.Fatal(got)
	}
}
