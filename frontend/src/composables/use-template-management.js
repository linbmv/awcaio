// 模板管理 composable：以服务端模板列表为权威，401/403 时显式降级为本地草稿。
import { computed, ref } from 'vue';
import api from '../services/http-client';
import {
  extractPlaceholders,
  findUnknownLocalTemplatePlaceholders,
  normalizeTemplatePlaceholders,
  TEMPLATE_PLACEHOLDERS,
} from '../utils/template-placeholders';
import { getShanghaiDateParts } from '../utils/shanghai-date';
import { useFeedback } from './use-feedback';

const TEMPLATE_CACHE_KEY = 'whatsapp_templates';
const TEMPLATE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const AUTH_LOCAL_ONLY_STATUSES = new Set([401, 403]);
const WEEKDAY_NAMES = Object.freeze(['周日', '周一', '周二', '周三', '周四', '周五', '周六']);

export const TEMPLATE_OPERATION_STATUS = Object.freeze({
  SYNCED: 'synced',
  LOCAL_ONLY: 'local_only',
  FAILED: 'failed',
  INVALID: 'invalid',
  BUSY: 'busy',
  CANCELLED: 'cancelled',
  NOT_FOUND: 'not_found',
});

function createDefaultWeeklySchedule() {
  return Array.from({ length: 7 }, (_, index) => ({
    day: index === 6 ? 0 : index + 1,
    book: '出埃及记',
    chapter: 24 + index,
  }));
}

