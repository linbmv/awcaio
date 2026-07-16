// 消息发送 composable 组合入口：委托给子 composable，保持原始返回签名
import { useTemplateManagement, normalizeTemplatePlaceholders } from './use-template-management';
import { useScheduleManagement } from './use-schedule-management';
import { useSendWorkflow } from './use-send-workflow';
import {
  resolveBroadcastGroupRecipients,
  resolveMessageRecipients,
  validateScheduleTemplate,
} from '../utils/schedule-message';

export { normalizeTemplatePlaceholders };
export { resolveBroadcastGroupRecipients, resolveMessageRecipients, validateScheduleTemplate };

export function useMessageSender() {
  const send = useSendWorkflow();
  const tpl = useTemplateManagement();
  const sched = useScheduleManagement();

  // 桥接：applyTemplate 需要写入 send.messageToSend
  const applyTemplate = () => tpl.applyTemplate(send.messageToSend);

  // 桥接：sendMessageToGroups 需要清空 tpl.selectedTemplate
  const sendMessageToGroups = () => send.sendMessageToGroups(tpl.selectedTemplate);

  return {
    // 发送工作流
    groups: send.groups,
    selectedGroupIds: send.selectedGroupIds,
    messageToSend: send.messageToSend,
    sending: send.sending,
    lastSendResult: send.lastSendResult,
    loadGroups: send.loadGroups,
    sendMessageToGroups,

    // 模板管理
    selectedTemplate: tpl.selectedTemplate,
    templates: tpl.templates,
    showTemplateModal: tpl.showTemplateModal,
    editingTemplate: tpl.editingTemplate,
    templateForm: tpl.templateForm,
    savingTemplate: tpl.savingTemplate,
    templateMutating: tpl.templateMutating,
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
    scheduleSaving: sched.scheduleSaving,
    loadScheduledMessages: sched.loadScheduledMessages,
    getBroadcastGroupRecipients: sched.getBroadcastGroupRecipients,
    addBroadcastGroupMember: sched.addBroadcastGroupMember,
    removeBroadcastGroupMember: sched.removeBroadcastGroupMember,
    openScheduleEditor: sched.openScheduleEditor,
    saveSchedule: sched.saveSchedule,
    deleteSchedule: sched.deleteSchedule,
    toggleSchedule: sched.toggleSchedule,
    isScheduleMutating: sched.isScheduleMutating,
    isScheduleTriggering: sched.isScheduleTriggering,
    getLastScheduleTriggerResult: sched.getLastScheduleTriggerResult,
    triggerSchedule: sched.triggerSchedule,
    instantMessageSending: sched.instantMessageSending,
    sendInstantMessage: sched.sendInstantMessage,

    // 验证工具
    validateScheduleTemplate,
  };
}
