#!/bin/sh
set -e

# 确保数据目录存在并有正确权限
mkdir -p /app/data /app/whatsapp_auth
chmod -R 755 /app/data /app/whatsapp_auth

# 启动应用
exec "$@"
