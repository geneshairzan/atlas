#!/bin/sh
# Contract suite runner: throwaway Postgres + the full-stack image on a private Docker network,
# then `go test ./contract` against nginx. Black-box: the suite only talks HTTP (plus SQL for seeding).
#
#   app/backend/contract/run.sh                 build image, run suite, tear down
#   CT=me app/backend/contract/run.sh           unique name prefix (parallel runs)
#   KEEP=1 app/backend/contract/run.sh          leave containers running (app on http://localhost:$APP_PORT)
#   NOBUILD=1 app/backend/contract/run.sh       reuse the image from the last run
#   RUN='TestReview' app/backend/contract/run.sh  go test -run filter
set -eu
APPDIR=$(cd "$(dirname "$0")/../.." && pwd)  # app/
CT=${CT:-atlasct}
NET=$CT-net DB=$CT-db CTR=$CT-app IMG=$CT:latest
APP_PORT=${APP_PORT:-18080}

cleanup() { [ "${KEEP:-}" = 1 ] || docker rm -f "$CTR" "$DB" >/dev/null 2>&1 || true; [ "${KEEP:-}" = 1 ] || docker network rm "$NET" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker rm -f "$CTR" "$DB" >/dev/null 2>&1 || true
docker network create "$NET" >/dev/null 2>&1 || true

[ "${NOBUILD:-}" = 1 ] || docker build -q --build-context skills="$APPDIR/../skills" -t "$IMG" "$APPDIR" >/dev/null

docker run -d --name "$DB" --network "$NET" -e POSTGRES_PASSWORD=atlas -e POSTGRES_DB=atlas postgres:17-alpine >/dev/null
DSN="postgres://postgres:atlas@$DB:5432/atlas?sslmode=disable"
for i in $(seq 1 30); do docker exec "$DB" pg_isready -U postgres -d atlas >/dev/null 2>&1 && break; sleep 1; done
sleep 1

docker run -d --name "$CTR" --network "$NET" -p "$APP_PORT:3000" \
  -e DATABASE_URL="$DSN" -e APP_URL="http://$CTR:3000" \
  -e SENTRA_URL=http://sentra.invalid -e SENTRA_API_KEY=x -e SENTRA_CLIENT_ID=atlas-ct \
  -e RATE_LIMIT_READ_PER_MIN=0 -e RATE_LIMIT_WRITE_PER_MIN=0 \
  "$IMG" >/dev/null
for i in $(seq 1 60); do
  docker run --rm --network "$NET" curlimages/curl -sf "http://$CTR:3000/api/health" >/dev/null 2>&1 && break
  [ "$i" = 60 ] && { docker logs "$CTR" | tail -40; exit 1; }
  sleep 1
done

docker run --rm --network "$NET" -v "$APPDIR/backend":/src -w /src \
  -v atlas-gomod:/go/pkg/mod -v atlas-gocache:/root/.cache/go-build \
  -e ATLAS_URL="http://$CTR:3000" -e DATABASE_URL="$DSN" -e STORAGE_CHECK=0 \
  golang:1.25-alpine go test -count=1 ${RUN:+-run "$RUN"} ./contract/... || { echo "--- app logs"; docker logs "$CTR" 2>&1 | tail -40; exit 1; }
