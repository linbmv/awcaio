// 发送工作流 composable：群组选择、消息发送
import { ref } from 'vue';
import api from '../services/http-client';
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

function arraysEqual(left, right) {
  return Array.isArray(left)
    && Array.isArray(right)
    && left.length === right.length
    && left.every((value, index) => value === right[index]);
}

export function useSendWorkflow() {
  const feedback = useFeedback();
  const groups = ref([]);
  const selectedGroupIds = ref([]);
  const messageToSend = ref('');
  const sending = ref(false);
  const lastSendResult = ref(null);
  const blockedUnknownDeliveryFingerprints = new Set();

  const loadGroups = async () => {
    try {
      const { data } = await api.get('/whatsapp/groups');
      groups.value = data?.groups || [];
    } catch (e) {
      console.error('加载群组失败:', e);
      groups.value = [];
    }
  };

  const sendMessageToGroups = async (selectedTemplateRef) => {
    if (sending.value) return null;

    const draftSnapshot = {
      content: messageToSend.value,
      recipients: [...selectedGroupIds.value],
      template: selectedTemplateRef?.value,
    };
    const contentValidation = validateSendContent(draftSnapshot.content);
    const messageContent = contentValidation.content;
    const recipientValidation = validateSendRecipients(draftSnapshot.recipients);
    const recipients = recipientValidation.recipients;
    const requestFingerprint = createSendFingerprint(messageContent, recipients);
    const draftIsUnchanged = () => messageToSend.value === draftSnapshot.content
      && arraysEqual(selectedGroupIds.value, draftSnapshot.recipients)
      && (!selectedTemplateRef || selectedTemplateRef.value === draftSnapshot.template);

    if (!contentValidation.valid) {
      feedback.error(contentValidation.error);
      return null;
    }
    if (!recipientValidation.valid) {
      feedback.error(recipientValidation.error);
      return null;
    }

    sending.value = true;
    let requestStarted = false;
    try {
      if (blockedUnknownDeliveryFingerprints.has(requestFingerprint)) {
        const confirmed = await feedback.confirm(
          '同一消息上次存在未确认投递，直接重发可能造成重复。请先核对接收端；仍要重发吗？',
          { confirmText: '确认重发' },
        );
        if (!confirmed) return null;
        blockedUnknownDeliveryFingerprints.delete(requestFingerprint);
      }

      requestStarted = true;
      const { data } = await api.post(
        '/instant-message/send-instant-message',
        { content: messageContent, recipients },
        { timeout: 300000 },
      );
      const result = normalizeSendResult(data, { fallbackRecipients: recipients });
      lastSendResult.value = result;

      if (result.status === 'success') {
        if (draftIsUnchanged()) {
          messageToSend.value = '';
          selectedGroupIds.value = [];
          if (selectedTemplateRef) selectedTemplateRef.value = '';
        }
        feedback.success(formatSendFeedback(result));
      } else {
        if (draftIsUnchanged()) {
          const retryRecipients = getFailedSendRecipients(result, recipients);
          selectedGroupIds.value = retryRecipients;
          if (result.deliveryUnknown) {
            recordUnknownDeliveryFingerprints(
              blockedUnknownDeliveryFingerprints,
              requestFingerprint,
              createSendFingerprint(messageContent, retryRecipients),
            );
          }
        }
        feedback.error(formatSendFeedback(result));
      }
      return result;
    } catch (e) {
      console.error('发送失败:', e);
      if (!requestStarted) {
        feedback.error(`重发确认失败：${e?.message || '未知错误'}`);
        return null;
      }
      const result = normalizeSendResult(e?.response?.data, {
        requestFailed: true,
        deliveryUnknown: !e?.response,
        fallbackMessage: e?.response?.data?.error || e?.message || '未知错误',
        fallbackRecipients: recipients,
      });
      lastSendResult.value = result;
      if (draftIsUnchanged()) {
        const retryRecipients = getFailedSendRecipients(result, recipients);
        selectedGroupIds.value = retryRecipients;
        if (result.deliveryUnknown) {
          recordUnknownDeliveryFingerprints(
            blockedUnknownDeliveryFingerprints,
            requestFingerprint,
            createSendFingerprint(messageContent, retryRecipients),
          );
        }
      }
      feedback.error(formatSendFeedback(result));
      return result;
    } finally {
      sending.value = false;
    }
  };

  return {
    groups,
    selectedGroupIds,
    messageToSend,
    sending,
    lastSendResult,
    loadGroups,
    sendMessageToGroups,
  };
}
