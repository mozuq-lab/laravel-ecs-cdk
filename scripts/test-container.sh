#!/usr/bin/env bash
set -euo pipefail

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required to run the container smoke test." >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "A running Docker daemon is required to run the container smoke test." >&2
  exit 1
fi

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE_NAME="laravel-ecs-smoke:$$"
CONTAINER_ID=""

cleanup() {
  local result=$?
  if [ -n "$CONTAINER_ID" ]; then
    if [ "$result" -ne 0 ]; then
      docker logs "$CONTAINER_ID" >&2 || true
    fi
    docker rm -f "$CONTAINER_ID" >/dev/null 2>&1 || true
  fi
  docker image rm "$IMAGE_NAME" >/dev/null 2>&1 || true
  return "$result"
}
trap cleanup EXIT

docker build --platform linux/amd64 -t "$IMAGE_NAME" "$PROJECT_ROOT/laravel"

# 本番の MySQL / Redis 拡張と、Migrate 用のコマンド引数の引き継ぎを確認する。
docker run --rm "$IMAGE_NAME" php -r '
foreach (["mysql", "sqlite"] as $driver) {
    if (!in_array($driver, PDO::getAvailableDrivers(), true)) {
        fwrite(STDERR, "Missing PDO driver: $driver\n");
        exit(1);
    }
}
if (!extension_loaded("redis")) {
    fwrite(STDERR, "Missing Redis extension\n");
    exit(1);
}
'
docker run --rm -e APP_ENV=testing \
  -e DB_CONNECTION=sqlite -e DB_DATABASE=:memory: \
  -e SESSION_DRIVER=array -e CACHE_STORE=array -e QUEUE_CONNECTION=sync \
  "$IMAGE_NAME" php artisan migrate --force --no-interaction

APP_KEY=$(docker run --rm "$IMAGE_NAME" php artisan key:generate --show --no-ansi)
export APP_KEY

# ローカル HTTP と一時 SQLite はテスト専用。本番の RDS / Redis 設定は変更しない。
CONTAINER_ID=$(docker run -d -p 127.0.0.1::80 \
  -e APP_KEY -e APP_ENV=local -e APP_DEBUG=false \
  -e DB_CONNECTION=sqlite -e DB_DATABASE=/var/www/html/database/container-smoke.sqlite \
  -e SESSION_DRIVER=file -e CACHE_STORE=file -e QUEUE_CONNECTION=sync \
  -e INFO_AUTH_USER=smoke -e INFO_AUTH_PASSWORD=container-smoke-password \
  -e LOG_CHANNEL=stderr -e LOG_LEVEL=debug "$IMAGE_NAME")
ADDRESS=$(docker port "$CONTAINER_ID" 80/tcp)
BASE_URL="http://$ADDRESS"

ready=false
for attempt in $(seq 1 60); do
  if curl --fail --silent --max-time 2 "$BASE_URL/up" >/dev/null; then
    ready=true
    break
  fi
  sleep 1
done
if [ "$ready" != true ]; then
  echo "The container did not pass the Nginx/PHP-FPM health check." >&2
  exit 1
fi

# イメージには DB を焼き込まず、一時コンテナ内に明示的なテストDBを準備する。
docker exec "$CONTAINER_ID" sh -c \
  'touch database/container-smoke.sqlite && chown -R www-data:www-data database && php artisan migrate --force --no-interaction'

for route in / /todos /counter /api/status; do
  curl --fail --silent --show-error --max-time 10 "$BASE_URL$route" >/dev/null
done

AUTH_STATUS=$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' --max-time 10 "$BASE_URL/info")
if [ "$AUTH_STATUS" != 401 ]; then
  echo "The /info endpoint did not reject an unauthenticated request." >&2
  exit 1
fi
curl --fail --silent --show-error --max-time 10 \
  --user smoke:container-smoke-password "$BASE_URL/info" >/dev/null

ASSET_PATHS=$(docker exec "$CONTAINER_ID" php -r '
$manifest = json_decode(file_get_contents("public/build/manifest.json"), true, flags: JSON_THROW_ON_ERROR);
foreach (["resources/css/app.css", "resources/js/app.js"] as $entry) {
    echo $manifest[$entry]["file"], PHP_EOL;
}
')
while IFS= read -r asset; do
  curl --fail --silent --show-error --max-time 10 "$BASE_URL/build/$asset" >/dev/null
done <<< "$ASSET_PATHS"

# Install a probe only in this disposable container, never in the application image.
# A request through Nginx/FPM must forward Laravel's stderr output to docker logs.
docker exec -i "$CONTAINER_ID" sh -c 'cat > public/__container_smoke.php' <<'PHP'
<?php
require __DIR__.'/../vendor/autoload.php';
$app = require __DIR__.'/../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
logger()->error('container-smoke-application-log');
echo 'container-smoke-ok';
PHP
RESPONSE=$(curl --fail --silent --show-error --max-time 10 "$BASE_URL/__container_smoke.php")
if [ "$RESPONSE" != 'container-smoke-ok' ]; then
  echo "The PHP-FPM log probe returned an unexpected response." >&2
  exit 1
fi

logs_ready=false
for attempt in $(seq 1 10); do
  CONTAINER_LOGS=$(docker logs "$CONTAINER_ID" 2>&1)
  if printf '%s\n' "$CONTAINER_LOGS" | grep -F 'container-smoke-application-log' >/dev/null && \
     printf '%s\n' "$CONTAINER_LOGS" | grep -F 'GET /api/status' >/dev/null; then
    logs_ready=true
    break
  fi
  sleep 1
done
if [ "$logs_ready" != true ]; then
  echo "Laravel and Nginx logs were not both forwarded to the container streams." >&2
  exit 1
fi

echo "Container smoke test passed: command overrides, PHP extensions, /up, Basic auth, assets, and application logs."
