// 定时消息管理 composable：定时任务 CRUD、广播群组管理、即时发送
import { ref } from 'vue';
import { getAuthHeaders } from '../services/api';
import { resolveBroadcastGroupRecipients, resolveMessageRecipients } from './use-message-sender';

export function useScheduleManagement(baseURL) {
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

  const parseErrorMessage = async (resp, fallbackMessage) => {
    try {
      const data = await resp.json();
      return data?.error || fallbackMessage;
    } catch {
      return fallbackMessage;
    }
  };

  const mutateBroadcastGroupMember = async (groupKey, action, recipient) => {
    const normalizedRecipient = typeof recipient === 'string' ? recipient.trim() : '';
    if (!normalizedRecipient) {
      throw new Error('群组标识不能为空');
    }

    const resp = await fetch(`${baseURL}/scheduled-messages?scope=broadcast-group-members&groupKey=${encodeURIComponent(groupKey)}&action=${encodeURIComponent(action)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ recipient: normalizedRecipient })
    });

    if (!resp.ok) {
      throw new Error(await parseErrorMessage(resp, `共享广播群组更新失败: ${resp.status}`));
    }

    const data = await resp.json();
    updateBroadcastGroupRecipients(groupKey, Array.isArray(data.recipients) ? data.recipients : []);
    await loadScheduledMessages();
    return Array.isArray(data.recipients) ? data.recipients : [];
  };

  const addBroadcastGroupMember = async (groupKey, recipient) => {
    return mutateBroadcastGroupMember(groupKey, 'add', recipient);
  };

  const removeBroadcastGroupMember = async (groupKey, recipient) => {
    return mutateBroadcastGroupMember(groupKey, 'remove', recipient);
  };

  const loadScheduledMessages = async () => {
    try {
      const res = await fetch(`${baseURL}/scheduled-messages`, {
        headers: { ...getAuthHeaders() }
      });
      if (res.ok) {
        const data = await res.json();
        broadcastGroups.value = data.broadcastGroups && typeof data.broadcastGroups === 'object'
          ? data.broadcastGroups
          : {};
        scheduledMessages.value = Array.isArray(data.messages)
          ? data.messages.map(task => ({
              ...task,
              resolvedRecipients: resolveRecipients(task, broadcastGroups.value)
            }))
          : [];
      }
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
      alert('请填写任务名称');
      return;
    }

    try {
      const method = editingScheduleId.value ? 'PUT' : 'POST';
      const url = editingScheduleId.value
        ? `${baseURL}/scheduled-messages?id=${editingScheduleId.value}`
        : `${baseURL}/scheduled-messages`;

      const resp = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify(buildSchedulePayload(scheduleForm.value))
      });

      if (!resp.ok) throw new Error(`保存失败: ${resp.status}`);

      alert(editingScheduleId.value ? '✅ 任务更新成功' : '✅ 任务创建成功');
      showScheduleModal.value = false;
      await loadScheduledMessages();
    } catch (error) {
      console.error('保存任务失败:', error);
      alert(`❌ 保存失败: ${error.message}`);
    }
  };

  const deleteSchedule = async (id) => {
    if (!confirm('确定要删除这个任务吗？')) return;

    try {
      const resp = await fetch(`${baseURL}/scheduled-messages?id=${id}`, {
        method: 'DELETE',
        headers: { ...getAuthHeaders() }
      });

      if (!resp.ok) throw new Error(`删除失败: ${resp.status}`);

      alert('✅ 任务删除成功');
      await loadScheduledMessages();
    } catch (error) {
      console.error('删除任务失败:', error);
      alert(`❌ 删除失败: ${error.message}`);
    }
  };

  const toggleSchedule = async (task) => {
    try {
      const resp = await fetch(`${baseURL}/scheduled-messages?id=${task.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify(buildSchedulePayload({ ...task, enabled: !task.enabled }))
      });

      if (!resp.ok) throw new Error(`更新失败: ${resp.status}`);

      await loadScheduledMessages();
    } catch (error) {
      console.error('切换任务状态失败:', error);
      alert(`❌ 操作失败: ${error.message}`);
    }
  };

  const triggerSchedule = async (id) => {
    if (!confirm('确定要立即执行这个任务吗？')) return;

    try {
      const resp = await fetch(`${baseURL}/scheduled-messages?action=trigger&id=${id}`, {
        method: 'POST',
        headers: { ...getAuthHeaders() }
      });

      if (!resp.ok) throw new Error(`触发失败: ${resp.status}`);

      alert('✅ 任务已触发');
    } catch (error) {
      console.error('触发任务失败:', error);
      alert(`❌ 触发失败: ${error.message}`);
    }
  };

  const sendInstantMessage = async (content, recipients) => {
    if (!content.trim() || !recipients.length) {
      alert('请填写消息内容并选择接收者');
      return;
    }

    try {
      const resp = await fetch(`${baseURL}/instant-message/send-instant-message`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify({ content, recipients })
      });

      if (!resp.ok) throw new Error(`发送失败: ${resp.status}`);

      alert('✅ 消息发送成功');
    } catch (error) {
      console.error('即时发送失败:', error);
      alert(`❌ 发送失败: ${error.message}`);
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
