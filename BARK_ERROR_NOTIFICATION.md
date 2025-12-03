# Bark 错误通知功能

## 功能说明

系统已集成 Bark iOS 推送服务，当发生严重错误时会自动通过 Bark 通知管理员。

## 配置方法

### 1. 获取 Bark Key

1. 在 iOS 设备上安装 [Bark](https://apps.apple.com/cn/app/bark-customed-notifications/id1403753865) 应用
2. 打开应用，复制您的 Bark Key（格式如：`xxxxxx`）

### 2. 配置环境变量

在 `.env` 文件中添加：

```env
# Bark 配置
BARK_KEY=your_bark_key_here
BARK_URL=https://api.day.app
```

**说明：**
- `BARK_KEY`：必填，您的 Bark Key
- `BARK_URL`：可选，默认为 `https://api.day.app`，如果您使用自建服务器可以修改

### 3. 重启服务

```bash
# 停止现有服务
# 重新启动
node server.js
```

## 通知级别

系统会根据错误严重程度发送不同级别的通知：

### Error 级别 (⚠️)
- API 请求失败
- 数据库操作错误
- 外部服务调用失败
- 定时任务执行失败

### Critical 级别 (🚨)
- 未捕获的异常
- 未处理的 Promise 拒绝
- 系统崩溃

## 通知内容

通知包含以下信息：
- **标题**：错误类型和严重程度
- **消息**：错误详细信息
- **声音**：alarm.caf（警报声）
- **分组**：awcaio

## 示例通知

```
🚨 未捕获的异常
TypeError: Cannot read property 'id' of undefined
```

```
⚠️ 服务器错误
POST /api/users: Database connection failed
```

## 手动发送测试通知

您可以使用以下代码测试 Bark 通知：

```javascript
import { sendAlert } from './backend/observability/alerts/notifier.js';

await sendAlert({
  title: '测试通知',
  message: '这是一条测试消息',
  severity: 'error'
});
```

## 不会触发通知的错误

以下类型的错误不会发送通知（避免通知过多）：

- 4xx 客户端错误（如 404、401）
- 验证错误（ValidationError）
- 未授权错误（UnauthorizedError）
- 资源未找到错误（NotFoundError）

## 故障排查

### 通知未收到

1. **检查 Bark Key 是否正确**
   ```bash
   echo $BARK_KEY
   ```

2. **检查网络连接**
   ```bash
   curl https://api.day.app/$BARK_KEY -d "body=test&title=test"
   ```

3. **查看日志**
   ```bash
   # 查看是否有 Bark 相关错误
   tail -f logs/combined.log | grep Bark
   ```

### 通知延迟

- Bark 服务器可能有延迟，通常在 1-5 秒内送达
- 如果超过 10 秒未收到，检查网络和 Bark 服务状态

## 安全建议

1. **不要将 BARK_KEY 提交到代码仓库**
   - 已添加到 `.gitignore`
   - 使用 `.env` 文件管理

2. **定期更换 Bark Key**
   - 在 Bark 应用中可以重新生成 Key

3. **限制通知频率**
   - 系统已内置防止通知过多的机制
   - 相同错误在短时间内只通知一次

## 相关文件

- `backend/observability/alerts/notifier.js` - 通知发送逻辑
- `backend/middleware/error-handler.js` - 全局错误处理
- `server.js` - 错误处理集成
