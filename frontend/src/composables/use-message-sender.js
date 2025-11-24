import { ref } from 'vue';
import { getAuthHeaders } from '../services/api';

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
      const token = localStorage.getItem('appPassword') || localStorage.getItem('adminSecret');
      const res = await fetch(`${baseURL}/whatsapp/contacts`, {
        headers: token ? { 'Authorization': `Bearer ${token}` } : {}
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

  
  const applyTemplate = () => {
    if (!selectedTemplate.value) return;
    const tpl = templates.value.find(t => t.id === selectedTemplate.value);
    if (!tpl) return;
    const now = new Date();
    const dayOfWeek = now.getDay();
    const schedule = tpl.weeklySchedule?.find(s => s.day === dayOfWeek);
    let content = tpl.content || '';
    content = content.replace(/\{date\}/g, `${now.getMonth() + 1}月${now.getDate()}日`);
    content = content.replace(/\{book\}/g, schedule?.book || '');
    content = content.replace(/\{chapter\}/g, schedule?.chapter || '');
    content = content.replace(/\{weekday\}/g, ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dayOfWeek]);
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
    return typeof structuredClone === 'function' ? structuredClone(tpl) : JSON.parse(JSON.stringify(tpl));
  };

  const openTemplateEditor = (tpl = null) => {
    if (tpl) {
      editingTemplate.value = tpl.id;
      // 使用深拷贝避免修改原始数据
      const clonedTpl = cloneTemplate(tpl);
      templateForm.value = {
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
      const token = localStorage.getItem('appPassword') || localStorage.getItem('adminSecret');
      if (!token) {
        alert('⚠️ 未登录，模板将仅保存在本地');
      }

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
        const adminSecret = localStorage.getItem('appPassword');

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

              const headers = { 'Content-Type': 'application/json' };
              if (adminSecret) {
                headers['Authorization'] = `Bearer ${adminSecret}`;
              }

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

  return {
    groups,
    selectedGroupIds,
    messageToSend,
    selectedTemplate,
    templates,
    showTemplateModal,
    editingTemplate,
    templateForm,
    loadGroups,
    loadTemplatesLocal,
    applyTemplate,
    openTemplateEditor,
    saveTemplate,
    deleteTemplate,
    sendMessageToGroups,
  };
}
