package web

import (
	"net/http"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Register adds the internal UI endpoints. Feature files add theirs in register* funcs called here.
func Register(mux *http.ServeMux, pool *pgxpool.Pool) {
	// Current user or null (getSessionUser).
	mux.HandleFunc("GET /api/internal/me", httpx.Handle(func(w http.ResponseWriter, r *http.Request) error {
		u, err := access.SessionUser(r.Context(), pool, r)
		if err != nil {
			return err
		}
		httpx.JSON(w, 200, u)
		return nil
	}))
	// Workspace access for a page (requireWorkspaceAccess): ?slug=&minRole=&rest=
	mux.HandleFunc("GET /api/internal/access", httpx.Handle(func(w http.ResponseWriter, r *http.Request) error {
		a, err := PageAccess(r.Context(), pool, r, Q(r, "slug"), Q(r, "minRole"), Q(r, "rest"))
		if err != nil {
			return err
		}
		httpx.JSON(w, 200, a)
		return nil
	}))
}
