import { setTimeout as sleep } from 'timers/promises';
import { ensureConnected } from './connection-enhanced.js';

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
  for (const groupId of groups) {
    if (planContent) {
      await service.sendMessage(groupId, planContent);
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