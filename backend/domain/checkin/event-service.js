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

async function rollbackSavedCheckinRecord({ db, record }) {
  if (!record?.id || typeof db?.deleteCheckinRecord !== 'function') {
    return { rolledBack: false, reason: 'delete_checkin_unavailable' };
  }
  const result = await db.deleteCheckinRecord(record.id);
  return {
    rolledBack: result?.success !== false,
    reason: result?.success === false ? 'delete_checkin_failed' : 'checkin_record_deleted',
    error: result?.error || null,
  };
}

function buildPostSaveFailure(error, rollback) {
  return {
    success: false,
    saved: !rollback.rolledBack,
    userUpdated: false,
    reason: 'post_save_state_update_failed',
    error: error?.message || String(error),
    rollback,
    partial: !rollback.rolledBack,
  };
}

async function applySavedCheckinToUserState({ db, event, record, config = {} }) {
  const userId = event.user.id;
  const stateEvents = typeof db.listReadingStateEvents === 'function'
    ? await db.listReadingStateEvents({ userId, final: true })
    : [];
  const referenceTime = normalizeTimestamp(event?.timestamp) ?? Date.now();
  const stateMutation = await applyCheckinRecordToUserState({
    db,
    userId,
    record,
    stateEvents,
    config,
    referenceTime,
  });
  const consistency = await ensureCheckinStateConsistency({
    db,
    userId,
    record,
    stateEvents,
    expectedState: stateMutation.nextState,
    previousState: stateMutation.previousState,
    config,
    referenceTime,
  });
  return { stateMutation, consistency };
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
      // 幂等键：date + messageId + chatId + content + userId。
      // 同一条消息允许对应多个 userId 各自入账（例如归一规则
      // "文文爸妈" 展开成"周玉花 + 梁兆广"），但同一 (messageId, userId)
      // 不得重复入库；同时，待审核记录（已存在 userId=null）必须
      // 拦截任意后续同消息事件，避免管理员确认后被同一 messageId
      // 再次入账造成追溯统计。
      const existing = await db.getCheckinRecords({ date, messageId });
      const expectedUserId = event?.user?.id ?? null;
      const duplicateRecord = Array.isArray(existing) && existing.find(r => {
        if (!r) return false;
        if (r.messageId !== messageId) return false;
        if (r.content !== content) return false;
        if (event.chatId && r.chatId && r.chatId !== event.chatId) return false;
        const existingUserId = r.userId ?? null;
        // message/target 幂等：同一消息同一目标（代打卡姓名/自报发送者）
        // 只入账一次。重处理时解析到不同用户，targetKey 相同仍判重复，
        // 不得给第二人双记/错记；不同 target（多人代打卡）各自入账。
        if (r.targetKey && event.targetKey) {
          return r.targetKey === event.targetKey;
        }
        // 旧记录无 targetKey：同用户或待审核（userId=null）判重复；
        // 自报（无 parsedUserName）已有他人记录说明解析已变化，判重复挡错记；
        // 代打卡不同用户是多人归一，放行。
        if (existingUserId !== null && existingUserId !== expectedUserId) {
          return !event.parsedUserName;
        }
        return true;
      });

      if (duplicateRecord) {
        return {
          success: true,
          saved: false,
          userUpdated: false,
          compensated: false,
          reason: 'duplicate_message_event',
          // 处理前已存在的去重命中记录，供调用方佐证（不得用刚保存的记录自证）
          duplicateRecord: {
            id: duplicateRecord.id || null,
            userId: duplicateRecord.userId ?? null,
            locked: Boolean(duplicateRecord.locked),
            targetKey: duplicateRecord.targetKey || null,
          },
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
    targetKey: event.targetKey || null,
    parsedUserName: event.parsedUserName || null,
    content: event.line,
    days: event.days,
    remainingUnreadDays: event.remainingUnreadDays ?? null,
    semanticHints: event.semanticHints || null,
    timestamp: event.timestamp,
    autoDetected: true,
    locked: Boolean(event.needsAdminReview),
    fallback: Boolean(event.fallback),
    fallbackDays: event.fallbackDays ?? null,
    source: resolveCheckinSource(event)
  };

  const saveResult = await db.saveCheckinRecord(savedRecord);
  if (saveResult?.checkinId) {
    savedRecord.id = saveResult.checkinId;
  }

  if (event.needsAdminReview || !event.user?.id) {
    return { success: true, saved: true, userUpdated: false };
  }

  let stateMutation;
  let consistency;
  try {
    ({ stateMutation, consistency } = await applySavedCheckinToUserState({
      db,
      event,
      record: savedRecord,
      config,
    }));
  } catch (error) {
    const rollback = await rollbackSavedCheckinRecord({ db, record: savedRecord });
    return buildPostSaveFailure(error, rollback);
  }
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

  let stateMutation;
  let consistency;
  try {
    ({ stateMutation, consistency } = await applySavedCheckinToUserState({
      db,
      event: { ...event, user },
      record: savedRecord,
      config,
    }));
  } catch (error) {
    const rollback = await rollbackSavedCheckinRecord({ db, record: savedRecord });
    return buildPostSaveFailure(error, rollback);
  }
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
