import { jest } from '@jest/globals';

const users = [];
// 模拟 daily_reset_log：key = `${userId}:${businessDate}`
const resetLog = new Set();
const clearCheckinRecordLocksMock = jest.fn();
const cleanupOldMessagesMock = jest.fn();
const getBibleReadingPlanMock = jest.fn();
const businessUserGaugeSetMock = jest.fn();
const cronJobCounterIncMock = jest.fn();
let lastResetDerived = null;

function deriveLastReset() {
  // 派生展示用 lastReset = 日志中最大的 business_date
  let max = null;
  for (const key of resetLog) {
    const date = key.split(':').slice(1).join(':');
    if (!max || date > max) max = date;
  }
  lastResetDerived = max;
}

const dbStub = {
  async getUsers() {
    return users.map(user => ({ ...user }));
  },
  async getConfig() {
    return { maxUnreadDays: 7, resetHour: 4, resetMinute: 5, timezone: 'Asia/Shanghai', lastReset: lastResetDerived };
  },
  // 模拟 modifyUserOnceDaily：日志插入与状态更新在同一"事务"内，
  // 已有日志且非 force 时跳过，保证同业务日重跑不重复累加。
  async modifyUserOnceDaily(userId, businessDate, updater, { force = false } = {}) {
    const key = `${userId}:${businessDate}`;
    const already = resetLog.has(key);
    if (already && !force) {
      return { skipped: true, user: null };
    }
    const index = users.findIndex(user => String(user.id) === String(userId));
    if (index < 0) {
      // 用户不存在：不留日志
      return { skipped: false, user: null };
    }
    const freshUser = { ...users[index] };
    const nextState = updater(freshUser);
    if (nextState) {
      users[index] = { ...users[index], ...nextState };
    }
    resetLog.add(key);
    deriveLastReset();
    return { skipped: false, user: { ...users[index] } };
  },
  clearCheckinRecordLocks: clearCheckinRecordLocksMock,
  cleanupOldMessages: cleanupOldMessagesMock,
  getBibleReadingPlan: getBibleReadingPlanMock,
};

jest.unstable_mockModule('../../backend/local-db.js', () => ({
  db: dbStub,
}));

jest.unstable_mockModule('../../backend/observability/metrics/prometheus.js', () => ({
  businessUserGauge: {
    set: businessUserGaugeSetMock,
  },
  cronJobCounter: {
    inc: cronJobCounterIncMock,
  },
}));

const sendAlertMock = jest.fn(async () => ({ success: true }));
jest.unstable_mockModule('../../backend/observability/alerts/notifier.js', () => ({
  sendAlert: sendAlertMock,
}));

const { runCronJob } = await import('../../server-cron.js');
const { resolveOperationalDate } = await import('../../backend/domain/checkin/recompute-service.js');

