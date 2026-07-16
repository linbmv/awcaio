import { jest } from '@jest/globals';

// P1-2 穿透式签名测试：防止适配器与底层 sendMessage 签名再次漂移。
// 底层真实签名：sendMessage(to, message, maxRetries, timeoutMs, mentionedJids)

async function loadAdapter(service) {
  let leaseSequence = 0;
  const leaseHandles = [];
  const ensureConnectedWithLease = jest.fn(async () => {
    const leaseId = `adapter-lease-${++leaseSequence}`;
    const handle = {
      service,
      leaseId,
      release: jest.fn(),
    };
    leaseHandles.push(handle);
    return handle;
  });
  const disconnect = jest.fn(async () => {});
  jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
    ensureConnectedWithLease,
    disconnect,
    getConnectionStatus: jest.fn(() => ({ connected: true })),
  }));
  const module = await import(`../../../backend/messaging/adapters/baileys-adapter.js?adapter=${Date.now()}-${Math.random()}`);
  return {
    adapter: new module.BaileysAdapter(),
    disconnect,
    ensureConnectedWithLease,
    leaseHandles,
  };
}

describe('BaileysAdapter.sendMessage 签名翻译（审计 C4）', () => {
  afterEach(() => {
    jest.resetModules();
  });

  it('将 (to, {text}, {mentions}) 翻译为底层 (to, 文本, 数字, 数字, mentionedJids)', async () => {
    const sendMessage = jest.fn(async () => ({ key: { id: 'msg-1' } }));
    const { adapter, leaseHandles } = await loadAdapter({ sendMessage });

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
    expect(leaseHandles[0].release).toHaveBeenCalledTimes(1);
  });

  it('支持直接传入字符串文本，无 mentions 时传空数组', async () => {
    const sendMessage = jest.fn(async () => ({ key: { id: 'msg-2' } }));
    const { adapter, leaseHandles } = await loadAdapter({ sendMessage });

    await adapter.sendMessage('456@s.whatsapp.net', 'hello');

    const [to, message, maxRetries, timeoutMs, mentionedJids] = sendMessage.mock.calls[0];
    expect(to).toBe('456@s.whatsapp.net');
    expect(message).toBe('hello');
    expect(maxRetries).toBe(3);
    expect(timeoutMs).toBe(60000);
    expect(mentionedJids).toEqual([]);
    expect(leaseHandles[0].release).toHaveBeenCalledTimes(1);
  });

  it('透传 options.maxRetries / options.timeoutMs 覆盖默认值', async () => {
    const sendMessage = jest.fn(async () => ({}));
    const { adapter } = await loadAdapter({ sendMessage });

    await adapter.sendMessage('789@g.us', { text: 'x' }, { maxRetries: 5, timeoutMs: 1234 });

    const [, , maxRetries, timeoutMs] = sendMessage.mock.calls[0];
    expect(maxRetries).toBe(5);
    expect(timeoutMs).toBe(1234);
  });

  it('sendMessage 失败时仍只释放本次操作 lease', async () => {
    const sendMessage = jest.fn(async () => { throw new Error('send failed'); });
    const { adapter, leaseHandles } = await loadAdapter({ sendMessage });

    await expect(adapter.sendMessage('123@g.us', 'hello')).rejects.toThrow('send failed');

    expect(leaseHandles).toHaveLength(1);
    expect(leaseHandles[0].release).toHaveBeenCalledTimes(1);
  });

  it('connect 并发/重复调用只保留一个长期 handle，disconnect 先释放它', async () => {
    const service = { sendMessage: jest.fn() };
    const { adapter, disconnect, ensureConnectedWithLease, leaseHandles } = await loadAdapter(service);

    await expect(Promise.all([adapter.connect(), adapter.connect()])).resolves.toEqual([service, service]);
    await expect(adapter.connect()).resolves.toBe(service);

    expect(ensureConnectedWithLease).toHaveBeenCalledTimes(1);
    expect(ensureConnectedWithLease).toHaveBeenCalledWith(false, {
      reason: 'message-bus-adapter',
      ttlMs: 0,
    });
    expect(leaseHandles[0].release).not.toHaveBeenCalled();

    await adapter.disconnect();
    expect(leaseHandles[0].release).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledWith({ reason: 'message-bus-adapter' });
    expect(leaseHandles[0].release.mock.invocationCallOrder[0])
      .toBeLessThan(disconnect.mock.invocationCallOrder[0]);
  });

  it('外部断开后 connect 丢弃陈旧 handle 并重新建连', async () => {
    let connected = true;
    const service = {
      isConnected: jest.fn(() => connected),
      sendMessage: jest.fn(),
    };
    const { adapter, ensureConnectedWithLease, leaseHandles } = await loadAdapter(service);

    await adapter.connect();
    connected = false;
    await adapter.connect();

    expect(ensureConnectedWithLease).toHaveBeenCalledTimes(2);
    expect(leaseHandles[0].release).toHaveBeenCalledTimes(1);
    expect(leaseHandles[1].release).not.toHaveBeenCalled();
  });

  it('fetchMessages/getGroupMembers 均在 finally 释放各自 handle', async () => {
    const service = {
      fetchMessages: jest.fn(async () => ['message']),
      getGroupMembers: jest.fn(async () => ['member']),
    };
    const { adapter, leaseHandles } = await loadAdapter(service);

    await expect(adapter.fetchMessages('123@g.us', 10, 'last-id')).resolves.toEqual(['message']);
    await expect(adapter.getGroupMembers('123@g.us', { refresh: true })).resolves.toEqual(['member']);

    expect(service.fetchMessages).toHaveBeenCalledWith('123@g.us', 10, 'last-id');
    expect(service.getGroupMembers).toHaveBeenCalledWith('123@g.us', { refresh: true });
    expect(leaseHandles).toHaveLength(2);
    expect(leaseHandles[0].release).toHaveBeenCalledTimes(1);
    expect(leaseHandles[1].release).toHaveBeenCalledTimes(1);
  });

  it('并发短操作完成时不会释放另一操作的 handle', async () => {
    let resolveFirst;
    let resolveSecond;
    const service = {
      fetchMessages: jest.fn()
        .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
        .mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve; })),
    };
    const { adapter, leaseHandles } = await loadAdapter(service);

    const first = adapter.fetchMessages('first@g.us');
    const second = adapter.fetchMessages('second@g.us');
    await Promise.resolve();
    await Promise.resolve();

    resolveFirst(['first']);
    await first;
    expect(leaseHandles[0].release).toHaveBeenCalledTimes(1);
    expect(leaseHandles[1].release).not.toHaveBeenCalled();

    resolveSecond(['second']);
    await second;
    expect(leaseHandles[1].release).toHaveBeenCalledTimes(1);
  });
});
