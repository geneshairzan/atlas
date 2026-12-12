package authn

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/audit"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const pkceCookie = "atlas_pkce"

// RandomToken is URL-safe base64 of n random bytes (Node randomBytes(n).toString("base64url")).
func RandomToken(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func secureCookies() bool { return httpx.Env("NODE_ENV") == "production" }

func sessionHours() float64 {
	if h, err := strconv.ParseFloat(httpx.Env("SESSION_HOURS"), 64); err == nil {
		return h
	}
	return 12
}

// SafeNext allows only relative, same-site paths as post-login targets.
func SafeNext(next string) string {
	if next == "" || !strings.HasPrefix(next, "/") || strings.HasPrefix(next, "//") || strings.HasPrefix(next, "/\\") {
		return "/"
	}
	return next
}

// CreateSession inserts a session row and sets the session cookie.
func CreateSession(ctx context.Context, db store.DB, w http.ResponseWriter, userID string, meta httpx.Meta) error {
	raw := RandomToken(32)
	expires := time.Now().Add(time.Duration(sessionHours() * float64(time.Hour)))
	if _, err := db.Exec(ctx, `INSERT INTO sessions (id, user_id, expires_at, ip, user_agent, last_seen_at) VALUES ($1,$2,$3,$4,$5,now())`,
		access.SHA256(raw), userID, expires, meta.IP, meta.UserAgent); err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{Name: access.SessionCookie, Value: raw, Path: "/", Expires: expires, HttpOnly: true, Secure: secureCookies(), SameSite: http.SameSiteLaxMode})
	return nil
}

// DestroySession deletes the current session row and clears the cookie.
func DestroySession(ctx context.Context, db store.DB, w http.ResponseWriter, r *http.Request) error {
	if c, err := r.Cookie(access.SessionCookie); err == nil && c.Value != "" {
		if _, err := db.Exec(ctx, `DELETE FROM sessions WHERE id = $1`, access.SHA256(c.Value)); err != nil {
			return err
		}
	}
	http.SetCookie(w, &http.Cookie{Name: access.SessionCookie, Value: "", Path: "/", MaxAge: -1, Expires: time.Unix(0, 0)})
	return nil
}

// UpsertUserFromSentra creates or refreshes the local user from SENTRA claims, then applies pending
// invites for a verified email (never for an unverified one, so nobody claims an invite by typing an address).
func UpsertUserFromSentra(ctx context.Context, pool *pgxpool.Pool, info *UserInfo, meta httpx.Meta) (*store.User, error) {
	admin, create := DeriveFlags(info.Roles, info.Permissions)
	email := strings.ToLower(strings.TrimSpace(info.Email))
	name := strings.TrimSpace(info.Name)
	if name == "" {
		name = email
	}
	if name == "" {
		name = info.AuthID
	}
	var user *store.User
	err := store.Tx(ctx, pool, func(tx pgx.Tx) error {
		existing, err := store.One[store.User](ctx, tx, `SELECT * FROM users WHERE sentra_id = $1 LIMIT 1`, info.AuthID)
		if err != nil {
			return err
		}
		if existing != nil {
			user, err = store.One[store.User](ctx, tx, `UPDATE users SET sentra_id=$1, email=$2, email_verified=$3, name=$4, avatar_url=$5,
				is_platform_admin=$6, can_create_workspace=$7, sentra_roles=$8, last_login_at=now() WHERE id=$9 RETURNING *`,
				info.AuthID, email, info.EmailVerified, name, info.Picture, admin, create, info.Roles, existing.ID)
			if err != nil {
				return err
			}
		} else {
			user, err = store.One[store.User](ctx, tx, `INSERT INTO users (sentra_id, email, email_verified, name, avatar_url,
				is_platform_admin, can_create_workspace, sentra_roles, last_login_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now()) RETURNING *`,
				info.AuthID, email, info.EmailVerified, name, info.Picture, admin, create, info.Roles)
			if err != nil {
				return err
			}
			label := user.Email
			if label == "" {
				label = user.SentraID
			}
			if err := audit.Record(ctx, tx, audit.Event{Actor: audit.Actor{Type: "user", ID: &user.ID, Label: label}, Action: "user.create",
				EntityType: "user", EntityID: &user.ID, After: map[string]any{"email": email, "sentraId": info.AuthID}, Meta: meta}); err != nil {
				return err
			}
		}

		if email == "" || !info.EmailVerified {
			return nil
		}
		type invite struct {
			ID          string `db:"id"`
			WorkspaceID string `db:"workspace_id"`
			Role        string `db:"role"`
		}
		pending, err := store.All[invite](ctx, tx, `SELECT i.id, i.workspace_id, i.role FROM invites i JOIN workspaces w ON w.id = i.workspace_id
			WHERE lower(i.email) = $1 AND i.used_at IS NULL AND i.expires_at > now() AND w.deleted_at IS NULL`, email)
		if err != nil {
			return err
		}
		for _, inv := range pending {
			if _, err := tx.Exec(ctx, `INSERT INTO members (workspace_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, inv.WorkspaceID, user.ID, inv.Role); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE invites SET used_at = now() WHERE id = $1`, inv.ID); err != nil {
				return err
			}
			if err := audit.Record(ctx, tx, audit.Event{WorkspaceID: &inv.WorkspaceID, Actor: audit.Actor{Type: "user", ID: &user.ID, Label: user.Email},
				Action: "member.join", EntityType: "member", EntityID: &user.ID, After: map[string]any{"role": inv.Role, "via": "invite"}, Meta: meta}); err != nil {
				return err
			}
		}
		return nil
	})
	return user, err
}

