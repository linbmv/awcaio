import { setTimeout as sleep } from 'timers/promises';
import { ensureConnectedWithLease } from './connection-enhanced.js';

function replaceYearPlaceholders(content) {
  const currentYear = String(new Date().getFullYear());
  return String(content || '')
    .replace(/\$\{YEAR\}/g, currentYear)
    .replace(/\{YEAR\}/g, currentYear)
    .replace(/\{year\}/g, currentYear)
    .replace(/\{Year\}/g, currentYear);
}

export async function sendStatistics({ groupId }) {
  const leaseReason = 'messaging:statistics';
  const lease = await ensureConnectedWithLease(false, { reason: leaseReason });
  const { service } = lease;

  try {
    await service.generateAndSendStatistic(groupId, 'api-request');
  } finally {
    lease.release();
  }
}

export async function sendStatisticsBatch({ groupIds, delayMs = 2000 }) {
  const leaseReason = 'messaging:statistics-batch';
  const lease = await ensureConnectedWithLease(false, { reason: leaseReason, ttlMs: 0 });
  const { service } = lease;
  const results = [];

  try {
    for (const groupId of groupIds) {
      try {
        await service.generateAndSendStatistic(groupId, 'batch-request');
        results.push({ groupId, success: true });
      } catch (error) {
        results.push({ groupId, success: false, error: error.message });
      }
      if (delayMs) await sleep(delayMs);
    }
  } finally {
    lease.release();
  }

  return results;
}

export async function sendReadingPackages({ groups, planContent, calendarContent, delayMs = 2000 }) {
  const leaseReason = 'messaging:reading-packages';
  const lease = await ensureConnectedWithLease(false, { reason: leaseReason, ttlMs: 0 });
  const { service } = lease;
  const normalizedPlanContent = replaceYearPlaceholders(planContent);

  try {
    for (const groupId of groups) {
      if (normalizedPlanContent) {
        await service.sendMessage(groupId, normalizedPlanContent);
        if (delayMs) await sleep(delayMs);
      }
      if (calendarContent) {
        await service.sendMessage(groupId, calendarContent);
      }
    }
  } finally {
    lease.release();
  }
}

export async function broadcastText(groups, text, delayMs = 1000) {
  const leaseReason = 'messaging:broadcast';
  const lease = await ensureConnectedWithLease(false, { reason: leaseReason, ttlMs: 0 });
  const { service } = lease;

  try {
    for (const gid of groups) {
      await service.sendMessage(gid, text);
      if (delayMs) await sleep(delayMs);
    }
  } finally {
    lease.release();
  }
}
