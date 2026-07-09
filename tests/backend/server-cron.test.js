import { jest } from '@jest/globals';

const users = [];
const updateLastResetTimeMock = jest.fn();
const clearCheckinRecordLocksMock = jest.fn();
const cleanupOldMessagesMock = jest.fn();
const getBibleReadingPlanMock = jest.fn();
const businessUserGaugeSetMock = jest.fn();
const cronJobCounterIncMock = jest.fn();
let configLastReset = null;

const dbStub = {
  async getUsers() {
    return users.map(user => ({ ...user }));
  },
  async getConfig() {
    return { maxUnreadDays: 7, resetHour: 4, resetMinute: 5, timezone: 'Asia/Shanghai', lastReset: configLastReset };
  },
  async modifyUser(userId, updater) {
    const index = users.findIndex(user => String(user.id) === String(userId));
    if (index < 0) return null;
    const freshUser = { ...users[index] };
    const nextState = updater(freshUser);
    if (!nextState) {
      return { ...users[index] };
    }
    users[index] = { ...users[index], ...nextState };
    return { ...users[index] };
  },
  updateLastResetTime: updateLastResetTimeMock,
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
    configLastReset = null;
    updateLastResetTimeMock.mockReset();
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
    expect(updateLastResetTimeMock).toHaveBeenCalledTimes(1);
    expect(clearCheckinRecordLocksMock).not.toHaveBeenCalled();
    expect(cleanupOldMessagesMock).not.toHaveBeenCalled();
    expect(getBibleReadingPlanMock).not.toHaveBeenCalled();
    expect(businessUserGaugeSetMock).toHaveBeenCalledWith(4);
    expect(cronJobCounterIncMock).toHaveBeenCalledWith({ job: 'daily-reset', status: 'success' });
  });

  test('幂等闸门：今日业务日已重置则跳过，不再累加 unreadDays', async () => {
    // 模拟 lastReset 已是今日业务日：本次应直接跳过
    configLastReset = resolveOperationalDate(Date.now(), { resetHour: 4, resetMinute: 5 });

    const result = await runCronJob();

    expect(result).toEqual([]);
    // 用户状态保持不变（未读用户仍为 3，不是 4）
    expect(users).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'u-unread', unreadDays: 3 }),
    ]));
    expect(updateLastResetTimeMock).not.toHaveBeenCalled();
    expect(cronJobCounterIncMock).toHaveBeenCalledWith({ job: 'daily-reset', status: 'skipped' });
  });

  test('force=true 时无视幂等闸门强制重置', async () => {
    configLastReset = resolveOperationalDate(Date.now(), { resetHour: 4, resetMinute: 5 });

    const result = await runCronJob({ force: true });

    expect(result).toHaveLength(4);
    expect(users).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'u-unread', unreadDays: 4 }),
    ]));
    expect(updateLastResetTimeMock).toHaveBeenCalledTimes(1);
    expect(cronJobCounterIncMock).toHaveBeenCalledWith({ job: 'daily-reset', status: 'success' });
  });

  test('单用户失败不中断整批，且不推进 lastReset、发出告警', async () => {
    // 让 u-freeze 的 modifyUser 抛错，其余用户仍应正常处理
    const originalModifyUser = dbStub.modifyUser;
    dbStub.modifyUser = async (userId, updater) => {
      if (userId === 'u-freeze') throw new Error('模拟单用户写入失败');
      return originalModifyUser(userId, updater);
    };

    try {
      const result = await runCronJob();
      expect(result).toHaveLength(4);
      // 成功用户已推进
      expect(users).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'u-unread', unreadDays: 4 }),
      ]));
      // 有失败用户：不标记完成，发 error 告警
      expect(updateLastResetTimeMock).not.toHaveBeenCalled();
      expect(cronJobCounterIncMock).toHaveBeenCalledWith({ job: 'daily-reset', status: 'partial_failure' });
      expect(sendAlertMock).toHaveBeenCalledTimes(1);
      expect(sendAlertMock.mock.calls[0][0]).toEqual(expect.objectContaining({ severity: 'error' }));
    } finally {
      dbStub.modifyUser = originalModifyUser;
    }
  });
});
