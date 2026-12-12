// Package authn is sign-in through SENTRA (OAuth 2.0 authorization code + PKCE) and the local session.
// Port of app/frontend/src/lib/{sentra,sentra-admin,auth}.ts and the /auth/start, /auth/callback, /logout routes.
package authn

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/aetosky/atlas/be/internal/httpx"
)

const (
	PermPlatformAdmin   = "platform:admin"
	PermWorkspaceCreate = "workspace:create"
)

type Config struct {
	URL, APIKey, ClientID, ClientSecret, AppURL, RedirectURI, PostLogoutRedirectURI string
}

func SentraConfig() Config {
	app := strings.TrimSuffix(httpx.Env("APP_URL"), "/")
	if app == "" {
		app = "http://localhost:3100"
	}
	id := httpx.Env("SENTRA_CLIENT_ID")
	if id == "" {
		id = "atlas"
	}
	return Config{
		URL:                   strings.TrimSuffix(httpx.Env("SENTRA_URL"), "/"),
		APIKey:                httpx.Env("SENTRA_API_KEY"),
		ClientID:              id,
		ClientSecret:          httpx.Env("SENTRA_CLIENT_SECRET"),
		AppURL:                app,
		RedirectURI:           app + "/auth/callback",
		PostLogoutRedirectURI: app + "/",
	}
}

// SentraError carries the HTTP status and OAuth error code from SENTRA.
type SentraError struct {
	Status        int
	Code, Message string
}

func (e *SentraError) Error() string { return fmt.Sprintf("%d %s %s", e.Status, e.Code, e.Message) }

func requireURL() (Config, error) {
	c := SentraConfig()
	if c.URL == "" {
		return c, &SentraError{500, "not_configured", "SENTRA_URL is not set"}
	}
	return c, nil
}

func AuthorizeURL(state, codeChallenge, provider string) (string, error) {
	c, err := requireURL()
	if err != nil {
		return "", err
	}
	q := url.Values{
		"response_type":         {"code"},
		"client_id":             {c.ClientID},
		"redirect_uri":          {c.RedirectURI},
		"scope":                 {"openid profile email"},
		"state":                 {state},
		"code_challenge":        {codeChallenge},
		"code_challenge_method": {"S256"},
	}
	if provider != "" {
		q.Set("provider", provider)
	}
	return c.URL + "/oauth/authorize?" + q.Encode(), nil
}

func LogoutURL() (string, error) {
	c, err := requireURL()
	if err != nil {
		return "", err
	}
	q := url.Values{"client_id": {c.ClientID}, "post_logout_redirect_uri": {c.PostLogoutRedirectURI}}
	return c.URL + "/oauth/logout?" + q.Encode(), nil
}

var client = &http.Client{Timeout: 15 * time.Second}

func call(ctx context.Context, req *http.Request, fallbackCode, fallbackMsg string, out any) error {
	res, err := client.Do(req.WithContext(ctx))
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var body map[string]any
	_ = json.Unmarshal(raw, &body)
	if res.StatusCode < 200 || res.StatusCode > 299 {
		code, _ := body["error"].(string)
		msg, _ := body["error_description"].(string)
		if code == "" {
			code = fallbackCode
		}
		if msg == "" {
			msg = fallbackMsg
		}
		return &SentraError{res.StatusCode, code, msg}
	}
	return json.Unmarshal(raw, out)
}

type TokenResponse struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
}

func ExchangeCode(ctx context.Context, code, verifier string) (*TokenResponse, error) {
	c, err := requireURL()
	if err != nil {
		return nil, err
	}
	form := url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {c.RedirectURI}, "client_id": {c.ClientID}, "code_verifier": {verifier}}
	if c.ClientSecret != "" {
		form.Set("client_secret", c.ClientSecret)
	}
	req, _ := http.NewRequest("POST", c.URL+"/oauth/token", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	var t TokenResponse
	return &t, call(ctx, req, "token_error", "Token exchange failed", &t)
}

