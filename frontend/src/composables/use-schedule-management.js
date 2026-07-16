// 定时消息管理 composable：定时任务 CRUD、广播群组管理、即时发送
import { ref } from 'vue';
import api from '../services/http-client';
import {
  resolveBroadcastGroupRecipients,
  resolveMessageRecipients,
  validateScheduleDraft,
} from '../utils/schedule-message';
import { useFeedback } from './use-feedback';
import {
  createSendFingerprint,
  formatSendFeedback,
  getFailedSendRecipients,
  normalizeSendResult,
  recordUnknownDeliveryFingerprints,
  validateSendContent,
  validateSendRecipients,
} from '../utils/send-result';
import { getShanghaiDateString } from '../utils/shanghai-date';

function createDefaultScheduleVariables() {
  return {
    startDate: getShanghaiDateString(),
    startChapter: 1,
    meetingDay: '五',
    includeDailyPlan: false,
  };
}

function createDefaultScheduleForm() {
  return {
    name: '',
    weekday: 1,
    time: '10:00',
    recipients: [],
    resolvedRecipients: [],
    broadcastGroup: '',
    template: '',
    variables: createDefaultScheduleVariables(),
    enabled: false,
    timezone: 'Asia/Shanghai',
  };
}

function extractError(error, fallback) {
  const payload = error?.response?.data;
  return payload?.message || payload?.error || error?.message || fallback;
}

function unwrapTriggerResult(payload) {
  if (payload?.result && typeof payload.result === 'object') {
    return payload.result;
  }
  return payload && typeof payload === 'object' ? payload : {};
}

function normalizeCount(value) {
  const count = Number(value);
  return Number.isFinite(count) && count >= 0 ? Math.floor(count) : null;
}

const TRIGGER_UNKNOWN_CODES = new Set(['DELIVERY_STATUS_UNKNOWN', 'DELIVERY_NOT_CONFIRMED']);
const TRIGGER_PREFLIGHT_CODES = new Set(['NO_RECIPIENTS', 'EMPTY_CONTENT', 'TEMPLATE_RENDER_FAILED']);
const TRIGGER_FAILURE_DELIVERY_STATUSES = new Set(['unknown', 'unconfirmed', 'not_sent']);

function isStructuredTriggerResult(source, expectedJobId) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return false;
  if (typeof source.success !== 'boolean' || !['success', 'partial', 'failed', 'busy'].includes(source.status)) {
    return false;
  }
  if (source.success !== (source.status === 'success')) return false;
  if (source.jobId !== expectedJobId) return false;
  const summary = source.summary;
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return false;
  const counts = [summary.total, summary.succeeded, summary.failed];
  if (!counts.every(value => Number.isInteger(value) && value >= 0)) return false;
  if (summary.succeeded + summary.failed !== summary.total || !Array.isArray(source.results)) return false;

  if (source.status === 'success' && (
    summary.total === 0
    || summary.failed !== 0
    || source.code !== undefined
    || source.error !== undefined
    || source.deliveryUnknown !== undefined
    || source.unknownCount !== undefined
    || source.retryable !== undefined
  )) return false;
  if (source.status === 'busy') {
    return source.code === 'JOB_BUSY'
      && summary.total === 0
      && source.results.length === 0
      && source.deliveryUnknown !== true
      && source.unknownCount === undefined;
  }

  if (source.code === 'INVALID_SCHEDULER_RESULT') {
    return source.status === 'failed'
      && summary.total === 0
      && summary.succeeded === 0
      && summary.failed === 0
      && source.results.length === 0
      && source.deliveryUnknown === true
      && source.unknownCount === 0
      && source.retryable === false;
  }

  const preflightWithoutResults = TRIGGER_PREFLIGHT_CODES.has(source.code)
    && source.results.length === 0;
  if (preflightWithoutResults) {
    if (source.status !== 'failed' || summary.succeeded !== 0 || summary.failed !== summary.total) {
      return false;
    }
  } else {
    if (source.results.length !== summary.total) return false;
    if (source.results.some(item => {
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
      if (
        item.deliveryStatus !== undefined
        && !TRIGGER_FAILURE_DELIVERY_STATUSES.has(item.deliveryStatus)
      ) return true;
      if (item.deliveryStatus === 'not_sent') {
        return typeof item.code !== 'string'
          || !item.code.trim()
          || typeof item.retryable !== 'boolean'
          || item.deliveryUnknown === true;
      }
      return false;
    })) return false;
    const succeeded = source.results.filter(item => item.success === true).length;
    if (succeeded !== summary.succeeded || source.results.length - succeeded !== summary.failed) return false;
  }

  if (source.status === 'partial') {
    const persistencePartial = source.code === 'PERSISTENCE_FAILED'
      && summary.succeeded === summary.total
      && summary.failed === 0;
    if (!persistencePartial && !(summary.succeeded > 0 && summary.failed > 0)) return false;
  }
  if (source.status === 'failed' && summary.succeeded !== 0) return false;

  const unknownResults = source.results.filter(item => (
    item?.deliveryUnknown === true
    || TRIGGER_UNKNOWN_CODES.has(item?.code)
    || ['unknown', 'unconfirmed'].includes(item?.deliveryStatus)
  ));
  if (unknownResults.some(item => (
    item.success !== false
    || item.deliveryUnknown !== true
    || item.retryable !== false
    || !TRIGGER_UNKNOWN_CODES.has(item.code)
    || !['unknown', 'unconfirmed'].includes(item.deliveryStatus)
  ))) return false;
  if (source.deliveryUnknown === true) {
    if (source.status === 'success') return false;
    if (!Number.isInteger(source.unknownCount) || source.unknownCount <= 0) return false;
    if (source.unknownCount > summary.failed || source.retryable !== false) return false;
    if (unknownResults.length !== source.unknownCount) return false;
  } else if (unknownResults.length > 0 || source.unknownCount !== undefined) {
    return false;
  }
  if (TRIGGER_UNKNOWN_CODES.has(source.code) && source.deliveryUnknown !== true) return false;
  return true;
}

