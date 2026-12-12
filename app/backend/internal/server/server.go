// Package server wires every feature's routes into one handler.
package server

import (
	"context"
	"log"
	"net/http"
	"time"

	"github.com/aetosky/atlas/be/internal/authn"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/meta"
	"github.com/aetosky/atlas/be/internal/review"
	"github.com/aetosky/atlas/be/internal/web"
	"github.com/aetosky/atlas/be/internal/wiki"
	"github.com/jackc/pgx/v5/pgxpool"
)

func New(pool *pgxpool.Pool) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		if err := pool.Ping(ctx); err != nil {
			log.Printf("[health] database check failed: %v", err)
			httpx.JSON(w, 503, map[string]string{"status": "error", "db": "disconnected"})
			return
		}
		httpx.JSON(w, 200, map[string]string{"status": "ok", "db": "connected", "build_id": meta.BuildID})
	})
	authn.Register(mux, pool)
	meta.Register(mux)
	web.Register(mux, pool)
	review.Register(mux, pool)
	wiki.Register(mux, pool)
	return mux
}
