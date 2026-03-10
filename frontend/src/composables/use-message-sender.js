import { ref } from 'vue';
import { getAuthHeaders } from '../services/api';

export function resolveBroadcastGroupRecipients(groupKey = '', groupsMap = {}) {
  if (groupKey && Array.isArray(groupsMap?.[groupKey])) {
    return groupsMap[groupKey];
  }

  return [];
}

export function resolveMessageRecipients(task = {}, groupsMap = {}) {
  if (Array.isArray(task.recipients) && task.recipients.length > 0) {
    return task.recipients;
  }

  return resolveBroadcastGroupRecipients(task.broadcastGroup, groupsMap);
}

const TEMPLATE_PLACEHOLDER_REGEX = /\{[A-Za-z][A-Za-z0-9_]*\}|\$\{[A-Za-z][A-Za-z0-9_]*\}/g
const FRONTEND_ALLOWED_PLACEHOLDERS = new Set([
  '{DATE}',
  '{WEEKDAY}',
  '{CHAPTER}',
  '{YEAR}',
  '{year}',
  '{Year}',
  '${YEAR}',
  '{READING}',
  '{SAINT}',
])

export function validateScheduleTemplate(template = '', variables = {}) {
  const normalizedTemplate = String(template || '')
  const placeholders = [...new Set(normalizedTemplate.match(TEMPLATE_PLACEHOLDER_REGEX) || [])]
  const unknownPlaceholders = placeholders.filter(placeholder => !FRONTEND_ALLOWED_PLACEHOLDERS.has(placeholder))

  if (unknownPlaceholders.length > 0) {
    return {
      valid: false,
      reason: `模板包含未支持的占位符：${unknownPlaceholders.join('、')}`
    }
  }

  const requiresDailyPlan = normalizedTemplate.includes('{READING}') || normalizedTemplate.includes('{SAINT}')
  if (requiresDailyPlan && variables?.includeDailyPlan !== true) {
    return {
      valid: false,
      reason: '模板使用了 {READING} 或 {SAINT}，请启用 includeDailyPlan'
    }
  }

  return { valid: true, reason: '' }
}

