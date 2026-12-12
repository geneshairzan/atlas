package contract

import (
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"testing"
	"time"
)

// Sign-in with SENTRA (/auth/start, /auth/callback) and /logout. run.sh sets SENTRA_URL=http://sentra.invalid,
// SENTRA_CLIENT_ID=atlas-ct and APP_URL to the app's own base URL (the same value as ATLAS_URL).

func setCookie(t *testing.T, r *response, name string) *http.Cookie {
	t.Helper()
	for _, ck := range (&http.Response{Header: r.header}).Cookies() {
		if ck.Name == name {
			return ck
		}
	}
	t.Fatalf("no Set-Cookie %s in %v", name, r.header.Values("Set-Cookie"))
	return nil
}

func cleared(ck *http.Cookie) bool {
	return ck.Value == "" && (ck.MaxAge < 0 || (!ck.Expires.IsZero() && ck.Expires.Before(time.Now())))
}

var reB64URL = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

func TestAuthStart(t *testing.T) {
	c := newClient(t)
	res := c.do(t, "GET", "/auth/start?next=/somewhere", nil, nil)
	res.status(t, 303)
	loc, err := url.Parse(res.header.Get("Location"))
	if err != nil || loc.Scheme+"://"+loc.Host+loc.Path != "http://sentra.invalid/oauth/authorize" {
		t.Fatalf("Location %q", res.header.Get("Location"))
	}
	q := loc.Query()
	eq(t, q.Get("response_type"), "code", "response_type")
	eq(t, q.Get("client_id"), "atlas-ct", "client_id")
	eq(t, q.Get("redirect_uri"), c.base+"/auth/callback", "redirect_uri")
	eq(t, q.Get("scope"), "openid profile email", "scope")
	eq(t, q.Get("code_challenge_method"), "S256", "code_challenge_method")
	if !reB64URL.MatchString(q.Get("code_challenge")) {
		t.Fatalf("code_challenge %q is not a base64url SHA-256", q.Get("code_challenge"))
	}
	if len(q.Get("state")) < 16 {
		t.Fatalf("state %q too short", q.Get("state"))
	}
	if q.Has("provider") {
		t.Fatalf("provider set without ?provider")
	}

	ck := setCookie(t, res, "atlas_pkce")
	if ck.Value == "" || ck.Path != "/auth/callback" || !ck.HttpOnly || ck.SameSite != http.SameSiteLaxMode || ck.MaxAge != 600 {
		t.Fatalf("atlas_pkce cookie %+v", ck)
	}

	// Each start gets a fresh state; provider=google is passed through.
	res2 := c.do(t, "GET", "/auth/start?provider=google", nil, nil)
	res2.status(t, 303)
	loc2, _ := url.Parse(res2.header.Get("Location"))
	eq(t, loc2.Query().Get("provider"), "google", "provider")
	if loc2.Query().Get("state") == q.Get("state") || loc2.Query().Get("code_challenge") == q.Get("code_challenge") {
		t.Fatalf("state/challenge reused")
	}
	res3 := c.do(t, "GET", "/auth/start?provider=github", nil, nil)
	loc3, _ := url.Parse(res3.header.Get("Location"))
	if loc3.Query().Has("provider") {
		t.Fatalf("unknown provider passed through")
	}
}

func TestAuthCallbackRejectsBadState(t *testing.T) {
	c := newClient(t)
	login := func(code string) string { return c.base + "/login?error=" + code }

	// No PKCE cookie.
	res := c.do(t, "GET", "/auth/callback?code=abc&state=xyz", nil, nil)
	res.status(t, 303)
	eq(t, res.header.Get("Location"), login("state"), "Location")
	if ck := setCookie(t, res, "atlas_pkce"); !cleared(ck) {
		t.Fatalf("atlas_pkce not cleared: %+v", ck)
	}

	// Real cookie from /auth/start, wrong state.
	start := c.do(t, "GET", "/auth/start", nil, nil)
	pk := setCookie(t, start, "atlas_pkce")
	h := hdr{"Cookie": "atlas_pkce=" + pk.Value}
	res = c.do(t, "GET", "/auth/callback?code=abc&state=wrong", nil, h)
	res.status(t, 303)
	eq(t, res.header.Get("Location"), login("state"), "Location (wrong state)")

	// Right state but no code.
	loc, _ := url.Parse(start.header.Get("Location"))
	res = c.do(t, "GET", "/auth/callback?state="+url.QueryEscape(loc.Query().Get("state")), nil, h)
	res.status(t, 303)
	eq(t, res.header.Get("Location"), login("state"), "Location (no code)")

	// SENTRA refused at authorize.
	res = c.do(t, "GET", "/auth/callback?error=access_denied", nil, nil)
	res.status(t, 303)
	eq(t, res.header.Get("Location"), login("access_denied"), "Location (access_denied)")
	res = c.do(t, "GET", "/auth/callback?error=invalid_client", nil, nil)
	eq(t, res.header.Get("Location"), login("client"), "Location (invalid_client)")
}

func TestLogout(t *testing.T) {
	c := newClient(t)
	u := seedUser(t)
	raw := seedSession(t, u, false)
	sessions := func() int {
		return scalar[int](t, `select count(*)::int from sessions where id = $1`, sha256Hex(raw))
	}
	wantLoc := "http://sentra.invalid/oauth/logout?client_id=atlas-ct&post_logout_redirect_uri=" + url.QueryEscape(c.base+"/")

	// Foreign Origin: plain 403, session kept.
	res := c.do(t, "POST", "/logout", nil, cookie(raw).with("Origin", "http://evil.example"))
	res.status(t, 403)
	eq(t, string(res.body), "Forbidden", "body")
	eq(t, sessions(), 1, "session kept")

	// Same origin: session row deleted, cookie cleared, redirect to SENTRA logout.
	res = c.do(t, "POST", "/logout", nil, cookie(raw).with("Origin", c.origin()))
	res.status(t, 303)
	eq(t, res.header.Get("Location"), wantLoc, "Location")
	if ck := setCookie(t, res, "atlas_session"); !cleared(ck) {
		t.Fatalf("atlas_session not cleared: %+v", ck)
	}
	eq(t, sessions(), 0, "session deleted")
	c.do(t, "GET", "/api/v1/review/projects", nil, cookie(raw)).apiErr(t, 401, "unauthorized", "Authentication required")

	// No Origin header (non-browser client) and no session: still a redirect.
	res = c.do(t, "POST", "/logout", nil, nil)
	res.status(t, 303)
	eq(t, res.header.Get("Location"), wantLoc, "Location (no session)")

	// GET is not a logout.
	raw2 := seedSession(t, u, false)
	res = c.do(t, "GET", "/logout", nil, cookie(raw2))
	if res.code == 303 || res.code == 200 && strings.Contains(res.header.Get("Location"), "logout") {
		t.Fatalf("GET /logout signed out: %d", res.code)
	}
	if n := scalar[int](t, `select count(*)::int from sessions where id = $1`, sha256Hex(raw2)); n != 1 {
		t.Fatalf("GET /logout deleted the session")
	}
}
