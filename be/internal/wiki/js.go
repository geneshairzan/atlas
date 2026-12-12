package wiki

import (
	"math"
	"strconv"
	"strings"
	"unicode/utf16"
)

// Helpers that reproduce JavaScript string and number semantics the Node code relied on.

// jsLen is String.prototype.length (UTF-16 code units).
func jsLen(s string) int {
	n := 0
	for _, r := range s {
		if r >= 0x10000 {
			n += 2
		} else {
			n++
		}
	}
	return n
}

// jsSlice is s.slice(0, n) in UTF-16 units; a split surrogate pair becomes U+FFFD as Node would store it.
func jsSlice(s string, n int) string {
	if jsLen(s) <= n {
		return s
	}
	u := utf16.Encode([]rune(s))[:n]
	return string(utf16.Decode(u))
}

// jsSliceTail is s.slice(-n) in UTF-16 units.
func jsSliceTail(s string, n int) string {
	if jsLen(s) <= n {
		return s
	}
	u := utf16.Encode([]rune(s))
	return string(utf16.Decode(u[len(u)-n:]))
}

func isJSSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
		return true
	}
	return r >= 0x2000 && r <= 0x200A
}

// jsTrim is String.prototype.trim.
func jsTrim(s string) string { return strings.TrimFunc(s, isJSSpace) }

// jsNumber is Number(s) for query parameters: "" is 0, garbage is NaN.
func jsNumber(s string) float64 {
	t := jsTrim(s)
	switch t {
	case "":
		return 0
	case "Infinity", "+Infinity":
		return math.Inf(1)
	case "-Infinity":
		return math.Inf(-1)
	}
	if len(t) > 2 && t[0] == '0' {
		base := map[byte]int{'x': 16, 'X': 16, 'o': 8, 'O': 8, 'b': 2, 'B': 2}[t[1]]
		if base != 0 {
			if u, err := strconv.ParseUint(t[2:], base, 64); err == nil {
				return float64(u)
			}
			return math.NaN()
		}
	}
	// ParseFloat also takes "inf", "nan", hex floats and underscores, which Number() does not.
	if strings.ContainsAny(t, "xXpP_iInN") {
		return math.NaN()
	}
	f, err := strconv.ParseFloat(t, 64)
	if err != nil {
		return math.NaN()
	}
	return f
}

// clampInt is Math.min(Math.max(Number(s) || dflt, lo), hi), truncated to an integer for SQL.
func clampInt(s string, dflt, lo, hi int) int {
	f := jsNumber(s)
	if f == 0 || math.IsNaN(f) {
		f = float64(dflt)
	}
	return int(math.Trunc(math.Min(math.Max(f, float64(lo)), float64(hi))))
}

// encodeURIComponent matches the JavaScript function for valid UTF-8 input.
func encodeURIComponent(s string) string {
	const keep = "-_.!~*'()"
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte(keep, c) >= 0 {
			b.WriteByte(c)
		} else {
			b.WriteString("%" + strings.ToUpper(strconv.FormatUint(uint64(c)>>4, 16)) + strings.ToUpper(strconv.FormatUint(uint64(c)&15, 16)))
		}
	}
	return b.String()
}

func ptr[T any](v T) *T { return &v }
