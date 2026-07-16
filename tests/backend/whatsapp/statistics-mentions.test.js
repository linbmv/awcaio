import { jest } from '@jest/globals';

const getUsersMock = jest.fn();
const getAutoCheckinConfigMock = jest.fn();
const listGroupMemberSnapshotsMock = jest.fn();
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
  db: {
    getUsers: getUsersMock,
    getAutoCheckinConfig: getAutoCheckinConfigMock,
    listGroupMemberSnapshots: listGroupMemberSnapshotsMock,
  },
  default: {
    db: {
      getUsers: getUsersMock,
      getAutoCheckinConfig: getAutoCheckinConfigMock,
      listGroupMemberSnapshots: listGroupMemberSnapshotsMock,
    },
  },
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

jest.unstable_mockModule('../../../backend/domain/checkin/auto-checkin-audit-log-service.js', () => ({
  appendAutoCheckinAuditLog: appendAutoCheckinAuditLogMock,
}));

const { default: service } = await import(`../../../api/whatsapp-enhanced.js?test=${Date.now()}`);

describe('whatsapp-enhanced statistics mentions', () => {
  const groupA = 'group-a@g.us';
  const groupB = 'group-b@g.us';
  const sharedLid = '226297615757551@lid';
  const onlyBJid = '8613800000000@s.whatsapp.net';
  const ambiguousLocal = '15550000000';

  beforeEach(() => {
    jest.clearAllMocks();
    getUsersMock.mockResolvedValue([
      {
        id: 'shared',
        name: '重叠 LID 成员',
        whatsapp_lid: sharedLid,
        unreadDays: 1,
        isRead: false,
        isDevotionalUser: true,
      },
      {
        id: 'only-b',
        name: '乙组 JID 成员',
        whatsapp_contact_id: onlyBJid,
        unreadDays: 1,
        isRead: false,
        isDevotionalUser: true,
      },
      {
        id: 'ambiguous-text-only',
        name: '同号歧义成员',
        whatsapp_contact_id: `${ambiguousLocal}@c.us`,
        primaryGroupId: groupB,
        unreadDays: 1,
        isRead: false,
        isDevotionalUser: true,
      },
    ]);
    getAutoCheckinConfigMock.mockResolvedValue({
      monitoredGroups: [groupA, groupB],
    });
    // 刻意让持久化快照顺序与 monitoredGroups 相反，证明归属只服从配置顺序。
    listGroupMemberSnapshotsMock.mockResolvedValue([
      {
        groupId: groupB,
        members: [
          { jid: sharedLid },
          { jid: onlyBJid },
          { jid: `${ambiguousLocal}@lid` },
          { jid: `${ambiguousLocal}@s.whatsapp.net` },
        ],
      },
      {
        groupId: groupA,
        members: [{ jid: sharedLid }],
      },
    ]);
    resolvePreferredGroupMemberSnapshotMock.mockImplementation(async ({ groupId }) => ({
      groupMembers: groupId === groupA
        ? [{ jid: sharedLid }]
        : [
            { jid: sharedLid },
            { jid: onlyBJid },
            { jid: `${ambiguousLocal}@lid` },
            { jid: `${ambiguousLocal}@s.whatsapp.net` },
          ],
    }));
  });

  test('真实过滤链按监控顺序把重叠成员只发送到甲组，并保留 exact LID mention', async () => {
    const sendMessageSpy = jest.spyOn(service, 'sendMessage').mockResolvedValue({ success: true });

    await service.generateAndSendStatistic(groupA, 'regression-test');

    expect(sendMessageSpy).toHaveBeenCalledWith(
      groupA,
      expect.stringContaining('@226297615757551'),
      3,
      60000,
      [sharedLid],
    );
    expect(sendMessageSpy.mock.calls[0][1]).not.toContain('乙组 JID 成员');
    expect(sendMessageSpy.mock.calls[0][1]).not.toContain('同号歧义成员');
  });

  test('真实过滤链不会在乙组重复发送重叠成员，exact JID 保真且 textOnly 不进入 mentions', async () => {
    const sendMessageSpy = jest.spyOn(service, 'sendMessage').mockResolvedValue({ success: true });

    await service.generateAndSendStatistic(groupB, 'regression-test');

    expect(sendMessageSpy).toHaveBeenCalledWith(
      groupB,
      expect.stringContaining('@同号歧义成员'),
      3,
      60000,
      [onlyBJid],
    );
    const sentText = sendMessageSpy.mock.calls[0][1];
    expect(sentText).toContain('@8613800000000');
    expect(sentText).not.toContain('@226297615757551');
    expect(sendMessageSpy.mock.calls[0][4]).not.toContain(sharedLid);
    expect(sendMessageSpy.mock.calls[0][4]).not.toContain(`${ambiguousLocal}@lid`);
    expect(sendMessageSpy.mock.calls[0][4]).not.toContain(`${ambiguousLocal}@s.whatsapp.net`);
  });
});
