import { jest } from '@jest/globals';

const mockService = {
    sendMessage: jest.fn().mockResolvedValue({ status: 1 }),
    isConnected: jest.fn().mockReturnValue(true),
    groupChats: new Map(),
    usernameToJidMap: new Map(),
};

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
    ensureConnected: jest.fn(async () => mockService)
}));

const { sendText } = await import('../../../api/_lib/message-sender.js');

beforeEach(() => {
    jest.clearAllMocks();
    mockService.isConnected.mockReturnValue(true);
    mockService.groupChats.clear();
    mockService.usernameToJidMap.clear();
});

describe('sendText', () => {
    it('sends plain message successfully', async () => {
        await sendText('group@g.us', 'hello');
        expect(mockService.sendMessage).toHaveBeenCalledWith('group@g.us', 'hello', 3, 60000, []);
    });

    it('throws WHATSAPP_NOT_READY_FOR_SEND when disconnected', async () => {
        mockService.isConnected.mockReturnValue(false);
        await expect(sendText('group@g.us', 'hi')).rejects.toMatchObject({
            code: 'WHATSAPP_NOT_READY_FOR_SEND'
        });
        expect(mockService.sendMessage).not.toHaveBeenCalled();
    });

    it('resolves @mention via usernameToJidMap', async () => {
        mockService.usernameToJidMap.set('alice', 'alice@s.whatsapp.net');
        await sendText('group@g.us', 'hi @alice');
        expect(mockService.sendMessage).toHaveBeenCalledWith(
            'group@g.us',
            'hi @alice',
            3, 60000,
            ['alice@s.whatsapp.net']
        );
    });

    it('resolves @mention via group participants when not in usernameToJidMap', async () => {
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

    it('leaves unknown @mentions as-is without throwing', async () => {
        await sendText('group@g.us', 'hey @unknown');
        expect(mockService.sendMessage).toHaveBeenCalledWith('group@g.us', 'hey @unknown', 3, 60000, []);
    });
});
