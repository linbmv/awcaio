import { jest } from '@jest/globals';

const saveWhatsAppMessages = jest.fn(async () => ({ success: true, saved: 1 }));
const messageBusEmit = jest.fn();

jest.unstable_mockModule('baileys', () => ({
  default: {},
  makeWASocket: jest.fn(),
  Browsers: {},
  DisconnectReason: {
    loggedOut: 401,
    forbidden: 403,
    badSession: 500,
    connectionReplaced: 440,
  },
  useMultiFileAuthState: jest.fn(),
  jidNormalizedUser: jest.fn(),
  proto: {},
  getContentType: jest.fn(),
  toBuffer: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/local-db.js', () => ({
  db: {
    saveWhatsAppMessages,
  },
  default: {
    db: {
      saveWhatsAppMessages,
    },
  },
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  refreshConnectionActivity: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/service-registry.js', () => ({
  registry: {
    get: jest.fn(key => (key === 'checkinOrchestrator' ? {} : null)),
  },
}));

jest.unstable_mockModule('../../../backend/messaging/message-bus.js', () => ({
  BusEvents: {
    MESSAGE_RECEIVED: 'message.received',
    MESSAGE_EDITED: 'message.edited',
    CHECKIN_DETECTED: 'checkin.detected',
  },
  messageBus: {
    emit: messageBusEmit,
    on: jest.fn(),
    off: jest.fn(),
  },
}));

jest.unstable_mockModule('../../../backend/checkin-detector.js', () => ({
  detectAndSave: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/domain/reporting/statistics-service.js', () => ({
  buildStatistics: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/domain/checkin/auto-checkin-audit-log-service.js', () => ({
  appendAutoCheckinAuditLog: jest.fn(),
}));

const { default: service } = await import(`../../../api/whatsapp-enhanced.js?test=${Date.now()}`);

function textMessage(id, fromMe = false) {
  return {
    key: {
      id,
      fromMe,
      remoteJid: 'group@g.us',
      participant: 'user@s.whatsapp.net',
    },
    pushName: 'User',
    messageTimestamp: String(Math.floor(Date.now() / 1000)),
    message: { conversation: `message ${id}` },
  };
}

describe('whatsapp-enhanced Baileys fromMe handling', () => {
  beforeEach(() => {
    saveWhatsAppMessages.mockClear();
    messageBusEmit.mockClear();
    service.messageHistory = [];
  });

  it('skips own messages using Baileys key.fromMe', async () => {
    await service.handleIncomingMessage({ messages: [textMessage('own-message', true)] });

    expect(saveWhatsAppMessages).not.toHaveBeenCalled();
    expect(messageBusEmit).not.toHaveBeenCalled();
    expect(service.messageHistory).toHaveLength(0);
  });

  it('processes incoming messages when key.fromMe is false', async () => {
    await service.handleIncomingMessage({ messages: [textMessage('incoming-message', false)] });

    expect(saveWhatsAppMessages).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'incoming-message', message: 'message incoming-message' }),
    ]);
    expect(messageBusEmit).toHaveBeenCalledWith(
      'message.received',
      expect.objectContaining({ id: 'incoming-message' }),
    );
  });
});
