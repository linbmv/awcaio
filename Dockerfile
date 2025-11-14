# 阶段1: 构建前端
FROM node:20-alpine AS frontend-builder
RUN npm install -g pnpm
WORKDIR /app/frontend
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
RUN rm -rf dist && pnpm run build && rm -rf node_modules

# 阶段2: 运行时镜像
FROM node:20-alpine

WORKDIR /app

# 安装运行 Puppeteer 所需的最小依赖集合
RUN apk add --no-cache \
    chromium \
    nss \
    freetype \
    harfbuzz \
    ca-certificates \
    ttf-freefont \
    && rm -rf /var/cache/apk/*

# 设置 Puppeteer 使用的 Chromium 路径
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true

# 复制 package 文件并安装生产依赖
COPY package*.json ./
RUN npm ci --production --no-optional --legacy-peer-deps \
    && npm cache clean --force \
    && rm -rf /tmp/* /root/.npm

# 创建非 root 用户
RUN addgroup -g 1001 -S nodejs &&\
    adduser -S nextjs -u 1001

# 复制应用代码
COPY --chown=nextjs:nodejs . .

# 从构建阶段复制前端构建产物
COPY --from=frontend-builder --chown=nextjs:nodejs /app/frontend/dist ./frontend/dist

# 创建数据目录并设置权限
RUN mkdir -p /app/data /app/whatsapp_auth && \
    chown -R nextjs:nodejs /app/data /app/whatsapp_auth && \
    chmod -R 755 /app/data /app/whatsapp_auth

# 切换到非 root 用户
USER nextjs

# 暴露端口
EXPOSE 3001

# 启动应用
CMD ["npm", "start"]