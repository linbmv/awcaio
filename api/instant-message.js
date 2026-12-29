import express from 'express';
import { createHash } from 'node:crypto';
import { promises as fs, constants as fsConstants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { sendText, sendMedia } from './_lib/message-sender.js';
import logger from '../backend/observability/logger/enhanced.js';
import { extractPlaceholders } from '../backend/domain/scheduling/template-placeholders.js';

const router = express.Router();
const MAX_CONTENT_LENGTH = 60_000;
const MAX_RECIPIENTS = 20;
const STRICT_WHATSAPP_RECIPIENT_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}@(g\.us|s\.whatsapp\.net|c\.us|lid)$/;
const UNKNOWN_DELIVERY_CODES = new Set([
  'DELIVERY_STATUS_UNKNOWN',
  'DELIVERY_NOT_CONFIRMED',
]);

function addValidationDetail(details, path, code, message) {
  details.push({ path, code, message });
}

function validateInstantMessageInput(body = {}) {
  const details = [];
  const content = body?.content;
  const recipients = body?.recipients;

  if (typeof content !== 'string' || content.trim().length === 0) {
    addValidationDetail(details, 'content', 'INVALID_CONTENT', 'content 必须是非空字符串');
  } else {
    if (content.length > MAX_CONTENT_LENGTH) {
      addValidationDetail(
        details,
        'content',
        'CONTENT_TOO_LONG',
        `content 不能超过 ${MAX_CONTENT_LENGTH} 字符`,
      );
    }

    // 即时消息路径不做模板渲染，调用方必须传最终文本。
    const unrenderedPlaceholders = extractPlaceholders(content);
    if (unrenderedPlaceholders.length > 0) {
      addValidationDetail(
        details,
        'content',
        'UNRENDERED_PLACEHOLDER',
        `content 包含未渲染占位符: ${unrenderedPlaceholders.join(', ')}`,
      );
    }
  }

  const normalizedRecipients = [];
  if (!Array.isArray(recipients)) {
    addValidationDetail(details, 'recipients', 'INVALID_RECIPIENTS', 'recipients 必须是数组');
  } else {
    if (recipients.length === 0) {
      addValidationDetail(details, 'recipients', 'INVALID_RECIPIENTS', 'recipients 不能为空');
    }
    if (recipients.length > MAX_RECIPIENTS) {
      addValidationDetail(
        details,
        'recipients',
        'RECIPIENT_LIMIT_EXCEEDED',
        `recipients 不能超过 ${MAX_RECIPIENTS} 个`,
      );
    }

    const seenRecipients = new Set();
    recipients.forEach((recipient, index) => {
      const normalized = typeof recipient === 'string' ? recipient.trim() : '';
      if (!STRICT_WHATSAPP_RECIPIENT_REGEX.test(normalized)) {
        addValidationDetail(
          details,
          `recipients[${index}]`,
          'INVALID_RECIPIENT',
          `recipients[${index}] 必须是严格 WhatsApp JID/LID`,
        );
        return;
      }

      if (!seenRecipients.has(normalized)) {
        seenRecipients.add(normalized);
        normalizedRecipients.push(normalized);
      }
    });
  }

  return { content, recipients: normalizedRecipients, details };
}

function validationFailure(res, details) {
  return res.status(400).json({
    success: false,
    status: 'failed',
    code: 'INSTANT_MESSAGE_VALIDATION_FAILED',
    error: '即时消息输入校验失败',
    summary: { total: 0, succeeded: 0, failed: 0 },
    results: [],
    details,
  });
}

function normalizeDeliveryFailure(recipient, error) {
  const notReady = error?.code === 'WHATSAPP_NOT_READY_FOR_SEND';
  const deliveryCode = typeof error?.code === 'string' && UNKNOWN_DELIVERY_CODES.has(error.code)
    ? error.code
    : null;
  const confirmedNotSent = error?.deliveryStatus === 'not_sent';
  const confirmedNotSentCode = confirmedNotSent && typeof error?.code === 'string'
    ? error.code
    : null;
  const result = {
    recipient,
    success: false,
    code: notReady
      ? 'WHATSAPP_NOT_READY_FOR_SEND'
      : deliveryCode || confirmedNotSentCode || 'DELIVERY_FAILED',
    error: typeof error?.message === 'string' && error.message.trim()
      ? error.message
      : '消息发送失败',
  };
  if (notReady && error?.phase) result.phase = error.phase;
  if (deliveryCode) {
    result.deliveryUnknown = true;
    result.deliveryStatus = error?.deliveryStatus || 'unknown';
    result.retryable = false;
  } else if (confirmedNotSent) {
    result.deliveryStatus = 'not_sent';
    result.retryable = error?.retryable === true || error?.safeToRetry === true;
  }
  return result;
}

