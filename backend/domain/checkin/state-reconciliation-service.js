/**
 * @diagnostic-only
 *
 * 本模块仅作为人工诊断工具使用，**不参与发送统计、不修复用户卡片、不写状态**。
 * 历史曾被发送统计前路径调用，已于 2026 年 03 月废弃业务参与，仅保留只读诊断能力。
 *
 * 生产路径下严禁从领域代码调用本模块；运行时业务写状态请走
 * `reading-state-write-service.js#applyMutation`。后续可考虑物理迁移到
 * `scripts/diagnose-*.js`，本次（W1-T4）暂保留原位以兼容现有诊断测试。
 */
import {
  expandRecordCoverageDates,
  normalizeOperationalDateString,
  resolveOperationalDayWindow,
} from './recompute-service.js';
import { appendAutoCheckinAuditLog } from './auto-checkin-audit-log-service.js';

const INVALID_RECORD_LOG_LIMIT = 20;

function sameGroup(record = {}, groupId = '') {
  return !groupId || !record.chatId || record.chatId === groupId;
}

function shouldInspectRecordCoverage(record = {}) {
  return Boolean(record?.userId) && !record?.locked;
}

function isInvalidCoverageRecord(record = {}) {
  return shouldInspectRecordCoverage(record)
    && Boolean(record?.date)
    && !normalizeOperationalDateString(record.date);
}

function coversBusinessDate(record = {}, businessDate, config = {}) {
  if (!businessDate || record?.locked || !record?.userId) return false;
  return expandRecordCoverageDates(record, config).includes(businessDate);
}

function summarizeInvalidCoverageRecord(record = {}) {
  return {
    id: record.id || null,
    userId: record.userId || null,
    userName: record.userName || null,
    date: record.date ?? null,
    days: record.days ?? null,
    messageId: record.messageId || null,
    chatId: record.chatId || null,
  };
}

function collectInvalidCoverageRecords(records = [], groupId = '') {
  return records
    .filter(record => sameGroup(record, groupId) && isInvalidCoverageRecord(record))
    .map(summarizeInvalidCoverageRecord);
}

async function appendReconcileAuditLog(entry = {}) {
  try {
    await appendAutoCheckinAuditLog(entry);
  } catch (error) {
    console.warn('写入状态诊断日志失败:', error?.message || error);
  }
}

async function logInvalidCoverageRecords({ records = [], groupId = '', businessDate = null } = {}) {
  if (records.length === 0) return;
  console.warn(`[state_diagnostic] 跳过 ${records.length} 条非法日期打卡记录，仅记录诊断`);
  await appendReconcileAuditLog({
    type: 'state_reconciliation',
    phase: 'diagnostic_only',
    groupId,
    reason: 'invalid_record_date_skipped',
    details: {
      businessDate,
      totalSkipped: records.length,
      skippedRecords: records.slice(0, INVALID_RECORD_LOG_LIMIT),
    },
  });
}

export function collectEffectiveReadUserIds(records = [], businessDate, { groupId = '', config = {} } = {}) {
  return new Set(records
    .filter(record => sameGroup(record, groupId) && coversBusinessDate(record, businessDate, config))
    .map(record => String(record.userId)));
}

async function logStateMismatches({ mismatches = [], groupId = '', businessDate = null } = {}) {
  if (mismatches.length === 0) return;
  console.warn(`[state_diagnostic] 发现 ${mismatches.length} 个滚动欠读状态不一致，仅记录诊断`);
  await appendReconcileAuditLog({
    type: 'state_reconciliation',
    phase: 'diagnostic_only',
    groupId,
    reason: 'record_state_mismatch_detected',
    details: { businessDate, mismatches },
  });
}

export async function reconcileGroupReadingState({
  db,
  groupId = '',
  businessDate = null,
  referenceTime = Date.now(),
  source = 'diagnostic_only',
} = {}) {
  const config = await db.getConfig?.() || {};
  const day = businessDate || resolveOperationalDayWindow(referenceTime, config).businessDate;
  const records = await db.getCheckinRecords(groupId ? { chatId: groupId } : {});
  const invalidCoverageRecords = collectInvalidCoverageRecords(records, groupId);
  await logInvalidCoverageRecords({ records: invalidCoverageRecords, groupId, businessDate: day });
  const readUserIds = collectEffectiveReadUserIds(records, day, { groupId, config });
  // 该函数仅保留为人工诊断工具，不参与发送统计或用户卡片修复。
  // 打卡记录仅作为证据集合返回，不再因为“当天有记录”强行要求卡片变绿。
  const stateMismatches = [];
  await logStateMismatches({ mismatches: stateMismatches, groupId, businessDate: day });

  return {
    businessDate: day,
    readUserIds,
    fixedUsers: [],
    stateMismatches,
    records,
    invalidCoverageRecords,
    source,
  };
}

export default {
  collectEffectiveReadUserIds,
  reconcileGroupReadingState,
};