export function useMessageSender() {
  const groups = ref([]);
  const selectedGroupIds = ref([]);
  const messageToSend = ref('');
  const selectedTemplate = ref('');

  const templates = ref([]);
  const showTemplateModal = ref(false);
  const editingTemplate = ref(null);
  const templateForm = ref({
    name: '',
    content: '',
    weeklySchedule: Array.from({ length: 7 }, (_, i) => ({
      day: i === 6 ? 0 : i + 1,
      book: '出埃及记',
      chapter: 24 + i
    }))
  });

  const baseURL = import.meta.env.VITE_API_BASE || '/api';

  const loadGroups = async () => {
    try {
      const res = await fetch(`${baseURL}/whatsapp/contacts`, {
        headers: getAuthHeaders()
      });
      const data = await res.json();
      groups.value = data.groups || [];
    } catch (e) {
      console.error('加载群组失败:', e);
      groups.value = [];
    }
  };

  // 模板归一化函数
  const normalizeTemplate = (t) => ({
    ...t,
    content: t.content || t.template || '',
    weeklySchedule: t.weeklySchedule || createDefaultTemplate().weeklySchedule
  });

  const loadTemplatesLocal = () => {
    // 从服务端加载共享模板，失败时回退localStorage
    (async () => {
      try {
        const res = await fetch(`${baseURL}/scheduled-messages`, { headers: { ...getAuthHeaders() } });
        if (res.ok) {
          const data = await res.json();
          const rawTemplates = Array.isArray(data.templates) ? data.templates : [];
          // 归一化模板结构
          templates.value = rawTemplates.map(normalizeTemplate);
          // 同步一份到本地，便于离线回退
          localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
          return;
        }
        // 非200，回退本地并归一化
        const saved = localStorage.getItem('whatsapp_templates');
        templates.value = saved ? JSON.parse(saved).map(normalizeTemplate) : [];
      } catch {
        // 异常时也回退本地并归一化
        const saved = localStorage.getItem('whatsapp_templates');
        templates.value = saved ? JSON.parse(saved).map(normalizeTemplate) : [];
      }
    })();
  };

  // 统一模板变量格式（小写转大写）
  const normalizeTemplatePlaceholders = (content) => {
    if (!content) return '';
    return content.replace(/\{([a-z]+)\}/gi, (_, key) => '{' + key.toUpperCase() + '}');
  };

  const applyTemplate = () => {
    if (!selectedTemplate.value) return;
    const tpl = templates.value.find(t => t.id === selectedTemplate.value);
    if (!tpl) return;
    const now = new Date();
    const dayOfWeek = now.getDay();
    const schedule = tpl.weeklySchedule?.find(s => s.day === dayOfWeek);
    let content = normalizeTemplatePlaceholders(tpl.content || '');
    // 统一使用大写变量
    content = content.replace(/\{DATE\}/g, `${now.getMonth() + 1}月${now.getDate()}日`);
    content = content.replace(/\{BOOK\}/g, schedule?.book || '');
    content = content.replace(/\{CHAPTER\}/g, schedule?.chapter || '');
    content = content.replace(/\{WEEKDAY\}/g, ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dayOfWeek]);
    messageToSend.value = content;
  };

  // 默认模板构造器，避免重复代码
  const createDefaultTemplate = () => ({
    name: '',
    content: '',
    weeklySchedule: Array.from({ length: 7 }, (_, i) => ({
      day: i === 6 ? 0 : i + 1,
      book: '出埃及记',
      chapter: 24 + i
    }))
  });

  // 深拷贝模板，避免直接引用
  const cloneTemplate = (tpl) => {
    return JSON.parse(JSON.stringify(tpl));
  };

  const openTemplateEditor = (tpl = null) => {
    if (tpl) {
      editingTemplate.value = tpl.id;
      // 使用深拷贝避免修改原始数据
      const clonedTpl = cloneTemplate(tpl);
      templateForm.value = {
        ...createDefaultTemplate(),
        ...clonedTpl,
        // 兼容旧版本的 template 字段
        content: clonedTpl.content ?? clonedTpl.template ?? '',
        // 确保 weeklySchedule 存在
        weeklySchedule: clonedTpl.weeklySchedule || createDefaultTemplate().weeklySchedule
      };
    } else {
      editingTemplate.value = null;
      templateForm.value = createDefaultTemplate();
    }
    showTemplateModal.value = true;
  };

  const saveTemplate = async () => {
    if (!templateForm.value.name.trim() || !templateForm.value.content.trim()) {
      alert('请填写模板名称与内容');
      return;
    }

    try {
      if (editingTemplate.value) {
        const idx = templates.value.findIndex(t => t.id === editingTemplate.value);
        if (idx !== -1) {
          templates.value[idx] = { ...templateForm.value, id: editingTemplate.value };
        }
      } else {
        templates.value.push({ ...templateForm.value, id: Date.now().toString() });
      }

      // 尝试保存到服务端并处理结果
      const resp = await fetch(`${baseURL}/scheduled-messages?scope=templates`, {
        method: 'PUT',
        headers: {
          ...getAuthHeaders(),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ templates: templates.value })
      });

      if (!resp.ok) {
        if (resp.status === 401) {
          alert('⚠️ 没有管理员权限，模板将仅保存在本地');
        } else {
          throw new Error(`保存失败: ${resp.status}`);
        }
      }

      // 无论服务端是否成功，都保存到本地作为备份
      localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));

      alert(editingTemplate.value ? '✅ 模板更新成功' : '✅ 模板创建成功');
      showTemplateModal.value = false;
    } catch (error) {
      console.error('保存模板失败:', error);
      alert(`❌ 保存失败: ${error.message}\n模板已保存到本地缓存`);
      // 即使失败也保存到本地
      localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
      showTemplateModal.value = false;
    }
  };

  const deleteTemplate = async (id) => {
    if (!confirm('确定要删除这个模板吗？')) return;

    try {
      templates.value = templates.value.filter(t => t.id !== id);

      // 尝试保存到服务端
      const resp = await fetch(`${baseURL}/scheduled-messages?scope=templates`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify({ templates: templates.value })
      });

      if (!resp.ok) {
        if (resp.status === 401) {
          console.warn('没有管理员权限，删除仅保存在本地');
        } else {
          throw new Error(`删除失败: ${resp.status}`);
        }
      }

      // 无论服务端是否成功，都保存到本地
      localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
      alert('✅ 模板删除成功');
    } catch (error) {
      console.error('删除模板失败:', error);
      alert(`❌ 删除失败: ${error.message}\n已从本地缓存中删除`);
      // 即使失败也保存到本地
      localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
    }
  };

  const sendMessageToGroups = async () => {
    try {
      if (selectedGroupIds.value.length === 0 || !messageToSend.value.trim()) {
        alert('请选择接收者并输入消息内容');
        return;
      }

      const total = selectedGroupIds.value.length;
      const messageContent = messageToSend.value;
      const recipients = [...selectedGroupIds.value];

      // 立即清空表单
      messageToSend.value = '';
      selectedGroupIds.value = [];
      selectedTemplate.value = '';

      console.log(`开始后台发送消息到 ${total} 个接收者...`);

      // 后台异步发送
      (async () => {
        let success = 0, fail = 0;
        const BATCH_SIZE = 5;

        // 加载保存的手机号映射
        const phoneNumbers = JSON.parse(localStorage.getItem('contactPhoneNumbers') || '{}');

        for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
          const batch = recipients.slice(i, i + BATCH_SIZE);
          const promises = batch.map(async (gid) => {
            try {
              // 如果是LID格式且有保存的手机号，使用标准格式
              let targetJid = gid;
              if (gid.includes('@lid') && phoneNumbers[gid]) {
                targetJid = `${phoneNumbers[gid]}@s.whatsapp.net`;
                console.log(`🔄 使用标准JID: ${gid} -> ${targetJid}`);
              }

              const headers = {
                ...getAuthHeaders(),
                'Content-Type': 'application/json'
              };

              const resp = await fetch(`${baseURL}/whatsapp/send`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ to: targetJid, message: messageContent })
              });
              return resp.ok;
            } catch {
              return false;
            }
          });

          const results = await Promise.all(promises);
          success += results.filter(r => r).length;
          fail += results.filter(r => !r).length;

          console.log(`发送进度: ${success + fail}/${total} (成功: ${success}, 失败: ${fail})`);

          if (i + BATCH_SIZE < recipients.length) {
            await new Promise(r => setTimeout(r, 500));
          }
        }

        console.log(`✅ 发送完成！成功: ${success}, 失败: ${fail}`);
      })();

    } catch (e) {
      console.error('发送失败:', e);
    }
  };

  // 定时任务管理状态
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
      if (task.broadcastGroup !== groupKey) {
        return task;
      }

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

  // 加载定时任务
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

  // 打开任务编辑器
  const openScheduleEditor = (task = null) => {
    if (task) {
      editingScheduleId.value = task.id;
      const resolvedRecipients = resolveRecipients(task);
      const editableRecipients = Array.isArray(task.recipients) && task.recipients.length > 0
        ? task.recipients
        : [];
      scheduleForm.value = {
        name: task.name || '',
        weekday: task.weekday || 1,
        time: task.time || '10:00',
        recipients: JSON.parse(JSON.stringify(editableRecipients)),
        resolvedRecipients: JSON.parse(JSON.stringify(resolvedRecipients)),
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

  // 保存定时任务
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

  // 删除定时任务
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

  // 切换任务启用状态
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

  // 立即触发任务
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

  // 即时发送消息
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
    groups,
    selectedGroupIds,
    messageToSend,
    selectedTemplate,
    templates,
    showTemplateModal,
    editingTemplate,
    templateForm,
    scheduledMessages,
    broadcastGroups,
    showScheduleModal,
    editingScheduleId,
    scheduleForm,
    loadGroups,
    loadTemplatesLocal,
    loadScheduledMessages,
    getBroadcastGroupRecipients,
    addBroadcastGroupMember,
    removeBroadcastGroupMember,
    applyTemplate,
    openTemplateEditor,
    saveTemplate,
    deleteTemplate,
    openScheduleEditor,
    saveSchedule,
    deleteSchedule,
    toggleSchedule,
    triggerSchedule,
    sendInstantMessage,
    sendMessageToGroups,
    normalizeTemplatePlaceholders,
    validateScheduleTemplate,
  };
}
