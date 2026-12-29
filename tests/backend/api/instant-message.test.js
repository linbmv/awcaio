import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';

const sendTextMock = jest.fn();
const loggerMock = {
  info: jest.fn(),
  error: jest.fn(),
};

jest.unstable_mockModule('../../../api/_lib/message-sender.js', () => ({
  sendText: sendTextMock,
  sendMedia: jest.fn(),
}));

jest.unstable_mockModule('../../../backend/observability/logger/enhanced.js', () => ({
  default: loggerMock,
}));

const { default: router } = await import('../../../api/instant-message.js');

function createApp() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/instant-message', router);
  return app;
}

function notReadyError(message = 'WhatsApp not ready') {
  const error = new Error(message);
  error.code = 'WHATSAPP_NOT_READY_FOR_SEND';
  error.phase = 'disconnected';
  return error;
}

function unknownDeliveryError(code = 'DELIVERY_STATUS_UNKNOWN') {
  const error = new Error(code === 'DELIVERY_NOT_CONFIRMED'
    ? 'WhatsApp 未返回消息 key'
    : '实际投递状态未知');
  error.code = code;
  error.deliveryStatus = code === 'DELIVERY_NOT_CONFIRMED' ? 'unconfirmed' : 'unknown';
  error.retryable = false;
  return error;
}

