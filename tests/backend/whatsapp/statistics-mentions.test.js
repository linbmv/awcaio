import { jest } from '@jest/globals';

const getUsersMock = jest.fn();
const buildStatisticsMock = jest.fn();
const filterUsersByGroupMembershipMock = jest.fn();
const resolvePreferredGroupMemberSnapshotMock = jest.fn();
const appendAutoCheckinAuditLogMock = jest.fn(async () => {});

jest.unstable_mockModule('baileys', () => ({
  default: {},
  makeWASocket: jest.fn(),
  Browsers: {},
  DisconnectReason: { loggedOut: 401, forbidden: 403, badSession: 500, connectionReplaced: 440 },
  useMultiFileAuthState: jest.fn(),
  jidNormalizedUser: jest.fn(value => value),
  proto: {},
  getContentType: jest.fn(),
  toBuffer: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/local-db.js', () => ({
  db: { getUsers: getUsersMock },
  default: { db: { getUsers: getUsersMock } },
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  refreshConnectionActivity: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/group-members.js', () => ({
  resolvePreferredGroupMemberSnapshot: resolvePreferredGroupMemberSnapshotMock,
}));

jest.unstable_mockModule('../../../backend/service-registry.js', () => ({
  registry: { get: jest.fn(key => (key === 'checkinOrchestrator' ? {} : null)) },
}));

jest.unstable_mockModule('../../../backend/messaging/message-bus.js', () => ({
  BusEvents: {
    MESSAGE_RECEIVED: 'message.received',
    MESSAGE_EDITED: 'message.edited',
    CHECKIN_DETECTED: 'checkin.detected',
  },
  messageBus: { emit: jest.fn(), on: jest.fn(), off: jest.fn() },
}));

jest.unstable_mockModule('../../../backend/checkin-detector.js', () => ({
  detectAndSave: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/domain/reporting/statistics-service.js', () => ({
  buildStatistics: buildStatisticsMock,
  filterUsersByGroupMembership: filterUsersByGroupMembershipMock,
}));

jest.unstable_mockModule('../../../backend/domain/checkin/auto-checkin-audit-log-service.js', () => ({
  appendAutoCheckinAuditLog: appendAutoCheckinAuditLogMock,
}));

const { default: service } = await import(`../../../api/whatsapp-enhanced.js?test=${Date.now()}`);

describe('whatsapp-enhanced statistics mentions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getUsersMock.mockResolvedValue([
      { id: 'u1', name: '林小芳', whatsapp_lid: '226297615757551@lid' },
      { id: 'u2', name: '李四', whatsapp_contact_id: '8613800000000@s.whatsapp.net' },
    ]);
    resolvePreferredGroupMemberSnapshotMock.mockResolvedValue({
      groupMembers: [
        { jid: '226297615757551@lid' },
        { jid: '8613800000000@s.whatsapp.net' },
      ],
    });
    filterUsersByGroupMembershipMock.mockImplementation(({ users }) => users);
    buildStatisticsMock.mockReturnValue({
      text: '@226297615757551 @8613800000000\n今日未读',
      summary: { remindableUsers: 2 },
      mentionableUsers: [
        { userId: 'u1', mentionJid: '226297615757551@lid' },
        { userId: 'u2', mentionJid: '8613800000000@s.whatsapp.net' },
      ],
    });
  });

  test('发送统计时把 mentionJid 数组传给 WhatsApp sendMessage，而不是只发送文本 @', async () => {
    const sendMessageSpy = jest.spyOn(service, 'sendMessage').mockResolvedValue({ success: true });

    await service.generateAndSendStatistic('group@g.us', 'regression-test');

    expect(buildStatisticsMock).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: 'u1' }),
        expect.objectContaining({ id: 'u2' }),
      ]),
      {
        groupMembers: [
          { jid: '226297615757551@lid' },
          { jid: '8613800000000@s.whatsapp.net' },
        ],
      },
    );
    expect(sendMessageSpy).toHaveBeenCalledWith(
      'group@g.us',
      '@226297615757551 @8613800000000\n今日未读',
      3,
      60000,
      ['226297615757551@lid', '8613800000000@s.whatsapp.net'],
    );
  });

  test('发送统计时过滤空 mentionJid，避免把文本 @ 用户伪装成真实 mention', async () => {
    buildStatisticsMock.mockReturnValue({
      text: '@226297615757551 @文本用户\n今日未读',
      summary: { remindableUsers: 2 },
      mentionableUsers: [
        { userId: 'u1', mentionJid: '226297615757551@lid' },
        { userId: 'text-only', mentionJid: null },
      ],
    });
    const sendMessageSpy = jest.spyOn(service, 'sendMessage').mockResolvedValue({ success: true });

    await service.generateAndSendStatistic('group@g.us', 'regression-test');

    expect(sendMessageSpy).toHaveBeenCalledWith(
      'group@g.us',
      '@226297615757551 @文本用户\n今日未读',
      3,
      60000,
      ['226297615757551@lid'],
    );
  });
});
