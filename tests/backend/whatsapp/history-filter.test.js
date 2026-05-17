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
}));

jest.unstable_mockModule('../../../backend/domain/checkin/auto-checkin-audit-log-service.js', () => ({
  appendAutoCheckinAuditLog: jest.fn(),
}));

const { default: service } = await import(`../../../api/whatsapp-enhanced.js?test=${Date.now()}`);

function makeMessage(id, timestampSec) {
  return {
    key: { id, fromMe: false, remoteJid: 'group@g.us', participant: 'user@s.whatsapp.net' },
    pushName: 'User',
    messageTimestamp: String(timestampSec),
    message: { conversation: `text-${id}` },
  };
}

describe('M9 Baileys history window filter', () => {
  beforeEach(() => {
    saveWhatsAppMessages.mockClear();
    messageBusEmit.mockClear();
    service.messageHistory = [];
    delete process.env.BAILEYS_HISTORY_FILTER;
  });

  it('drops messages older than yesterday window without DB write or bus emit', async () => {
    const tenDaysAgoSec = Math.floor((Date.now() - 10 * 24 * 60 * 60 * 1000) / 1000);
    await service.handleIncomingMessage({ messages: [makeMessage('old-msg', tenDaysAgoSec)] });

    expect(saveWhatsAppMessages).not.toHaveBeenCalled();
    expect(messageBusEmit).not.toHaveBeenCalled();
    expect(service.messageHistory).toHaveLength(0);
  });

  it('keeps messages within yesterday + today window', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    await service.handleIncomingMessage({ messages: [makeMessage('fresh-msg', nowSec)] });

    expect(saveWhatsAppMessages).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'fresh-msg' }),
    ]);
    expect(messageBusEmit).toHaveBeenCalled();
  });

  it('respects BAILEYS_HISTORY_FILTER=off escape hatch (passes everything through)', async () => {
    process.env.BAILEYS_HISTORY_FILTER = 'off';
    const tenDaysAgoSec = Math.floor((Date.now() - 10 * 24 * 60 * 60 * 1000) / 1000);
    await service.handleIncomingMessage({ messages: [makeMessage('legacy-msg', tenDaysAgoSec)] });

    expect(saveWhatsAppMessages).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'legacy-msg' }),
    ]);
  });

  it('mixes old and fresh in one batch — only fresh persists', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const tenDaysAgoSec = Math.floor((Date.now() - 10 * 24 * 60 * 60 * 1000) / 1000);
    await service.handleIncomingMessage({
      messages: [
        makeMessage('old-1', tenDaysAgoSec),
        makeMessage('fresh-1', nowSec),
        makeMessage('old-2', tenDaysAgoSec),
      ],
    });

    expect(saveWhatsAppMessages).toHaveBeenCalledTimes(1);
    expect(saveWhatsAppMessages).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'fresh-1' }),
    ]);
  });
});