function createDefaultTemplate() {
  return {
    name: '',
    content: '',
    weeklySchedule: createDefaultWeeklySchedule(),
  };
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneJSON(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeWeeklySchedule(value) {
  if (value === undefined || value === null) return createDefaultWeeklySchedule();
  if (!Array.isArray(value)) return null;

  const seenDays = new Set();
  const normalized = [];
  for (const entry of value) {
    if (!isPlainObject(entry)
      || !Number.isInteger(entry.day)
      || entry.day < 0
      || entry.day > 6
      || seenDays.has(entry.day)
      || typeof entry.book !== 'string'
      || !entry.book.trim()
      || !Number.isInteger(entry.chapter)
      || entry.chapter <= 0) {
      return null;
    }
    seenDays.add(entry.day);
    normalized.push({
      ...entry,
      book: entry.book.trim(),
    });
  }
  return normalized;
}

function normalizeTemplate(template) {
  if (!isPlainObject(template)
    || typeof template.id !== 'string'
    || !TEMPLATE_ID_PATTERN.test(template.id)
    || typeof template.name !== 'string'
    || !template.name.trim()) {
    return null;
  }

  const rawContent = typeof template.content === 'string'
    ? template.content
    : template.template;
  if (typeof rawContent !== 'string' || !rawContent.trim()) return null;

  const content = normalizeTemplatePlaceholders(rawContent);
  if (findUnknownLocalTemplatePlaceholders(content).length > 0) return null;

  const weeklySchedule = normalizeWeeklySchedule(template.weeklySchedule);
  if (!weeklySchedule) return null;
  const requiresCompleteSchedule = content.includes(TEMPLATE_PLACEHOLDERS.BOOK)
    || content.includes(TEMPLATE_PLACEHOLDERS.CHAPTER);
  if (requiresCompleteSchedule && new Set(weeklySchedule.map(entry => entry.day)).size !== 7) {
    return null;
  }

  const normalized = {
    ...template,
    id: template.id,
    name: template.name.trim(),
    content,
    weeklySchedule,
  };
  // content 是模板库唯一正文权威；template 仅作为读取旧数据的兼容入口。
  delete normalized.template;
  return normalized;
}

function normalizeTemplateList(value) {
  if (!Array.isArray(value)) return null;
  const normalized = [];
  const ids = new Set();
  for (const template of value) {
    const item = normalizeTemplate(template);
    if (!item || ids.has(item.id)) return null;
    ids.add(item.id);
    normalized.push(item);
  }
  return normalized;
}

function readTemplateCache() {
  try {
    const raw = localStorage.getItem(TEMPLATE_CACHE_KEY);
    if (!raw) return null;
    return normalizeTemplateList(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writeTemplateCache(value) {
  try {
    localStorage.setItem(TEMPLATE_CACHE_KEY, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function normalizeTemplateError(error, fallback) {
  const payload = error?.response?.data;
  const status = Number(error?.response?.status) || null;
  return {
    status,
    code: payload?.code || error?.code || null,
    message: payload?.message || payload?.error || error?.message || fallback,
  };
}

function createTemplateId(templates) {
  const prefix = `tpl-${Date.now().toString(36)}`;
  let id = prefix;
  let suffix = 1;
  const ids = new Set(templates.map(template => template.id));
  while (ids.has(id)) {
    id = `${prefix}-${suffix}`;
    suffix += 1;
  }
  return id;
}

function normalizeTemplateDraft(draft, id) {
  return normalizeTemplate({
    ...draft,
    id,
    content: normalizeTemplatePlaceholders(draft?.content || ''),
  });
}

function draftFingerprint(editingId, draft) {
  try {
    return JSON.stringify([editingId, draft]);
  } catch {
    return '';
  }
}

export { normalizeTemplatePlaceholders } from '../utils/template-placeholders';

export function useTemplateManagement() {
  const feedback = useFeedback();
  const templates = ref([]);
  const showTemplateModal = ref(false);
  const editingTemplate = ref(null);
  const templateForm = ref(createDefaultTemplate());
  const selectedTemplate = ref('');
  const savingTemplate = ref(false);
  const deletingTemplateIds = ref(new Set());
  const templateMutating = computed(
    () => savingTemplate.value || deletingTemplateIds.value.size > 0,
  );

  const replaceTemplatesFromServer = (payload) => {
    const normalized = normalizeTemplateList(payload);
    if (!normalized) {
      const error = new Error('服务器返回的模板列表结构无效');
      error.code = 'INVALID_TEMPLATE_RESPONSE';
      throw error;
    }
    templates.value = normalized;
    writeTemplateCache(normalized);
    return normalized;
  };

  const loadTemplatesLocal = async () => {
    try {
      const { data } = await api.get('/scheduled-messages');
      const loaded = replaceTemplatesFromServer(data?.templates);
      return {
        status: TEMPLATE_OPERATION_STATUS.SYNCED,
        templates: cloneJSON(loaded),
      };
    } catch (error) {
      const cached = readTemplateCache();
      if (cached) {
        templates.value = cached;
        return {
          status: TEMPLATE_OPERATION_STATUS.LOCAL_ONLY,
          templates: cloneJSON(cached),
          error: normalizeTemplateError(error, '模板加载失败'),
        };
      }
      return {
        status: TEMPLATE_OPERATION_STATUS.FAILED,
        templates: cloneJSON(templates.value),
        error: normalizeTemplateError(error, '模板加载失败'),
      };
    }
  };

  const applyTemplate = (messageToSend) => {
    if (!selectedTemplate.value) return { status: TEMPLATE_OPERATION_STATUS.NOT_FOUND };
    const rawTemplate = templates.value.find(template => template.id === selectedTemplate.value);
    const template = normalizeTemplate(rawTemplate);
    if (!template) {
      feedback.error('模板结构无效，无法应用');
      return { status: TEMPLATE_OPERATION_STATUS.INVALID };
    }

    const shanghaiDate = getShanghaiDateParts();
    const dayOfWeek = shanghaiDate.weekdayIndex;
    const schedule = template.weeklySchedule.find(entry => entry.day === dayOfWeek);
    let content = template.content;
    content = content.replace(/\{DATE\}/g, `${shanghaiDate.month}月${shanghaiDate.day}日`);
    content = content.replace(/\{WEEKDAY\}/g, WEEKDAY_NAMES[dayOfWeek]);
    content = content.replace(/\$\{YEAR\}/g, String(shanghaiDate.year));
    content = content.replace(/\{YEAR\}/g, String(shanghaiDate.year));

    if (content.includes(TEMPLATE_PLACEHOLDERS.BOOK)
      || content.includes(TEMPLATE_PLACEHOLDERS.CHAPTER)) {
      if (!schedule) {
        feedback.error('模板缺少当天的书卷/章节配置，无法应用');
        return { status: TEMPLATE_OPERATION_STATUS.INVALID };
      }
      content = content.replace(/\{BOOK\}/g, schedule.book);
      content = content.replace(/\{CHAPTER\}/g, String(schedule.chapter));
    }

    const remaining = extractPlaceholders(content);
    if (remaining.length > 0) {
      feedback.error(`模板仍包含未渲染占位符：${remaining.join('、')}`);
      return { status: TEMPLATE_OPERATION_STATUS.INVALID };
    }
    if (!messageToSend || typeof messageToSend !== 'object' || !('value' in messageToSend)) {
      feedback.error('消息草稿不可用，无法应用模板');
      return { status: TEMPLATE_OPERATION_STATUS.INVALID };
    }

    messageToSend.value = content;
    return { status: 'applied', content };
  };

  const openTemplateEditor = (template = null) => {
    if (template) {
      const normalized = normalizeTemplate(template);
      if (!normalized) {
        feedback.error('模板结构无效，无法编辑');
        return false;
      }
      editingTemplate.value = normalized.id;
      templateForm.value = {
        ...createDefaultTemplate(),
        ...cloneJSON(normalized),
      };
    } else {
      editingTemplate.value = null;
      templateForm.value = createDefaultTemplate();
    }
    showTemplateModal.value = true;
    return true;
  };

  const buildSaveSnapshot = () => {
    const editingId = editingTemplate.value;
    const currentTemplates = cloneJSON(templates.value);
    const id = editingId || createTemplateId(currentTemplates);
    const template = normalizeTemplateDraft(cloneJSON(templateForm.value), id);
    if (!template) return null;

    let nextTemplates;
    if (editingId) {
      const index = currentTemplates.findIndex(item => item.id === editingId);
      if (index === -1) return null;
      nextTemplates = currentTemplates.slice();
      nextTemplates[index] = template;
    } else {
      nextTemplates = [...currentTemplates, template];
    }
    return {
      editingId,
      template,
      nextTemplates,
      fingerprint: draftFingerprint(editingId, templateForm.value),
    };
  };

  const isSaveDraftUnchanged = (snapshot) => (
    draftFingerprint(editingTemplate.value, templateForm.value) === snapshot.fingerprint
  );

  const applyLocalOnlySave = (snapshot, errorInfo) => {
    if (!writeTemplateCache(snapshot.nextTemplates)) {
      feedback.error('没有服务器权限，且本地模板缓存写入失败；模板未保存');
      return {
        status: TEMPLATE_OPERATION_STATUS.FAILED,
        error: errorInfo,
      };
    }
    templates.value = snapshot.nextTemplates;
    const draftUnchanged = isSaveDraftUnchanged(snapshot);
    if (draftUnchanged) showTemplateModal.value = false;
    feedback.error('没有管理员权限，模板仅保存在本机，未同步到服务器', { duration: 0 });
    return {
      status: TEMPLATE_OPERATION_STATUS.LOCAL_ONLY,
      template: cloneJSON(snapshot.template),
      draftUnchanged,
      error: errorInfo,
    };
  };

  const saveTemplate = async () => {
    if (templateMutating.value) return { status: TEMPLATE_OPERATION_STATUS.BUSY };
    const snapshot = buildSaveSnapshot();
    if (!snapshot) {
      const content = normalizeTemplatePlaceholders(templateForm.value?.content || '');
      const unknown = findUnknownLocalTemplatePlaceholders(content);
      feedback.error(unknown.length > 0
        ? `模板包含不支持的占位符：${unknown.join('、')}`
        : '请填写有效的模板名称、内容与七天书卷/章节配置');
      return { status: TEMPLATE_OPERATION_STATUS.INVALID };
    }

    savingTemplate.value = true;
    try {
      const { data } = await api.put('/scheduled-messages', {
        templates: snapshot.nextTemplates,
      }, { params: { scope: 'templates' } });
      const authoritativeTemplates = replaceTemplatesFromServer(data?.templates);
      const draftUnchanged = isSaveDraftUnchanged(snapshot);
      if (draftUnchanged) showTemplateModal.value = false;
      feedback.success(snapshot.editingId ? '模板更新并同步成功' : '模板创建并同步成功');
      return {
        status: TEMPLATE_OPERATION_STATUS.SYNCED,
        template: cloneJSON(
          authoritativeTemplates.find(template => template.id === snapshot.template.id)
            || snapshot.template,
        ),
        draftUnchanged,
      };
    } catch (error) {
      const errorInfo = normalizeTemplateError(error, '未知错误');
      if (AUTH_LOCAL_ONLY_STATUSES.has(errorInfo.status)) {
        return applyLocalOnlySave(snapshot, errorInfo);
      }
      feedback.error(`模板保存失败：${errorInfo.message}；服务器与本地列表均未更改`, { duration: 0 });
      return {
        status: TEMPLATE_OPERATION_STATUS.FAILED,
        error: errorInfo,
      };
    } finally {
      savingTemplate.value = false;
    }
  };

  const isTemplateDeleting = (id) => deletingTemplateIds.value.has(id);

  const setTemplateDeleting = (id, deleting) => {
    const next = new Set(deletingTemplateIds.value);
    if (deleting) next.add(id);
    else next.delete(id);
    deletingTemplateIds.value = next;
  };

  const deleteTemplate = async (id) => {
    if (templateMutating.value) return { status: TEMPLATE_OPERATION_STATUS.BUSY };
    const confirmed = await feedback.confirm(
      '确定要删除这个模板吗？',
      { variant: 'danger', confirmText: '删除' },
    );
    if (!confirmed) return { status: TEMPLATE_OPERATION_STATUS.CANCELLED };
    if (templateMutating.value) return { status: TEMPLATE_OPERATION_STATUS.BUSY };

    const currentTemplates = cloneJSON(templates.value);
    if (!currentTemplates.some(template => template.id === id)) {
      return { status: TEMPLATE_OPERATION_STATUS.NOT_FOUND };
    }
    const nextTemplates = currentTemplates.filter(template => template.id !== id);
    setTemplateDeleting(id, true);

    try {
      const { data } = await api.put('/scheduled-messages', { templates: nextTemplates }, {
        params: { scope: 'templates' },
      });
      replaceTemplatesFromServer(data?.templates);
      if (selectedTemplate.value === id) selectedTemplate.value = '';
      feedback.success('模板删除并同步成功');
      return { status: TEMPLATE_OPERATION_STATUS.SYNCED, id };
    } catch (error) {
      const errorInfo = normalizeTemplateError(error, '未知错误');
      if (AUTH_LOCAL_ONLY_STATUSES.has(errorInfo.status)) {
        if (!writeTemplateCache(nextTemplates)) {
          feedback.error('没有服务器权限，且本地模板缓存写入失败；模板未删除');
          return { status: TEMPLATE_OPERATION_STATUS.FAILED, error: errorInfo };
        }
        templates.value = nextTemplates;
        if (selectedTemplate.value === id) selectedTemplate.value = '';
        feedback.error('没有管理员权限，模板仅从本机删除，服务器未同步', { duration: 0 });
        return {
          status: TEMPLATE_OPERATION_STATUS.LOCAL_ONLY,
          id,
          error: errorInfo,
        };
      }
      feedback.error(`模板删除失败：${errorInfo.message}；服务器与本地列表均未更改`, { duration: 0 });
      return {
        status: TEMPLATE_OPERATION_STATUS.FAILED,
        error: errorInfo,
      };
    } finally {
      setTemplateDeleting(id, false);
    }
  };

  return {
    templates,
    showTemplateModal,
    editingTemplate,
    templateForm,
    selectedTemplate,
    savingTemplate,
    templateMutating,
    deletingTemplateIds,
    isTemplateDeleting,
    loadTemplatesLocal,
    applyTemplate,
    openTemplateEditor,
    saveTemplate,
    deleteTemplate,
    normalizeTemplatePlaceholders,
  };
}
