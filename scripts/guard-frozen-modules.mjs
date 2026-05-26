import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

const AUTHORIZATION_FILE = '.codex/frozen-module-authorizations.json';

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

function normalizePath(value) {
  return String(value || '').replace(/\\/g, '/').trim();
}

function readAuthorizations() {
  if (!existsSync(AUTHORIZATION_FILE)) return [];
  const parsed = JSON.parse(readFileSync(AUTHORIZATION_FILE, 'utf8'));
  return Array.isArray(parsed?.authorizations) ? parsed.authorizations : [];
}

function hashFrozenDiff(file) {
  const output = execFileSync('git', ['diff', '--binary', 'HEAD', '--', file], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return createHash('sha256').update(output).digest('hex');
}

function validateAuthorization(file, authorizations) {
  const normalizedFile = normalizePath(file);
  const authorization = authorizations.find(item => normalizePath(item?.path) === normalizedFile);
  const actualHash = hashFrozenDiff(normalizedFile);

  if (!authorization) {
    return { ok: false, file: normalizedFile, actualHash, reason: '缺少授权记录' };
  }

  const requiredFields = ['authorizedBy', 'authorizedAt', 'expiresAt', 'reason', 'diffSha256'];
  const missingFields = requiredFields.filter(field => !String(authorization[field] || '').trim());
  if (missingFields.length > 0) {
    return { ok: false, file: normalizedFile, actualHash, reason: `授权记录缺少字段：${missingFields.join(', ')}` };
  }

  const expiresAt = Date.parse(authorization.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) {
    return { ok: false, file: normalizedFile, actualHash, reason: '授权记录已过期或 expiresAt 无效' };
  }

  if (String(authorization.diffSha256).trim() !== actualHash) {
    return { ok: false, file: normalizedFile, actualHash, reason: '授权记录 diffSha256 与当前变更不匹配' };
  }

  return { ok: true, file: normalizedFile, authorization };
}

try {
  const changedFiles = readChangedFiles();
  if (changedFiles.length === 0) {
    process.exit(0);
  }

  const authorizations = readAuthorizations();
  const results = changedFiles.map(file => validateAuthorization(file, authorizations));
  const blocked = results.filter(result => !result.ok);
  const allowed = results.filter(result => result.ok);

  if (blocked.length > 0) {
    console.error('检测到冻结模块被修改，已阻止继续执行：');
    for (const result of blocked) {
      console.error(`- ${result.file}: ${result.reason}`);
      console.error(`  当前 diffSha256: ${result.actualHash}`);
    }
    console.error('如需修改上述模块，请先取得用户明确授权，并更新冻结模块授权记录。');
    process.exit(1);
  }

  if (allowed.length > 0) {
    console.warn('检测到已授权冻结模块变更，允许继续执行：');
    for (const result of allowed) {
      console.warn(`- ${result.file}: ${result.authorization.reason}`);
    }
  }
} catch (error) {
  console.error('冻结模块检查失败：', error?.message || error);
  process.exit(1);
}
