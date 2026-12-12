#!/bin/sh
# Starts the three processes of the full-stack image. If any of them exits, the container exits.
set -e

atlas migrate

sed "s/__PORT__/${PORT:-3000}/" /etc/atlas/nginx.conf > /tmp/nginx.conf

HOST=127.0.0.1 PORT=8080 atlas serve &
PORT=3001 HOSTNAME=127.0.0.1 node server.js &
nginx -c /tmp/nginx.conf -g 'daemon off;' &

trap 'kill $(jobs -p) 2>/dev/null' TERM INT
set +e
wait -n
code=$?
kill $(jobs -p) 2>/dev/null
wait
exit $code
