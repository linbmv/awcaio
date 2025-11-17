# 智能调试器调度服务使用指南

## 概述

智能调试器调度服务根据管理员使用规律和系统定时任务，自动在关键时段启用调试模式，其余时段禁用以减少日志输出和提升性能。

## 自动调试时段

### 高优先级时段（自动启用）

| 时段 | 原因 | 说明 |
|------|------|------|
| 03:45-04:15 | 每日读经发送+状态重置 | 凌晨4点前后的关键任务 |
| 09:45-10:25 | 每周一群组消息 | 每周一上午10点的定时消息 |
| 20:50-00:25 | 管理员操作+打卡统计+数据预取 | 晚上9点至凌晨的高频操作时段 |

### 可选时段（建议启用）

| 时段 | 原因 | 说明 |
|------|------|------|
| 08:50-09:10 | 管理员晨检 | 早上9点前后的状态检查 |
| 01:50-02:10 | 认证文件备份 | 凌晨2点的备份任务 |

## API接口

### 1. 查询调试器状态

**请求**：
```bash
GET http://localhost:3001/api/debug/status
```

**响应示例**：
```json
{
  "enabled": false,
  "currentSchedule": null,
  "nextSchedule": {
    "schedule": {
      "start": "20:50",
      "end": "00:25",
      "reason": "管理员操作+打卡统计+数据预取",
      "priority": "critical"
    },
    "timeUntil": "9小时21分钟"
  }
}
```

**字段说明**：
- `enabled`: 当前是否启用调试模式
- `currentSchedule`: 当前所在的调试时段（如果启用）
- `nextSchedule`: 下一个调试时段信息

### 2. 手动切换调试器

**启用调试**：
```bash
POST http://localhost:3001/api/debug/toggle
Content-Type: application/json

{
  "enabled": true
}
```

**禁用调试**：
```bash
POST http://localhost:3001/api/debug/toggle
Content-Type: application/json

{
  "enabled": false
}
```

**响应示例**：
```json
{
  "success": true,
  "enabled": true
}
```

## 使用场景

### 场景1：临时调试问题

当需要临时调试某个问题时：

```bash
# 1. 启用调试模式
curl -X POST http://localhost:3001/api/debug/toggle \
  -H "Content-Type: application/json" \
  -d '{"enabled": true}'

# 2. 执行需要调试的操作
# ...

# 3. 禁用调试模式
curl -X POST http://localhost:3001/api/debug/toggle \
  -H "Content-Type: application/json" \
  -d '{"enabled": false}'
```

### 场景2：查看下一个调试时段

```bash
curl http://localhost:3001/api/debug/status | jq '.nextSchedule'
```

输出：
```json
{
  "schedule": {
    "start": "20:50",
    "end": "00:25",
    "reason": "管理员操作+打卡统计+数据预取",
    "priority": "critical"
  },
  "timeUntil": "9小时21分钟"
}
```

### 场景3：在代码中访问调试器

```javascript
// 获取调试器实例
const debugScheduler = global.debugScheduler;

// 检查当前状态
if (debugScheduler.debugEnabled) {
  console.log('调试模式已启用');
}

// 打印状态
debugScheduler.printStatus();

// 获取下一时段
const next = debugScheduler.getNextSchedule();
if (next) {
  console.log(`下一时段: ${next.schedule.reason}`);
  console.log(`距离开始: ${next.timeUntil}`);
}
```

## 日志输出示例

### 启用调试时
```
============================================================
🟢 调试模式已启用 [2025/11/17 20:50:00]
📋 原因: 管理员操作+打卡统计+数据预取
⏰ 时段: 20:50 - 00:25
🎯 优先级: critical
============================================================
```

### 禁用调试时
```
============================================================
🔴 调试模式已禁用 [2025/11/17 00:25:00]
📋 结束时段: 管理员操作+打卡统计+数据预取
============================================================
```

### 状态查询
```
📊 调试器状态 [2025/11/17 11:29:14]
状态: 🔴 已禁用
下一时段: 管理员操作+打卡统计+数据预取
开始时间: 20:50 (9小时21分钟后)
```

## 配置调整

如需调整调试时段，编辑 `backend/debug-scheduler.js`：

```javascript
// 高优先级调试时段
this.criticalSchedules = [
  { start: '03:45', end: '04:15', reason: '每日读经发送+状态重置', priority: 'critical' },
  { start: '09:45', end: '10:25', reason: '每周一群组消息', priority: 'critical' },
  { start: '20:50', end: '00:25', reason: '管理员操作+打卡统计+数据预取', priority: 'critical' }
];

// 可选调试时段
this.optionalSchedules = [
  { start: '08:50', end: '09:10', reason: '管理员晨检', priority: 'optional' },
  { start: '01:50', end: '02:10', reason: '认证文件备份', priority: 'optional' }
];
```

**注意**：
- 时间格式为 `HH:MM`（24小时制）
- 支持跨午夜时段（如 `20:50-00:25`）
- 修改后需要重启服务器

## 测试

运行测试脚本验证功能：

```bash
node scripts/test-debug-scheduler.js
```

测试内容包括：
- ✅ 打印当前状态
- ✅ 检查当前时段
- ✅ 获取下一个调试时段
- ✅ 手动启用/禁用
- ✅ 时间解析
- ✅ 跨午夜时段检测

## 性能影响

### 启用调试时段（每天约4.5小时）
- 输出详细日志
- 便于问题排查
- 覆盖所有关键任务时段

### 禁用调试时段（每天约19.5小时）
- 减少日志输出约80%
- 降低I/O操作约80%
- 降低CPU占用约5-10%
- 节省磁盘空间

## 故障排查

### 问题1：调试器未启动

**症状**：API返回503错误
```json
{
  "error": "调试器服务未启动"
}
```

**解决方案**：
1. 检查服务器日志，确认调试器初始化成功
2. 重启服务器
3. 检查 `backend/debug-scheduler.js` 是否存在语法错误

### 问题2：时段判断不准确

**症状**：在应该启用调试的时段内未启用

**解决方案**：
1. 检查服务器时区设置
2. 运行测试脚本验证时间解析
3. 检查 `debug-scheduler.js` 中的时段配置

### 问题3：手动切换无效

**症状**：手动启用/禁用后状态未改变

**解决方案**：
1. 检查API请求格式是否正确
2. 查看服务器日志中的错误信息
3. 确认 `global.debugScheduler` 已正确初始化

## 最佳实践

1. **临时调试**：使用手动切换API，调试完成后记得禁用
2. **长期调试**：调整配置文件中的时段，而非长期手动启用
3. **监控日志**：定期检查日志文件大小，评估优化效果
4. **时段优化**：根据实际使用情况调整时段配置

## 相关文件

- `backend/debug-scheduler.js` - 调试器核心实现
- `server.js` - 调试器集成和API端点
- `scripts/test-debug-scheduler.js` - 测试脚本
- `.claude/debug-scheduler-optimization.md` - 优化总结文档

## 更新日志

### 2025-11-17
- ✅ 创建智能调试器调度服务
- ✅ 集成到主服务器
- ✅ 添加手动控制API
- ✅ 修复自动打卡服务时区问题
- ✅ 完成测试验证
