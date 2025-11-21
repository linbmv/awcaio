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
      const res = await fetch(`${baseURL}/whatsapp/contacts`);
      const data = await res.json();
      groups.value = data.groups || [];
    } catch (e) {
      console.error('加载群组失败:', e);
      groups.value = [];
    }
  };

  const loadTemplatesLocal = () => {
    // 从服务端加载共享模板，失败时回退localStorage
    (async () => {
      try {
        const res = await fetch(`${baseURL}/scheduled-messages`, { headers: { ...getAuthHeaders() } });
        if (res.ok) {
          const data = await res.json();
          templates.value = Array.isArray(data.templates) ? data.templates : [];
          // 同步一份到本地，便于离线回退
          localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
          return;
        }
        // 非200，回退本地
        const saved = localStorage.getItem('whatsapp_templates');
        templates.value = saved ? JSON.parse(saved) : [];
      } catch {
        const saved = localStorage.getItem('whatsapp_templates');
        templates.value = saved ? JSON.parse(saved) : [];
      }
    })();
  };

  const saveTemplatesLocal = () => {
    // 同步到服务端（需要管理员凭证），失败则仍保证本地可用
    (async () => {
      try {
        const resp = await fetch(`${baseURL}/scheduled-messages?scope=templates`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify({ templates: templates.value })
        });
        if (!resp.ok) {
          // 无权限或失败，回退到localStorage
          localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
          return;
        }
        // 成功也同步一份本地
        localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
      } catch {
        localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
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

  const openTemplateEditor = (tpl = null) => {
    if (tpl) {
      editingTemplate.value = tpl.id;
      templateForm.value = JSON.parse(JSON.stringify(tpl));
    } else {
      editingTemplate.value = null;
      templateForm.value = {
        name: '',
        content: '',
        weeklySchedule: Array.from({ length: 7 }, (_, i) => ({
          day: i === 6 ? 0 : i + 1,
          book: '出埃及记',
          chapter: 24 + i
        }))
      };
    }
    showTemplateModal.value = true;
  };

  const saveTemplate = () => {
    if (!templateForm.value.name.trim() || !templateForm.value.content.trim()) {
      alert('请填写模板名称与内容');
      return;
    }
    if (editingTemplate.value) {
      const idx = templates.value.findIndex(t => t.id === editingTemplate.value);
      if (idx !== -1) {
        templates.value[idx] = { ...templateForm.value, id: editingTemplate.value };
      }
    } else {
      templates.value.push({ ...templateForm.value, id: Date.now().toString() });
    }
    saveTemplatesLocal();
    showTemplateModal.value = false;
  };

  const deleteTemplate = (id) => {
    if (!confirm('确定要删除这个模板吗？')) return;
    templates.value = templates.value.filter(t => t.id !== id);
    saveTemplatesLocal();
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

        for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
          const batch = recipients.slice(i, i + BATCH_SIZE);
          const promises = batch.map(async (gid) => {
            try {
              const resp = await fetch(`${baseURL}/whatsapp/send`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ to: gid, message: messageContent })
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
