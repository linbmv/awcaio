## 2026-05-27 — WhatsApp 身份面板增加有歧义联系人合并入口

- 背景：后台已无“联系人管理”入口，`WhatsApp 身份` 面板为空时管理无法处理 `Ling, Grace` 与正式读经用户 `Grace` 这类重复/有歧义联系人。
- 决策：不自动合并；将疑似重复联系人直接显示在现有 `WhatsApp 身份` 面板中，由管理员明确选择目标联系人后执行合并。
- 后端：
  - `backend/routes/contacts.js` 新增 `/contacts/ambiguous-duplicates`。
  - 扫描本地联系人主档，找出“未关联普通联系人”与“已关联/正式读经联系人”的姓名包含/共同 token/身份资料重复候选。
- 前端：
  - `ReportWhatsappIdentityPanel.vue` 新增“有歧义联系人”区块，即使 WhatsApp 身份待处理为 0 也会显示重复联系人候选。
  - 管理员可选择目标联系人并点击“合并到指定联系人”。
  - `ReportSummaryPanel.vue` 加载疑似重复联系人并接入合并确认流程。
  - `use-report-operations.js`/`contacts-api.js` 复用现有 `POST /contacts/:targetId/merge` 执行合并。
- 验证：
  - `npm --prefix frontend run test -- src/components/report/ReportWhatsappIdentityPanel.test.js src/components/report/whatsapp-identity-panel-helpers.test.js src/components/ReportSummaryPanel.test.js` 通过：3 files / 15 tests。
  - `npm run test:backend -- tests/backend/api/contacts.int.test.js` 通过：1 suite / 41 tests。
  - `npm run guard:frozen-modules` 通过。

备注：尝试追加 `.codex/operations-log.md` 与 `.codex/testing.md` 时，当前 Windows ACL 返回 `Access is denied`；因此本次留痕另落到本文件。
