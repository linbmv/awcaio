import {
  applyCheckinRecordToCard,
  applyDailyUnreadProgress,
  getReminderDays,
  isUserCardRead,
} from '../../../backend/domain/checkin/checkin-state-engine.js';

describe('checkin-state-engine', () => {
  test('正常用户按报告天数扣减欠读天数', () => {
    const state = applyCheckinRecordToCard(
      { unreadDays: 5, isRead: false, frozen: false },
      { days: 2 },
      { maxUnreadDays: 7 },
    );

    expect(state).toMatchObject({
      isRead: false,
      unreadDays: 3,
      frozen: false,
    });
    expect(getReminderDays(state, { maxUnreadDays: 7 })).toBe(3);
  });

  test('正常用户扣减到 0 后以管理员卡片绿色为最终状态', () => {
    const state = applyCheckinRecordToCard(
      { unreadDays: 1, isRead: false, frozen: false },
      { days: 6 },
      { maxUnreadDays: 7 },
    );

    expect(state).toMatchObject({
      isRead: true,
      unreadDays: 0,
      frozen: false,
    });
    expect(isUserCardRead(state, { maxUnreadDays: 7 })).toBe(true);
  });

  test('冻结用户一条正式记录直接清零', () => {
    const state = applyCheckinRecordToCard(
      { unreadDays: 7, isRead: false, frozen: true },
      { days: 1 },
      { maxUnreadDays: 7 },
    );

    expect(state).toMatchObject({
      isRead: true,
      unreadDays: 0,
      frozen: false,
    });
  });

  test('04:05 推进欠读，达到上限后冻结', () => {
    expect(applyDailyUnreadProgress(
      { unreadDays: 0, isRead: true, frozen: false },
      { maxUnreadDays: 7 },
    )).toMatchObject({
      isRead: false,
      unreadDays: 1,
      frozen: false,
    });

    expect(applyDailyUnreadProgress(
      { unreadDays: 6, isRead: false, frozen: false },
      { maxUnreadDays: 7 },
    )).toMatchObject({
      isRead: false,
      unreadDays: 7,
      frozen: true,
    });
  });
});
