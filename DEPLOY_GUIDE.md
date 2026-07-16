# AWCAIO 部署和运维指南

本文面向私有服务器 / Docker 部署。部署前请先阅读 `README.md` 和
`.env.example`。

---

## 1. 部署前检查

### 必需软件

- Docker
- Docker Compose
- Git（可选，用于拉取代码）

### 必需环境变量

生产 `.env` 至少需要：

```env
APP_PASSWORD=ChangeMe_Admin#2026
ADMIN_SECRET=ChangeMe_AdminSecret#2026
JWT_SECRET=replace-with-64-hex-random-string
JWT_ACCESS_TTL=15m
CORS_ALLOWED_ORIGINS=
TRUST_PROXY_HOPS=0

ASSISTANT_PASSWORDS=ChangeMe_Assistant#2026
TIMEZONE=Asia/Shanghai
MAX_UNREAD_DAYS=7
DEVOTIONAL_BOOK=kuangye

WHATSAPP_BAILEYS_ENABLED=true
WHATSAPP_BAILEYS_AUTO_INIT=true
WHATSAPP_ON_DEMAND=true
WHATSAPP_BAILEYS_RECIPIENT_PHONE=120363xxxxxxxxxxxx@g.us
WHATSAPP_GROUP_1=120363xxxxxxxxxxxx@g.us
WHATSAPP_GROUP_2=
WHATSAPP_GROUP_3=
```

口令要求：

- `APP_PASSWORD`、`ADMIN_SECRET` 和各角色口令必须至少 12 位；
- 必须包含大小写、数字、特殊字符；
- 生产环境不要使用示例值。

生成 `JWT_SECRET`：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## 2. 首次部署

### 2.1 准备目录

```bash
mkdir -p data whatsapp_auth logs static-data
cp .env.example .env
```

编辑 `.env`，填入生产口令、JWT 密钥和 WhatsApp 群组。

镜像中的正式应用进程固定使用 UID/GID `1001:1001`。Compose 会先运行一次
`permissions-init`，只授予该初始化容器 `CHOWN/DAC_OVERRIDE/FOWNER`，将四个挂载目录
交给应用用户；随后业务容器以非 root 启动且 `cap_drop: ALL`。

若使用 rootless Docker、user namespace remap，或宿主机策略禁止容器内 `chown`，请先在宿主机执行等价初始化：

```bash
sudo chown -R 1001:1001 data whatsapp_auth logs static-data
sudo find data logs static-data -type d -exec chmod 0750 {} +
sudo find data logs static-data -type f -exec chmod 0640 {} +
sudo find whatsapp_auth -type d -exec chmod 0700 {} +
sudo find whatsapp_auth -type f -exec chmod 0600 {} +
```

### 2.2 启动服务

```bash
docker-compose up -d --build
docker-compose logs -f
```

验证正式业务容器不是 root：

```bash
docker-compose run --rm --no-deps --entrypoint sh app -c 'test "$(id -u)" = 1001 && test "$(id -g)" = 1001'
```

默认访问地址：

```text
http://<server-ip>:3001
```

如果前面有 Nginx、Caddy 或其他反向代理，请以实际暴露域名为准。

- 服务直连公网或局域网时保持 `TRUST_PROXY_HOPS=0`。
- 前面恰好一层受信反向代理时设置 `TRUST_PROXY_HOPS=1`；两层代理设置为 `2`。不要使用布尔 `true`。
- 前后端同源时保持 `CORS_ALLOWED_ORIGINS` 为空；只有拆分域名时才填写完整 Origin，多个值用逗号分隔，不支持 `*` 或带路径 URL。
- 主服务与通知 API 只读取 `CORS_ALLOWED_ORIGINS`，旧的 `ALLOWED_ORIGINS/CORS_ORIGIN` 不再生效。
- 服务统一返回 CSP、`frame-ancestors 'none'`、`nosniff`、`Referrer-Policy: no-referrer` 和最小 Permissions Policy。

### 2.3 首次登录 WhatsApp

1. 打开后台或查看容器日志。
2. 根据二维码提示扫码登录。
3. 登录凭据会写入 `whatsapp_auth/`。
4. 确认 `/api/whatsapp/status` 返回连接状态正常。

---

## 3. 数据持久化

`docker-compose.yaml` 默认挂载：

```yaml
- ./data:/app/data
- ./whatsapp_auth:/app/whatsapp_auth
- ./logs:/app/logs
- ./static-data:/app/static-data
```

迁移服务器时至少复制：

- `.env`
- `data/`
- `whatsapp_auth/`

建议同时复制：

- `logs/`
- `static-data/`

### 3.1 异地加密备份与恢复演练

将独立磁盘、NFS 或已认证的 rclone mount 挂载到容器可写路径，并确保该路径不位于 `DATA_DIR` 内。生成 32 字节密钥：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

在 `.env` 配置：

```env
BACKUP_OFFSITE_ENABLED=true
BACKUP_OFFSITE_DIR=/mnt/awcaio-offsite
BACKUP_ENCRYPTION_KEY=<64位十六进制密钥>
BACKUP_OFFSITE_KEEP=14
```

