import { applyCheckinEvent } from './state-reducer.js';

function resolveCheckinSource(event) {
  if (event?.source) return event.source;
  return event?.mode === 'proxy' ? 'whatsapp-auto-proxy' : 'whatsapp-auto';
}

export async function ingestWhatsAppCheckinEvent({ db, event, config = {} }) {
  if (!db || !event) {
    return { success: false, reason: 'invalid_input' };
  }

  await db.saveCheckinRecord({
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
  });

  if (!event.user?.id) {
    return { success: true, saved: true, userUpdated: false };
  }

  const latestUser = await db.getUserById(event.user.id);
  if (!latestUser) {
    return { success: true, saved: true, userUpdated: false };
  }

  const updates = applyCheckinEvent(latestUser, event, config);
  await db.updateUser(event.user.id, updates);

  return {
    success: true,
    saved: true,
    userUpdated: true,
    updates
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

  await db.saveCheckinRecord({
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
  });

  const updates = applyCheckinEvent(user, event, config);
  await db.updateUser(user.id, updates);

  return {
    success: true,
    saved: true,
    userUpdated: true,
    updates
  };
}

export default {
  ingestWhatsAppCheckinEvent,
  ingestManualCheckinEvent
};
