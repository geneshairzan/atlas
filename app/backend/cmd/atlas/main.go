// Command atlas is the ATLAS backend (RFC-0001).
//
//	atlas serve     HTTP API on PORT (default 8080)
//	atlas migrate   apply SQL migrations (embedded from app/backend/migrations)
//	atlas maintenance [--dry-run] [--attachment-days 7]   daily purge of unlinked attachments and expired workspaces
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"slices"
	"strconv"
	"syscall"
	"time"

	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/server"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/aetosky/atlas/be/internal/wiki"
	"github.com/aetosky/atlas/be/migrations"
)

func main() {
	cmd := "serve"
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	dsn := httpx.Env("DATABASE_URL")
	if dsn == "" {
		log.Fatal("DATABASE_URL environment variable is required")
	}
	pool, err := store.Open(ctx, dsn)
	if err != nil {
		log.Fatalf("database config: %v", err)
	}
	defer pool.Close()

	switch cmd {
	case "serve":
		err = serve(ctx, server.New(pool))
	case "migrate":
		err = store.Migrate(ctx, pool, migrations.FS)
	case "maintenance":
		args := os.Args[2:]
		days := 7
		if i := slices.Index(args, "--attachment-days"); i >= 0 && i+1 < len(args) {
			if n, e := strconv.Atoi(args[i+1]); e == nil && n != 0 {
				days = n
			}
		}
		err = wiki.Maintenance(ctx, pool, slices.Contains(args, "--dry-run"), days, func(f string, a ...any) { fmt.Printf(f, a...) })
	default:
		err = fmt.Errorf("unknown command %q (serve, migrate, maintenance)", cmd)
	}
	if err != nil {
		log.Fatal(err)
	}
}

func serve(ctx context.Context, h http.Handler) error {
	port := httpx.Env("PORT")
	if port == "" {
		port = "8080"
	}
	// HOST=127.0.0.1 in the full-stack image: only nginx and Next.js reach the API, never the network directly.
	srv := &http.Server{Addr: httpx.Env("HOST") + ":" + port, Handler: h, ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 120 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	log.Printf("[be] listening on :%s", port)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
