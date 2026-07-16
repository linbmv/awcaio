#!/bin/sh
set -eu

IMAGE="${AWCAIO_DOCKER_SMOKE_IMAGE:-awcaio-nonroot-smoke:local}"
ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TMP_DIR=$(mktemp -d)
HEALTH_CONTAINER=""

cleanup() {
  if [ -n "$HEALTH_CONTAINER" ]; then
    docker rm -f "$HEALTH_CONTAINER" >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

mkdir -p "$TMP_DIR/data" "$TMP_DIR/whatsapp_auth" "$TMP_DIR/logs" "$TMP_DIR/static-data"

docker build -t "$IMAGE" "$ROOT_DIR"

docker run --rm \
  --user 0:0 \
  --cap-drop ALL \
  --cap-add CHOWN \
  --cap-add DAC_OVERRIDE \
  --cap-add FOWNER \
  --security-opt no-new-privileges \
  --entrypoint /usr/local/bin/docker-init-permissions.sh \
  -v "$TMP_DIR/data:/app/data" \
  -v "$TMP_DIR/whatsapp_auth:/app/whatsapp_auth" \
  -v "$TMP_DIR/logs:/app/logs" \
  -v "$TMP_DIR/static-data:/app/static-data" \
  "$IMAGE"

docker run --rm \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  --entrypoint sh \
  -v "$TMP_DIR/data:/app/data" \
  -v "$TMP_DIR/whatsapp_auth:/app/whatsapp_auth" \
  -v "$TMP_DIR/logs:/app/logs" \
  -v "$TMP_DIR/static-data:/app/static-data" \
  "$IMAGE" -c '
    set -eu
    test "$(id -u)" = "1001"
    test "$(id -g)" = "1001"
    test "$(stat -c %a /app/whatsapp_auth)" = "700"
    for dir in /app/data /app/whatsapp_auth /app/logs /app/static-data; do
      test -w "$dir"
      touch "$dir/.nonroot-smoke"
    done
  '

echo "docker non-root smoke passed"

HEALTH_CONTAINER=$(docker run -d \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  --entrypoint node \
  "$IMAGE" \
  -e "require('http').createServer((_req,res)=>{res.statusCode=200;res.end('ok')}).listen(3001)")

health_status="starting"
attempt=0
while [ "$attempt" -lt 45 ]; do
  health_status=$(docker inspect --format '{{.State.Health.Status}}' "$HEALTH_CONTAINER")
  [ "$health_status" = "healthy" ] && break
  [ "$health_status" = "unhealthy" ] && break
  attempt=$((attempt + 1))
  sleep 1
done
test "$health_status" = "healthy"
echo "docker healthcheck smoke passed"