function normalizeTriggerResult(payload, {
  requestFailed = false,
  requestStarted = true,
  deliveryUnknown = false,
  expectedJobId = null,
  fallbackMessage = '',
} = {}) {
  const source = unwrapTriggerResult(payload);
  if (deliveryUnknown) {
    return {
      success: false,
      status: 'failed',
      jobId: expectedJobId,
      code: 'DELIVERY_STATUS_UNKNOWN',
      deliveryUnknown: true,
      unknownCount: 0,
      retryable: false,
      summary: { total: 0, succeeded: 0, failed: 0 },
      results: [],
      message: fallbackMessage || '请求中断，服务端可能已经执行',
      recordedAt: new Date().toISOString(),
    };
  }

  const contractValid = isStructuredTriggerResult(source, expectedJobId);
  if (!contractValid) {
    return {
      success: false,
      status: 'failed',
      jobId: expectedJobId,
      code: 'INVALID_SCHEDULER_RESULT',
      ...(requestStarted
        ? { deliveryUnknown: true, unknownCount: 0, retryable: false }
        : {}),
      summary: { total: 0, succeeded: 0, failed: 0 },
      results: [],
      message: fallbackMessage || '服务端返回了不完整或相互矛盾的调度结果',
      recordedAt: new Date().toISOString(),
    };
  }
  const sourceSummary = source.summary && typeof source.summary === 'object'
    ? source.summary
    : {};
  const results = Array.isArray(source.results) ? source.results : [];

  const succeeded = normalizeCount(sourceSummary.succeeded ?? source.succeeded ?? source.successCount ?? source.sentCount) ?? 0;
  let failed = normalizeCount(sourceSummary.failed ?? source.failed ?? source.failedCount);
  let total = normalizeCount(sourceSummary.total ?? source.total ?? source.totalCount ?? source.recipientCount);

  if (total === null) total = succeeded + (failed ?? 0);
  total = Math.max(total, succeeded + (failed ?? 0));
  failed = Math.max(failed ?? 0, total - succeeded);

  const declaredStatus = ['success', 'partial', 'failed'].includes(source.status)
    ? source.status
    : null;
  let status = declaredStatus;

  // HTTP 失败绝不能被旧版 success 字段误判为成功；后端明确给出的 partial 仍保留。
  if (requestFailed) {
    status = declaredStatus === 'partial' ? 'partial' : 'failed';
  } else if (failed > 0) {
    status = succeeded > 0 ? 'partial' : 'failed';
  } else if (!status) {
    status = total > 0 && succeeded === total ? 'success' : 'failed';
  }

  const inferredUnknownCount = results.filter(result => (
    result?.deliveryUnknown === true
    || ['DELIVERY_STATUS_UNKNOWN', 'DELIVERY_NOT_CONFIRMED'].includes(result?.code)
    || ['unknown', 'unconfirmed'].includes(result?.deliveryStatus)
  )).length;
  const declaredUnknownCount = normalizeCount(source.unknownCount);
  const effectiveDeliveryUnknown = deliveryUnknown
    || source.deliveryUnknown === true
    || inferredUnknownCount > 0
    || (declaredUnknownCount ?? 0) > 0;
  let unknownCount = Math.min(declaredUnknownCount ?? inferredUnknownCount, failed);
  if (effectiveDeliveryUnknown && unknownCount === 0 && failed > 0) unknownCount = failed;

  const result = {
    success: source.success,
    ...source,
    status,
    summary: { total, succeeded, failed },
    message: source.message || source.error || fallbackMessage || '',
    recordedAt: new Date().toISOString(),
  };
  if (effectiveDeliveryUnknown) {
    result.code = deliveryUnknown ? 'DELIVERY_STATUS_UNKNOWN' : source.code;
    result.deliveryUnknown = true;
    result.unknownCount = unknownCount;
    result.retryable = false;
  }
  return result;
}