// Register adds /auth/start, /auth/callback and POST /logout.
func Register(mux *http.ServeMux, pool *pgxpool.Pool) {
	redirect := func(w http.ResponseWriter, path string) {
		base, _ := url.Parse(SentraConfig().AppURL)
		target, _ := base.Parse(path)
		w.Header().Set("Location", target.String())
		w.WriteHeader(http.StatusSeeOther)
	}

	mux.HandleFunc("GET /auth/start", func(w http.ResponseWriter, r *http.Request) {
		if SentraConfig().URL == "" {
			redirect(w, "/login?error=not_configured")
			return
		}
		q := r.URL.Query()
		next := SafeNext(q.Get("next"))
		provider := ""
		if q.Get("provider") == "google" {
			provider = "google"
		}
		state, verifier := RandomToken(24), RandomToken(48)
		sum := sha256.Sum256([]byte(verifier))
		saved, _ := json.Marshal(map[string]string{"state": state, "verifier": verifier, "next": next})
		http.SetCookie(w, &http.Cookie{Name: pkceCookie, Value: url.QueryEscape(string(saved)), Path: "/auth/callback", MaxAge: 600, HttpOnly: true, Secure: secureCookies(), SameSite: http.SameSiteLaxMode})
		target, _ := AuthorizeURL(state, base64.RawURLEncoding.EncodeToString(sum[:]), provider)
		w.Header().Set("Location", target)
		w.WriteHeader(http.StatusSeeOther)
	})

	mux.HandleFunc("GET /auth/callback", func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var raw string
		if c, err := r.Cookie(pkceCookie); err == nil {
			raw, _ = url.QueryUnescape(c.Value)
		}
		http.SetCookie(w, &http.Cookie{Name: pkceCookie, Value: "", Path: "/auth/callback", MaxAge: -1, Expires: time.Unix(0, 0)})
		q := r.URL.Query()
		if e := q.Get("error"); e != "" {
			log.Printf("SENTRA sign-in refused at authorize: %s %s", e, q.Get("error_description"))
			redirect(w, "/login?error="+failCode(e, 0))
			return
		}
		var saved struct{ State, Verifier, Next string }
		if raw == "" || json.Unmarshal([]byte(raw), &saved) != nil || saved.State == "" {
			redirect(w, "/login?error=state")
			return
		}
		code, state := q.Get("code"), q.Get("state")
		if code == "" || subtle.ConstantTimeCompare([]byte(state), []byte(saved.State)) != 1 {
			redirect(w, "/login?error=state")
			return
		}
		meta := httpx.MetaFrom(r)
		fail := func(err error) {
			log.Printf("SENTRA sign-in failed: %v", err)
			if se, ok := err.(*SentraError); ok {
				redirect(w, "/login?error="+failCode(se.Code, se.Status))
				return
			}
			redirect(w, "/login?error=sentra")
		}
		tokens, err := ExchangeCode(ctx, code, saved.Verifier)
		if err != nil {
			fail(err)
			return
		}
		info, err := FetchUserInfo(ctx, tokens.AccessToken)
		if err != nil {
			fail(err)
			return
		}
		if tokens.RefreshToken != "" {
			RevokeRefreshToken(ctx, tokens.RefreshToken)
		}
		user, err := UpsertUserFromSentra(ctx, pool, info, meta)
		if err == nil {
			err = CreateSession(ctx, pool, w, user.ID, meta)
		}
		if err == nil {
			label := user.Email
			if label == "" {
				label = user.SentraID
			}
			err = audit.Record(ctx, pool, audit.Event{Actor: audit.Actor{Type: "user", ID: &user.ID, Label: label}, Action: "session.start",
				EntityType: "user", EntityID: &user.ID, After: map[string]any{"roles": info.Roles}, Meta: meta})
		}
		if err != nil {
			fail(err)
			return
		}
		if user.Username == nil || *user.Username == "" {
			redirect(w, "/username?next="+url.QueryEscape(SafeNext(saved.Next)))
			return
		}
		redirect(w, SafeNext(saved.Next))
	})

	mux.HandleFunc("POST /logout", func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		if origin := r.Header.Get("Origin"); origin != "" {
			u, err := url.Parse(origin)
			if err != nil {
				http.Error(w, "Forbidden", http.StatusForbidden)
				return
			}
			host := r.Header.Get("X-Forwarded-Host")
			if host == "" {
				host = r.Host
			}
			if u.Host != host && origin != SentraConfig().AppURL {
				http.Error(w, "Forbidden", http.StatusForbidden)
				return
			}
		}
		user, err := access.SessionUser(ctx, pool, r)
		if err == nil {
			err = DestroySession(ctx, pool, w, r)
		}
		if err == nil && user != nil {
			err = audit.Record(ctx, pool, audit.Event{Actor: access.UserActor(user), Action: "session.end", EntityType: "user", EntityID: &user.ID, Meta: httpx.MetaFrom(r)})
		}
		if err != nil {
			httpx.WriteError(w, err)
			return
		}
		target, err := LogoutURL()
		if err != nil {
			target = SentraConfig().AppURL + "/" // SENTRA not configured: local sign-out only
		}
		w.Header().Set("Location", target)
		w.WriteHeader(http.StatusSeeOther)
	})
}

// failCode maps a SENTRA (RFC 6749) error code to the login page message key.
func failCode(code string, status int) string {
	switch code {
	case "invalid_client", "unauthorized_client":
		return "client"
	case "invalid_grant", "invalid_request":
		return "grant"
	case "access_denied":
		if status != 0 {
			return "denied"
		}
		return "access_denied"
	}
	if status == 401 || status == 403 {
		return "denied"
	}
	return "sentra"
}
