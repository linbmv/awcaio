const DEFAULT_MAX_UNREAD_DAYS = 7;

export function normalizeMaxUnreadDays(config = {}) {
  const value = Number(config?.maxUnreadDays);
  if (Number.isInteger(value) && value > 0) return value;
  return DEFAULT_MAX_UNREAD_DAYS;
}

export function normalizeOutstandingDays(user = {}, config = {}) {
  const maxUnreadDays = normalizeMaxUnreadDays(config);
  if (user?.frozen) return maxUnreadDays;

  const value = Number(user?.unreadDays);
  if (Number.isFinite(value)) {
    return Math.min(Math.max(0, Math.floor(value)), maxUnreadDays);
  }
  return user?.isRead ? 0 : 1;
}

function normalizeRecordDays(record = {}) {
  const value = Number(record?.days);
  if (Number.isFinite(value) && value > 0) return Math.floor(value);
  return 1;
}

export function buildUserCardState(unreadDays, config = {}) {
  const maxUnreadDays = normalizeMaxUnreadDays(config);
  const normalizedUnreadDays = Math.min(Math.max(0, Math.floor(Number(unreadDays) || 0)), maxUnreadDays);
  const frozen = normalizedUnreadDays >= maxUnreadDays;
  return {
    isRead: normalizedUnreadDays === 0 && !frozen,
    unreadDays: normalizedUnreadDays,
    frozen,
    maxUnreadDays,
  };
}

export function applyDailyUnreadProgress(user = {}, config = {}) {
  if (user?.frozen) {
    return buildUserCardState(normalizeMaxUnreadDays(config), config);
  }

  const currentDays = normalizeOutstandingDays(user, config);
  return buildUserCardState(currentDays + 1, config);
}

export function applyCheckinRecordToCard(user = {}, record = {}, config = {}) {
  if (user?.frozen) {
    return buildUserCardState(0, config);
  }

  const currentDays = normalizeOutstandingDays(user, config);
  return buildUserCardState(currentDays - normalizeRecordDays(record), config);
}

export function isUserCardRead(user = {}, config = {}) {
  return !user?.frozen && normalizeOutstandingDays(user, config) === 0;
}

export function getReminderDays(user = {}, config = {}) {
  if (user?.frozen) return normalizeMaxUnreadDays(config);
  return normalizeOutstandingDays(user, config);
}

export default {
  applyCheckinRecordToCard,
  applyDailyUnreadProgress,
  buildUserCardState,
  getReminderDays,
  isUserCardRead,
  normalizeMaxUnreadDays,
  normalizeOutstandingDays,
};