function buildDeliveryResponse(results) {
  const total = results.length;
  const succeeded = results.filter(result => result.success).length;
  const failed = total - succeeded;
  const summary = { total, succeeded, failed };
  const unknownCount = results.filter(result => result.deliveryUnknown === true).length;
  const hasUnknownDelivery = unknownCount > 0;

  if (failed === 0) {
    return {
      httpStatus: 200,
      body: {
        success: true,
        status: 'success',
        summary,
        results,
      },
    };
  }

  const confirmedFailed = failed - unknownCount;
  const error = hasUnknownDelivery
    ? `${unknownCount} 个接收者投递状态未知${confirmedFailed > 0 ? `，另有 ${confirmedFailed} 个确认失败` : ''}；请先核对接收端，避免立即重试`
    : `${failed}/${total} 个接收者发送失败`;
  if (succeeded > 0) {
    const body = {
      success: false,
      status: 'partial',
      code: 'PARTIAL_DELIVERY',
      error,
      summary,
      results,
    };
    if (hasUnknownDelivery) {
      body.deliveryUnknown = true;
      body.unknownCount = unknownCount;
      body.retryable = false;
    }
    return {
      httpStatus: 207,
      body,
    };
  }

  const allNotReady = results.every(result => result.code === 'WHATSAPP_NOT_READY_FOR_SEND');
  const failureCodes = new Set(results.map(result => result.code));
  const uniformUnknownCode = failureCodes.size === 1 && UNKNOWN_DELIVERY_CODES.has(results[0]?.code)
    ? results[0].code
    : null;
  const uniformNotSentCode = failureCodes.size === 1
    && results.every(result => result.deliveryStatus === 'not_sent')
    ? results[0]?.code
    : null;
  const body = {
    success: false,
    status: 'failed',
    code: allNotReady
      ? 'WHATSAPP_NOT_READY_FOR_SEND'
      : hasUnknownDelivery
        ? uniformUnknownCode || 'DELIVERY_STATUS_UNKNOWN'
        : uniformNotSentCode || 'DELIVERY_FAILED',
    error,
    summary,
    results,
  };
  if (hasUnknownDelivery) {
    body.deliveryUnknown = true;
    body.unknownCount = unknownCount;
    body.retryable = false;
  }
  return {
    httpStatus: allNotReady ? 503 : 502,
    body,
  };
}

// 发送即时消息
router.post('/send-instant-message', async (req, res) => {
  try {
    const input = validateInstantMessageInput(req.body);
    if (input.details.length > 0) {
      return validationFailure(res, input.details);
    }

    logger.info(`API收到即时消息发送请求，目标: ${input.recipients.length}个接收者`);

    // 逐个发送消息到每个接收者（统一增强通道）
    const results = [];
    for (const recipient of input.recipients) {
      try {
        const result = await sendText(recipient, input.content);
        results.push({
          recipient,
          success: true,
          result,
        });
        logger.info(`消息已发送到: ${recipient}`);
      } catch (sendError) {
        const failure = normalizeDeliveryFailure(recipient, sendError);
        logger.error(`发送到 ${recipient} 失败:`, {
          error: failure.error,
          code: failure.code,
          phase: failure.phase,
        });
        results.push(failure);
      }
    }

    const response = buildDeliveryResponse(results);
    return res.status(response.httpStatus).json(response.body);
  } catch (error) {
    logger.error('发送即时消息失败:', { error: error.message });
    return res.status(500).json({
      success: false,
      status: 'failed',
      code: 'INSTANT_MESSAGE_INTERNAL_ERROR',
      error: error?.message || '即时消息发送失败',
      summary: { total: 0, succeeded: 0, failed: 0 },
      results: [],
    });
  }
});

