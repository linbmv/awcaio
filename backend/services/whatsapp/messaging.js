import { setTimeout as sleep } from 'timers/promises';
import { ensureConnected } from './connection-enhanced.js';

function replaceYearPlaceholders(content) {
  const currentYear = String(new Date().getFullYear());
  return String(content || '')
    .replace(/\$\{YEAR\}/g, currentYear)
    .replace(/\{YEAR\}/g, currentYear)
    .replace(/\{year\}/g, currentYear)
    .replace(/\{Year\}/g, currentYear);
}

export async function sendStatistics({ groupId, customStats }) {
  const service = await ensureConnected();
  if (customStats && customStats.trim()) {
    const { sendText } = await import('../../../api/_lib/message-sender.js');
    await sendText(groupId, customStats);
  } else {
    await service.generateAndSendStatistic(groupId, 'api-request');
  }
}

export async function sendReadingPackages({ groups, planContent, calendarContent, delayMs = 2000 }) {
  const service = await ensureConnected();
  const normalizedPlanContent = replaceYearPlaceholders(planContent);

  for (const groupId of groups) {
    if (normalizedPlanContent) {
      await service.sendMessage(groupId, normalizedPlanContent);
      if (delayMs) await sleep(delayMs);
    }
    if (calendarContent) {
      await service.sendMessage(groupId, calendarContent);
    }
  }
}

export async function broadcastText(groups, text, delayMs = 1000) {
  const service = await ensureConnected();
  for (const gid of groups) {
    await service.sendMessage(gid, text);
    if (delayMs) await sleep(delayMs);
  }
}