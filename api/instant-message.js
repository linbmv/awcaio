import express from 'express';
import { sendText } from './_lib/message-sender.js';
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

export default router;
