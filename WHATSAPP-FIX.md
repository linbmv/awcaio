# WhatsApp 频率限制和连接问题解决方案

**修复日期**: 2025-11-27
**执行者**: Claude Code (Codex审核辅助)
**版本**: v1.1

## 问题分析
WhatsApp服务遇到两个主要问题：
1. **频率限制错误** (`rate-overlimit`): WhatsApp API对请求频率有限制
2. **连接循环问题**: QR码扫描超时导致无限重连循环

## 解决方案（已修复Codex审核发现的问题）

### 1. 频率限制保护（✅ 已修复）
- **正确实现**：使用 `_nextGroupLoadAllowed` 时间戳控制
- 成功加载后：1分钟冷却期
- 遇到429错误：5分钟冷却期
- 冷却期内自动使用缓存数据

### 2. 智能重连策略（✅ 已修复）
- 针对不同错误类型使用不同的重连延迟：
  - QR码超时：起始60秒，最大5分钟
  - XML错误：起始10秒，最大60秒
  - 其他错误：起始5秒，最大30秒

### 3. 连接保护机制（✅ 已修复）
- 限制最大重试次数：10次后禁用连接30分钟
- **自动重连调度**：30分钟后自动尝试重新连接
- 避免无限重连循环
- 禁用期间跳过连接尝试

### 4. 服务管理脚本（✅ 已修复）
`scripts/whatsapp-manager.js` 功能：
- **精确进程管理**：通过端口查找PID，只杀死目标进程
- 监控WhatsApp服务健康状态
- 智能重启策略（1小时内最多5次）
- 完整的日志记录和状态管理

## 使用方法

### 方式1：重启服务（立即生效）
```bash
# Windows PowerShell
# 查找并杀死占用3001端口的进程
$pid = (Get-NetTCPConnection -LocalPort 3001 -ErrorAction SilentlyContinue).OwningProcess
if ($pid) { Stop-Process -Id $pid -Force }

# 启动服务器
$env:PORT=3001; node server.js
```

### 方式2：启动管理器（推荐）
```bash
# 启动WhatsApp管理器（后台监控和自动重启）
node scripts/whatsapp-manager.js
```

### 手动处理频率限制
如果遇到频率限制：
1. 系统会自动进入5分钟冷却期
2. 冷却期内使用缓存数据
3. 无需人工干预，自动恢复

## 监控和日志
- WhatsApp状态：`./data/whatsapp-status.json`
- 管理器日志：`./logs/whatsapp-manager.log`
- 服务器日志：控制台输出

## 技术细节

### 频率限制实现
```javascript
// 正确的冷却期实现
if (this._nextGroupLoadAllowed && now < this._nextGroupLoadAllowed) {
  return; // 跳过请求，使用缓存
}

// 成功后设置1分钟冷却
this._nextGroupLoadAllowed = now + 60000;

// 429错误后设置5分钟冷却
this._nextGroupLoadAllowed = now + 300000;
```

### 自动重连实现
```javascript
// 10次重试后自动调度30分钟后重连
if (retryCount >= 10) {
  this._connectionDisabled = true;
  this._disableUntil = Date.now() + 1800000;
  setTimeout(() => this.connect(), 1800000); // 自动重连
}
```

### 进程管理实现
```javascript
// 通过端口查找PID，避免杀死所有Node进程
const output = execSync('netstat -ano | findstr :3001');
const pid = lines[0].trim().split(/\s+/).pop();
spawn('taskkill', ['/f', '/pid', pid]); // 只杀死目标进程
```

## 预期效果
- ✅ 消除频率限制错误（5分钟冷却期）
- ✅ 停止无限重连循环（10次后禁用30分钟）
- ✅ 提高服务稳定性（自动恢复机制）
- ✅ 自动重连（30分钟后自动尝试）
- ✅ 安全重启（不影响管理器进程）

## 修复历史
- v1.0: 初始实现
- v1.1: 修复Codex审核发现的3个关键问题
  - 修复自动重连调度缺失
  - 修复频率限制时间计算错误
  - 修复管理脚本进程管理问题