function formatTriggerFeedback(result) {
  const { total, succeeded, failed } = result.summary;
  if (result.deliveryUnknown) {
    const unknownCount = Math.min(normalizeCount(result.unknownCount) ?? failed, failed);
    if (succeeded > 0) {
      return `任务部分完成：已确认成功 ${succeeded}/${total}，投递状态未知 ${unknownCount}；请先核对接收端，避免立即重试`;
    }
    if (total > 0) {
      return `任务投递结果未知：${unknownCount}/${total} 个目标状态未知；请先核对接收端，避免立即重试`;
    }
    return `任务执行结果未知：${result.message || '请求中断，服务端可能已经执行'}；请先核对接收端，避免立即重试`;
  }
  if (result.code === 'PERSISTENCE_FAILED') {
    const detail = result.message ? `：${result.message}` : '';
    return `消息已发送，但状态持久化失败${detail}`;
  }
  if (result.status === 'success') {
    return `成功 ${succeeded}/${total}`;
  }
  if (result.status === 'partial') {
    return `部分完成：成功 ${succeeded}/${total}，失败 ${failed}`;
  }

  const countLabel = total > 0 ? `失败 ${failed}/${total}` : '未发送任何消息';
  return `执行失败：${result.message || countLabel}`;
}

export function useScheduleManagement() {
  const feedback = useFeedback();
  const scheduledMessages = ref([]);
  const broadcastGroups = ref({});
  const showScheduleModal = ref(false);
  const editingScheduleId = ref(null);
  const scheduleSaving = ref(false);
  const mutatingScheduleIds = ref(new Set());
  const triggeringScheduleIds = ref(new Set());
  const lastScheduleTriggerResults = ref(new Map());
  const instantMessageSending = ref(false);
  const blockedUnknownInstantFingerprints = new Set();
  const blockedUnknownScheduleIds = new Set();
  const scheduleForm = ref(createDefaultScheduleForm());
  let scheduleLoadSequence = 0;

  const isScheduleMutating = (id) => mutatingScheduleIds.value.has(id);

  const setScheduleMutating = (id, mutating) => {
    const nextIds = new Set(mutatingScheduleIds.value);
    if (mutating) nextIds.add(id);
    else nextIds.delete(id);
    mutatingScheduleIds.value = nextIds;
  };

  const beginScheduleMutation = (id) => {
    if (isScheduleMutating(id)) return false;
    setScheduleMutating(id, true);
    return true;
  };

  const resolveRecipients = (task = {}, groupsMap = broadcastGroups.value) => {
    return resolveMessageRecipients(task, groupsMap);
  };

  const getBroadcastGroupRecipients = (groupKey) => {
    return resolveBroadcastGroupRecipients(groupKey, broadcastGroups.value);
  };

  const updateBroadcastGroupRecipients = (groupKey, recipients = []) => {
    broadcastGroups.value = {
      ...broadcastGroups.value,
      [groupKey]: recipients,
    };

    scheduledMessages.value = scheduledMessages.value.map(task => {
      if (task.broadcastGroup !== groupKey) return task;
      return {
        ...task,
        resolvedRecipients: resolveRecipients(task, broadcastGroups.value),
      };
    });

    if (scheduleForm.value.broadcastGroup === groupKey) {
      scheduleForm.value.resolvedRecipients = [...recipients];
    }
  };

  const mutateBroadcastGroupMember = async (groupKey, action, recipient) => {
    const normalizedRecipient = typeof recipient === 'string' ? recipient.trim() : '';
    if (!normalizedRecipient) {
      throw new Error('群组标识不能为空');
    }

    try {
      const { data } = await api.put('/scheduled-messages', { recipient: normalizedRecipient }, {
        params: { scope: 'broadcast-group-members', groupKey, action }
      });
      updateBroadcastGroupRecipients(groupKey, Array.isArray(data?.recipients) ? data.recipients : []);
      await loadScheduledMessages();
      return Array.isArray(data?.recipients) ? data.recipients : [];
    } catch (error) {
      throw new Error(extractError(error, `共享广播群组更新失败`));
    }
  };

  const addBroadcastGroupMember = async (groupKey, recipient) => {
    return mutateBroadcastGroupMember(groupKey, 'add', recipient);
  };

  const removeBroadcastGroupMember = async (groupKey, recipient) => {
    return mutateBroadcastGroupMember(groupKey, 'remove', recipient);
  };

  const loadScheduledMessages = async () => {
    const requestId = ++scheduleLoadSequence;
    try {
      const { data } = await api.get('/scheduled-messages');
      if (requestId !== scheduleLoadSequence) return false;
      broadcastGroups.value = data?.broadcastGroups && typeof data.broadcastGroups === 'object'
        ? data.broadcastGroups
        : {};
      scheduledMessages.value = Array.isArray(data?.messages)
        ? data.messages.map(task => ({
            ...task,
            resolvedRecipients: resolveRecipients(task, broadcastGroups.value)
          }))
        : [];
      return true;
    } catch (e) {
      if (requestId !== scheduleLoadSequence) return false;
      console.error('加载定时任务失败:', e);
      return false;
    }
  };

  const openScheduleEditor = (task = null) => {
    if (scheduleSaving.value) return false;
    if (task && isScheduleMutating(task.id)) return false;

    if (task) {
      editingScheduleId.value = task.id;
      const resolvedRecips = resolveRecipients(task);
      const editableRecipients = Array.isArray(task.recipients) && task.recipients.length > 0
        ? task.recipients
        : [];
      scheduleForm.value = {
        name: task.name || '',
        weekday: task.weekday ?? 1,
        time: task.time || '10:00',
        recipients: JSON.parse(JSON.stringify(editableRecipients)),
        resolvedRecipients: JSON.parse(JSON.stringify(resolvedRecips)),
        broadcastGroup: task.broadcastGroup || '',
        template: task.template || '',
        variables: {
          ...createDefaultScheduleVariables(),
          ...JSON.parse(JSON.stringify(task.variables || {})),
        },
        enabled: task.enabled || false,
        timezone: task.timezone || 'Asia/Shanghai'
      };
    } else {
      editingScheduleId.value = null;
      scheduleForm.value = createDefaultScheduleForm();
    }
    showScheduleModal.value = true;
    return true;
  };

  const buildSchedulePayload = (task = {}) => {
    const payload = {
      ...task,
      recipients: Array.isArray(task.recipients)
        ? task.recipients.map(recipient => (recipient || '').trim()).filter(Boolean)
        : []
    };
    delete payload.resolvedRecipients;
    payload.broadcastGroup = typeof payload.broadcastGroup === 'string'
      ? payload.broadcastGroup.trim()
      : '';
    if (payload.broadcastGroup) {
      delete payload.recipients;
    } else {
      delete payload.broadcastGroup;
    }
    return payload;
  };

  const saveSchedule = async () => {
    if (scheduleSaving.value) return false;

    const validation = validateScheduleDraft(scheduleForm.value, broadcastGroups.value);
    if (!validation.valid) {
      feedback.error(validation.reason);
      return false;
    }

    const scheduleId = editingScheduleId.value;
    if (scheduleId && !beginScheduleMutation(scheduleId)) return false;
    scheduleSaving.value = true;

    try {
      const payload = buildSchedulePayload(scheduleForm.value);
      if (scheduleId) {
        await api.put('/scheduled-messages', payload, { params: { id: scheduleId } });
      } else {
        await api.post('/scheduled-messages', payload);
      }
      feedback.success(scheduleId ? '任务更新成功' : '任务创建成功');
      showScheduleModal.value = false;
      await loadScheduledMessages();
      return true;
    } catch (error) {
      console.error('保存任务失败:', error);
      feedback.error(`保存失败: ${extractError(error, '未知错误')}`);
      return false;
    } finally {
      scheduleSaving.value = false;
      if (scheduleId) setScheduleMutating(scheduleId, false);
    }
  };

  const deleteSchedule = async (id) => {
    if (!beginScheduleMutation(id)) return false;

    try {
      if (!(await feedback.confirm('确定要删除这个任务吗？', { variant: 'danger', confirmText: '删除' }))) {
        return false;
      }

      await api.delete('/scheduled-messages', { params: { id } });
      feedback.success('任务删除成功');
      await loadScheduledMessages();
      return true;
    } catch (error) {
      console.error('删除任务失败:', error);
      feedback.error(`删除失败: ${extractError(error, '未知错误')}`);
      return false;
    } finally {
      setScheduleMutating(id, false);
    }
  };

  const toggleSchedule = async (task) => {
    if (!beginScheduleMutation(task.id)) return false;

    try {
      await api.put('/scheduled-messages', buildSchedulePayload({ ...task, enabled: !task.enabled }), {
        params: { id: task.id }
      });
      await loadScheduledMessages();
      return true;
    } catch (error) {
      console.error('切换任务状态失败:', error);
      feedback.error(`操作失败: ${extractError(error, '未知错误')}`);
      return false;
    } finally {
      setScheduleMutating(task.id, false);
    }
  };

  const isScheduleTriggering = (id) => triggeringScheduleIds.value.has(id);

  const setScheduleTriggering = (id, triggering) => {
    const nextIds = new Set(triggeringScheduleIds.value);
    if (triggering) nextIds.add(id);
    else nextIds.delete(id);
    triggeringScheduleIds.value = nextIds;
  };

  const getLastScheduleTriggerResult = (id) => lastScheduleTriggerResults.value.get(id) || null;

  const saveScheduleTriggerResult = (id, result) => {
    const nextResults = new Map(lastScheduleTriggerResults.value);
    nextResults.set(id, result);
    lastScheduleTriggerResults.value = nextResults;
  };

  const triggerSchedule = async (id) => {
    if (!beginScheduleMutation(id)) return null;

    setScheduleTriggering(id, true);
    let requestStarted = false;

    try {
      const previouslyUnknown = blockedUnknownScheduleIds.has(id);
      const confirmationMessage = previouslyUnknown
        ? '这个任务上次存在未确认投递，直接重触发可能造成重复消息。请先核对接收端；仍要执行吗？'
        : '确定要立即执行这个任务吗？';
      if (!(await feedback.confirm(confirmationMessage, { confirmText: previouslyUnknown ? '确认重触发' : '执行' }))) {
        return null;
      }
      if (previouslyUnknown) blockedUnknownScheduleIds.delete(id);

      requestStarted = true;
      const { data } = await api.post('/scheduled-messages', null, {
        params: { action: 'trigger', id },
        timeout: 300000,
      });
      const result = normalizeTriggerResult(data, { expectedJobId: id });
      saveScheduleTriggerResult(id, result);
      if (result.deliveryUnknown) blockedUnknownScheduleIds.add(id);
      else blockedUnknownScheduleIds.delete(id);

      if (result.status === 'success') {
        feedback.success(formatTriggerFeedback(result));
      } else {
        feedback.error(formatTriggerFeedback(result));
      }
      return result;
    } catch (error) {
      console.error('触发任务失败:', error);
      const fallbackMessage = extractError(error, '未知错误');
      const result = normalizeTriggerResult(error?.response?.data, {
        requestFailed: true,
        requestStarted,
        deliveryUnknown: requestStarted && !error?.response,
        expectedJobId: id,
        fallbackMessage,
      });
      saveScheduleTriggerResult(id, result);
      if (result.deliveryUnknown) blockedUnknownScheduleIds.add(id);
      else blockedUnknownScheduleIds.delete(id);
      feedback.error(formatTriggerFeedback(result));
      return result;
    } finally {
      setScheduleTriggering(id, false);
      setScheduleMutating(id, false);
    }
  };

  const sendInstantMessage = async (content, recipients) => {
    if (instantMessageSending.value) return null;
    const contentValidation = validateSendContent(content);
    const normalizedContent = contentValidation.content;
    const recipientValidation = validateSendRecipients(recipients);
    const normalizedRecipients = recipientValidation.recipients;
    const requestFingerprint = createSendFingerprint(normalizedContent, normalizedRecipients);
    if (!contentValidation.valid) {
      feedback.error(contentValidation.error);
      return null;
    }
    if (!recipientValidation.valid) {
      feedback.error(recipientValidation.error);
      return null;
    }

    instantMessageSending.value = true;
    let requestStarted = false;
    try {
      if (blockedUnknownInstantFingerprints.has(requestFingerprint)) {
        const confirmed = await feedback.confirm(
          '同一即时消息上次存在未确认投递，直接重发可能造成重复。请先核对接收端；仍要重发吗？',
          { confirmText: '确认重发' },
        );
        if (!confirmed) return null;
        blockedUnknownInstantFingerprints.delete(requestFingerprint);
      }

      requestStarted = true;
      const { data } = await api.post(
        '/instant-message/send-instant-message',
        { content: normalizedContent, recipients: normalizedRecipients },
        { timeout: 300000 },
      );
      const result = normalizeSendResult(data, { fallbackRecipients: normalizedRecipients });
      if (result.deliveryUnknown) {
        const retryRecipients = getFailedSendRecipients(result, normalizedRecipients);
        recordUnknownDeliveryFingerprints(
          blockedUnknownInstantFingerprints,
          requestFingerprint,
          createSendFingerprint(normalizedContent, retryRecipients),
        );
      }
      if (result.status === 'success') feedback.success(formatSendFeedback(result));
      else feedback.error(formatSendFeedback(result));
      return result;
    } catch (error) {
      console.error('即时发送失败:', error);
      if (!requestStarted) {
        feedback.error(`重发确认失败：${extractError(error, '未知错误')}`);
        return null;
      }
      const result = normalizeSendResult(error?.response?.data, {
        requestFailed: true,
        deliveryUnknown: !error?.response,
        fallbackMessage: extractError(error, '未知错误'),
        fallbackRecipients: normalizedRecipients,
      });
      if (result.deliveryUnknown) {
        const retryRecipients = getFailedSendRecipients(result, normalizedRecipients);
        recordUnknownDeliveryFingerprints(
          blockedUnknownInstantFingerprints,
          requestFingerprint,
          createSendFingerprint(normalizedContent, retryRecipients),
        );
      }
      feedback.error(formatSendFeedback(result));
      return result;
    } finally {
      instantMessageSending.value = false;
    }
  };

  return {
    scheduledMessages,
    broadcastGroups,
    showScheduleModal,
    editingScheduleId,
    scheduleForm,
    scheduleSaving,
    loadScheduledMessages,
    getBroadcastGroupRecipients,
    addBroadcastGroupMember,
    removeBroadcastGroupMember,
    openScheduleEditor,
    saveSchedule,
    deleteSchedule,
    toggleSchedule,
    isScheduleMutating,
    isScheduleTriggering,
    getLastScheduleTriggerResult,
    triggerSchedule,
    instantMessageSending,
    sendInstantMessage,
  };
}
