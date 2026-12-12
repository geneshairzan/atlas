// Package server wires every feature's routes into one handler.
package server

import (
	"context"
	"log"
	"net/http"
	"time"

	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/jackc/pgx/v5/pgxpool"
)

// BuildID is the API/MCP contract version. Bump on any contract change.
const BuildID = "2026-12-12-03"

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
		httpx.JSON(w, 200, map[string]string{"status": "ok", "db": "connected", "build_id": BuildID})
	})
	return mux
}
