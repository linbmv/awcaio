// 验证 WhatsApp 编辑事件路径：存在编排器时只发 MESSAGE_EDITED，不再发 MESSAGE_RECEIVED
// （同 messageId 的 MESSAGE_RECEIVED 会被编排器去重缓存丢弃，导致编辑不生效）
import { jest } from '@jest/globals';

const saveWhatsAppMessages = jest.fn(async () => ({ success: true, saved: 1 }));
const messageBusEmit = jest.fn();

jest.unstable_mockModule('baileys', () => ({
  default: {},
  makeWASocket: jest.fn(),
  Browsers: {},
  DisconnectReason: { loggedOut: 401, forbidden: 403, badSession: 500, connectionReplaced: 440 },
  useMultiFileAuthState: jest.fn(),
  jidNormalizedUser: jest.fn(),
  proto: {},
  getContentType: jest.fn(),
  toBuffer: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/local-db.js', () => ({
  db: { saveWhatsAppMessages },
  default: { db: { saveWhatsAppMessages } },
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  refreshConnectionActivity: jest.fn(),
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
  messageBus: { emit: messageBusEmit, on: jest.fn(), off: jest.fn() },
}));

jest.unstable_mockModule('../../../backend/checkin-detector.js', () => ({
  detectAndSave: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/domain/reporting/statistics-service.js', () => ({
  buildStatistics: jest.fn(),
  filterUsersByGroupMembership: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/domain/checkin/auto-checkin-audit-log-service.js', () => ({
  appendAutoCheckinAuditLog: jest.fn(),
}));

const { default: service } = await import(`../../../api/whatsapp-enhanced.js?test=${Date.now()}`);

function editUpdate(id, text) {
  return {
    key: { id, fromMe: false, remoteJid: 'group@g.us', participant: 'user@s.whatsapp.net' },
    pushName: 'User',
    update: {
      message: {
        protocolMessage: {
          type: 3, // MESSAGE_EDIT
          editedMessage: { conversation: text },
        },
      },
    },
  };
}

describe('whatsapp-enhanced 编辑事件路由', () => {
  beforeEach(() => {
    messageBusEmit.mockClear();
  });

  it('存在编排器时只发 MESSAGE_EDITED，不发 MESSAGE_RECEIVED', async () => {
    await service.handleMessageUpdate([editUpdate('edited-1', '二日读经完成')]);

    const editedCalls = messageBusEmit.mock.calls.filter(([event]) => event === 'message.edited');
    const receivedCalls = messageBusEmit.mock.calls.filter(([event]) => event === 'message.received');

    expect(editedCalls).toHaveLength(1);
    expect(editedCalls[0][1]).toEqual(expect.objectContaining({ id: 'edited-1', message: '二日读经完成' }));
    expect(receivedCalls).toHaveLength(0);
  });

  it('忽略非编辑类型的 protocolMessage（如撤回 type=0）', async () => {
    const revoke = editUpdate('revoke-1', '已撤回');
    revoke.update.message.protocolMessage.type = 0;

    await service.handleMessageUpdate([revoke]);

    expect(messageBusEmit).not.toHaveBeenCalled();
  });
});
