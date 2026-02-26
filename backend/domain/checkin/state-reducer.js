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

export function applyCheckinEvent(user, event = {}, config = {}) {
  const maxUnreadDays = normalizeMaxUnreadDays(config);
  const days = normalizeEventDays(event);

  const currentUnreadDays = Number.isFinite(Number(user?.unreadDays))
    ? Number(user.unreadDays)
    : 0;

  if (user?.frozen) {
    return {
      frozen: false,
      unreadDays: 0,
      isRead: true,
      maxUnreadDays
    };
  }

  const unreadDays = Math.max(0, currentUnreadDays - days);
  return {
    unreadDays,
    isRead: unreadDays === 0,
    maxUnreadDays
  };
}

export default {
  applyCheckinEvent
};
