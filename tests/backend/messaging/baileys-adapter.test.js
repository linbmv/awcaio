import { jest } from '@jest/globals';

// P1-2 穿透式签名测试：防止适配器与底层 sendMessage 签名再次漂移。
// 底层真实签名：sendMessage(to, message, maxRetries, timeoutMs, mentionedJids)

async function loadAdapter(service) {
  jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
    getService: jest.fn(async () => service),
    ensureConnected: jest.fn(async () => service),
    disconnect: jest.fn(async () => {}),
    getConnectionStatus: jest.fn(() => ({ connected: true })),
  }));
  const module = await import(`../../../backend/messaging/adapters/baileys-adapter.js?adapter=${Date.now()}-${Math.random()}`);
  return new module.BaileysAdapter();
}

describe('BaileysAdapter.sendMessage 签名翻译（审计 C4）', () => {
  afterEach(() => {
    jest.resetModules();
  });

  it('将 (to, {text}, {mentions}) 翻译为底层 (to, 文本, 数字, 数字, mentionedJids)', async () => {
    const sendMessage = jest.fn(async () => ({ key: { id: 'msg-1' } }));
    const adapter = await loadAdapter({ sendMessage });

    const result = await adapter.sendMessage(
      '123@g.us',
      { text: 'hi' },
      { mentions: ['a@s.whatsapp.net'] },
    );

    expect(result).toEqual({ key: { id: 'msg-1' } });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [to, message, maxRetries, timeoutMs, mentionedJids] = sendMessage.mock.calls[0];
    expect(to).toBe('123@g.us');
    expect(message).toBe('hi'); // 必须是纯文本字符串，而非 payload 对象
    expect(typeof maxRetries).toBe('number');
    expect(typeof timeoutMs).toBe('number');
    expect(mentionedJids).toEqual(['a@s.whatsapp.net']);
  });

  it('支持直接传入字符串文本，无 mentions 时传空数组', async () => {
    const sendMessage = jest.fn(async () => ({ key: { id: 'msg-2' } }));
    const adapter = await loadAdapter({ sendMessage });

    await adapter.sendMessage('456@s.whatsapp.net', 'hello');

    const [to, message, maxRetries, timeoutMs, mentionedJids] = sendMessage.mock.calls[0];
    expect(to).toBe('456@s.whatsapp.net');
    expect(message).toBe('hello');
    expect(maxRetries).toBe(3);
    expect(timeoutMs).toBe(60000);
    expect(mentionedJids).toEqual([]);
  });

  it('透传 options.maxRetries / options.timeoutMs 覆盖默认值', async () => {
    const sendMessage = jest.fn(async () => ({}));
    const adapter = await loadAdapter({ sendMessage });

    await adapter.sendMessage('789@g.us', { text: 'x' }, { maxRetries: 5, timeoutMs: 1234 });

    const [, , maxRetries, timeoutMs] = sendMessage.mock.calls[0];
    expect(maxRetries).toBe(5);
    expect(timeoutMs).toBe(1234);
  });
});
