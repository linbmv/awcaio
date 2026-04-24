import { jest } from '@jest/globals';

const users = [];
const updateLastResetTimeMock = jest.fn();
const clearCheckinRecordLocksMock = jest.fn();
const cleanupOldMessagesMock = jest.fn();
const getBibleReadingPlanMock = jest.fn();
const businessUserGaugeSetMock = jest.fn();
const cronJobCounterIncMock = jest.fn();

const dbStub = {
  async getUsers() {
    return users.map(user => ({ ...user }));
  },
  async getConfig() {
    return { maxUnreadDays: 7 };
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

const { runCronJob } = await import('../../server-cron.js');

describe('runCronJob', () => {
  beforeEach(() => {
    users.splice(0, users.length, ...[
      { id: 'u-read', name: '已读用户', isRead: true, unreadDays: 0, frozen: false },
      { id: 'u-unread', name: '未读用户', isRead: false, unreadDays: 3, frozen: false },
      { id: 'u-freeze', name: '将冻结用户', isRead: false, unreadDays: 6, frozen: false },
      { id: 'u-frozen', name: '已冻结用户', isRead: false, unreadDays: 7, frozen: true },
    ]);
    updateLastResetTimeMock.mockReset();
    clearCheckinRecordLocksMock.mockReset();
    cleanupOldMessagesMock.mockReset();
    getBibleReadingPlanMock.mockReset();
    businessUserGaugeSetMock.mockReset();
    cronJobCounterIncMock.mockReset();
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
});
