# R25/R26 重构进度与回滚说明

更新时间：2026-05-16 11:40（Asia/Singapore）

## 当前回滚点

### 回到 R25/R26 前

- Git tag：`checkpoint/pre-r25-r26-20260515-233156`
- 对应 HEAD：`6bfcf15633f770cc9edf0cf54bb367b6aeed75a8`
- 本地检查点文件：
  - `.codex/checkpoint-pre-r25-r26-20260515-233156-head.txt`
  - `.codex/checkpoint-pre-r25-r26-20260515-233156-branch.txt`
  - `.codex/checkpoint-pre-r25-r26-20260515-233156-status.txt`
  - `.codex/checkpoint-pre-r25-r26-20260515-233156-tracked-safe.patch`
  - `.codex/checkpoint-pre-r25-r26-20260515-233156-untracked-files.txt`
  - `.codex/checkpoint-pre-r25-r26-20260515-233156-untracked-safe.zip`

### 回到当前 R25/R26 已验证进度

- 最终完成检查点前缀：`.codex/checkpoint-r25-r26-final-20260516-122000-*`
- 包含：
  - `checkpoint-r25-r26-final-20260516-122000-branch.txt`
  - `checkpoint-r25-r26-final-20260516-122000-head.txt`
  - `checkpoint-r25-r26-final-20260516-122000-status.txt`
  - `checkpoint-r25-r26-final-20260516-122000-tracked-safe.patch`
  - `checkpoint-r25-r26-final-20260516-122000-untracked-files.txt`
  - `checkpoint-r25-r26-final-20260516-122000-untracked-safe.zip`
- 用途：后续继续重构前，可恢复到“R25/R26 当前拆分已完成且验证通过”的工作区快照。
- 边界：同样排除了 `data/**`、`logs/**`、`whatsapp_auth/**`、`backup/**`、数据库/Excel/zip 等运行时或敏感文件。

## 本轮已完成

### R26：前端 API 分层

- 新增 `frontend/src/services/http-client.js`
  - 统一 axios 实例、认证 token 读取、请求头注入、响应错误透传。
- 精简 `frontend/src/services/api.js`
  - 保留原 `apiService` 对外方法。
  - 继续 re-export `AUTH_STORAGE_KEYS` / `getAuthHeaders`，避免冻结模块改 import。
- 新增 `frontend/src/services/contacts-api.js`
  - 抽离联系人管理面板内的联系人 API/fetch 细节。
  - UI 组件只调用 `contactsApi.*`，减少组件和 HTTP 细节耦合。

### R25：超长组件低风险拆分

- `frontend/src/components/ContactsManagementPanel.vue`
  - 移除本地 HTTP 请求细节。
  - 移除联系人展示 helper 的本地实现。
  - 抽出同步菜单、绑定审计卡、Toast 栈为子组件。
- 新增 `frontend/src/utils/contact-display.js`
  - 抽离 `isNumericName`、`bestName`、`avatarInitial`、`avatarColor`。
- 新增 `frontend/src/utils/contact-display.test.js`
  - 覆盖数字名、缺省名、头像首字母和颜色稳定性。
- 新增联系人 UI 子组件：
  - `frontend/src/components/contacts/ContactSyncMenu.vue`
  - `frontend/src/components/contacts/ContactBindingAuditCard.vue`
  - `frontend/src/components/contacts/ContactToastStack.vue`
  - `frontend/src/components/contacts/ContactToolbar.vue`
  - `frontend/src/components/contacts/ContactPager.vue`
  - `frontend/src/components/contacts/ContactCard.vue`
  - `frontend/src/components/contacts/ContactUserSelect.vue`
- 进一步拆分：
  - `frontend/src/components/contacts/ContactDetailPanel.vue` 拆出资料表单与 CSS。
  - `frontend/src/components/contacts/ContactRelationshipEditor.vue` 拆出 scoped CSS。
  - `frontend/src/views/DirectoryPage.vue` 拆出目录 API service、页面 composable、显示 helper 与 CSS。

## 验证结果

- `npm --prefix frontend run test -- src/utils/contact-display.test.js src/services/api.test.js src/services/checkin-live-sync.test.js src/composables/use-message-sender.test.js src/components/StatisticsPanel.test.js src/views/AdminPage.test.js`
  - 通过：6 files / 29 tests。
- `npm run lint:frontend`
  - 通过：0 errors；保留既有 2 warnings。
- `npm --prefix frontend run build`
  - 通过。
- `npm run guard:frozen-modules`
  - 通过。
- `npm run test:backend -- tests/backend/api/contacts.int.test.js`
  - 通过：1 suite / 27 tests。
- `git diff --check -- ...`
  - 通过；仅有既有 LF→CRLF 警告。
- `npm run test:ci`
  - 通过：冻结模块守卫、runtime sqlite、dynamic import smoke、污染扫描、lint、
    权限测试、后端全量测试、前端全量测试与 build 全部通过。

## 冻结模块影响

- 本轮未修改 AGENTS.md 冻结清单内路径。
- 对每日读经计划、圣徒日历/属灵书籍、消息发送链路没有运行逻辑变更。
- 冻结模块仍通过 `npm run guard:frozen-modules` 验证。

## 回滚方式

如需回到 R25/R26 前状态：

```powershell
git reset --hard checkpoint/pre-r25-r26-20260515-233156
```

如需回到当前 R25/R26 已验证进度：

```powershell
git apply .codex/checkpoint-r25-r26-final-20260516-122000-tracked-safe.patch
Expand-Archive .codex/checkpoint-r25-r26-final-20260516-122000-untracked-safe.zip -DestinationPath . -Force
```

注意：
- 该命令会丢弃工作区当前未提交修改，执行前需确认是否保留后续进度。
- 检查点 patch/zip 仅保存安全范围内的本地状态；运行时数据、日志、WhatsApp 会话等敏感/动态目录未纳入 patch。