describe('POST /api/instant-message/send-instant-message', () => {
  let app;

  beforeEach(() => {
    app = createApp();
    jest.clearAllMocks();
    sendTextMock.mockReset();
  });

  test('全部成功返回统一 success DTO', async () => {
    sendTextMock
      .mockResolvedValueOnce({ key: { id: 'msg-1' } })
      .mockResolvedValueOnce({ key: { id: 'msg-2' } });

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['120363000000000001@g.us', '8613800000000@s.whatsapp.net'],
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      status: 'success',
      summary: { total: 2, succeeded: 2, failed: 0 },
      results: [
        {
          recipient: '120363000000000001@g.us',
          success: true,
          result: { key: { id: 'msg-1' } },
        },
        {
          recipient: '8613800000000@s.whatsapp.net',
          success: true,
          result: { key: { id: 'msg-2' } },
        },
      ],
    });
  });

  test('部分成功返回 207 且 success 为 false', async () => {
    sendTextMock
      .mockResolvedValueOnce({ key: { id: 'msg-1' } })
      .mockRejectedValueOnce(new Error('delivery rejected'));

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['120363000000000001@g.us', '120363000000000002@g.us'],
      });

    expect(response.status).toBe(207);
    expect(response.body).toEqual({
      success: false,
      status: 'partial',
      code: 'PARTIAL_DELIVERY',
      error: '1/2 个接收者发送失败',
      summary: { total: 2, succeeded: 1, failed: 1 },
      results: [
        {
          recipient: '120363000000000001@g.us',
          success: true,
          result: { key: { id: 'msg-1' } },
        },
        {
          recipient: '120363000000000002@g.us',
          success: false,
          code: 'DELIVERY_FAILED',
          error: 'delivery rejected',
        },
      ],
    });
  });

  test('一个成功加一个未就绪仍返回 207，而不是 503', async () => {
    sendTextMock
      .mockResolvedValueOnce({ key: { id: 'msg-1' } })
      .mockRejectedValueOnce(notReadyError());

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['120363000000000001@g.us', '120363000000000002@g.us'],
      });

    expect(response.status).toBe(207);
    expect(response.body).toEqual(expect.objectContaining({
      success: false,
      status: 'partial',
      code: 'PARTIAL_DELIVERY',
      summary: { total: 2, succeeded: 1, failed: 1 },
    }));
  });

  test('全部普通失败返回 502，绝不误报 success', async () => {
    sendTextMock.mockRejectedValue(new Error('downstream failed'));

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['120363000000000001@g.us', '120363000000000002@g.us'],
      });

    expect(response.status).toBe(502);
    expect(response.body).toEqual(expect.objectContaining({
      success: false,
      status: 'failed',
      code: 'DELIVERY_FAILED',
      summary: { total: 2, succeeded: 0, failed: 2 },
    }));
    expect(response.body.results).toEqual([
      expect.objectContaining({ success: false, code: 'DELIVERY_FAILED' }),
      expect.objectContaining({ success: false, code: 'DELIVERY_FAILED' }),
    ]);
  });

  test('全部 WHATSAPP_NOT_READY_FOR_SEND 返回 503', async () => {
    sendTextMock.mockRejectedValue(notReadyError());

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['120363000000000001@g.us', '120363000000000002@g.us'],
      });

    expect(response.status).toBe(503);
    expect(response.body).toEqual(expect.objectContaining({
      success: false,
      status: 'failed',
      code: 'WHATSAPP_NOT_READY_FOR_SEND',
      summary: { total: 2, succeeded: 0, failed: 2 },
    }));
    expect(response.body.results).toEqual([
      expect.objectContaining({ code: 'WHATSAPP_NOT_READY_FOR_SEND', phase: 'disconnected' }),
      expect.objectContaining({ code: 'WHATSAPP_NOT_READY_FOR_SEND', phase: 'disconnected' }),
    ]);
  });

  test('全失败且混合未就绪与普通错误时返回 502', async () => {
    sendTextMock
      .mockRejectedValueOnce(notReadyError())
      .mockRejectedValueOnce(new Error('delivery rejected'));

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['120363000000000001@g.us', '120363000000000002@g.us'],
      });

    expect(response.status).toBe(502);
    expect(response.body).toEqual(expect.objectContaining({
      success: false,
      status: 'failed',
      code: 'DELIVERY_FAILED',
      summary: { total: 2, succeeded: 0, failed: 2 },
    }));
  });

  test.each([
    'DELIVERY_STATUS_UNKNOWN',
    'DELIVERY_NOT_CONFIRMED',
  ])('全部 %s 时保留未知投递语义且禁止暗示安全重试', async (code) => {
    sendTextMock.mockRejectedValue(unknownDeliveryError(code));

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['120363000000000001@g.us'],
      });

    expect(response.status).toBe(502);
    expect(response.body).toEqual(expect.objectContaining({
      success: false,
      status: 'failed',
      code,
      deliveryUnknown: true,
      unknownCount: 1,
      retryable: false,
      summary: { total: 1, succeeded: 0, failed: 1 },
    }));
    expect(response.body.error).toContain('避免立即重试');
    expect(response.body.results).toEqual([
      expect.objectContaining({
        code,
        deliveryUnknown: true,
        retryable: false,
      }),
    ]);
  });

  test('部分成功含未知投递时返回 207 并在顶层标记未知', async () => {
    sendTextMock
      .mockResolvedValueOnce({ key: { id: 'confirmed' } })
      .mockRejectedValueOnce(unknownDeliveryError());

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['120363000000000001@g.us', '120363000000000002@g.us'],
      });

    expect(response.status).toBe(207);
    expect(response.body).toEqual(expect.objectContaining({
      status: 'partial',
      code: 'PARTIAL_DELIVERY',
      deliveryUnknown: true,
      unknownCount: 1,
      retryable: false,
      summary: { total: 2, succeeded: 1, failed: 1 },
    }));
  });

  test('两种 unknown code 混合时顶层仍为 DELIVERY_STATUS_UNKNOWN', async () => {
    sendTextMock
      .mockRejectedValueOnce(unknownDeliveryError('DELIVERY_STATUS_UNKNOWN'))
      .mockRejectedValueOnce(unknownDeliveryError('DELIVERY_NOT_CONFIRMED'));

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['120363000000000001@g.us', '120363000000000002@g.us'],
      });

    expect(response.status).toBe(502);
    expect(response.body).toEqual(expect.objectContaining({
      code: 'DELIVERY_STATUS_UNKNOWN',
      deliveryUnknown: true,
      unknownCount: 2,
      retryable: false,
    }));
  });

  test('全部失败混合确认失败与 unknown 时顶层禁止自动重试', async () => {
    sendTextMock
      .mockRejectedValueOnce(new Error('confirmed failure'))
      .mockRejectedValueOnce(unknownDeliveryError());

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['120363000000000001@g.us', '120363000000000002@g.us'],
      });

    expect(response.status).toBe(502);
    expect(response.body).toEqual(expect.objectContaining({
      code: 'DELIVERY_STATUS_UNKNOWN',
      deliveryUnknown: true,
      unknownCount: 1,
      retryable: false,
      summary: { total: 2, succeeded: 0, failed: 2 },
    }));
    expect(response.body.error).toContain('另有 1 个确认失败');
  });

  test('partial 同时含确认失败与 unknown 时分别统计', async () => {
    sendTextMock
      .mockResolvedValueOnce({ key: { id: 'confirmed' } })
      .mockRejectedValueOnce(new Error('confirmed failure'))
      .mockRejectedValueOnce(unknownDeliveryError());

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: [
          '120363000000000001@g.us',
          '120363000000000002@g.us',
          '120363000000000003@g.us',
        ],
      });

    expect(response.status).toBe(207);
    expect(response.body).toEqual(expect.objectContaining({
      status: 'partial',
      unknownCount: 1,
      retryable: false,
      summary: { total: 3, succeeded: 1, failed: 2 },
    }));
    expect(response.body.error).toContain('另有 1 个确认失败');
  });

  test('排队截止前未开始发送时保留可安全重试的 not_sent 语义', async () => {
    const error = new Error('消息在队列中等待超时，尚未开始投递');
    error.code = 'SEND_QUEUE_DEADLINE_EXCEEDED';
    error.deliveryStatus = 'not_sent';
    error.safeToRetry = true;
    error.retryable = true;
    sendTextMock.mockRejectedValue(error);

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['120363000000000001@g.us'],
      });

    expect(response.status).toBe(502);
    expect(response.body).toEqual(expect.objectContaining({
      status: 'failed',
      code: 'SEND_QUEUE_DEADLINE_EXCEEDED',
      summary: { total: 1, succeeded: 0, failed: 1 },
    }));
    expect(response.body).not.toHaveProperty('deliveryUnknown');
    expect(response.body.results).toEqual([
      expect.objectContaining({
        code: 'SEND_QUEUE_DEADLINE_EXCEEDED',
        deliveryStatus: 'not_sent',
        retryable: true,
      }),
    ]);
  });

  test('接收者 trim 后去重，且保留稳定顺序', async () => {
    sendTextMock.mockResolvedValue({ key: { id: 'msg' } });

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: [
          ' 120363000000000001@g.us ',
          '120363000000000001@g.us',
          ' 8613800000000@s.whatsapp.net ',
        ],
      });

    expect(response.status).toBe(200);
    expect(response.body.summary).toEqual({ total: 2, succeeded: 2, failed: 0 });
    expect(sendTextMock).toHaveBeenNthCalledWith(1, '120363000000000001@g.us', '即时通知');
    expect(sendTextMock).toHaveBeenNthCalledWith(2, '8613800000000@s.whatsapp.net', '即时通知');
  });

  test('LID 是合法接收者', async () => {
    sendTextMock.mockResolvedValue({ key: { id: 'lid-msg' } });

    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['226297615757551@lid'],
      });

    expect(response.status).toBe(200);
    expect(sendTextMock).toHaveBeenCalledWith('226297615757551@lid', '即时通知');
  });

  test('接收者上限为 20，超限时在发送前拒绝', async () => {
    sendTextMock.mockResolvedValue({ key: { id: 'msg' } });
    const twentyRecipients = Array.from(
      { length: 20 },
      (_, index) => `12036300000000${String(index).padStart(4, '0')}@g.us`,
    );

    const accepted = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({ content: '即时通知', recipients: twentyRecipients });

    expect(accepted.status).toBe(200);
    expect(accepted.body.summary.total).toBe(20);
    expect(sendTextMock).toHaveBeenCalledTimes(20);

    sendTextMock.mockClear();
    const rejected = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: [...twentyRecipients, '120363000000009999@g.us'],
      });

    expect(rejected.status).toBe(400);
    expect(rejected.body).toEqual(expect.objectContaining({
      success: false,
      status: 'failed',
      code: 'INSTANT_MESSAGE_VALIDATION_FAILED',
      details: expect.arrayContaining([
        expect.objectContaining({ code: 'RECIPIENT_LIMIT_EXCEEDED' }),
      ]),
    }));
    expect(sendTextMock).not.toHaveBeenCalled();
  });

  test('拒绝接收者环境变量占位符，并在完整验证后才发送', async () => {
    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '即时通知',
        recipients: ['120363000000000001@g.us', '${WHATSAPP_GROUP_1}'],
      });

    expect(response.status).toBe(400);
    expect(response.body).toEqual(expect.objectContaining({
      success: false,
      status: 'failed',
      code: 'INSTANT_MESSAGE_VALIDATION_FAILED',
      details: expect.arrayContaining([
        expect.objectContaining({ path: 'recipients[1]', code: 'INVALID_RECIPIENT' }),
      ]),
    }));
    expect(sendTextMock).not.toHaveBeenCalled();
  });

  test.each([
    ['content 非字符串', 123, 'INVALID_CONTENT'],
    ['content 全空白', '  \n ', 'INVALID_CONTENT'],
    ['content 超过 60000 字符', 'x'.repeat(60_001), 'CONTENT_TOO_LONG'],
  ])('拒绝%s', async (_label, content, detailCode) => {
    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({ content, recipients: ['120363000000000001@g.us'] });

    expect(response.status).toBe(400);
    expect(response.body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'content', code: detailCode }),
    ]));
    expect(sendTextMock).not.toHaveBeenCalled();
  });

  test('拒绝消息内未渲染的模板占位符', async () => {
    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '今日读经：{READING}',
        recipients: ['120363000000000001@g.us'],
      });

    expect(response.status).toBe(400);
    expect(response.body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'content', code: 'UNRENDERED_PLACEHOLDER' }),
    ]));
    expect(sendTextMock).not.toHaveBeenCalled();
  });

  test('拒绝消息内未解析的环境变量占位符', async () => {
    const response = await request(app)
      .post('/api/instant-message/send-instant-message')
      .send({
        content: '发送到 ${WHATSAPP_GROUP_1}',
        recipients: ['120363000000000001@g.us'],
      });

    expect(response.status).toBe(400);
    expect(response.body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'content', code: 'UNRENDERED_PLACEHOLDER' }),
    ]));
    expect(sendTextMock).not.toHaveBeenCalled();
  });
});
