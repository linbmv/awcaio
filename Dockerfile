# 阶段1: 构建前端
FROM node:24-alpine AS frontend-builder
# 与 .github/workflows/docker.yml validate job 对齐，使用 corepack 锁定 pnpm 版本
RUN corepack enable && corepack prepare pnpm@10.20.0 --activate
WORKDIR /app/frontend
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
ARG VITE_STATS_GROUP_ID
ARG VITE_API_BASE=/api
ENV VITE_STATS_GROUP_ID=${VITE_STATS_GROUP_ID}
ENV VITE_API_BASE=${VITE_API_BASE}
RUN rm -rf dist && pnpm run build && rm -rf node_modules

# 阶段2: 运行时镜像（精简版，无 Puppeteer/Chromium）
FROM node:24-alpine

WORKDIR /app

# 仅安装必要的运行时依赖（已移除 Chromium 相关依赖）
RUN apk add --no-cache \
    ca-certificates \
    tzdata \
    && rm -rf /var/cache/apk/*

# 设置时区为中国标准时间
ENV TZ=Asia/Shanghai
RUN ln -snf /usr/share/zoneinfo/$TZ /etc/localtime && echo $TZ > /etc/timezone

# 复制 package 文件及 postinstall 脚本，然后安装生产依赖
COPY package.json package-lock.json* ./
COPY scripts/patch-baileys.js scripts/check-runtime-sqlite.mjs ./scripts/
# --ignore-scripts 跳过 sharp 等原生模块的 install 脚本，避免 QEMU ARM64 模拟 SIGILL
# 随后手动执行 postinstall 补丁，并移除未使用的 sharp（baileys 未标记其为 optional peer）
RUN npm ci --omit=dev --no-audit --no-fund --ignore-scripts && \
    node scripts/check-runtime-sqlite.mjs && \
    node scripts/patch-baileys.js && \
    rm -rf node_modules/sharp node_modules/@img && \
    npm cache clean --force

# 创建固定 UID/GID 的非 root 用户
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nextjs -u 1001 -G nodejs

# 复制应用代码
COPY --chown=nextjs:nodejs . .

# 复制静态数据到独立目录（不会被 volume 挂载覆盖）
COPY --chown=nextjs:nodejs static-data/ ./static-data/

# 从构建阶段复制前端构建产物
COPY --from=frontend-builder --chown=nextjs:nodejs /app/frontend/dist ./frontend/dist

# 复制启动与一次性权限初始化脚本
COPY docker-entrypoint.sh docker-init-permissions.sh /usr/local/bin/
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh /usr/local/bin/docker-init-permissions.sh

# 暴露端口
EXPOSE 3001

# 健康检查（与 docker-compose-optimized.yml 对齐）
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 CMD ["node", "-e", "fetch('http://localhost:3001/api/whatsapp/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

# 正式业务进程永远以固定非 root 用户运行。挂载目录权限由一次性 init 容器处理。
USER nextjs:nodejs

# 使用启动脚本
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server.js"]
