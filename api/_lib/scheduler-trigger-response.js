const RESULT_STATUSES = new Set(['success', 'partial', 'failed', 'busy']);
const UNKNOWN_DELIVERY_CODES = new Set(['DELIVERY_STATUS_UNKNOWN', 'DELIVERY_NOT_CONFIRMED']);
const FAILURE_DELIVERY_STATUSES = new Set(['unknown', 'unconfirmed', 'not_sent']);
const PREFLIGHT_RESULT_CODES = new Set([
  'NO_RECIPIENTS',
  'EMPTY_CONTENT',
  'TEMPLATE_RENDER_FAILED',
]);
const CODE_STATUS = new Map([
  ['MISSING_JOB_ID', 400],
  ['JOB_NOT_FOUND', 404],
  ['JOB_BUSY', 409],
  ['NO_RECIPIENTS', 422],
  ['EMPTY_CONTENT', 422],
  ['TEMPLATE_RENDER_FAILED', 422],
  ['DELIVERY_FAILED', 502],
  ['DELIVERY_STATUS_UNKNOWN', 502],
  ['DELIVERY_NOT_CONFIRMED', 502],
  ['SCHEDULER_UNAVAILABLE', 503],
]);

function emptySummary() {
  return { total: 0, succeeded: 0, failed: 0 };
}

export function buildTriggerFailureResult(jobId, code, error) {
  return {
    success: false,
    status: 'failed',
    jobId: jobId || null,
    summary: emptySummary(),
    results: [],
    code,
    error,
  };
}

function buildInvalidTriggerResult(jobId) {
  return {
    ...buildTriggerFailureResult(
      jobId,
      'INVALID_SCHEDULER_RESULT',
      '调度器返回了无效的执行结果，实际投递状态未知',
    ),
    deliveryUnknown: true,
    unknownCount: 0,
    retryable: false,
  };
}

function isStructuredTriggerResult(result, expectedJobId) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
  if (typeof result.success !== 'boolean' || !RESULT_STATUSES.has(result.status)) return false;
  if (result.status === 'success' ? result.success !== true : result.success !== false) return false;
  if (result.jobId !== expectedJobId) return false;
  if (!result.summary || typeof result.summary !== 'object' || Array.isArray(result.summary)) return false;
  const counts = ['total', 'succeeded', 'failed'].map(field => result.summary[field]);
  if (!counts.every(value => Number.isInteger(value) && value >= 0)) return false;
  if (result.summary.succeeded + result.summary.failed !== result.summary.total) return false;
  if (result.status === 'success' && (
    result.summary.total === 0
    || result.summary.failed !== 0
    || result.code !== undefined
    || result.error !== undefined
    || result.deliveryUnknown !== undefined
    || result.unknownCount !== undefined
    || result.retryable !== undefined
  )) return false;
  if (!Array.isArray(result.results)) return false;

  if (result.status === 'busy') {
    return result.code === 'JOB_BUSY'
      && result.summary.total === 0
      && result.results.length === 0
      && result.deliveryUnknown !== true
      && result.unknownCount === undefined;
  }

  if (result.code === 'INVALID_SCHEDULER_RESULT') {
    return result.status === 'failed'
      && result.summary.total === 0
      && result.summary.succeeded === 0
      && result.summary.failed === 0
      && result.results.length === 0
      && result.deliveryUnknown === true
      && result.unknownCount === 0
      && result.retryable === false;
  }

  const preflightWithoutResults = PREFLIGHT_RESULT_CODES.has(result.code)
    && result.results.length === 0;
  if (preflightWithoutResults && (
    result.status !== 'failed'
    || result.summary.succeeded !== 0
    || result.summary.failed !== result.summary.total
  )) return false;
  if (!preflightWithoutResults) {
    if (result.results.length !== result.summary.total) return false;
    if (result.results.some(item => {
      if (
        !item
        || typeof item !== 'object'
        || Array.isArray(item)
        || typeof item.recipient !== 'string'
        || !item.recipient.trim()
        || typeof item.success !== 'boolean'
      ) return true;
      if (item.success === true) {
        return ['code', 'error', 'deliveryUnknown', 'deliveryStatus', 'retryable']
          .some(field => item[field] !== undefined);
      }
      if (item.deliveryStatus !== undefined && !FAILURE_DELIVERY_STATUSES.has(item.deliveryStatus)) {
        return true;
      }
      if (item.deliveryStatus === 'not_sent') {
        return typeof item.code !== 'string'
          || !item.code.trim()
          || typeof item.retryable !== 'boolean'
          || item.deliveryUnknown === true;
      }
      return false;
    })) return false;
    const resultSucceeded = result.results.filter(item => item.success === true).length;
    const resultFailed = result.results.length - resultSucceeded;
    if (resultSucceeded !== result.summary.succeeded || resultFailed !== result.summary.failed) return false;
  }

  if (result.status === 'partial') {
    const persistencePartial = result.code === 'PERSISTENCE_FAILED'
      && result.summary.succeeded === result.summary.total
      && result.summary.failed === 0;
    const deliveryPartial = result.summary.succeeded > 0 && result.summary.failed > 0;
    if (!persistencePartial && !deliveryPartial) return false;
  }
  if (result.status === 'failed' && result.summary.succeeded !== 0) return false;

  const unknownResults = result.results.filter(item => (
    item?.deliveryUnknown === true
    || UNKNOWN_DELIVERY_CODES.has(item?.code)
    || ['unknown', 'unconfirmed'].includes(item?.deliveryStatus)
  ));
  if (unknownResults.some(item => (
    item.success !== false
    || item.deliveryUnknown !== true
    || item.retryable !== false
    || !UNKNOWN_DELIVERY_CODES.has(item.code)
    || !['unknown', 'unconfirmed'].includes(item.deliveryStatus)
  ))) return false;
  if (result.deliveryUnknown === true) {
    if (result.status === 'success') return false;
    if (!Number.isInteger(result.unknownCount) || result.unknownCount <= 0) return false;
    if (result.unknownCount > result.summary.failed || result.retryable !== false) return false;
    if (unknownResults.length !== result.unknownCount) return false;
  } else if (unknownResults.length > 0 || result.unknownCount !== undefined) {
    return false;
  }
  if (UNKNOWN_DELIVERY_CODES.has(result.code) && result.deliveryUnknown !== true) return false;
  return true;
}

export function normalizeTriggerResult(result, expectedJobId) {
  if (isStructuredTriggerResult(result, expectedJobId)) return result;
  return buildInvalidTriggerResult(expectedJobId);
}

export function triggerErrorToResult(error, jobId) {
  const code = typeof error?.code === 'string' && error.code
    ? error.code
    : 'SCHEDULER_TRIGGER_FAILED';
  const message = error?.message || '触发定时任务失败';
  return buildTriggerFailureResult(jobId, code, message);
}

export function getTriggerHttpStatus(result) {
  if (result.status === 'busy' || result.code === 'JOB_BUSY') return 409;
  if (result.status === 'partial') return 207;
  const codeStatus = CODE_STATUS.get(result.code);
  if (codeStatus) return codeStatus;
  if (result.status === 'success' && result.success === true) return 200;
  return 500;
}

export function sendTriggerResponse(res, result) {
  return res.status(getTriggerHttpStatus(result)).json({
    success: result.success,
    result,
  });
}