type UserInfo struct {
	Sub           string   `json:"sub"`
	AuthID        string   `json:"auth_id"`
	Email         string   `json:"email"`
	EmailVerified bool     `json:"email_verified"`
	Name          string   `json:"name"`
	Picture       *string  `json:"picture"`
	Roles         []string `json:"roles"`
	Permissions   []string `json:"permissions"`
}

func FetchUserInfo(ctx context.Context, accessToken string) (*UserInfo, error) {
	c, err := requireURL()
	if err != nil {
		return nil, err
	}
	req, _ := http.NewRequest("GET", c.URL+"/oauth/userinfo", nil)
	req.Header.Set("Authorization", "Bearer "+accessToken)
	info := UserInfo{Roles: []string{}, Permissions: []string{}}
	if err := call(ctx, req, "userinfo_error", "Could not read the SENTRA profile", &info); err != nil {
		return nil, err
	}
	if info.Roles == nil {
		info.Roles = []string{}
	}
	if info.Permissions == nil {
		info.Permissions = []string{}
	}
	return &info, nil
}

// RevokeRefreshToken is best effort: ATLAS keeps its own session and does not need the SENTRA refresh token.
func RevokeRefreshToken(ctx context.Context, token string) {
	c, err := requireURL()
	if err != nil {
		return
	}
	form := url.Values{"token": {token}, "client_id": {c.ClientID}}
	if c.ClientSecret != "" {
		form.Set("client_secret", c.ClientSecret)
	}
	req, _ := http.NewRequestWithContext(ctx, "POST", c.URL+"/oauth/revoke", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if res, err := client.Do(req); err == nil {
		res.Body.Close()
	}
}

// DeriveFlags: platform admin from the permission or the SENTRA global "admin" role.
func DeriveFlags(roles, permissions []string) (isPlatformAdmin, canCreateWorkspace bool) {
	isPlatformAdmin = slices.Contains(permissions, PermPlatformAdmin) || slices.Contains(roles, "admin")
	return isPlatformAdmin, isPlatformAdmin || slices.Contains(permissions, PermWorkspaceCreate)
}

// SentraAdminUser is a user from the SENTRA admin API.
type SentraAdminUser struct {
	ID        string  `json:"id"`
	Username  string  `json:"username"`
	Email     *string `json:"email"`
	Name      string  `json:"name"`
	AvatarURL *string `json:"avatarUrl"`
	IsAdmin   bool    `json:"isAdmin"`
	IsBanned  bool    `json:"isBanned"`
}

func AdminConfigured() bool { c := SentraConfig(); return c.URL != "" && c.APIKey != "" }

// AdminFetch calls the SENTRA admin API with SENTRA_API_KEY. body may be nil.
func AdminFetch(ctx context.Context, method, path string, body any, out any) error {
	c, err := requireURL()
	if err != nil {
		return err
	}
	if c.APIKey == "" {
		return &SentraError{500, "not_configured", "SENTRA_API_KEY is not set"}
	}
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = strings.NewReader(string(b))
	}
	req, _ := http.NewRequestWithContext(ctx, method, c.URL+path, rd)
	req.Header.Set("Authorization", "Bearer "+c.APIKey)
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	if res.StatusCode < 200 || res.StatusCode > 299 {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(raw, &e)
		if e.Error == "" {
			e.Error = fmt.Sprintf("SENTRA admin API %d", res.StatusCode)
		}
		return &SentraError{res.StatusCode, "admin_api_error", e.Error}
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(raw, out)
}

// FindSentraUserByEmail: exact, case-insensitive email match, or nil.
func FindSentraUserByEmail(ctx context.Context, email string) (*SentraAdminUser, error) {
	e := strings.ToLower(strings.TrimSpace(email))
	var res struct {
		Users []SentraAdminUser `json:"users"`
	}
	if err := AdminFetch(ctx, "GET", "/api/admin/users?q="+url.QueryEscape(e), nil, &res); err != nil {
		return nil, err
	}
	for i := range res.Users {
		if u := res.Users[i]; u.Email != nil && strings.ToLower(*u.Email) == e {
			return &u, nil
		}
	}
	return nil, nil
}
