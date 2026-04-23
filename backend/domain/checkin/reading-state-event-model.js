import { normalizeTimestamp } from '../../utils/normalize-timestamp.js';

export const READING_STATE_ACTIONS = Object.freeze({
  MARK_READ: 'mark_read',
  SET_UNREAD_DAYS: 'set_unread_days',
  FREEZE_USER: 'freeze_user',
  UNFREEZE_USER: 'unfreeze_user',
  APPLY_RECORD_STATE: 'apply_record_state',
  LEGACY_SNAPSHOT: 'legacy_snapshot',
});

function normalizeMaxUnreadDays(config = {}) {
  const value = Number(config?.maxUnreadDays);
  return Number.isInteger(value) && value > 0 ? value : 7;
}

export function normalizeReadingStateSnapshot(snapshot = {}, config = {}) {
  const maxUnreadDays = normalizeMaxUnreadDays(config);
  const frozen = Boolean(snapshot?.frozen);
  let unreadDays = Number(snapshot?.unreadDays);
  unreadDays = Number.isFinite(unreadDays) ? Math.max(0, Math.floor(unreadDays)) : 0;
  unreadDays = Math.min(unreadDays, maxUnreadDays);
  if (frozen) {
    unreadDays = maxUnreadDays;
  }

  return {
    isRead: frozen ? false : Boolean(snapshot?.isRead),
    unreadDays,
    frozen,
  };
}

export function buildReadingStateSnapshot({ action, payload = {}, config = {} } = {}) {
  const maxUnreadDays = normalizeMaxUnreadDays(config);
  switch (action) {
    case READING_STATE_ACTIONS.MARK_READ:
    case READING_STATE_ACTIONS.UNFREEZE_USER:
      return { isRead: true, unreadDays: 0, frozen: false };
    case READING_STATE_ACTIONS.FREEZE_USER:
      return { isRead: false, unreadDays: maxUnreadDays, frozen: true };
    case READING_STATE_ACTIONS.SET_UNREAD_DAYS: {
      const unreadDays = Number(payload?.unreadDays);
      const nextUnreadDays = Number.isFinite(unreadDays) && unreadDays >= 0
        ? Math.floor(unreadDays)
        : 1;
      return {
        isRead: nextUnreadDays === 0,
        unreadDays: nextUnreadDays,
        frozen: nextUnreadDays >= maxUnreadDays,
      };
    }
    case READING_STATE_ACTIONS.APPLY_RECORD_STATE:
    case READING_STATE_ACTIONS.LEGACY_SNAPSHOT:
      return normalizeReadingStateSnapshot(payload?.state || payload, config);
    default:
      throw new Error(`unsupported_reading_state_action:${action || 'unknown'}`);
  }
}

export function normalizeReadingStateEvent(event = {}, config = {}) {
  const id = String(event?.id || '').trim();
  const userId = String(event?.userId || '').trim();
  const action = String(event?.action || '').trim();
  if (!id || !userId || !action) {
    return null;
  }

  const timestamp = normalizeTimestamp(event?.timestamp) ?? Date.now();
  const createdAt = event?.createdAt || new Date(timestamp).toISOString();
  const source = String(event?.source || 'manual').trim() || 'manual';
  const businessDate = String(event?.businessDate || '').trim() || null;
  const state = normalizeReadingStateSnapshot(event?.state, config);

  return {
    id,
    userId,
    action,
    state,
    payload: event?.payload && typeof event.payload === 'object' ? { ...event.payload } : {},
    source,
    timestamp,
    createdAt,
    businessDate,
    operatorId: event?.operatorId ? String(event.operatorId) : null,
    operatorRole: event?.operatorRole ? String(event.operatorRole) : null,
    recordId: event?.recordId ? String(event.recordId) : null,
    final: event?.final !== false,
  };
}

export default {
  READING_STATE_ACTIONS,
  buildReadingStateSnapshot,
  normalizeReadingStateEvent,
  normalizeReadingStateSnapshot,
};
