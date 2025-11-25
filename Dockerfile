# 阶段1: 构建前端
FROM node:20-alpine AS frontend-builder
RUN npm install -g pnpm
WORKDIR /app/frontend
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
ARG VITE_STATS_GROUP_ID
ARG VITE_API_BASE=/api
ENV VITE_STATS_GROUP_ID=${VITE_STATS_GROUP_ID}
ENV VITE_API_BASE=${VITE_API_BASE}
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
    tzdata \
    && rm -rf /var/cache/apk/*

# 设置时区为中国标准时间
ENV TZ=Asia/Shanghai
RUN ln -snf /usr/share/zoneinfo/$TZ /etc/localtime && echo $TZ > /etc/timezone

# 设置 Puppeteer 使用的 Chromium 路径
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true

# 复制 package 文件并安装生产依赖
RUN npm install -g pnpm
COPY package.json pnpm-lock.yaml ./
RUN pnpm config set store-dir /tmp/pnpm-store && \
    pnpm install --prod --no-optional --frozen-lockfile && \
    rm -rf /tmp/pnpm-store /root/.local/share/pnpm

# 创建非 root 用户
RUN addgroup -g 1001 -S nodejs &&\
    adduser -S nextjs -u 1001

# 复制应用代码
COPY --chown=nextjs:nodejs . .

# 从构建阶段复制前端构建产物
COPY --from=frontend-builder --chown=nextjs:nodejs /app/frontend/dist ./frontend/dist

# 复制启动脚本
COPY docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# 暴露端口
EXPOSE 3001

# 使用启动脚本
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["npm", "start"]