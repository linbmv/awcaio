/**
 * 新建灵修打卡用户的默认读经状态。
 *
 * 历史多处硬编码同一字面量，本任务（W1-T1 / W1-T5）将业务路由侧改用本常量。
 * 仓储层与联系人模块保留各自兜底字面量（属稳定模块约束），相关位置：
 * @see backend/repositories/users-repository.js（addUser 兜底默认值）
 * @see backend/repositories/contacts-repository.js（createOrPromoteDevotionalUser 新建路径）
 */
export const NEW_DEVOTIONAL_USER_DEFAULT_STATE = Object.freeze({
  isRead: false,
  unreadDays: 1,
  frozen: false,
});

export function buildNewDevotionalUserState(overrides = {}) {
  return { ...NEW_DEVOTIONAL_USER_DEFAULT_STATE, ...overrides };
}

export default {
  NEW_DEVOTIONAL_USER_DEFAULT_STATE,
  buildNewDevotionalUserState,
};
