import { applyCheckinEvent } from './state-reducer.js';
import { expandRecordCoverageDates } from './recompute-service.js';

function resolveCheckinSource(event) {
  if (event?.source) return event.source;
  return event?.mode === 'proxy' ? 'whatsapp-auto-proxy' : 'whatsapp-auto';
}

async function syncReadingStatusFiles({ db, userId, savedRecord }) {
  if (!db || !userId || !savedRecord || typeof db.updateUserReadingStatus !== 'function') {
    return;
  }

  const coveredDates = expandRecordCoverageDates(savedRecord);
  if (coveredDates.length === 0) {
    return;
  }

  const timestamp = Number.isFinite(Number(savedRecord.timestamp))
    ? Number(savedRecord.timestamp)
    : Date.now();

  for (const date of coveredDates) {
    await db.updateUserReadingStatus(userId, date, {
      is_read: true,
      completed: true,
      timestamp,
      read_time: new Date(timestamp).toISOString(),
      source: savedRecord.source || null,
      messageId: savedRecord.messageId || null,
    });
  }
}

export async function ingestWhatsAppCheckinEvent({ db, event, config = {} }) {
  if (!db || !event) {
    return { success: false, reason: 'invalid_input' };
  }

  // 事件级幂等：避免同一消息同一事件重复入库与重复聚合更新
  try {
    const messageId = event?.messageId;
    const date = event?.date;
    const content = event?.line;
    if (messageId && date && content && typeof db.getCheckinRecords === 'function') {
      const filters = event?.user?.id
        ? { userId: event.user.id, date }
        : { whatsappId: event.senderJid, date };

      const existing = await db.getCheckinRecords(filters);
      const duplicated = Array.isArray(existing) && existing.some(r => {
        if (!r) return false;
        if (r.messageId !== messageId) return false;
        if (r.content !== content) return false;
        if (event.chatId && r.chatId && r.chatId !== event.chatId) return false;
        return true;
      });

      if (duplicated) {
        return { success: true, saved: false, userUpdated: false, reason: 'duplicate_message_event' };
      }
    }
  } catch (error) {
    return { success: false, reason: 'idempotency_check_failed', error: error?.message || String(error) };
  }

  const savedRecord = {
    userId: event.user?.id || null,
    userName: event.user?.name || event.senderName || event.parsedUserName || event.senderJid || null,
    whatsappId: event.senderJid,
    chatId: event.chatId,
    date: event.date,
    messageId: event.messageId,
    content: event.line,
    days: event.days,
    timestamp: event.timestamp,
    autoDetected: true,
    locked: Boolean(event.needsAdminReview),
    source: resolveCheckinSource(event)
  };

  const saveResult = await db.saveCheckinRecord(savedRecord);
  if (saveResult?.checkinId) {
    savedRecord.id = saveResult.checkinId;
  }

  if (event.needsAdminReview || !event.user?.id) {
    return { success: true, saved: true, userUpdated: false };
  }

  // 在锁内读取最新用户状态再计算更新，避免与每日重置并发时覆盖对方的更新
  const updatedUser = typeof db.modifyUser === 'function'
    ? await db.modifyUser(event.user.id, (freshUser) => applyCheckinEvent(freshUser, event, config))
    : null;

  if (!updatedUser) {
    return { success: true, saved: true, userUpdated: false };
  }

  await syncReadingStatusFiles({ db, userId: event.user.id, savedRecord });

  return {
    success: true,
    saved: true,
    userUpdated: true,
    updates: updatedUser
  };
}

export async function ingestManualCheckinEvent({ db, user, event, config = {} }) {
  if (!db || !user?.id) {
    return { success: false, reason: 'invalid_input' };
  }

  const checkinDate = event?.date;
  if (checkinDate) {
    const existingManualRecords = await db.getCheckinRecords({
      userId: user.id,
      date: checkinDate,
      sourceType: 'manual'
    });

    if (existingManualRecords.length > 0) {
      return {
        success: true,
        saved: false,
        userUpdated: false,
        reason: 'duplicate_manual_event'
      };
    }
  }

  const savedRecord = {
    userId: user.id,
    userName: user.name || null,
    whatsappId: event?.senderJid || null,
    chatId: event?.chatId || 'manual',
    date: checkinDate,
    messageId: event?.messageId || null,
    content: event?.line || 'manual_checkin',
    days: event?.days,
    timestamp: event?.timestamp || Date.now(),
    autoDetected: false,
    source: event?.source || 'manual'
  };

  const saveResult = await db.saveCheckinRecord(savedRecord);
  if (saveResult?.checkinId) {
    savedRecord.id = saveResult.checkinId;
  }

  const updatedUser = typeof db.modifyUser === 'function'
    ? await db.modifyUser(user.id, (freshUser) => applyCheckinEvent(freshUser, event, config))
    : null;

  if (!updatedUser) {
    return { success: true, saved: true, userUpdated: false };
  }

  await syncReadingStatusFiles({ db, userId: user.id, savedRecord });

  return {
    success: true,
    saved: true,
    userUpdated: true,
    updates: updatedUser
  };
}

export default {
  ingestWhatsAppCheckinEvent,
  ingestManualCheckinEvent
};
