// 定时消息管理 composable：定时任务 CRUD、广播群组管理、即时发送
import { ref } from 'vue';
import api from '../services/http-client';
import { resolveBroadcastGroupRecipients, resolveMessageRecipients } from './use-message-sender';
import { useFeedback } from './use-feedback';

function extractError(error, fallback) {
  const payload = error?.response?.data;
  return payload?.message || payload?.error || error?.message || fallback;
}

// baseURL 参数保留以兼容历史调用，实际请求统一走 http-client 的 axios 实例
export function useScheduleManagement(_baseURL) {
  const feedback = useFeedback();
  const scheduledMessages = ref([]);
  const broadcastGroups = ref({});
  const showScheduleModal = ref(false);
  const editingScheduleId = ref(null);
  const scheduleForm = ref({
    name: '',
    weekday: 1,
    time: '10:00',
    recipients: [],
    resolvedRecipients: [],
    broadcastGroup: '',
    template: '',
    variables: {
      startDate: new Date().toISOString().split('T')[0],
      startChapter: 1,
      meetingDay: '五'
    },
    enabled: false,
    timezone: 'Asia/Shanghai'
  });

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
    try {
      const { data } = await api.get('/scheduled-messages');
      broadcastGroups.value = data?.broadcastGroups && typeof data.broadcastGroups === 'object'
        ? data.broadcastGroups
        : {};
      scheduledMessages.value = Array.isArray(data?.messages)
        ? data.messages.map(task => ({
            ...task,
            resolvedRecipients: resolveRecipients(task, broadcastGroups.value)
          }))
        : [];
    } catch (e) {
      console.error('加载定时任务失败:', e);
    }
  };

  const openScheduleEditor = (task = null) => {
    if (task) {
      editingScheduleId.value = task.id;
      const resolvedRecips = resolveRecipients(task);
      const editableRecipients = Array.isArray(task.recipients) && task.recipients.length > 0
        ? task.recipients
        : [];
      scheduleForm.value = {
        name: task.name || '',
        weekday: task.weekday || 1,
        time: task.time || '10:00',
        recipients: JSON.parse(JSON.stringify(editableRecipients)),
        resolvedRecipients: JSON.parse(JSON.stringify(resolvedRecips)),
        broadcastGroup: task.broadcastGroup || '',
        template: task.template || '',
        variables: JSON.parse(JSON.stringify(task.variables || {
          startDate: new Date().toISOString().split('T')[0],
          startChapter: 1,
          meetingDay: '五'
        })),
        enabled: task.enabled || false,
        timezone: task.timezone || 'Asia/Shanghai'
      };
    } else {
      editingScheduleId.value = null;
      scheduleForm.value = {
        name: '',
        weekday: 1,
        time: '10:00',
        recipients: [],
        resolvedRecipients: [],
        broadcastGroup: '',
        template: '',
        variables: {
          startDate: new Date().toISOString().split('T')[0],
          startChapter: 1,
          meetingDay: '五'
        },
        enabled: false,
        timezone: 'Asia/Shanghai'
      };
    }
    showScheduleModal.value = true;
  };

  const buildSchedulePayload = (task = {}) => {
    const payload = {
      ...task,
      recipients: Array.isArray(task.recipients)
        ? task.recipients.map(recipient => (recipient || '').trim()).filter(Boolean)
        : []
    };
    delete payload.resolvedRecipients;
    if (!payload.recipients.length && payload.broadcastGroup) {
      delete payload.recipients;
    }
    return payload;
  };

  const saveSchedule = async () => {
    if (!scheduleForm.value.name.trim()) {
      feedback.error('请填写任务名称');
      return;
    }

    try {
      const payload = buildSchedulePayload(scheduleForm.value);
      if (editingScheduleId.value) {
        await api.put('/scheduled-messages', payload, { params: { id: editingScheduleId.value } });
      } else {
        await api.post('/scheduled-messages', payload);
      }
      feedback.success(editingScheduleId.value ? '任务更新成功' : '任务创建成功');
      showScheduleModal.value = false;
      await loadScheduledMessages();
    } catch (error) {
      console.error('保存任务失败:', error);
      feedback.error(`保存失败: ${extractError(error, '未知错误')}`);
    }
  };

  const deleteSchedule = async (id) => {
    if (!(await feedback.confirm('确定要删除这个任务吗？', { variant: 'danger', confirmText: '删除' }))) return;

    try {
      await api.delete('/scheduled-messages', { params: { id } });
      feedback.success('任务删除成功');
      await loadScheduledMessages();
    } catch (error) {
      console.error('删除任务失败:', error);
      feedback.error(`删除失败: ${extractError(error, '未知错误')}`);
    }
  };

  const toggleSchedule = async (task) => {
    try {
      await api.put('/scheduled-messages', buildSchedulePayload({ ...task, enabled: !task.enabled }), {
        params: { id: task.id }
      });
      await loadScheduledMessages();
    } catch (error) {
      console.error('切换任务状态失败:', error);
      feedback.error(`操作失败: ${extractError(error, '未知错误')}`);
    }
  };

  const triggerSchedule = async (id) => {
    if (!(await feedback.confirm('确定要立即执行这个任务吗？', { confirmText: '执行' }))) return;

    try {
      await api.post('/scheduled-messages', null, { params: { action: 'trigger', id } });
      feedback.success('任务已触发');
    } catch (error) {
      console.error('触发任务失败:', error);
      feedback.error(`触发失败: ${extractError(error, '未知错误')}`);
    }
  };

  const sendInstantMessage = async (content, recipients) => {
    if (!content.trim() || !recipients.length) {
      feedback.error('请填写消息内容并选择接收者');
      return;
    }

    try {
      await api.post('/instant-message/send-instant-message', { content, recipients });
      feedback.success('消息发送成功');
    } catch (error) {
      console.error('即时发送失败:', error);
      feedback.error(`发送失败: ${extractError(error, '未知错误')}`);
    }
  };

  return {
    scheduledMessages,
    broadcastGroups,
    showScheduleModal,
    editingScheduleId,
    scheduleForm,
    loadScheduledMessages,
    getBroadcastGroupRecipients,
    addBroadcastGroupMember,
    removeBroadcastGroupMember,
    openScheduleEditor,
    saveSchedule,
    deleteSchedule,
    toggleSchedule,
    triggerSchedule,
    sendInstantMessage,
  };
}
