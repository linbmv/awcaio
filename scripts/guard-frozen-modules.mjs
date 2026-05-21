import { execFileSync } from 'node:child_process';

const FROZEN_PATHS = [
  'frontend/src/components/DailyBiblePlan.vue',
  'frontend/src/components/DevotionalBookImportPanel.vue',
  'frontend/src/components/MessageSenderPanel.vue',
  'frontend/src/components/MessageSenderPanel.scoped.css',
  'frontend/src/components/ScheduledMessagesPanel.vue',
  'frontend/src/composables/use-message-sender.js',
  'frontend/src/composables/use-schedule-management.js',
  'frontend/src/composables/use-send-workflow.js',
  'frontend/src/composables/use-template-management.js',
  'backend/repositories/reading-plan-repository.js',
  'backend/daily-content-warmup.js',
  'api/instant-message.js',
  'api/trigger-message.js',
  'api/scheduled-messages-routes.js',
  'api/_lib/message-sender.js',
  // 自动统计（2026-05-21 用户确认稳定后再次冻结）
  'backend/routes/statistics.js',
  'backend/domain/reporting/statistics-orchestrator.js',
  'backend/domain/reporting/statistics-service.js',
];

function readChangedFiles() {
  const output = execFileSync('git', ['diff', '--name-only', 'HEAD', '--', ...FROZEN_PATHS], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  return output
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
}

try {
  const changedFiles = readChangedFiles();
  if (changedFiles.length === 0) {
    process.exit(0);
  }

  console.error('检测到冻结模块被修改，已阻止继续执行：');
  for (const file of changedFiles) {
    console.error(`- ${file}`);
  }
  console.error('如需修改上述模块，请先取得用户明确授权。');
  process.exit(1);
} catch (error) {
  console.error('冻结模块检查失败：', error?.message || error);
  process.exit(1);
}
