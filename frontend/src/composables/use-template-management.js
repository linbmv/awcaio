// 模板管理 composable：模板 CRUD、归一化、应用
import { ref } from 'vue';
import api from '../services/http-client';
import { useFeedback } from './use-feedback';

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

function extractError(error, fallback) {
  const payload = error?.response?.data;
  return payload?.error || payload?.message || error?.message || fallback;
}

export function normalizeTemplatePlaceholders(content) {
  if (!content) return '';
  return content.replace(/\{([a-z]+)\}/gi, (_, key) => '{' + key.toUpperCase() + '}');
}

// baseURL 参数保留以兼容历史调用，实际请求统一走 http-client 的 axios 实例
export function useTemplateManagement(_baseURL) {
  const feedback = useFeedback();
  const templates = ref([]);
  const showTemplateModal = ref(false);
  const editingTemplate = ref(null);
  const templateForm = ref(createDefaultTemplate());
  const selectedTemplate = ref('');

  const loadTemplatesLocal = () => {
    (async () => {
      try {
        const { data } = await api.get('/scheduled-messages');
        const rawTemplates = Array.isArray(data?.templates) ? data.templates : [];
        templates.value = rawTemplates.map(normalizeTemplate);
        localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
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
      feedback.error('请填写模板名称与内容');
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

      try {
        await api.put('/scheduled-messages', { templates: templates.value }, {
          params: { scope: 'templates' }
        });
      } catch (error) {
        if (error?.response?.status === 401) {
          feedback.error('没有管理员权限，模板将仅保存在本地');
        } else {
          throw error;
        }
      }

      localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
      feedback.success(editingTemplate.value ? '模板更新成功' : '模板创建成功');
      showTemplateModal.value = false;
    } catch (error) {
      console.error('保存模板失败:', error);
      localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
      feedback.error(
        `保存到服务器失败：${extractError(error, '未知错误')}。已离线缓存，但未同步到后端 — 定时发送实际使用的模板可能与此处显示不一致，请稍后重试。`,
        { duration: 0 }
      );
    }
  };

  const deleteTemplate = async (id) => {
    if (!(await feedback.confirm('确定要删除这个模板吗？', { variant: 'danger', confirmText: '删除' }))) return;

    try {
      templates.value = templates.value.filter(t => t.id !== id);

      try {
        await api.put('/scheduled-messages', { templates: templates.value }, {
          params: { scope: 'templates' }
        });
      } catch (error) {
        if (error?.response?.status === 401) {
          console.warn('没有管理员权限，删除仅保存在本地');
        } else {
          throw error;
        }
      }

      localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
      feedback.success('模板删除成功');
    } catch (error) {
      console.error('删除模板失败:', error);
      localStorage.setItem('whatsapp_templates', JSON.stringify(templates.value));
      feedback.error(
        `删除模板失败：${extractError(error, '未知错误')}。已从本地缓存中删除，但未同步到后端 — 定时发送实际使用的模板可能与此处显示不一致，请稍后重试。`,
        { duration: 0 }
      );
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
