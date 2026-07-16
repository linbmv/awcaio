#!/bin/sh
set -e
umask 027

# 挂载目录应由 permissions-init 预先交给 UID/GID 1001；正式进程只验证可用性。
mkdir -p /app/data /app/whatsapp_auth /app/logs
for dir in /app/data /app/whatsapp_auth /app/logs /app/static-data; do
  if [ ! -d "$dir" ] || [ ! -w "$dir" ]; then
    echo "持久化目录不可写: $dir (uid=$(id -u), gid=$(id -g))" >&2
    echo "请先运行 permissions-init 或按部署手册修复宿主机目录所有权。" >&2
    exit 1
  fi
done

# 初始化自动打卡配置文件（如果不存在）
if [ ! -f /app/data/auto-checkin-config.json ]; then
  echo "初始化自动打卡配置文件..."
  cat > /app/data/auto-checkin-config.json << 'EOF'
{
  "enabled": false,
  "monitoredGroups": [],
  "keywords": [
    "读经完成",
    "日读经完成",
    "完成",
    "补读",
    "补读完成",
    "已读",
    "打卡"
  ],
  "patterns": {
    "selfReport": "^(.+)?(读经完成|补读完成|已读|打卡)$",
    "proxyReport": "^(.+?)([0-9零一二三四五六七八九十]+(日|天)|今日)?(读经完成|补读完成|已读|打卡)$"
  },
  "scheduleTime": "23:00",
  "adminJid": null
}
EOF
  echo "自动打卡配置文件已创建"
fi

# 初始化读经报告配置文件（如果不存在）
if [ ! -f /app/data/reading-report-config.json ]; then
  echo "初始化读经报告配置文件..."
  cat > /app/data/reading-report-config.json << 'EOF'
{
  "enabled": true,
  "monitoredGroups": [],
  "keywords": [
    "读经完成",
    "日读经完成",
    "天读经完成",
    "补读完成",
    "天补读完成",
    "日补读完成"
  ],
  "patterns": {
    "selfReport": "^(.+)?(读经完成|补读完成)$",
    "proxyReport": "^(.+?)([0-9零一二三四五六七八九十]+[日天])?(读经完成|补读完成)$"
  }
}
EOF
  echo "读经报告配置文件已创建"
fi

# 初始化打卡记录文件（如果不存在）
if [ ! -f /app/data/checkin-records.json ]; then
  echo "初始化打卡记录文件..."
  echo "[]" > /app/data/checkin-records.json
  echo "打卡记录文件已创建"
fi

# 兜底设置 V8 堆限制（避免 NODE_OPTIONS 未配置导致 Baileys 握手期 OOM）
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=1024}"

# 启动应用
exec "$@"
