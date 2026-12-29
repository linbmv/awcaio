import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, symlinkSync, truncateSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const sendMediaMock = jest.fn();
jest.unstable_mockModule('../../../api/_lib/message-sender.js', () => ({
  sendText: jest.fn(),
  sendMedia: sendMediaMock,
}));
jest.unstable_mockModule('../../../backend/observability/logger/enhanced.js', () => ({
  default: { info: jest.fn(), error: jest.fn() },
}));

const outbox = mkdtempSync(path.join(tmpdir(), 'awcaio-outbox-'));
process.env.AWCAIO_MEDIA_OUTBOX_DIR = outbox;
mkdirSync(path.join(outbox, '2027-01-03'), { recursive: true });

const pdfBuffer = Buffer.from('%PDF-1.4 test');
const mp3Buffer = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 1)]);
writeFileSync(path.join(outbox, '2027-01-03', 'a.pdf'), pdfBuffer);
writeFileSync(path.join(outbox, '2027-01-03', 'a.mp3'), mp3Buffer);
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

const { default: router } = await import('../../../api/instant-message.js');
const { requireAdminAuth } = await import('../../../backend/middleware/auth.js');

function createApp(withAuth = false) {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  if (withAuth) app.use('/api/instant-message', requireAdminAuth, router);
  else app.use('/api/instant-message', router);
  return app;
}

const basePdf = {
  recipient: '120363000000000001@g.us',
  relativePath: '2027-01-03/a.pdf',
  mimetype: 'application/pdf',
  fileName: '赦免、谦卑、爱.pdf',
  sha256: sha(pdfBuffer),
  idempotencyKey: 'sunday-school:2027-01-03:test:pdf',
};

beforeEach(() => {
  sendMediaMock.mockReset();
});

