import { ensureConnected } from './connection-enhanced.js';

/**
 * 发送统计信息
 */
export async function sendStatistics({ groupId, customStats }) {
  const service = await ensureConnected();
  if (customStats && customStats.trim()) {
    // 直接使用 message-sender 的 sendText
    const { sendText } = await import('../../../api/_lib/message-sender.js');
    await sendText(groupId, customStats);
  } else {
    await service.generateAndSendStatistic(groupId, 'api-request');
  }
}

/**
 * 发送读经计划 + 圣徒日历
 */
export async function sendReadingPackages({ groups, planContent, calendarContent, delayMs = 2000 }) {
  const service = await ensureConnected();
  const sleep = (ms) => new Promise(res => setTimeout(res, ms));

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

/**
 * 任意广播消息
 */
export async function broadcastText(groups, text, delayMs = 1000) {
  const service = await ensureConnected();
  const sleep = (ms) => new Promise(res => setTimeout(res, ms));

  for (const gid of groups) {
    await service.sendMessage(gid, text);
    if (delayMs) await sleep(delayMs);
  }
}