// ---- 受控媒体发送（admin-only，挂载处 requireAdminAuth；不进 muse 白名单） ----
// 文件只能引用 outbox 暂存目录下的相对路径，接口不接受上传 body。
const MEDIA_MAX_BYTES = 32 * 1024 * 1024;
const MEDIA_MIMETYPES = new Map([
  ['application/pdf', '.pdf'],
  ['audio/mpeg', '.mp3'],
]);
const MEDIA_ALLOWED_FIELDS = new Set([
  'recipient', 'relativePath', 'mimetype', 'fileName', 'sha256', 'idempotencyKey', 'seconds',
]);
const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9:._-]{8,200}$/;
const SHA256_REGEX = /^[a-f0-9]{64}$/;

function mediaOutboxDir() {
  return process.env.AWCAIO_MEDIA_OUTBOX_DIR || '/app/data/outbox';
}

function mediaValidationFailure(res, details) {
  return res.status(400).json({
    success: false,
    status: 'failed',
    code: 'MEDIA_VALIDATION_FAILED',
    error: '媒体发送输入校验失败',
    details,
  });
}

function validateMediaInput(body) {
  const details = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    addValidationDetail(details, 'body', 'INVALID_BODY', 'body 必须是对象');
    return { details };
  }
  for (const field of Object.keys(body)) {
    if (!MEDIA_ALLOWED_FIELDS.has(field)) {
      addValidationDetail(details, field, 'UNKNOWN_FIELD', `未知字段: ${field}`);
    }
  }
  const recipient = typeof body.recipient === 'string' ? body.recipient.trim() : '';
  if (!STRICT_WHATSAPP_RECIPIENT_REGEX.test(recipient)) {
    addValidationDetail(details, 'recipient', 'INVALID_RECIPIENT', 'recipient 必须是单个严格 WhatsApp JID/LID');
  }
  const relativePath = typeof body.relativePath === 'string' ? body.relativePath.trim() : '';
  if (!relativePath || path.isAbsolute(relativePath) || relativePath.includes('\\')
    || relativePath.split('/').some(segment => segment === '' || segment.startsWith('.'))) {
    addValidationDetail(details, 'relativePath', 'INVALID_RELATIVE_PATH', 'relativePath 必须是 outbox 下的相对路径');
  }
  const mimetype = typeof body.mimetype === 'string' ? body.mimetype.trim() : '';
  if (!MEDIA_MIMETYPES.has(mimetype)) {
    addValidationDetail(details, 'mimetype', 'INVALID_MIMETYPE', 'mimetype 只允许 application/pdf 或 audio/mpeg');
  }
  const fileName = typeof body.fileName === 'string' ? body.fileName.trim() : '';
  if (!fileName || fileName !== path.basename(fileName) || /[\u0000-\u001f\u007f/\\]/.test(fileName)
    || fileName.length > 255
    || (MEDIA_MIMETYPES.has(mimetype)
      && !fileName.toLowerCase().endsWith(MEDIA_MIMETYPES.get(mimetype)))) {
    addValidationDetail(details, 'fileName', 'INVALID_FILE_NAME', 'fileName 必须是与 mimetype 对应扩展名的 basename');
  }
  const sha256 = typeof body.sha256 === 'string' ? body.sha256.trim().toLowerCase() : '';
  if (!SHA256_REGEX.test(sha256)) {
    addValidationDetail(details, 'sha256', 'INVALID_SHA256', 'sha256 必须是 64 位小写十六进制');
  }
  const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  if (!IDEMPOTENCY_KEY_REGEX.test(idempotencyKey)
    || ['__proto__', 'constructor', 'prototype'].includes(idempotencyKey)) {
    addValidationDetail(details, 'idempotencyKey', 'INVALID_IDEMPOTENCY_KEY', 'idempotencyKey 格式无效');
  }
  let seconds;
  if (mimetype === 'audio/mpeg') {
    seconds = body.seconds;
    if (!Number.isInteger(seconds) || seconds <= 0 || seconds > 86400) {
      addValidationDetail(details, 'seconds', 'INVALID_SECONDS', 'audio/mpeg 必须提供正整数 seconds');
    }
  } else if (body.seconds !== undefined) {
    addValidationDetail(details, 'seconds', 'SECONDS_NOT_ALLOWED', 'application/pdf 不接受 seconds');
  }
  return { details, recipient, relativePath, mimetype, fileName, sha256, idempotencyKey, seconds };
}

