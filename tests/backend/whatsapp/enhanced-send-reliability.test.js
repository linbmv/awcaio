import { jest } from '@jest/globals';

const refreshConnectionActivityMock = jest.fn();

jest.unstable_mockModule('baileys', () => ({
  default: {},
  makeWASocket: jest.fn(),
  Browsers: {},
  DisconnectReason: {
    loggedOut: 401,
    forbidden: 403,
    badSession: 500,
    connectionClosed: 428,
    connectionReplaced: 440,
  },
  useMultiFileAuthState: jest.fn(),
  jidNormalizedUser: jest.fn(value => value),
  proto: {},
  getContentType: jest.fn(),
  toBuffer: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/local-db.js', () => ({
  db: {},
  default: { db: {} },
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

jest.unstable_mockModule('../../../backend/services/whatsapp/connection-enhanced.js', () => ({
  refreshConnectionActivity: refreshConnectionActivityMock,
}));

jest.unstable_mockModule('../../../backend/services/whatsapp/group-members.js', () => ({
  resolvePreferredGroupMemberSnapshot: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/service-registry.js', () => ({
  registry: { get: jest.fn(() => null) },
}));

jest.unstable_mockModule('../../../backend/messaging/message-bus.js', () => ({
  BusEvents: {
    MESSAGE_RECEIVED: 'message.received',
    MESSAGE_EDITED: 'message.edited',
    CHECKIN_DETECTED: 'checkin.detected',
  },
  messageBus: { emit: jest.fn(), on: jest.fn(), off: jest.fn() },
}));

jest.unstable_mockModule('../../../backend/domain/checkin/recompute-service.js', () => ({
  resolveOperationalDayWindow: jest.fn(),
  shiftOperationalDate: jest.fn(),
  recomputeUserStateFromRecordChange: jest.fn(),
}));

const { default: service } = await import(`../../../api/whatsapp-enhanced.js?send-reliability=${Date.now()}`);

describe('whatsapp-enhanced direct delivery reliability', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    service.isReady = true;
    service.sock = { sendMessage: jest.fn() };
    service.sendQueue = [];
    service.isProcessingQueue = false;
    service.maxSendQueueSize = 500;
    jest.spyOn(service, 'sleep').mockResolvedValue();
    jest.spyOn(service, 'reconnect').mockResolvedValue();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('仅非空 result.key.id 存在时确认成功', async () => {
    const result = { key: { id: 'message-1' }, messageTimestamp: 123 };
    service.sock.sendMessage.mockResolvedValue(result);

    await expect(service._sendMessageDirect(
      '120363000000000001@g.us',
      'hello',
      3,
      1000,
    )).resolves.toBe(result);

    expect(service.sock.sendMessage).toHaveBeenCalledTimes(1);
    expect(refreshConnectionActivityMock).toHaveBeenCalledWith('send-message-direct');
  });

  test('resolve 但缺少 result.key 时抛 DELIVERY_NOT_CONFIRMED 且不重试', async () => {
    service.sock.sendMessage.mockResolvedValue({ status: 'accepted-without-key' });

    await expect(service._sendMessageDirect(
      '120363000000000001@g.us',
      'hello',
      3,
      1000,
    )).rejects.toMatchObject({
      code: 'DELIVERY_NOT_CONFIRMED',
      deliveryStatus: 'unconfirmed',
      retryable: false,
    });

    expect(service.sock.sendMessage).toHaveBeenCalledTimes(1);
    expect(service.reconnect).not.toHaveBeenCalled();
    expect(refreshConnectionActivityMock).not.toHaveBeenCalled();
  });

  test.each([
    [{ key: {} }, '空 key'],
    [{ key: { id: '' } }, '空 key.id'],
    [{ key: { id: '   ' } }, '全空白 key.id'],
  ])('%s 不会被误判为发送成功（%s）', async (result) => {
    service.sock.sendMessage.mockResolvedValue(result);

    await expect(service._sendMessageDirect(
      '120363000000000001@g.us',
      'hello',
      3,
      1000,
    )).rejects.toMatchObject({
      code: 'DELIVERY_NOT_CONFIRMED',
      deliveryStatus: 'unconfirmed',
    });

    expect(service.sock.sendMessage).toHaveBeenCalledTimes(1);
    expect(refreshConnectionActivityMock).not.toHaveBeenCalled();
  });

  test.each([
    ['maxRetries 为 0', 0, 1000, 'maxRetries'],
    ['maxRetries 为小数', 1.5, 1000, 'maxRetries'],
    ['timeoutMs 为 0', 1, 0, 'timeoutMs'],
    ['timeoutMs 为 Infinity', 1, Infinity, 'timeoutMs'],
    ['timeoutMs 为 NaN', 1, Number.NaN, 'timeoutMs'],
  ])('sendMessage 在入队前拒绝无效参数：%s', async (_label, maxRetries, timeoutMs, path) => {
    await expect(service.sendMessage(
      '120363000000000001@g.us',
      'hello',
      maxRetries,
      timeoutMs,
    )).rejects.toMatchObject({
      code: 'INVALID_SEND_OPTIONS',
      deliveryStatus: 'not_sent',
      details: expect.arrayContaining([
        expect.objectContaining({ path }),
      ]),
    });

    expect(service.sendQueue).toHaveLength(0);
    expect(service.sock.sendMessage).not.toHaveBeenCalled();
  });

  test('direct send 也会在接触 socket 前拒绝无效参数', async () => {
    await expect(service._sendMessageDirect(
      '120363000000000001@g.us',
      'hello',
      -1,
      Number.NaN,
    )).rejects.toMatchObject({
      code: 'INVALID_SEND_OPTIONS',
      deliveryStatus: 'not_sent',
      safeToRetry: false,
      details: [
        expect.objectContaining({ path: 'maxRetries' }),
        expect.objectContaining({ path: 'timeoutMs' }),
      ],
    });

    expect(service.sock.sendMessage).not.toHaveBeenCalled();
  });

  test('未连接与队列满均明确标记为尚未投递且可安全重试', async () => {
    service.isReady = false;
    await expect(service.sendMessage('120363000000000001@g.us', 'hello')).rejects.toMatchObject({
      code: 'WHATSAPP_NOT_CONNECTED',
      deliveryStatus: 'not_sent',
      safeToRetry: true,
      retryable: true,
    });

    service.isReady = true;
    service.maxSendQueueSize = 1;
    service.isProcessingQueue = true;
    service.sendQueue.push({ state: 'queued' });
    await expect(service.sendMessage('120363000000000002@g.us', 'hello')).rejects.toMatchObject({
      code: 'SEND_QUEUE_FULL',
      deliveryStatus: 'not_sent',
      safeToRetry: true,
      retryable: true,
    });
    expect(service.sendQueue).toHaveLength(1);
    expect(service.sock.sendMessage).not.toHaveBeenCalled();
  });

  test('本地等待超时返回 DELIVERY_STATUS_UNKNOWN，底层 late rejection 被消费且绝不重试', async () => {
    jest.useFakeTimers();
    let rejectUnderlying;
    service.sock.sendMessage.mockReturnValue(new Promise((_, reject) => {
      rejectUnderlying = reject;
    }));

    const sendPromise = service._sendMessageDirect(
      '120363000000000001@g.us',
      'hello',
      3,
      50,
    );
    const rejection = expect(sendPromise).rejects.toMatchObject({
      code: 'DELIVERY_STATUS_UNKNOWN',
      deliveryStatus: 'unknown',
      retryable: false,
    });

    await jest.advanceTimersByTimeAsync(50);
    await rejection;

    expect(service.sock.sendMessage).toHaveBeenCalledTimes(1);
    expect(service.reconnect).not.toHaveBeenCalled();
    expect(service.sleep).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);

    rejectUnderlying(new Error('late socket rejection'));
    await Promise.resolve();
    await Promise.resolve();
  });

  test('sock.sendMessage 同步抛出的可恢复连接错误在重连后按上限重试', async () => {
    const connectionError = new Error('Connection Closed');
    connectionError.code = 'CONNECTION_CLOSED';
    service.sock.sendMessage
      .mockImplementationOnce(() => {
        throw connectionError;
      })
      .mockResolvedValueOnce({ key: { id: 'message-after-reconnect' } });

    await expect(service._sendMessageDirect(
      '120363000000000001@g.us',
      'hello',
      3,
      1000,
    )).resolves.toMatchObject({ key: { id: 'message-after-reconnect' } });

    expect(service.sock.sendMessage).toHaveBeenCalledTimes(2);
    expect(service.reconnect).toHaveBeenCalledTimes(1);
    expect(service.sleep).toHaveBeenCalledTimes(1);
  });

  test('异步连接拒绝无法证明未投递，返回 DELIVERY_STATUS_UNKNOWN 且不重试', async () => {
    const connectionError = new Error('Connection Closed');
    connectionError.code = 'CONNECTION_CLOSED';
    service.sock.sendMessage.mockRejectedValue(connectionError);

    await expect(service._sendMessageDirect(
      '120363000000000001@g.us',
      'hello',
      3,
      1000,
    )).rejects.toMatchObject({
      code: 'DELIVERY_STATUS_UNKNOWN',
      deliveryStatus: 'unknown',
      retryable: false,
      cause: connectionError,
    });

    expect(service.sock.sendMessage).toHaveBeenCalledTimes(1);
    expect(service.reconnect).not.toHaveBeenCalled();
    expect(service.sleep).not.toHaveBeenCalled();
  });

  test('非连接错误立即抛出且不重试', async () => {
    const invalidRecipient = new Error('invalid recipient');
    invalidRecipient.code = 'INVALID_RECIPIENT';
    service.sock.sendMessage.mockRejectedValue(invalidRecipient);

    await expect(service._sendMessageDirect(
      'invalid@g.us',
      'hello',
      3,
      1000,
    )).rejects.toBe(invalidRecipient);

    expect(service.sock.sendMessage).toHaveBeenCalledTimes(1);
    expect(service.reconnect).not.toHaveBeenCalled();
    expect(service.sleep).not.toHaveBeenCalled();
  });

  test.each([
    '226297615757551@lid',
    '8613800000000@s.whatsapp.net',
  ])('目标身份 %s 与 LID/JID mentions 原样进入 Baileys options', async (target) => {
    const mentions = [
      '226297615757551@lid',
      '8613800000000@s.whatsapp.net',
    ];
    service.sock.sendMessage.mockResolvedValue({ key: { id: `message-${target}` } });

    await service._sendMessageDirect(target, 'hello', 1, 1000, mentions);

    expect(service.sock.sendMessage).toHaveBeenCalledWith(target, {
      text: 'hello',
      mentions,
    });
    expect(service.sock.sendMessage.mock.calls[0][1].mentions).toBe(mentions);
  });

  test('队列限速 sleep 首次异常后恢复 flag、继续后续任务且不产生未处理 rejection', async () => {
    const sleepError = new Error('rate-limit sleep failed');
    service.sleep.mockRejectedValueOnce(sleepError).mockResolvedValue();
    const directSendSpy = jest.spyOn(service, '_sendMessageDirect')
      .mockResolvedValueOnce({ key: { id: 'queued-1' } })
      .mockResolvedValueOnce({ key: { id: 'queued-2' } });

    const first = service.sendMessage('first@g.us', 'first');
    const second = service.sendMessage('second@g.us', 'second');
    let deadlineId;
    const deadline = new Promise((_, reject) => {
      deadlineId = setTimeout(() => reject(new Error('second queued task remained stuck')), 250);
    });

    try {
      await expect(Promise.race([
        Promise.all([first, second]),
        deadline,
      ])).resolves.toEqual([
        { key: { id: 'queued-1' } },
        { key: { id: 'queued-2' } },
      ]);
    } finally {
      clearTimeout(deadlineId);
    }

    expect(directSendSpy).toHaveBeenCalledTimes(2);
    expect(service.sendQueue).toHaveLength(0);
    expect(service.isProcessingQueue).toBe(false);
  });

  test('被前序任务阻塞的排队任务到期后移出队列且以后绝不发送', async () => {
    jest.useFakeTimers();
    let finishFirst;
    const firstResult = { key: { id: 'first-finished' } };
    const directSendSpy = jest.spyOn(service, '_sendMessageDirect')
      .mockImplementationOnce(() => new Promise(resolve => {
        finishFirst = resolve;
      }))
      .mockResolvedValueOnce({ key: { id: 'must-not-send' } });

    const first = service.sendMessage('first@g.us', 'first', 1, 1000);
    const expired = service.sendMessage('expired@g.us', 'expired', 1, 50);
    const expiredRejection = expect(expired).rejects.toMatchObject({
      code: 'SEND_QUEUE_DEADLINE_EXCEEDED',
      deliveryStatus: 'not_sent',
      safeToRetry: true,
      retryable: true,
    });

    await jest.advanceTimersByTimeAsync(50);
    await expiredRejection;

    expect(service.sendQueue).toHaveLength(0);
    expect(directSendSpy).toHaveBeenCalledTimes(1);

    finishFirst(firstResult);
    await expect(first).resolves.toBe(firstResult);
    await Promise.resolve();
    await Promise.resolve();

    expect(directSendSpy).toHaveBeenCalledTimes(1);
    expect(directSendSpy).not.toHaveBeenCalledWith(
      'expired@g.us',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(service.sendQueue).toHaveLength(0);
    expect(service.isProcessingQueue).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('任务开始处理时只把端到端 deadline 的剩余预算传给 direct send', async () => {
    jest.useFakeTimers();
    let finishFirst;
    const directSendSpy = jest.spyOn(service, '_sendMessageDirect')
      .mockImplementationOnce(() => new Promise(resolve => {
        finishFirst = resolve;
      }))
      .mockResolvedValueOnce({ key: { id: 'second-finished' } });

    const first = service.sendMessage('first@g.us', 'first', 1, 1000);
    const second = service.sendMessage('second@g.us', 'second', 1, 100);

    await jest.advanceTimersByTimeAsync(40);
    finishFirst({ key: { id: 'first-finished' } });
    await expect(Promise.all([first, second])).resolves.toEqual([
      { key: { id: 'first-finished' } },
      { key: { id: 'second-finished' } },
    ]);

    const secondBudgetMs = directSendSpy.mock.calls[1][3];
    expect(secondBudgetMs).toBeGreaterThan(0);
    expect(secondBudgetMs).toBeLessThanOrEqual(60);
    expect(secondBudgetMs).toBeLessThan(100);
  });

  test('非法 MAX_SEND_QUEUE_SIZE 环境变量安全回退到默认上限', async () => {
    const previousValue = process.env.MAX_SEND_QUEUE_SIZE;
    process.env.MAX_SEND_QUEUE_SIZE = 'not-a-positive-integer';

    try {
      const { default: invalidEnvService } = await import(
        `../../../api/whatsapp-enhanced.js?invalid-send-queue-env=${Date.now()}-${Math.random()}`
      );
      expect(invalidEnvService.maxSendQueueSize).toBe(500);
    } finally {
      if (previousValue === undefined) {
        delete process.env.MAX_SEND_QUEUE_SIZE;
      } else {
        process.env.MAX_SEND_QUEUE_SIZE = previousValue;
      }
    }
  });

  test('媒体走同一队列：document content 原样交给 sock', async () => {
    const result = { key: { id: 'media-doc-1' } };
    service.sock.sendMessage.mockResolvedValue(result);
    const content = {
      document: Buffer.from('%PDF-1.4'),
      mimetype: 'application/pdf',
      fileName: '赦免、谦卑、爱.pdf',
    };
    await expect(service.sendMediaMessage('120363000000000001@g.us', content, 3, 5000))
      .resolves.toBe(result);
    expect(service.sock.sendMessage).toHaveBeenCalledTimes(1);
    expect(service.sock.sendMessage.mock.calls[0][1]).toBe(content);
  });

  test('媒体 audio content 原样交给 sock，缺 key.id 判未确认不重试', async () => {
    service.sock.sendMessage.mockResolvedValue({ status: 'no-key' });
    const content = {
      audio: Buffer.from('ID3'), mimetype: 'audio/mpeg', ptt: false, seconds: 285,
    };
    await expect(service.sendMediaMessage('120363000000000001@g.us', content, 3, 5000))
      .rejects.toMatchObject({ code: 'DELIVERY_NOT_CONFIRMED', retryable: false });
    expect(service.sock.sendMessage).toHaveBeenCalledTimes(1);
    expect(service.sock.sendMessage.mock.calls[0][1]).toBe(content);
  });

  test('媒体 content 同时含 document 与 audio 时确认未发送拒绝', async () => {
    await expect(service.sendMediaMessage('120363000000000001@g.us', {
      document: Buffer.from('%PDF-'), audio: Buffer.from('ID3'),
    }, 3, 5000)).rejects.toMatchObject({ code: 'INVALID_MEDIA_CONTENT' });
    expect(service.sock.sendMessage).not.toHaveBeenCalled();
  });
});
