function normalizeCount(value) {
  const count = Number(value);
  return Number.isInteger(count) && count >= 0 ? count : null;
}

function resultOutcome(item) {
  const success = item?.success === true || item?.status === 'success';
  const failed = item?.success === false || item?.status === 'failed';
  if (success === failed) return null;
  return success ? 'success' : 'failed';
}

function isUnknownDelivery(item) {
  return item?.deliveryUnknown === true
    || UNKNOWN_DELIVERY_CODES.has(item?.code)
    || ['unknown', 'unconfirmed'].includes(item?.deliveryStatus);
}

function statusFromSummary({ total, succeeded, failed }) {
  if (total > 0 && succeeded === total && failed === 0) return 'success';
  if (succeeded > 0 && failed > 0) return 'partial';
  return 'failed';
}

function uniqueRecipients(recipients = []) {
  return [...new Set((Array.isArray(recipients) ? recipients : [])
    .filter(recipient => typeof recipient === 'string' && recipient.trim())
    .map(recipient => recipient.trim()))];
}

export const MAX_SEND_RECIPIENTS = 20;
export const MAX_SEND_CONTENT_LENGTH = 60_000;
export const MAX_UNKNOWN_DELIVERY_FINGERPRINTS = 100;
const WHATSAPP_RECIPIENT_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}@(g\.us|s\.whatsapp\.net|c\.us|lid)$/;
const UNKNOWN_DELIVERY_CODES = new Set([
  'DELIVERY_STATUS_UNKNOWN',
  'DELIVERY_NOT_CONFIRMED',
]);

export function createSendFingerprint(content, recipients = []) {
  return JSON.stringify([
    content,
    [...(Array.isArray(recipients) ? recipients : [])].sort(),
  ]);
}

export function recordUnknownDeliveryFingerprints(registry, ...fingerprints) {
  if (!(registry instanceof Set)) {
    throw new TypeError('未知投递指纹容器必须是 Set');
  }

  for (const fingerprint of fingerprints) {
    if (typeof fingerprint !== 'string' || !fingerprint) continue;
    registry.delete(fingerprint);
    registry.add(fingerprint);
  }
  while (registry.size > MAX_UNKNOWN_DELIVERY_FINGERPRINTS) {
    registry.delete(registry.values().next().value);
  }
  return registry;
}

export function validateSendContent(content) {
  if (typeof content !== 'string' || !content.trim()) {
    return { valid: false, content: '', error: '消息内容不能为空' };
  }
  const normalized = content.trim();
  if (normalized.length > MAX_SEND_CONTENT_LENGTH) {
    return {
      valid: false,
      content: normalized,
      error: `消息内容不能超过 ${MAX_SEND_CONTENT_LENGTH} 个字符`,
    };
  }
  return { valid: true, content: normalized, error: '' };
}

export function validateSendRecipients(recipients) {
  const normalized = uniqueRecipients(recipients);
  if (normalized.length === 0) {
    return { valid: false, recipients: normalized, error: '请至少选择一个接收者' };
  }
  if (normalized.length > MAX_SEND_RECIPIENTS) {
    return {
      valid: false,
      recipients: normalized,
      error: `每次最多发送给 ${MAX_SEND_RECIPIENTS} 个接收者，当前为 ${normalized.length} 个`,
    };
  }
  const invalidRecipient = normalized.find(recipient => !WHATSAPP_RECIPIENT_REGEX.test(recipient));
  if (invalidRecipient) {
    return {
      valid: false,
      recipients: normalized,
      error: `接收者格式无效：${invalidRecipient}`,
    };
  }
  return { valid: true, recipients: normalized, error: '' };
}

export function unwrapSendResult(payload) {
  if (payload?.result && typeof payload.result === 'object' && !Array.isArray(payload.result)) {
    return payload.result;
  }
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
}