function hasValidMagic(buffer, mimetype) {
  if (mimetype === 'application/pdf') {
    return buffer.subarray(0, 5).toString('latin1') === '%PDF-';
  }
  // MP3: ID3v2 头或 MPEG 音频帧同步字
  if (buffer.subarray(0, 3).toString('latin1') === 'ID3') return true;
  return buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
}

async function readOutboxFile(relativePath) {
  const outbox = await fs.realpath(mediaOutboxDir());
  const candidate = path.join(outbox, relativePath);
  const real = await fs.realpath(candidate);
  if (real !== outbox && !real.startsWith(outbox + path.sep)) {
    const err = new Error('relativePath 超出 outbox 目录');
    err.code = 'MEDIA_PATH_OUTSIDE_OUTBOX';
    throw err;
  }
  // 同一 fd 上 fstat+限量读；O_NOFOLLOW 拒最终分量符号链接，打开后以 /proc/self/fd 复核实际路径仍在 outbox 内，挡中间目录替换。
  const handle = await fs.open(real, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
  try {
    try {
      const openedReal = await fs.realpath(`/proc/self/fd/${handle.fd}`);
      if (openedReal !== outbox && !openedReal.startsWith(outbox + path.sep)) {
        const err = new Error('relativePath 超出 outbox 目录');
        err.code = 'MEDIA_PATH_OUTSIDE_OUTBOX';
        throw err;
      }
    } catch (error) {
      if (error?.code === 'MEDIA_PATH_OUTSIDE_OUTBOX') throw error;
      // 非 Linux 环境无 /proc：退回 realpath 前缀校验结果。
    }
    const stat = await handle.stat();
    if (!stat.isFile()) {
      const err = new Error('relativePath 不是普通文件');
      err.code = 'MEDIA_NOT_A_FILE';
      throw err;
    }
    if (stat.size === 0 || stat.size > MEDIA_MAX_BYTES) {
      const err = new Error(`媒体文件大小必须在 1..${MEDIA_MAX_BYTES} 字节内`);
      err.code = 'MEDIA_SIZE_INVALID';
      throw err;
    }
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buffer, 0, stat.size, 0);
    if (bytesRead !== stat.size) {
      const err = new Error('媒体文件读取不完整');
      err.code = 'MEDIA_FILE_UNREADABLE';
      throw err;
    }
    return buffer;
  } finally {
    await handle.close();
  }
}

// 幂等台账：进程内串行 + 跨进程文件锁 claim + 原子落盘；同 key 不重发，unknown 拒绝自动重试。
let ledgerChain = Promise.resolve();
function withLedgerLock(fn) {
  const run = ledgerChain.then(() => withLedgerFileLock(fn), () => withLedgerFileLock(fn));
  ledgerChain = run.then(() => {}, () => {});
  return run;
}

async function withLedgerFileLock(fn) {
  await fs.mkdir(mediaOutboxDir(), { recursive: true });
  const lockPath = path.join(mediaOutboxDir(), '.media-send-ledger.lock');
  const token = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const handle = await fs.open(lockPath, 'wx', 0o600);
      await handle.writeFile(token);
      await handle.close();
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      // 不自动破锁：宁可超时拒绝（not_sent）也不冒重复发送风险；崩溃残留锁人工清理。
      if (Date.now() > deadline) {
        const err = new Error('媒体台账锁等待超时');
        err.code = 'MEDIA_LEDGER_LOCK_TIMEOUT';
        throw err;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  try {
    return await fn();
  } finally {
    try {
      if ((await fs.readFile(lockPath, 'utf8')) === token) await fs.unlink(lockPath);
    } catch { /* 锁已不存在或被破除，无需处理 */ }
  }
}

function ledgerPath() {
  return path.join(mediaOutboxDir(), '.media-send-ledger.json');
}

async function readLedger() {
  let raw;
  try {
    raw = await fs.readFile(ledgerPath(), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return Object.create(null);
    throw error;
  }
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const err = new Error('媒体台账格式损坏');
    err.code = 'MEDIA_LEDGER_CORRUPT';
    throw err;
  }
  const ledger = Object.create(null);
  Object.assign(ledger, parsed);
  return ledger;
}

async function writeLedger(ledger) {
  await fs.mkdir(mediaOutboxDir(), { recursive: true });
  const tmp = `${ledgerPath()}.tmp-${process.pid}-${randomUUID()}`;
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(ledger, null, 2));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmp, ledgerPath());
  // rename 后 fsync 父目录，使 claim 在崩溃/掉电后仍持久，发送只在 durable claim 后开始。
  const dirHandle = await fs.open(mediaOutboxDir(), fsConstants.O_RDONLY);
  try {
    await dirHandle.sync();
  } finally {
    await dirHandle.close();
  }
}

