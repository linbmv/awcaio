// 打卡状态归并器：统一维护 isRead / unreadDays / frozen 变更

function normalizeMaxUnreadDays(config) {
  const value = Number(config?.maxUnreadDays);
  if (Number.isInteger(value) && value > 0) return value;
  return 7;
}

function normalizeEventDays(event) {
  const value = Number(event?.days);
  if (Number.isFinite(value) && value > 0) return Math.floor(value);
  return 1;
}

function normalizeCurrentUnreadDays(user = {}, maxUnreadDays = 7) {
  if (user?.frozen) return maxUnreadDays;
  const value = Number(user?.unreadDays);
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(0, Math.floor(value)), maxUnreadDays);
}

export function applyCheckinEvent(user, event = {}, config = {}) {
  const maxUnreadDays = normalizeMaxUnreadDays(config);
  const days = normalizeEventDays(event);

  if (user?.frozen) {
    return {
      frozen: false,
      unreadDays: 0,
      isRead: true,
      maxUnreadDays
    };
  }

  const currentUnreadDays = normalizeCurrentUnreadDays(user, maxUnreadDays);
  const unreadDays = Math.max(0, currentUnreadDays - days);
  return {
    unreadDays,
    isRead: unreadDays === 0,
    frozen: unreadDays >= maxUnreadDays,
    maxUnreadDays
  };
}

export default {
  applyCheckinEvent
};
