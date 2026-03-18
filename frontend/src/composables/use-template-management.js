// 模板管理 composable：模板 CRUD、归一化、应用
import { ref } from 'vue';
import { getAuthHeaders } from '../services/api';

function createDefaultTemplate() {
  return {
    name: '',
    content: '',
    weeklySchedule: Array.from({ length: 7 }, (_, i) => ({
      day: i === 6 ? 0 : i + 1,
      book: '出埃及记',
      chapter: 24 + i
    }))
  };
}

function normalizeTemplate(t) {
  return {
    ...t,
    content: t.content || t.template || '',
    weeklySchedule: t.weeklySchedule || createDefaultTemplate().weeklySchedule
  };
}

export function normalizeTemplatePlaceholders(content) {
  if (!content) return '';
  return content.replace(/\{([a-z]+)\}/gi, (_, key) => '{' + key.toUpperCase() + '}');
}

export function useTemplateManagement(baseURL) {
  const templates = ref([]);
  const showTemplateModal = ref(false);
  const editingTemplate = ref(null);
  const templateForm = ref(createDefaultTemplate());
  const selectedTemplate = ref('');

  const loadTemplatesLocal = () => {
    (async () => {
      try {
        const res = await fetch(`${baseURL}/scheduled-messages`, { headers: { ...getAuthHeaders() } });
        if (res.ok) {
          const data = await res.json();
          const rawTemplates = Array.isArray(data.templates) ? data.templates : [];
          templates.value = rawTemplates.map(normalizeTemplate);
          localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
          return;
        }
        const saved = localStorage.getItem('whatsapp_templates');
        templates.value = saved ? JSON.parse(saved).map(normalizeTemplate) : [];
      } catch {
        const saved = localStorage.getItem('whatsapp_templates');
        templates.value = saved ? JSON.parse(saved).map(normalizeTemplate) : [];
      }
    })();
  };

  const applyTemplate = (messageToSend) => {
    if (!selectedTemplate.value) return;
    const tpl = templates.value.find(t => t.id === selectedTemplate.value);
    if (!tpl) return;
    const now = new Date();
    const dayOfWeek = now.getDay();
    const schedule = tpl.weeklySchedule?.find(s => s.day === dayOfWeek);
    let content = normalizeTemplatePlaceholders(tpl.content || '');
    content = content.replace(/\{DATE\}/g, `${now.getMonth() + 1}月${now.getDate()}日`);
    content = content.replace(/\{BOOK\}/g, schedule?.book || '');
    content = content.replace(/\{CHAPTER\}/g, schedule?.chapter || '');
    content = content.replace(/\{WEEKDAY\}/g, ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dayOfWeek]);
    messageToSend.value = content;
  };

  const cloneTemplate = (tpl) => JSON.parse(JSON.stringify(tpl));

  const openTemplateEditor = (tpl = null) => {
    if (tpl) {
      editingTemplate.value = tpl.id;
      const clonedTpl = cloneTemplate(tpl);
      templateForm.value = {
        ...createDefaultTemplate(),
        ...clonedTpl,
        content: clonedTpl.content ?? clonedTpl.template ?? '',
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

      localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
      alert(editingTemplate.value ? '✅ 模板更新成功' : '✅ 模板创建成功');
      showTemplateModal.value = false;
    } catch (error) {
      console.error('保存模板失败:', error);
      alert(`❌ 保存失败: ${error.message}\n模板已保存到本地缓存`);
      localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
      showTemplateModal.value = false;
    }
  };

  const deleteTemplate = async (id) => {
    if (!confirm('确定要删除这个模板吗？')) return;

    try {
      templates.value = templates.value.filter(t => t.id !== id);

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

      localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
      alert('✅ 模板删除成功');
    } catch (error) {
      console.error('删除模板失败:', error);
      alert(`❌ 删除失败: ${error.message}\n已从本地缓存中删除`);
      localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
    }
  };

  return {
    templates,
    showTemplateModal,
    editingTemplate,
    templateForm,
    selectedTemplate,
    loadTemplatesLocal,
    applyTemplate,
    openTemplateEditor,
    saveTemplate,
    deleteTemplate,
    normalizeTemplatePlaceholders,
  };
}