describe('POST /api/instant-message/send-media', () => {
  test('PDF 成功：document content 构造正确', async () => {
    sendMediaMock.mockResolvedValue({ key: { id: 'media-1' } });
    const res = await request(createApp()).post('/api/instant-message/send-media').send(basePdf);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, messageId: 'media-1', duplicate: false });
    expect(sendMediaMock).toHaveBeenCalledWith(basePdf.recipient, {
      document: pdfBuffer, mimetype: 'application/pdf', fileName: '赦免、谦卑、爱.pdf',
    });
  });

  test('幂等重复：同 key 返回旧结果不重发', async () => {
    const res = await request(createApp()).post('/api/instant-message/send-media').send(basePdf);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ messageId: 'media-1', duplicate: true });
    expect(sendMediaMock).not.toHaveBeenCalled();
  });

  test('MP3 成功：audio content ptt=false 带 seconds', async () => {
    sendMediaMock.mockResolvedValue({ key: { id: 'media-2' } });
    const res = await request(createApp()).post('/api/instant-message/send-media').send({
      ...basePdf,
      relativePath: '2027-01-03/a.mp3',
      mimetype: 'audio/mpeg',
      fileName: '赦免、谦卑、爱.mp3',
      sha256: sha(mp3Buffer),
      seconds: 285,
      idempotencyKey: 'sunday-school:2027-01-03:test:mp3',
    });
    expect(res.status).toBe(200);
    expect(sendMediaMock).toHaveBeenCalledWith(basePdf.recipient, {
      audio: mp3Buffer, mimetype: 'audio/mpeg', ptt: false, seconds: 285,
    });
  });

  test('路径穿越被拒', async () => {
    const res = await request(createApp()).post('/api/instant-message/send-media')
      .send({ ...basePdf, relativePath: '../secret.pdf', idempotencyKey: 'test:traversal:1' });
    expect(res.status).toBe(400);
    expect(sendMediaMock).not.toHaveBeenCalled();
  });

  test('符号链接逃逸被拒', async () => {
    const outside = path.join(tmpdir(), 'outside-secret.pdf');
    writeFileSync(outside, pdfBuffer);
    symlinkSync(outside, path.join(outbox, 'link.pdf'));
    const res = await request(createApp()).post('/api/instant-message/send-media')
      .send({ ...basePdf, relativePath: 'link.pdf', idempotencyKey: 'test:symlink:1' });
    expect(res.status).toBe(400);
    expect(res.body.details[0].code).toBe('MEDIA_PATH_OUTSIDE_OUTBOX');
    expect(sendMediaMock).not.toHaveBeenCalled();
  });

  test('魔数不符被拒', async () => {
    const fake = Buffer.from('not a pdf at all');
    writeFileSync(path.join(outbox, 'fake.pdf'), fake);
    const res = await request(createApp()).post('/api/instant-message/send-media')
      .send({ ...basePdf, relativePath: 'fake.pdf', sha256: sha(fake), idempotencyKey: 'test:magic:1' });
    expect(res.status).toBe(400);
    expect(res.body.details[0].code).toBe('MAGIC_MISMATCH');
    expect(sendMediaMock).not.toHaveBeenCalled();
  });

  test('sha256 不符被拒', async () => {
    const res = await request(createApp()).post('/api/instant-message/send-media')
      .send({ ...basePdf, sha256: '0'.repeat(64), idempotencyKey: 'test:sha:1' });
    expect(res.status).toBe(400);
    expect(res.body.details[0].code).toBe('SHA256_MISMATCH');
  });

  test('超限文件被拒', async () => {
    const big = path.join(outbox, 'big.pdf');
    writeFileSync(big, pdfBuffer);
    truncateSync(big, 32 * 1024 * 1024 + 1);
    const res = await request(createApp()).post('/api/instant-message/send-media')
      .send({ ...basePdf, relativePath: 'big.pdf', idempotencyKey: 'test:big:1' });
    expect(res.status).toBe(400);
    expect(res.body.details[0].code).toBe('MEDIA_SIZE_INVALID');
    expect(sendMediaMock).not.toHaveBeenCalled();
  });

  test('闭白名单：未知字段被拒', async () => {
    const res = await request(createApp()).post('/api/instant-message/send-media')
      .send({ ...basePdf, caption: 'x', idempotencyKey: 'test:field:1' });
    expect(res.status).toBe(400);
    expect(res.body.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'UNKNOWN_FIELD' }),
    ]));
  });

  test('投递未知记 unknown 且同 key 拒绝重试', async () => {
    const err = new Error('unknown');
    err.code = 'DELIVERY_STATUS_UNKNOWN';
    err.deliveryStatus = 'unknown';
    err.retryable = false;
    sendMediaMock.mockRejectedValue(err);
    const body = { ...basePdf, idempotencyKey: 'test:unknown:1' };
    const first = await request(createApp()).post('/api/instant-message/send-media').send(body);
    expect(first.status).toBe(502);
    expect(first.body).toMatchObject({ deliveryUnknown: true, retryable: false });
    sendMediaMock.mockClear();
    const second = await request(createApp()).post('/api/instant-message/send-media').send(body);
    expect(second.status).toBe(502);
    expect(second.body.duplicate).toBe(true);
    expect(sendMediaMock).not.toHaveBeenCalled();
  });

  test('未就绪为 failed_not_sent，同 key 可重试成功', async () => {
    const err = new Error('not ready');
    err.code = 'WHATSAPP_NOT_READY_FOR_SEND';
    err.phase = 'disconnected';
    sendMediaMock.mockRejectedValueOnce(err);
    const body = { ...basePdf, idempotencyKey: 'test:notready:1' };
    const first = await request(createApp()).post('/api/instant-message/send-media').send(body);
    expect(first.status).toBe(503);
    sendMediaMock.mockResolvedValue({ key: { id: 'media-3' } });
    const second = await request(createApp()).post('/api/instant-message/send-media').send(body);
    expect(second.status).toBe(200);
    expect(second.body.messageId).toBe('media-3');
  });

  test('无 admin 凭据 401（挂载 requireAdminAuth）', async () => {
    const res = await request(createApp(true)).post('/api/instant-message/send-media').send(basePdf);
    expect(res.status).toBe(401);
    expect(sendMediaMock).not.toHaveBeenCalled();
  });
});
