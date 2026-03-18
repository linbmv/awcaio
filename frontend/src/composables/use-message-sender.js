// 消息发送 composable 组合入口：委托给子 composable，保持原始返回签名
import { useTemplateManagement, normalizeTemplatePlaceholders } from './use-template-management';
import { useScheduleManagement } from './use-schedule-management';
import { useSendWorkflow } from './use-send-workflow';

export { normalizeTemplatePlaceholders };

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
  const baseURL = import.meta.env.VITE_API_BASE || '/api';

  const send = useSendWorkflow(baseURL);
  const tpl = useTemplateManagement(baseURL);
  const sched = useScheduleManagement(baseURL);

  // 桥接：applyTemplate 需要写入 send.messageToSend
  const applyTemplate = () => tpl.applyTemplate(send.messageToSend);

  // 桥接：sendMessageToGroups 需要清空 tpl.selectedTemplate
  const sendMessageToGroups = () => send.sendMessageToGroups(tpl.selectedTemplate);

  return {
    // 发送工作流
    groups: send.groups,
    selectedGroupIds: send.selectedGroupIds,
    messageToSend: send.messageToSend,
    loadGroups: send.loadGroups,
    sendMessageToGroups,

    // 模板管理
    selectedTemplate: tpl.selectedTemplate,
    templates: tpl.templates,
    showTemplateModal: tpl.showTemplateModal,
    editingTemplate: tpl.editingTemplate,
    templateForm: tpl.templateForm,
    loadTemplatesLocal: tpl.loadTemplatesLocal,
    applyTemplate,
    openTemplateEditor: tpl.openTemplateEditor,
    saveTemplate: tpl.saveTemplate,
    deleteTemplate: tpl.deleteTemplate,
    normalizeTemplatePlaceholders,

    // 定时任务管理
    scheduledMessages: sched.scheduledMessages,
    broadcastGroups: sched.broadcastGroups,
    showScheduleModal: sched.showScheduleModal,
    editingScheduleId: sched.editingScheduleId,
    scheduleForm: sched.scheduleForm,
    loadScheduledMessages: sched.loadScheduledMessages,
    getBroadcastGroupRecipients: sched.getBroadcastGroupRecipients,
    addBroadcastGroupMember: sched.addBroadcastGroupMember,
    removeBroadcastGroupMember: sched.removeBroadcastGroupMember,
    openScheduleEditor: sched.openScheduleEditor,
    saveSchedule: sched.saveSchedule,
    deleteSchedule: sched.deleteSchedule,
    toggleSchedule: sched.toggleSchedule,
    triggerSchedule: sched.triggerSchedule,
    sendInstantMessage: sched.sendInstantMessage,

    // 验证工具
    validateScheduleTemplate,
  };
}