同时在 Compose 为 `app` 挂载异地目标，例如：

```yaml
- /srv/awcaio-offsite:/mnt/awcaio-offsite
```

启用后，每次日终备份必须依次完成：本地一致快照、AES-256-GCM 流式加密、异地目录原子发布、隔离临时目录解密、逐文件 SHA-256/大小验证、JSON 解析和 `runtime.db` SQLite `quick_check`。任何步骤失败都会把本次备份标记为失败。异地目录只包含编号密文对象和加密 manifest。

密钥必须保存在独立密码管理系统中；丢失密钥后密文无法恢复。不要把密钥与备份存放在同一主机或同一备份目标。

部署后可手动触发与定时任务完全相同的备份和恢复演练：

```bash
docker-compose exec app npm run backup:offsite-drill
```

---

## 4. 定时任务

固定任务：

| 时间 | 任务 |
|---|---|
| 00:01 | 每日内容预热 |
| 02:00 | WhatsApp 认证备份 |
| 03:50 | 发送前内容兜底 |
| 03:59 | WhatsApp 发送前预热连接 |
| 04:05 | 每日读经状态重置 |

自定义消息任务位于：

```text
data/scheduled-messages.json
```

建议在配置中引用环境变量：

```json
{
  "broadcastGroups": {
    "daily": ["${WHATSAPP_GROUP_1}", "${WHATSAPP_GROUP_2}"]
  }
}
```

这样重建容器或迁移环境时，不需要把真实群组 ID 写死到业务配置。

---

## 5. 备份与恢复

### 5.1 手动备份

```bash
ts=$(date +%F-%H%M%S)
mkdir -p /root/backups/awcaio
tar -czf "/root/backups/awcaio/awcaio-$ts.tar.gz" \
  .env data whatsapp_auth static-data
```

### 5.2 恢复

```bash
docker-compose down
tar -xzf /root/backups/awcaio/awcaio-YYYY-MM-DD-HHMMSS.tar.gz
docker-compose up -d
```

恢复后检查：

```bash
docker-compose logs -f
```

### 5.3 定期备份建议

每天备份一次，并至少保留 7 天：

```cron
30 3 * * * /root/backups/awcaio/backup-awcaio.sh >> /root/backups/awcaio/backup.log 2>&1
```

清理旧备份：

```bash
find /root/backups/awcaio -type f -name 'awcaio-*.tar.gz' -mtime +7 -delete
```

---

## 6. 升级流程

推荐流程：

1. 备份 `.env`、`data/`、`whatsapp_auth/`、`static-data/`。
2. 拉取或切换到目标代码版本。
3. 执行本地验证：

   ```bash
   npm run test:ci
   ```

4. 构建并启动：

   ```bash
   docker-compose up -d --build
   ```

   `permissions-init` 会在每次 Compose 启动时先核对并收敛挂载目录权限，成功退出后才启动 `app`。

5. 查看日志并验证核心功能：
   - 登录
   - WhatsApp 状态
   - 每日读经计划 / 圣徒日历显示
   - 定时消息配置读取
   - 每日统计生成

---

## 7. 生产验收清单

上线或升级后建议逐项确认：

- [ ] 管理员登录成功。
- [ ] 助理登录成功（如启用）。
- [ ] WhatsApp 状态正常。
- [ ] 每日读经计划正常显示。
- [ ] 圣徒日历 / 属灵书籍正常显示。
- [ ] 定时消息配置可读取。
- [ ] 手动触发测试消息在测试群成功。
- [ ] 每日统计可生成。
- [ ] 日志没有持续报错。
- [ ] `data/` 和 `whatsapp_auth/` 已纳入备份。

---

## 8. 故障排查

### 启动失败：环境变量校验失败

检查：

- `.env` 是否被 Docker Compose 加载；
- `APP_PASSWORD`、`ADMIN_SECRET` 是否满足强度；
- `JWT_SECRET` 是否已设置。

### WhatsApp 需要重新登录

1. 检查 `whatsapp_auth/` 是否存在。
2. 检查目录权限。
3. 查看容器日志中的二维码。
4. 使用手机重新扫码。

### 定时消息未发送

1. 检查 `data/scheduled-messages.json`。
2. 检查任务是否启用。
3. 检查群组 JID 是否有效。
4. 检查 `${WHATSAPP_GROUP_1}` 等变量是否已设置。
5. 检查 WhatsApp 是否已连接。

### 每日统计未发送

1. 先在前端确认统计内容可以生成。
2. 检查统计消息目标群组。
3. 查看后端统计编排器和消息发送日志。

---

## 9. 安全注意事项

- 不要提交 `.env`。
- 不要提交 `whatsapp_auth/`。
- 不要提交真实联系人数据、SQLite 运行库、备份文件和 Excel 原始数据。
- 修改消息发送、每日读经、圣徒日历、定时消息、每日统计链路前，必须先做影响评估。
