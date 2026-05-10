import {
  applyCheckinRecordToUserState,
  ensureCheckinStateConsistency,
} from './checkin-consistency-service.js';
import { publishCheckinLiveSync } from './live-sync-service.js';
import { normalizeTimestamp } from '../../utils/normalize-timestamp.js';

function resolveCheckinSource(event) {
  if (event?.source) return event.source;
  return event?.mode === 'proxy' ? 'whatsapp-auto-proxy' : 'whatsapp-auto';
}

function isValidIsoDate(dateText) {
  const match = String(dateText || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

function publishCheckinMutationEvent({
  type,
  reason,
  userId,
  userName,
  record,
  businessDate = null,
  source = null,
}) {
  publishCheckinLiveSync({
    type,
    scope: 'devotional_checkin',
    reason,
    userId,
    userName,
    recordId: record?.id || null,
    groupId: record?.chatId || null,
    groupIds: record?.chatId ? [record.chatId] : [],
    businessDate,
    source: source || record?.source || null,
  });
}

export async function ingestWhatsAppCheckinEvent({ db, event, config = {} }) {
  if (!db || !event) {
    return { success: false, reason: 'invalid_input' };
  }
  if (!isValidIsoDate(event.date)) {
    return { success: false, saved: false, reason: 'invalid_date', date: event.date };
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
      const duplicateRecord = Array.isArray(existing) && existing.find(r => {
        if (!r) return false;
        if (r.messageId !== messageId) return false;
        if (r.content !== content) return false;
        if (event.chatId && r.chatId && r.chatId !== event.chatId) return false;
        return true;
      });

      if (duplicateRecord) {
        return {
          success: true,
          saved: false,
          userUpdated: false,
          compensated: false,
          reason: 'duplicate_message_event',
        };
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
    dateSource: event.dateSource || null,
    messageId: event.messageId,
    content: event.line,
    days: event.days,
    remainingUnreadDays: event.remainingUnreadDays ?? null,
    semanticHints: event.semanticHints || null,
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

  const stateEvents = typeof db.listReadingStateEvents === 'function'
    ? await db.listReadingStateEvents({ userId: event.user.id, final: true })
    : [];

  const referenceTime = normalizeTimestamp(event?.timestamp) ?? Date.now();
  const stateMutation = await applyCheckinRecordToUserState({
    db,
    userId: event.user.id,
    record: savedRecord,
    stateEvents,
    config,
    referenceTime,
  });
  const consistency = await ensureCheckinStateConsistency({
    db,
    userId: event.user.id,
    record: savedRecord,
    stateEvents,
    expectedState: stateMutation.nextState,
    previousState: stateMutation.previousState,
    config,
    referenceTime,
  });
  publishCheckinMutationEvent({
    type: 'checkin_record_saved',
    reason: 'auto_checkin_saved',
    userId: event.user.id,
    userName: event.user?.name || null,
    record: savedRecord,
    businessDate: event.date || savedRecord?.date || null,
    source: event.source || savedRecord?.source || null,
  });

  return {
    success: true,
    saved: true,
    userUpdated: Boolean(stateMutation.changed || consistency.repaired),
    consistency,
    updates: consistency.user || stateMutation.user
  };
}

export async function ingestManualCheckinEvent({ db, user, event, config = {} }) {
  if (!db || !user?.id) {
    return { success: false, reason: 'invalid_input' };
  }

  const checkinDate = event?.date;
  if (checkinDate && !isValidIsoDate(checkinDate)) {
    return { success: false, saved: false, reason: 'invalid_date', date: checkinDate };
  }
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
    dateSource: event?.dateSource || 'manual',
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

  const stateEvents = typeof db.listReadingStateEvents === 'function'
    ? await db.listReadingStateEvents({ userId: user.id, final: true })
    : [];

  const referenceTime = normalizeTimestamp(event?.timestamp) ?? Date.now();
  const stateMutation = await applyCheckinRecordToUserState({
    db,
    userId: user.id,
    record: savedRecord,
    stateEvents,
    config,
    referenceTime,
  });
  const consistency = await ensureCheckinStateConsistency({
    db,
    userId: user.id,
    record: savedRecord,
    stateEvents,
    expectedState: stateMutation.nextState,
    previousState: stateMutation.previousState,
    config,
    referenceTime,
  });
  publishCheckinMutationEvent({
    type: 'checkin_record_saved',
    reason: 'manual_checkin_saved',
    userId: user.id,
    userName: user?.name || null,
    record: savedRecord,
    businessDate: checkinDate || savedRecord?.date || null,
    source: event?.source || savedRecord?.source || null,
  });

  return {
    success: true,
    saved: true,
    userUpdated: Boolean(stateMutation.changed || consistency.repaired),
    consistency,
    updates: consistency.user || stateMutation.user
  };
}

export default {
  ingestWhatsAppCheckinEvent,
  ingestManualCheckinEvent
};