describe('runCronJob', () => {
  beforeEach(() => {
    users.splice(0, users.length, ...[
      { id: 'u-read', name: '已读用户', isRead: true, unreadDays: 0, frozen: false },
      { id: 'u-unread', name: '未读用户', isRead: false, unreadDays: 3, frozen: false },
      { id: 'u-freeze', name: '将冻结用户', isRead: false, unreadDays: 6, frozen: false },
      { id: 'u-frozen', name: '已冻结用户', isRead: false, unreadDays: 7, frozen: true },
    ]);
    resetLog.clear();
    lastResetDerived = null;
    clearCheckinRecordLocksMock.mockReset();
    cleanupOldMessagesMock.mockReset();
    getBibleReadingPlanMock.mockReset();
    businessUserGaugeSetMock.mockReset();
    cronJobCounterIncMock.mockReset();
    sendAlertMock.mockClear();
  });

  test('04:05 只重置用户状态，不再附带执行其它副作用任务', async () => {
    const result = await runCronJob();

    expect(result).toHaveLength(4);
    expect(users).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'u-read', isRead: false, unreadDays: 1, frozen: false }),
      expect.objectContaining({ id: 'u-unread', isRead: false, unreadDays: 4, frozen: false }),
      expect.objectContaining({ id: 'u-freeze', isRead: false, unreadDays: 7, frozen: true }),
      expect.objectContaining({ id: 'u-frozen', isRead: false, unreadDays: 7, frozen: true }),
    ]));
    expect(clearCheckinRecordLocksMock).not.toHaveBeenCalled();
    expect(cleanupOldMessagesMock).not.toHaveBeenCalled();
    expect(getBibleReadingPlanMock).not.toHaveBeenCalled();
    expect(businessUserGaugeSetMock).toHaveBeenCalledWith(4);
    expect(cronJobCounterIncMock).toHaveBeenCalledWith({ job: 'daily-reset', status: 'success' });
  });

  test('幂等闸门：今日业务日已重置则重跑不再累加 unreadDays', async () => {
    // 第一次执行
    await runCronJob();
    expect(users.find(u => u.id === 'u-unread').unreadDays).toBe(4);

    cronJobCounterIncMock.mockReset();
    // 第二次执行（同业务日重跑）：所有用户已有日志，应全部跳过
    const result = await runCronJob();

    expect(result).toHaveLength(4);
    // 未读用户仍为 4，不是 5
    expect(users.find(u => u.id === 'u-unread').unreadDays).toBe(4);
    expect(cronJobCounterIncMock).toHaveBeenCalledWith({ job: 'daily-reset', status: 'skipped' });
  });

  test('force=true 时无视幂等日志强制重置', async () => {
    await runCronJob();
    expect(users.find(u => u.id === 'u-unread').unreadDays).toBe(4);

    cronJobCounterIncMock.mockReset();
    const result = await runCronJob({ force: true });

    expect(result).toHaveLength(4);
    // force 再累加一次：4 -> 5
    expect(users.find(u => u.id === 'u-unread').unreadDays).toBe(5);
    expect(cronJobCounterIncMock).toHaveBeenCalledWith({ job: 'daily-reset', status: 'success' });
  });

  test('单用户失败不中断整批，发出告警，且重跑只补失败用户不重复累加已成功用户', async () => {
    // 让 u-freeze 的写入首次抛错，其余用户正常处理
    let failFreeze = true;
    const originalFn = dbStub.modifyUserOnceDaily;
    dbStub.modifyUserOnceDaily = async (userId, businessDate, updater, opts) => {
      if (userId === 'u-freeze' && failFreeze) {
        throw new Error('模拟单用户写入失败');
      }
      return originalFn(userId, businessDate, updater, opts);
    };

    try {
      const result = await runCronJob();
      expect(result).toHaveLength(4);
      // 成功用户已推进
      expect(users.find(u => u.id === 'u-unread').unreadDays).toBe(4);
      // u-freeze 失败，未推进（仍为 6）
      expect(users.find(u => u.id === 'u-freeze').unreadDays).toBe(6);
      expect(cronJobCounterIncMock).toHaveBeenCalledWith({ job: 'daily-reset', status: 'partial_failure' });
      expect(sendAlertMock).toHaveBeenCalledTimes(1);
      expect(sendAlertMock.mock.calls[0][0]).toEqual(expect.objectContaining({ severity: 'error' }));

      // 修复故障后重跑：已成功用户有日志被跳过，只补失败的 u-freeze
      failFreeze = false;
      cronJobCounterIncMock.mockReset();
      await runCronJob();

      // u-unread 已成功，重跑不再累加（仍为 4，而非 5）
      expect(users.find(u => u.id === 'u-unread').unreadDays).toBe(4);
      // u-freeze 本次补处理：6 -> 7 并冻结
      expect(users.find(u => u.id === 'u-freeze').unreadDays).toBe(7);
      expect(users.find(u => u.id === 'u-freeze').frozen).toBe(true);
    } finally {
      dbStub.modifyUserOnceDaily = originalFn;
    }
  });
});
