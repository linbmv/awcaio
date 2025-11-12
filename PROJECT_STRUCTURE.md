# 项目结构说明

## 目录结构

```
awcaio/
├── data/                          # 统一数据存储目录
│   ├── local-data.json           # 用户数据（用户列表、阅读状态）
│   ├── reading-plans-2025.json   # 读经计划（全年数据）
│   └── saint-calendar-2025.json  # 圣徒日历（按需抓取并缓存）
│
├── backend/                       # 后端核心模块
│   ├── local-db.js               # 数据库模块（本地文件存储）
│   ├── scraper.js                # 网页抓取模块（Puppeteer）
│   ├── odb_api.js                # ODB API 封装
│   └── utils.js                  # 工具函数
│
├── api/                           # API 路由
│   ├── whatsapp-api.js           # WhatsApp API
│   ├── whatsapp-enhanced.js      # WhatsApp 增强服务
│   └── admin/                    # 管理员 API
│
├── frontend/                      # 前端项目（Vue 3 + Vite）
│   ├── src/
│   └── dist/                     # 构建产物（Express 托管）
│
├── scripts/                       # 脚本工具
│   ├── import-to-system.js       # 数据导入脚本
│   └── daily-scraper.cjs         # 每日抓取脚本
│
├── whatsapp_auth/                 # WhatsApp 认证数据
│
├── backup/                        # 备份目录
│   └── unused-db-modules/        # 未使用的数据库模块
│       ├── db.js                 # Vercel Edge Config + Gist
│       └── db.js                 # Redis + Gist
│
├── server.js                      # 主服务器入口
├── .env                          # 环境变量配置
└── package.json                  # 项目依赖
```

## 数据流程

### 读经计划
1. **优先**：从 `data/reading-plans-2025.json` 读取（预导入的全年数据）
2. **备用**：实时抓取网站（Puppeteer）
3. **缓存**：定时任务（每天 00:15）抓取并保存到本地文件

### 圣徒日历
1. **优先**：从 `data/saint-calendar-2025.json` 读取（缓存数据）
2. **备用**：实时抓取网站（Puppeteer）
3. **缓存**：定时任务（每天 00:15）抓取并保存到本地文件

### 用户数据
- 存储在 `data/local-data.json`
- 包含用户列表、阅读状态、WhatsApp 关联等

## 数据库模块

**当前使用：** `backend/local-db.js`
- 本地文件存储（JSON）
- 适合单机部署
- 无需外部数据库

**已备份（未使用）：**
- `backup/unused-db-modules/db.js` - Vercel Edge Config + Gist
- `backup/unused-db-modules/db.js` - Redis + Gist
- 这些模块为云端部署准备，本地运行不需要

## 定时任务

- **04:01** - 重置用户每日阅读状态
- **00:15** - 抓取今天和明天的读经计划、圣徒日历

## 清理记录

**2025-11-12 清理内容：**
- ✅ 删除 `backend/backend/` 冗余嵌套目录
- ✅ 删除 `backend/data/` 冗余数据目录
- ✅ 备份未使用的数据库模块到 `backup/unused-db-modules/`
- ✅ 统一数据存储到 `./data/` 目录
