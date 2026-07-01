# 修复报告：同一 WhatsApp 联系人绑定多个读经用户

## 问题描述

**现象**：
- "在熙" 和 "林黎临" 被绑定到同一个 WhatsApp 联系人
- 两人都报读经完成
- "在熙" 状态正常转变
- "林黎临" 状态无法转变

## 根本原因

### 1. userMap 数据结构缺陷

**原代码**（一对一映射）：
```javascript
const userMap = new Map();
users.forEach(user => {
  if (user.whatsapp_contact_id) {
    userMap.set(user.whatsapp_contact_id, user);  // ❌ 后面的会覆盖前面的
  }
});
```

**问题**：
- Map 键是 `whatsapp_contact_id`
- 当两个用户绑定同一个 JID 时，后面的用户会覆盖前面的
- 结果：`userMap.get('1234567890@s.whatsapp.net')` 只返回 "林黎临"

### 2. 自己打卡模式只能找到一个用户

**原代码**（`backend/checkin-detector.js:216-217`）：
```javascript
// 自己打卡模式：按JID查找
found = userMap.get(normalizedSender) || userMap.get(senderJid) || null;
```

**问题**：
- 只返回一个用户对象
- "在熙" 被覆盖，找不到
- `event.user` 为 `null`，不更新状态

## 解决方案

### 修改 1：userMap 改为一对多映射

**新代码**（支持多用户）：
```javascript
const userMap = new Map();
users.forEach(user => {
  if (user.whatsapp_contact_id) {
    if (!userMap.has(user.whatsapp_contact_id)) {
      userMap.set(user.whatsapp_contact_id, []);  // ✅ 值改为数组
    }
    userMap.get(user.whatsapp_contact_id).push(user);  // ✅ 追加用户
  }
});
```

**效果**：
- `userMap.get('1234567890@s.whatsapp.net')` 返回 `[在熙对象, 林黎临对象]`

### 修改 2：resolveUser 返回用户数组

**新代码**（`backend/checkin-detector.js:162-221`）：
```javascript
async function resolveUser(senderJid, extractedName, userMap, db = null) {
  let foundUsers = [];  // ✅ 改为数组
  let mode = 'self';

  if (extractedName) {
    // 代打卡模式：遍历所有用户数组
    for (const userList of userMap.values()) {
      for (const user of userList) {
        // 精确匹配
        if (candidates.some(n => String(n).trim() === String(extractedName).trim())) {
          foundUsers.push(user);
        }
      }
    }
  } else {
    // 自己打卡模式：返回 JID 对应的所有用户
    const usersForJid = userMap.get(normalizedSender) || userMap.get(senderJid) || [];
    foundUsers = Array.isArray(usersForJid) ? usersForJid : [usersForJid].filter(Boolean);
  }

  return { users: foundUsers, mode };  // ✅ 返回 users 数组
}
```

### 修改 3：extractCheckinEvents 为每个用户生成事件

**新代码**（`backend/checkin-detector.js:253-286`）：
```javascript
async function extractCheckinEvents(messageObj, config = {}, db, userMap) {
  const lines = messageObj.message.split('\n').map(l => l.trim()).filter(l => l);
  const events = [];

  for (const line of lines) {
    const parsed = parseMessage(line, config);
    if (!parsed) continue;

    const { users, mode } = await resolveUser(messageObj.from.id, parsed.userName, userMap, db);

    // ✅ 为每个找到的用户生成一个事件
    for (const user of users) {
      events.push({
        user,
        mode,
        line,
        date: baseDate,
        days,
        // ... 其他字段
      });
    }
  }

  return events;
}
```

**效果**：
- 一条 "读经完成" 消息生成 2 个事件（"在熙" 和 "林黎临" 各一个）
- `detectAndSave` 函数为两个用户分别更新状态

## 修改的文件

### 后端文件
1. **backend/auto-checkin-service.js**（第 80-88 行）
   - 修改 `userMap` 构建逻辑

2. **backend/checkin-detector.js**（第 162-286 行）
   - `resolveUser()`: 返回 `users` 数组而非单个 `user`
   - `extractCheckinEvents()`: 为每个用户生成独立事件

3. **api/whatsapp-api.js**（第 668-675 行）
   - 修改 `userMap` 构建逻辑

4. **api/whatsapp-enhanced.js**（第 541-548 行）
   - 修改 `userMap` 构建逻辑

## 测试验证

### 测试场景 1：自己打卡
```
输入：
  发送者: 1234567890@s.whatsapp.net
  消息: "读经完成"
  绑定: "在熙" 和 "林黎临" 都绑定到 1234567890@s.whatsapp.net

预期输出：
  找到 2 个用户：["在熙", "林黎临"]
  生成 2 个打卡事件
  两人状态都更新

✅ 测试通过
```

### 测试场景 2：代打卡
```
输入：
  发送者: 9876543210@s.whatsapp.net
  消息: "在熙读经完成"
  提取用户名: "在熙"

预期输出：
  找到 1 个用户："在熙"
  生成 1 个打卡事件
  只更新 "在熙" 的状态

✅ 测试通过
```

## 向后兼容性

✅ **完全向后兼容**
- 一个 WhatsApp 联系人只绑定一个读经用户时，行为与之前完全一致
- 数据库结构无变化
- API 接口无变化

## 部署建议

1. **重启后端服务**：
   ```bash
   pm2 restart awcaio-backend
   ```
   或
   ```bash
   node server.js
   ```

2. **无需数据迁移**：现有数据库和绑定关系保持不变

3. **验证修复**：
   - 找一个同时绑定的案例（如"在熙"和"林黎临"）
   - 让该 WhatsApp 用户发送 "读经完成"
   - 检查两个读经用户的状态是否都更新

## 技术亮点

1. **优雅降级**：没有找到用户时，行为与之前一致（不更新状态）
2. **性能影响小**：只改变数据结构，算法复杂度不变
3. **可扩展性**：支持任意数量的用户绑定到同一个 WhatsApp 联系人
4. **日志友好**：保留原有日志逻辑，便于调试

## 生成时间

2026-07-01

## 修复状态

✅ 已修复并通过测试