export function normalizeSendResult(payload, {
  requestFailed = false,
  deliveryUnknown = false,
  fallbackMessage = '',
  fallbackRecipients = [],
} = {}) {
  const source = unwrapSendResult(payload);
  const sourceSummary = source.summary && typeof source.summary === 'object'
    ? source.summary
    : {};
  const results = Array.isArray(source.results) ? source.results : [];
  const fallbackCount = uniqueRecipients(fallbackRecipients).length;
  const outcomes = results.map(resultOutcome);
  const inferredUnknownCount = results.filter(isUnknownDelivery).length;
  const declaredUnknownCount = normalizeCount(source.unknownCount);
  let unknownCount = declaredUnknownCount ?? inferredUnknownCount;
  const payloadHasUnknownDelivery = source.deliveryUnknown === true || unknownCount > 0;
  const inferredSucceeded = outcomes.filter(outcome => outcome === 'success').length;
  const inferredFailed = outcomes.filter(outcome => outcome === 'failed').length;
  const unknownMetadataInvalid = (
    Object.prototype.hasOwnProperty.call(source, 'unknownCount')
      && declaredUnknownCount === null
  ) || inferredUnknownCount > inferredFailed
    || (results.length > 0
      && declaredUnknownCount !== null
      && declaredUnknownCount !== inferredUnknownCount);

  const summaryTotal = normalizeCount(sourceSummary.total ?? source.totalCount);
  const summarySucceeded = normalizeCount(sourceSummary.succeeded ?? source.successCount);
  const summaryFailed = normalizeCount(sourceSummary.failed ?? source.failedCount);
  const hasAnySummaryCount = [summaryTotal, summarySucceeded, summaryFailed].some(value => value !== null);
  const hasCompleteSummary = [summaryTotal, summarySucceeded, summaryFailed].every(value => value !== null);
  const summaryConsistent = hasCompleteSummary
    && summaryTotal === summarySucceeded + summaryFailed;

  let total;
  let succeeded;
  let failed;
  if (summaryConsistent) {
    total = summaryTotal;
    succeeded = summarySucceeded;
    failed = summaryFailed;
  } else {
    total = Math.max(summaryTotal ?? 0, results.length, fallbackCount);
    succeeded = inferredSucceeded;
    failed = Math.max(inferredFailed, total - succeeded);
  }

  const derivedStatus = statusFromSummary({ total, succeeded, failed });

  const declaredStatus = ['success', 'partial', 'failed'].includes(source.status)
    ? source.status
    : null;
  const resultsComplete = results.length === 0
    || (results.length === total && outcomes.every(Boolean));
  const resultCountsMatch = results.length === 0
    || (inferredSucceeded === succeeded && inferredFailed === failed);
  const declaredStatusMatches = declaredStatus === null || declaredStatus === derivedStatus;
  const successFlagMatches = typeof source.success !== 'boolean'
    || source.success === (derivedStatus === 'success');
  const invalidSummary = hasAnySummaryCount && !summaryConsistent;
  const contractInvalid = invalidSummary
    || unknownMetadataInvalid
    || !resultsComplete
    || !resultCountsMatch
    || !declaredStatusMatches
    || !successFlagMatches
    || (requestFailed && derivedStatus === 'success');
  const contractFailuresConfirmedNotSent = total > 0
    && results.length === total
    && results.every((item, index) => outcomes[index] === 'failed'
      && item?.deliveryStatus === 'not_sent'
      && item?.retryable === true);
  const contractDeliveryUnknown = contractInvalid && !contractFailuresConfirmedNotSent;

  if (deliveryUnknown || contractInvalid) {
    total = Math.max(total, fallbackCount, results.length);
    succeeded = 0;
    failed = total;
    if (deliveryUnknown || contractDeliveryUnknown) unknownCount = failed;
  }

  unknownCount = Math.min(unknownCount, failed);

  const status = deliveryUnknown || contractInvalid ? 'failed' : derivedStatus;
  const fallbackError = deliveryUnknown
    ? '请求中断，服务端可能已经投递消息；请先核对接收端，避免立即重试'
    : contractInvalid
      ? '服务端返回了不完整或相互矛盾的发送结果，已按失败关闭处理'
      : '';
  const effectiveDeliveryUnknown = Boolean(
    deliveryUnknown || payloadHasUnknownDelivery || contractDeliveryUnknown,
  );

  return {
    ...source,
    success: status === 'success',
    status,
    summary: { total, succeeded, failed },
    results,
    code: deliveryUnknown
      ? 'DELIVERY_STATUS_UNKNOWN'
      : contractInvalid
        ? 'INVALID_SEND_RESULT'
        : source.code,
    deliveryUnknown: effectiveDeliveryUnknown,
    unknownCount,
    error: fallbackError
      || source.error
      || source.message
      || fallbackMessage
      || (effectiveDeliveryUnknown ? '实际投递状态未知，请先核对接收端，避免立即重试' : ''),
  };
}

