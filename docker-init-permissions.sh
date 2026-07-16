#!/bin/sh
set -eu

APP_UID="${AWCAIO_UID:-1001}"
APP_GID="${AWCAIO_GID:-1001}"

case "$APP_UID:$APP_GID" in
  *[!0-9:]*|:*|*:)
    echo "AWCAIO_UID/AWCAIO_GID 必须是正整数" >&2
    exit 1
    ;;
esac
if [ "$APP_UID" -eq 0 ] || [ "$APP_GID" -eq 0 ]; then
  echo "AWCAIO_UID/AWCAIO_GID 必须是非 0 正整数" >&2
  exit 1
fi

mkdir -p /app/data /app/whatsapp_auth /app/logs /app/static-data
chown -R "$APP_UID:$APP_GID" /app/data /app/whatsapp_auth /app/logs /app/static-data

chmod 0750 /app/data /app/logs /app/static-data
chmod 0700 /app/whatsapp_auth

find /app/data /app/logs /app/static-data -type d -exec chmod 0750 {} +
find /app/data /app/logs /app/static-data -type f -exec chmod 0640 {} +
find /app/whatsapp_auth -type d -exec chmod 0700 {} +
find /app/whatsapp_auth -type f -exec chmod 0600 {} +

if [ -f /app/data/api-tokens.json ]; then
  chmod 0600 /app/data/api-tokens.json
fi

echo "持久化目录权限初始化完成: uid=$APP_UID gid=$APP_GID"