function ledgerResponse(res, record, duplicate) {
  if (record.status === 'sent') {
    return res.status(200).json({
      success: true,
      status: 'success',
      duplicate,
      idempotencyKey: record.idempotencyKey,
      recipient: record.recipient,
      messageId: record.messageId,
      sha256: record.sha256,
      fileName: record.fileName,
      mimetype: record.mimetype,
    });
  }
  if (record.status === 'unknown' || record.status === 'sending') {
    return res.status(502).json({
      success: false,
      status: 'failed',
      code: record.code || 'DELIVERY_STATUS_UNKNOWN',
      error: '投递状态未知，请先核对接收端，避免重试',
      duplicate,
      deliveryUnknown: true,
      retryable: false,
      idempotencyKey: record.idempotencyKey,
      recipient: record.recipient,
    });
  }
  return res.status(record.httpStatus || 502).json({
    success: false,
    status: 'failed',
    code: record.code || 'DELIVERY_FAILED',
    error: record.error || '媒体发送失败',
    duplicate,
    deliveryStatus: record.deliveryStatus,
    retryable: record.status === 'failed_not_sent',
    idempotencyKey: record.idempotencyKey,
    recipient: record.recipient,
  });
}

router.post('/send-media', async (req, res) => {
  const input = validateMediaInput(req.body);
  if (input.details.length > 0) {
    return mediaValidationFailure(res, input.details);
  }

  // 幂等重放先查台账：已终态记录直接返回，不依赖 outbox 文件仍可读。
  const preCheck = await withLedgerLock(async () => {
    const ledger = await readLedger();
    return Object.hasOwn(ledger, input.idempotencyKey)
      ? ledger[input.idempotencyKey] : undefined;
  }).catch(() => undefined);
  if (preCheck) {
    if (preCheck.recipient !== input.recipient || preCheck.sha256 !== input.sha256
      || preCheck.mimetype !== input.mimetype || preCheck.fileName !== input.fileName
      || (preCheck.seconds ?? null) !== (input.seconds ?? null)) {
      return res.status(409).json({
        success: false, status: 'failed', code: 'IDEMPOTENCY_KEY_CONFLICT',
        error: 'idempotencyKey 已用于不同的接收者或文件',
        idempotencyKey: input.idempotencyKey,
      });
    }
    if (preCheck.status !== 'failed_not_sent') {
      return ledgerResponse(res, preCheck, true);
    }
  }

  let buffer;
  try {
    buffer = await readOutboxFile(input.relativePath);
  } catch (error) {
    return mediaValidationFailure(res, [{
      path: 'relativePath',
      code: error?.code || 'MEDIA_FILE_UNREADABLE',
      message: '媒体文件不可读或超出 outbox 目录',
    }]);
  }
  const actualSha256 = createHash('sha256').update(buffer).digest('hex');
  if (actualSha256 !== input.sha256) {
    return mediaValidationFailure(res, [{
      path: 'sha256', code: 'SHA256_MISMATCH', message: '文件 sha256 与请求不一致',
    }]);
  }
  if (!hasValidMagic(buffer, input.mimetype)) {
    return mediaValidationFailure(res, [{
      path: 'mimetype', code: 'MAGIC_MISMATCH', message: '文件魔数与 mimetype 不符',
    }]);
  }

  const mediaContent = input.mimetype === 'application/pdf'
    ? { document: buffer, mimetype: input.mimetype, fileName: input.fileName }
    : { audio: buffer, mimetype: input.mimetype, ptt: false, seconds: input.seconds };

  // 锁只包台账 claim/终态更新（毫秒级），发送在锁外；同 key 并发由磁盘 sending 记录拦截。
  const claim = await withLedgerLock(async () => {
    const ledger = await readLedger();
    const existing = Object.hasOwn(ledger, input.idempotencyKey)
      ? ledger[input.idempotencyKey] : undefined;
    if (existing) {
      if (existing.recipient !== input.recipient || existing.sha256 !== input.sha256
        || existing.mimetype !== input.mimetype || existing.fileName !== input.fileName
        || (existing.seconds ?? null) !== (input.seconds ?? null)) {
        return { conflict: true };
      }
      if (existing.status !== 'failed_not_sent') {
        return { existing };
      }
    }
    const record = {
      idempotencyKey: input.idempotencyKey,
      recipient: input.recipient,
      sha256: input.sha256,
      fileName: input.fileName,
      mimetype: input.mimetype,
      seconds: input.seconds ?? null,
      status: 'sending',
      updatedAt: new Date().toISOString(),
    };
    ledger[input.idempotencyKey] = record;
    await writeLedger(ledger);
    return { record };
  }).catch((error) => ({ claimError: error }));

  if (claim.claimError) {
    logger.error('媒体台账 claim 失败:', { code: claim.claimError?.code });
    return res.status(503).json({
      success: false, status: 'failed', code: 'MEDIA_LEDGER_UNAVAILABLE',
      error: '媒体台账暂不可用，未发送，可重试',
      deliveryStatus: 'not_sent', retryable: true,
      idempotencyKey: input.idempotencyKey, recipient: input.recipient,
    });
  }
  if (claim.conflict) {
    return res.status(409).json({
      success: false, status: 'failed', code: 'IDEMPOTENCY_KEY_CONFLICT',
      error: 'idempotencyKey 已用于不同的接收者或文件',
      idempotencyKey: input.idempotencyKey,
    });
  }
  if (claim.existing) {
    return ledgerResponse(res, claim.existing, true);
  }

  const record = claim.record;
  const finalize = async () => {
    // 终态更新：锁内重读台账，只改本 key，禁止旧快照整体覆盖。
    await withLedgerLock(async () => {
      const fresh = await readLedger();
      fresh[input.idempotencyKey] = record;
      await writeLedger(fresh);
    });
  };

  let result;
  try {
    result = await sendMedia(input.recipient, mediaContent);
  } catch (error) {
    const failure = normalizeDeliveryFailure(input.recipient, error);
    if (failure.deliveryUnknown) {
      record.status = 'unknown';
      record.code = failure.code;
    } else if (failure.deliveryStatus === 'not_sent'
      || failure.code === 'WHATSAPP_NOT_READY_FOR_SEND') {
      record.status = 'failed_not_sent';
      record.code = failure.code;
      record.deliveryStatus = 'not_sent';
      record.httpStatus = failure.code === 'WHATSAPP_NOT_READY_FOR_SEND' ? 503 : 502;
    } else {
      record.status = 'failed';
      record.code = failure.code;
      record.httpStatus = 502;
    }
    record.error = failure.error;
    record.updatedAt = new Date().toISOString();
    try {
      await finalize();
    } catch (ledgerError) {
      logger.error('媒体发送失败且台账写入失败', { code: failure.code });
      return res.status(502).json({
        success: false, status: 'failed', code: failure.code,
        error: '投递状态未知，请先核对接收端，避免重试',
        deliveryUnknown: true, retryable: false, ledgerPersisted: false,
        idempotencyKey: input.idempotencyKey, recipient: input.recipient,
      });
    }
    logger.error(`媒体发送失败: ${input.fileName}`, { code: failure.code });
    return ledgerResponse(res, record, false);
  }
  // 发送已返回：无有效 key.id 视为投递未知，绝不记 sent。
  if (!result?.key?.id) {
    record.status = 'unknown';
    record.code = 'DELIVERY_NOT_CONFIRMED';
    record.updatedAt = new Date().toISOString();
    try { await finalize(); } catch { /* 磁盘仍为 sending，同为 unknown 安全侧 */ }
    return ledgerResponse(res, record, false);
  }
  record.status = 'sent';
  record.messageId = result.key.id;
  record.updatedAt = new Date().toISOString();
  try {
    await finalize();
  } catch (ledgerError) {
    logger.error('媒体已发送但台账写入失败', { idempotencyKey: input.idempotencyKey });
    return res.status(200).json({
      success: true, status: 'success', duplicate: false,
      idempotencyKey: input.idempotencyKey, recipient: input.recipient,
      messageId: record.messageId, sha256: record.sha256,
      fileName: record.fileName, mimetype: record.mimetype,
      ledgerPersisted: false, retryable: false,
    });
  }
  logger.info(`媒体已发送: ${input.fileName} -> ${input.recipient}`);
  return ledgerResponse(res, record, false);

});


export default router;
