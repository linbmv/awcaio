#!/bin/sh
set -e

# 确保数据目录存在并有正确权限
mkdir -p /app/data /app/whatsapp_auth
chmod -R 755 /app/data /app/whatsapp_auth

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

# 启动应用
exec "$@"
