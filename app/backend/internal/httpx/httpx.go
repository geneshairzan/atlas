// Package httpx holds the JSON, error, time and request helpers every handler uses.
// Output must match the Node API byte for byte where clients can see it (error envelope, ISO times).
package httpx

import (
	"bytes"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// Error is an API error: {"error":{"code","message","details"}}.
type Error struct {
	Status  int
	Code    string
	Message string
	Details any
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func E(status int, code, message string) *Error {
	return &Error{Status: status, Code: code, Message: message}
}

func (e *Error) With(details any) *Error { e.Details = details; return e }

// JSON writes v with Cache-Control: no-store (as every Node API route did).
func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	if w.Header().Get("Cache-Control") == "" {
		w.Header().Set("Cache-Control", "no-store")
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
	w.WriteHeader(status)
	_, _ = w.Write(bytes.TrimSuffix(buf.Bytes(), []byte("\n"))) // Node bodies have no trailing newline
}

type errBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Details any    `json:"details,omitempty"`
}

// WriteError maps *Error and *RateLimitError to their JSON responses; anything else is a logged 500.
func WriteError(w http.ResponseWriter, err error) {
	var ae *Error
	var rl *RateLimitError
	switch {
	case errors.As(err, &rl):
		for k, v := range rl.Result.Headers() {
			w.Header().Set(k, v)
		}
		JSON(w, 429, map[string]any{"error": errBody{
			Code:    "rate_limited",
			Message: "Too many requests. Retry after " + itoa(rl.Result.RetryAfterSec) + "s.",
			Details: map[string]int{"limit": rl.Result.Limit, "retry_after": rl.Result.RetryAfterSec},
		}})
	case errors.As(err, &ae):
		JSON(w, ae.Status, map[string]any{"error": errBody{Code: ae.Code, Message: ae.Message, Details: ae.Details}})
	default:
		log.Printf("[api] internal error: %v", err)
		JSON(w, 500, map[string]any{"error": errBody{Code: "internal", Message: "Internal error"}})
	}
}

// Handle adapts a handler that returns an error.
func Handle(fn func(w http.ResponseWriter, r *http.Request) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := fn(w, r); err != nil {
			WriteError(w, err)
		}
	}
}

// ISO formats like JavaScript Date.toISOString(): UTC, milliseconds, "Z".
func ISO(t time.Time) string {
	return t.UTC().Truncate(time.Millisecond).Format("2006-01-02T15:04:05.000Z")
}

// ISOp is ISO for a nullable time; nil gives JSON null.
func ISOp(t *time.Time) *string {
	if t == nil {
		return nil
	}
	s := ISO(*t)
	return &s
}

// Meta is the client IP and user agent recorded on audit events.
type Meta struct {
	IP        *string
	UserAgent *string
}

func MetaFrom(r *http.Request) Meta {
	var m Meta
	if fwd := r.Header.Get("X-Forwarded-For"); fwd != "" {
		ip := strings.TrimSpace(strings.Split(fwd, ",")[0])
		m.IP = &ip
	} else if ip := r.Header.Get("X-Real-Ip"); ip != "" {
		m.IP = &ip
	}
	if ua := r.Header.Get("User-Agent"); ua != "" {
		m.UserAgent = &ua
	}
	return m
}

// IP returns the client IP or "unknown" (rate-limit keys).
func (m Meta) IPOr() string {
	if m.IP == nil {
		return "unknown"
	}
	return *m.IP
}

// AssertSameOrigin is the CSRF guard for cookie-authenticated writes: Origin (or Referer) host must be
// the request host, X-Forwarded-Host or APP_URL's host.
func AssertSameOrigin(r *http.Request) error {
	origin := r.Header.Get("Origin")
	if origin == "" {
		origin = r.Header.Get("Referer")
	}
	if origin == "" {
		return E(403, "csrf", "Missing Origin header")
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return E(403, "csrf", "Invalid Origin header")
	}
	allowed := map[string]bool{}
	for _, h := range []string{r.Header.Get("X-Forwarded-Host"), r.Host} {
		if h != "" {
			allowed[h] = true
		}
	}
	if app := Env("APP_URL"); app != "" {
		if a, err := url.Parse(app); err == nil {
			allowed[a.Host] = true
		}
	}
	if !allowed[u.Host] {
		return E(403, "csrf", "Cross-origin request rejected")
	}
	return nil
}

// Env reads an env var, trimming whitespace and one pair of surrounding quotes (Dokploy keeps them).
func Env(name string) string {
	t := strings.TrimSpace(os.Getenv(name))
	if len(t) >= 2 && (t[0] == '"' || t[0] == '\'') && t[len(t)-1] == t[0] {
		return strings.TrimSpace(t[1 : len(t)-1])
	}
	return t
}

// DecodeJSON reads a JSON body into v; a bad body is 400 invalid_json.
func DecodeJSON(r *http.Request, v any) error {
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		return E(400, "invalid_json", "Body must be JSON")
	}
	return nil
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
