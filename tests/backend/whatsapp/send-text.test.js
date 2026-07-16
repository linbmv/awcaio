import { jest } from '@jest/globals';

const mockService = {
    sendMessage: jest.fn().mockResolvedValue({ status: 1 }),
    isConnected: jest.fn().mockReturnValue(true),
    groupChats: new Map(),
    usernameToJidMap: new Map(),
};

const releaseLeaseMock = jest.fn();
const ensureConnectedWithLeaseMock = jest.fn(async () => ({
    service: mockService,
    leaseId: 'lease-send-text',
    release: releaseLeaseMock,
}));
const refreshConnectionActivityMock = jest.fn();

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
    ensureConnectedWithLease: ensureConnectedWithLeaseMock,
    refreshConnectionActivity: refreshConnectionActivityMock,
}));

const { sendText } = await import('../../../api/_lib/message-sender.js');

beforeEach(() => {
    jest.clearAllMocks();
    mockService.isConnected.mockReturnValue(true);
    mockService.groupChats.clear();
    mockService.usernameToJidMap.clear();
    releaseLeaseMock.mockReset();
});

describe('sendText', () => {
    it('sends plain message successfully', async () => {
        await sendText('group@g.us', 'hello');
        expect(ensureConnectedWithLeaseMock).toHaveBeenCalledWith(false, { reason: 'send-text' });
        expect(mockService.sendMessage).toHaveBeenCalledWith('group@g.us', 'hello', 3, 60000, []);
        expect(refreshConnectionActivityMock).toHaveBeenCalledWith('send-text-success');
        expect(releaseLeaseMock).toHaveBeenCalledTimes(1);
    });

    it('throws WHATSAPP_NOT_READY_FOR_SEND when disconnected', async () => {
        mockService.isConnected.mockReturnValue(false);
        await expect(sendText('group@g.us', 'hi')).rejects.toMatchObject({
            code: 'WHATSAPP_NOT_READY_FOR_SEND'
        });
        expect(mockService.sendMessage).not.toHaveBeenCalled();
        expect(refreshConnectionActivityMock).not.toHaveBeenCalled();
        expect(releaseLeaseMock).toHaveBeenCalledTimes(1);
    });

    it('never upgrades a global username mapping that is not an actual target-group participant', async () => {
        mockService.usernameToJidMap.set('alice', 'alice@s.whatsapp.net');
        await sendText('group@g.us', 'hi @alice');
        expect(mockService.sendMessage).toHaveBeenCalledWith(
            'group@g.us',
            'hi @alice',
            3, 60000,
            []
        );
    });

    it('resolves an unambiguous actual participant and preserves its original JID', async () => {
        mockService.groupChats.set('group@g.us', {
            participants: [{ name: 'bob', id: 'bob123@s.whatsapp.net' }]
        });
        await sendText('group@g.us', 'hey @bob');
        expect(mockService.sendMessage).toHaveBeenCalledWith(
            'group@g.us',
            'hey @bob123',
            3, 60000,
            ['bob123@s.whatsapp.net']
        );
    });

    it.each([
        ['notify', 'Carol', '226297615757551@lid'],
        ['pushName', 'Dave', 'dave@s.whatsapp.net'],
        ['pushname', 'Eve', 'eve@s.whatsapp.net'],
        ['displayName', 'Frank', 'frank@s.whatsapp.net'],
    ])('matches participant %s and keeps LID/JID unchanged', async (field, name, jid) => {
        mockService.groupChats.set('group@g.us', {
            participants: [{ [field]: name, id: jid }]
        });

        await sendText('group@g.us', `hello @${name}`);

        expect(mockService.sendMessage).toHaveBeenCalledWith(
            'group@g.us',
            `hello @${jid.split('@')[0]}`,
            3, 60000,
            [jid]
        );
    });

    it('leaves duplicate-name matches ambiguous instead of creating a real mention', async () => {
        mockService.groupChats.set('group@g.us', {
            participants: [
                { name: 'Alex', id: 'alex-one@s.whatsapp.net' },
                { notify: 'Alex', id: 'alex-two@lid' },
            ]
        });

        await sendText('group@g.us', 'hello @Alex');

        expect(mockService.sendMessage).toHaveBeenCalledWith(
            'group@g.us',
            'hello @Alex',
            3, 60000,
            []
        );
    });

    it('deduplicates mentions, preserves punctuation, and does not replace adjacent text', async () => {
        mockService.groupChats.set('group@g.us', {
            participants: [
                { name: 'Bob', id: 'bob123@s.whatsapp.net' },
                { displayName: 'Alice Smith', id: '226297615757551@lid' },
            ]
        });

        await sendText(
            'group@g.us',
            '@Bob，@Bob! foo@Bob @Bobby；@Alice Smith。'
        );

        expect(mockService.sendMessage).toHaveBeenCalledWith(
            'group@g.us',
            '@bob123，@bob123! foo@Bob @Bobby；@226297615757551。',
            3, 60000,
            ['bob123@s.whatsapp.net', '226297615757551@lid']
        );
    });

    it('does not create real mentions for a non-group target', async () => {
        mockService.groupChats.set('person@s.whatsapp.net', {
            participants: [{ name: 'Bob', id: 'bob123@s.whatsapp.net' }]
        });

        await sendText('person@s.whatsapp.net', 'hello @Bob');

        expect(mockService.sendMessage).toHaveBeenCalledWith(
            'person@s.whatsapp.net',
            'hello @Bob',
            3, 60000,
            []
        );
    });

    it('concurrent sends release only their own lease handles', async () => {
        let resolveFirst;
        let resolveSecond;
        const firstSend = new Promise(resolve => { resolveFirst = resolve; });
        const secondSend = new Promise(resolve => { resolveSecond = resolve; });
        const releaseFirst = jest.fn();
        const releaseSecond = jest.fn();
        ensureConnectedWithLeaseMock
            .mockResolvedValueOnce({ service: mockService, leaseId: 'lease-first', release: releaseFirst })
            .mockResolvedValueOnce({ service: mockService, leaseId: 'lease-second', release: releaseSecond });
        mockService.sendMessage
            .mockImplementationOnce(() => firstSend)
            .mockImplementationOnce(() => secondSend);

        const first = sendText('group@g.us', 'first');
        const second = sendText('group@g.us', 'second');
        await Promise.resolve();
        await Promise.resolve();

        resolveFirst({ status: 1 });
        await first;
        expect(releaseFirst).toHaveBeenCalledTimes(1);
        expect(releaseSecond).not.toHaveBeenCalled();

        resolveSecond({ status: 1 });
        await second;
        expect(releaseSecond).toHaveBeenCalledTimes(1);
    });

    it('leaves unknown @mentions as-is without throwing', async () => {
        await sendText('group@g.us', 'hey @unknown');
        expect(mockService.sendMessage).toHaveBeenCalledWith('group@g.us', 'hey @unknown', 3, 60000, []);
    });
});
