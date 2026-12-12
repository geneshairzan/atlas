// Package meta serves the API contract metadata: build id, changelog and the OpenAPI spec.
// changelog.json and openapi.json are the single source; the frontend reads them through these routes.
// Bump build_id (and add a changelog entry) on any API or MCP contract change.
package meta

import (
	_ "embed"
	"encoding/json"
	"net/http"
)

//go:embed changelog.json
var changelogJSON []byte

//go:embed openapi.json
var OpenAPI []byte

type changelog struct {
	BuildID string            `json:"build_id"`
	Date    string            `json:"date"`
	Entries []json.RawMessage `json:"entries"`
}

var log = func() changelog {
	var c changelog
	if err := json.Unmarshal(changelogJSON, &c); err != nil {
		panic("meta: changelog.json: " + err.Error())
	}
	return c
}()

// BuildID is the API/MCP contract version.
var BuildID = log.BuildID

// BuildInfo is the signature included in /api/changelog and workspace info responses.
func BuildInfo() map[string]any {
	return map[string]any{"build_id": log.BuildID, "date": log.Date, "changelog_url": "/api/changelog", "changelog_page": "/changelog"}
}

func Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/changelog", func(w http.ResponseWriter, r *http.Request) {
		body := BuildInfo()
		body["entries"] = log.Entries
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(body)
	})
	mux.HandleFunc("GET /api/v1/openapi.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "public, max-age=300")
		_, _ = w.Write(OpenAPI)
	})
}
