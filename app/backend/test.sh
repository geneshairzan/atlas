#!/bin/sh
# Go tests with a throwaway Postgres (Docker). Go itself also runs in Docker.
#   app/backend/test.sh                      go vet + go test ./... (contract suite skips; use contract/run.sh)
#   CT=wiki app/backend/test.sh ./internal/wiki/...   unique prefix for parallel runs, package filter
set -eu
BE=$(cd "$(dirname "$0")" && pwd)
CT=${CT:-atlastest}
NET=$CT-net DB=$CT-db
cleanup() { docker rm -f "$DB" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
docker network create "$NET" >/dev/null
docker run -d --name "$DB" --network "$NET" -e POSTGRES_PASSWORD=atlas -e POSTGRES_DB=atlas postgres:17-alpine >/dev/null
for i in $(seq 1 30); do docker exec "$DB" pg_isready -U postgres -d atlas >/dev/null 2>&1 && break; sleep 1; done
sleep 1
PKGS=${*:-./...}
docker run --rm --network "$NET" -v "$BE":/src -w /src \
  -v atlas-gomod:/go/pkg/mod -v atlas-gocache:/root/.cache/go-build \
  -e DATABASE_URL="postgres://postgres:atlas@$DB:5432/atlas?sslmode=disable" \
  golang:1.25-alpine sh -c "gofmt -l . | (! grep .) && go vet $PKGS && go test -count=1 $PKGS"
