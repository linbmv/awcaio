import { setTimeout as sleep } from 'timers/promises';
import { ensureConnected, releaseConnection } from './connection-enhanced.js';

function replaceYearPlaceholders(content) {
  const currentYear = String(new Date().getFullYear());
  return String(content || '')
    .replace(/\$\{YEAR\}/g, currentYear)
    .replace(/\{YEAR\}/g, currentYear)
    .replace(/\{year\}/g, currentYear)
    .replace(/\{Year\}/g, currentYear);
}

export async function sendStatistics({ groupId, customStats }) {
  const leaseReason = 'messaging:statistics';
  const service = await ensureConnected(false, { reason: leaseReason });

  try {
    if (customStats && customStats.trim()) {
      const { sendText } = await import('../../../api/_lib/message-sender.js');
      await sendText(groupId, customStats);
      return;
    }

    await service.generateAndSendStatistic(groupId, 'api-request');
  } finally {
    releaseConnection(leaseReason);
  }
}

export async function sendStatisticsBatch({ groupIds, delayMs = 2000 }) {
  const leaseReason = 'messaging:statistics-batch';
  const service = await ensureConnected(false, { reason: leaseReason });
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
    releaseConnection(leaseReason);
  }

  return results;
}

export async function sendReadingPackages({ groups, planContent, calendarContent, delayMs = 2000 }) {
  const leaseReason = 'messaging:reading-packages';
  const service = await ensureConnected(false, { reason: leaseReason });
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
    releaseConnection(leaseReason);
  }
}

export async function broadcastText(groups, text, delayMs = 1000) {
  const leaseReason = 'messaging:broadcast';
  const service = await ensureConnected(false, { reason: leaseReason });

  try {
    for (const gid of groups) {
      await service.sendMessage(gid, text);
      if (delayMs) await sleep(delayMs);
    }
  } finally {
    releaseConnection(leaseReason);
  }
}