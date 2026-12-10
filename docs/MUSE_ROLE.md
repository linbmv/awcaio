# Muse / Agent API

Muse 是独立的 Agent API 角色，不加入 admin 或 assistant 权限集合。默认关闭：

```text
MUSE_ROLE_ENABLED=false
MUSE_STATS_SEND_MODE=off
```

## 允许范围

只读接口仅提供管理协助所需的摘要：服务状态、统计预览、每日读经内容、已脱敏用户摘要 `/api/muse/users`、定时消息列表、属灵书籍/脚标读取及 Muse readiness。

有限写入仅包括：

- 切换已存在的属灵书籍；
- 修改脚标模板；
- 修改单条非保护定时消息的文案、变量和启用状态；变量使用闭合 schema。

## 明确禁止

Muse 不得通过 Agent API：

- 读写联系人、WhatsApp JID/电话、联系人档案、家庭关系或联系人绑定；
- 修改用户身份、代打卡关系或读经状态；
- 读取完整 users、contacts、timeline、诊断原文或敏感个人资料；
- 修改每日读经/圣徒日历内置消息；
- 删除、即时群发、WhatsApp 连接/登出、Token 管理；
- 自动统计群发。统计发送保持 `off`，除非另行完成独立审批和故障/恢复验收。

## Token 隔离

Muse Token 写入 `DATA_DIR/muse-api-tokens.json`，管理员/助理 Token 仍使用原有 `api-tokens.json`。这样回滚 Agent API 代码不会把 Muse 角色写入旧版本无法识别的管理员 Token 存储。Token 明文只在创建响应中返回一次。

此 API 尚未部署，也未签发生产 Muse Token。任何 staging 或生产变更都需要单独批准、备份、灰度和回滚验收。