export function getFailedSendRecipients(result, fallbackRecipients = []) {
  const fallback = uniqueRecipients(fallbackRecipients);
  if (result?.code === 'INVALID_SEND_RESULT') return fallback;
  if (result?.status !== 'partial') return fallback;

  const failedRecipients = (Array.isArray(result?.results) ? result.results : [])
    .filter(item => resultOutcome(item) === 'failed')
    .map(item => item?.recipient)
    .filter(recipient => typeof recipient === 'string' && recipient.trim())
    .map(recipient => recipient.trim());
  const uniqueFailed = uniqueRecipients(failedRecipients);
  const expectedFailed = normalizeCount(result?.summary?.failed);
  const expectedTotal = normalizeCount(result?.summary?.total);
  const allBelongToRequest = uniqueFailed.every(recipient => fallback.includes(recipient));
  if (
    expectedFailed === null
    || expectedFailed === 0
    || expectedTotal !== fallback.length
    || uniqueFailed.length !== expectedFailed
    || !allBelongToRequest
  ) {
    return fallback;
  }
  return uniqueFailed;
}

export function formatSendFeedback(result) {
  const { total = 0, succeeded = 0, failed = 0 } = result?.summary || {};
  const failedResults = (Array.isArray(result?.results) ? result.results : [])
    .filter(item => resultOutcome(item) === 'failed');
  const failuresConfirmedNotSent = failed > 0
    && failedResults.length === failed
    && failedResults.every(item => item?.deliveryStatus === 'not_sent' && item?.retryable === true);
  const unknownCount = Math.min(
    normalizeCount(result?.unknownCount) ?? failedResults.filter(isUnknownDelivery).length,
    failed,
  );
  const confirmedFailed = Math.max(0, failed - unknownCount);
  if (result?.deliveryUnknown && succeeded > 0) {
    const failureLabel = confirmedFailed > 0 ? `，确认失败 ${confirmedFailed}` : '';
    return `消息部分完成：已确认成功 ${succeeded}/${total}${failureLabel}，投递状态未知 ${unknownCount}；请先核对接收端，避免立即重试`;
  }
  if (result?.deliveryUnknown) {
    const failureLabel = confirmedFailed > 0 ? `，确认失败 ${confirmedFailed}` : '';
    return `消息投递结果未知：投递状态未知 ${unknownCount}/${total}${failureLabel}；请先核对接收端，避免立即重试`;
  }
  if (result?.status === 'success') return `消息发送成功：${succeeded}/${total}`;
  if (result?.status === 'partial' && failuresConfirmedNotSent) {
    return `消息部分发送：成功 ${succeeded}/${total}；${failed} 个目标尚未开始投递，可安全重试失败目标`;
  }
  if (result?.status === 'partial') return `消息部分发送：成功 ${succeeded}/${total}，失败 ${failed}`;
  if (failuresConfirmedNotSent) return `消息尚未开始投递：${failed}/${total}，可安全重试`;
  return `消息发送失败：${result?.error || (total > 0 ? `${failed}/${total}` : '未发送任何消息')}`;
}
