<template>
  <div class="message-sender-panel">

    <section class="groups-section">
      <h3>选择接收者</h3>
      <div class="recipient-tabs">
        <button :disabled="sending" @click="recipientType = 'groups'" :class="{ active: recipientType === 'groups' }">群组</button>
        <button :disabled="sending" @click="recipientType = 'contacts'" :class="{ active: recipientType === 'contacts' }">个人</button>
      </div>
      <div class="group-actions">
        <button :disabled="sending" @click="selectAll">全选</button>
        <button :disabled="sending" @click="clearAll">清空</button>
      </div>
      <div v-if="recipientType === 'groups'" class="groups-list">
        <label v-for="g in groups" :key="g.id" class="group-item">
          <input type="checkbox" :value="g.id" v-model="selectedGroupIds" :disabled="sending" />
          <span class="name">{{ g.name }}</span>
          <span class="id" @click.stop="copyToClipboard(g.id)" title="点击复制JID">{{ g.id }}</span>
        </label>
        <div v-if="!groups.length" class="empty">暂无群组数据</div>
      </div>
      <div v-else class="groups-list">
        <label v-for="c in contacts" :key="c.jid" class="group-item">
          <input type="checkbox" :value="c.jid" v-model="selectedGroupIds" :disabled="sending" />
          <span class="name">{{ c.notify || c.pushname || c.name || c.waid }}</span>
          <span class="id" @click.stop="copyToClipboard(getWhatsAppNumber(c))" title="点击复制号码">{{ getWhatsAppNumber(c) }}</span>
        </label>
        <div v-if="!contacts.length" class="empty">暂无联系人数据</div>
      </div>
    </section>

    <section class="template-section">
      <h3>消息模板</h3>
      <div class="template-controls">
        <select v-model="selectedTemplate" class="template-select" :disabled="sending">
          <option value="">选择模板...</option>
          <option v-for="t in templates" :key="t.id" :value="t.id">{{ t.name }}</option>
        </select>
        <button @click="applyTemplate" class="apply-btn" :disabled="sending">应用模板</button>
        <button @click="openTemplateEditor()" class="manage-btn">管理模板</button>
      </div>
      <textarea v-model="messageToSend" rows="8" placeholder="输入要发送的消息" class="message-input" :disabled="sending"></textarea>
    </section>

    <section class="send-section">
      <p v-if="sendRecipientLimitExceeded" class="send-limit-warning" role="alert">
        每次最多发送给 {{ MAX_SEND_RECIPIENTS }} 个接收者；当前已选择 {{ normalizedSendRecipientCount }} 个。
      </p>
      <button class="send-btn" :disabled="sending || sendRecipientLimitExceeded" :aria-busy="sending" @click="sendMessageToGroups">
        {{ sending ? '发送中…' : '发送到选中接收者' }}
      </button>
    </section>

    <!-- 即时发送区域 -->
    <section class="instant-send-section">
      <div class="section-header">
        <h3>即时发送</h3>
      </div>
      <div class="instant-send-form">
        <div class="form-row column">
          <label>消息内容</label>
          <textarea v-model="instantMessage.content" rows="5" placeholder="输入要发送的消息内容" :disabled="instantMessageSending"></textarea>
        </div>
        <div class="form-row column">
          <label>接收群组</label>
          <div class="recipients-input">
            <div v-for="(recipient, index) in instantMessage.recipients" :key="`instant-${index}`" class="recipient-row">
              <select v-model="instantMessage.recipients[index]" :disabled="instantMessageSending" @change="handleInstantRecipientSelect(index)">
                <option value="">选择群组或输入自定义ID</option>
                <option v-for="g in groups" :key="g.id || g.jid" :value="g.id || g.jid">
                  {{ g.name || g.subject || g.id || g.jid }}
                </option>
                <option value="custom">手动输入 WhatsApp JID/LID</option>
              </select>
              <input
                v-if="isInstantRecipientCustom(index)"
                v-model="instantMessage.recipients[index]"
                type="text"
                placeholder="输入群组、联系人 JID 或 LID"
                :disabled="instantMessageSending"
              />
              <button v-if="instantMessage.recipients.length > 1" type="button" class="btn-remove" :disabled="instantMessageSending" @click="removeInstantRecipient(index)">-</button>
            </div>
            <button type="button" class="btn-small" :disabled="instantMessageSending || instantMessage.recipients.length >= MAX_SEND_RECIPIENTS" @click="addInstantRecipient">+ 添加接收者</button>
          </div>
          <p v-if="instantRecipientLimitExceeded" class="send-limit-warning" role="alert">
            每次最多发送给 {{ MAX_SEND_RECIPIENTS }} 个接收者。
          </p>
        </div>
        <button class="send-instant-btn" type="button" :disabled="instantMessageSending || instantRecipientLimitExceeded" :aria-busy="instantMessageSending" @click="handleSendInstantMessage">
          {{ instantMessageSending ? '发送中…' : '发送即时消息' }}
        </button>
      </div>
    </section>

    <!-- 定时任务管理区域 -->
    <section class="scheduled-messages-section">
      <div class="section-header">
        <h3>定时任务管理</h3>
        <div class="scheduled-controls">
          <button type="button" class="refresh-btn" @click="loadScheduledMessages">刷新列表</button>
          <button type="button" class="add-task-btn" @click="handleOpenScheduleEditor()">+ 新建定时任务</button>
        </div>
      </div>

      <div class="shared-group-manager-card">
        <div class="shared-group-manager-header">
          <div>
            <h4>共享广播群组：daily</h4>
            <p class="shared-group-hint">
              “每日读经计划”和“圣徒日历”当前都复用这个共享群组；在这里增删成员后，两条任务的接收群组数量会同步更新。
            </p>
          </div>
          <span class="count-badge">{{ dailyBroadcastRecipients.length }}</span>
        </div>

        <div class="shared-group-manager-body">
          <div class="shared-group-members">
            <div v-if="dailyBroadcastRecipients.length" class="recipients-tags shared-group-tags">
              <span v-for="recipient in dailyBroadcastRecipients" :key="recipient" class="tag">
                {{ getGroupName(recipient) }}
                <button
                  type="button"
                  :disabled="dailyBroadcastMemberSubmitting"
                  @click="handleRemoveDailyBroadcastMember(recipient)"
                >×</button>
              </span>
            </div>
            <div v-else class="empty shared-group-empty">daily 共享广播群组当前还没有成员。</div>
          </div>

          <div class="shared-group-add-form">
            <label>新增成员</label>
            <div class="shared-group-add-row">
              <select
                v-model="dailyBroadcastMemberInput"
                class="group-selector"
                :disabled="dailyBroadcastMemberSubmitting"
                @change="handleDailyBroadcastMemberSelect"
              >
                <option value="">+ 选择群组</option>
                <option
                  v-for="group in dailyBroadcastCandidateGroups"
                  :key="group.id || group.jid"
                  :value="group.id || group.jid"
                >
                  {{ group.name || group.subject || group.id || group.jid }}
                </option>
                <option value="__manual__">手动输入群组 ID</option>
              </select>
              <button
                type="button"
                class="add-task-btn"
                :disabled="dailyBroadcastMemberSubmitting"
                @click="handleAddDailyBroadcastMember"
              >
                添加到 daily
              </button>
            </div>
            <input
              v-if="dailyBroadcastMemberMode === 'manual'"
              v-model="dailyBroadcastMemberDraft"
              type="text"
              class="shared-group-manual-input"
              placeholder="输入群组 JID 或 ${WHATSAPP_GROUP_1}"
              :disabled="dailyBroadcastMemberSubmitting"
            />
            <p class="shared-group-form-hint">
              可直接选择已加载的群组，也可手动输入群组 JID / 环境变量占位符。
            </p>
          </div>
        </div>
      </div>

      <div v-if="!scheduledMessages.length" class="empty">暂无定时任务，请点击"新建定时任务"创建。</div>
      <div v-else class="task-list">
        <div v-for="task in scheduledMessages" :key="task.id" class="task-item">
          <div class="task-header">
            <h4>{{ task.name }}</h4>
            <div class="task-actions">
              <button type="button" :class="task.enabled ? 'btn-disable' : 'btn-enable'" :disabled="isScheduleMutating(task.id)" @click="toggleSchedule(task)">
                {{ task.enabled ? '禁用' : '启用' }}
              </button>
              <button type="button" class="btn-edit" :disabled="isScheduleMutating(task.id)" @click="handleOpenScheduleEditor(task)">编辑</button>
              <button
                type="button"
                class="btn-trigger"
                :disabled="isScheduleMutating(task.id)"
                :aria-busy="isScheduleTriggering(task.id)"
                @click="triggerSchedule(task.id)"
              >
                {{ isScheduleTriggering(task.id) ? '触发中…' : '立即触发' }}
              </button>
              <button type="button" class="btn-delete" :disabled="isScheduleMutating(task.id)" @click="deleteSchedule(task.id)">删除</button>
            </div>
          </div>
          <div class="task-info">
            <p><strong>执行时间：</strong>{{ formatScheduleLabel(task) }}</p>
            <p><strong>接收群组：</strong>{{ getRecipientsLabel(task) }}</p>
            <p v-if="isDailySharedBroadcastTask(task)" class="shared-group-edit-path">
              修改消息内容：点击右侧“编辑”，在弹窗里直接改“消息模板”；修改接收群组：请在上方“共享广播群组：daily”区域增删成员。
            </p>
            <p v-else-if="isSharedBroadcastTask(task)" class="shared-group-hint">
              当前任务使用共享广播群组配置，成员数量与实际发送对象会随共享组同步更新。
            </p>
            <p>
              <strong>启用状态：</strong>
              <span :class="task.enabled ? 'status-enabled' : 'status-disabled'">
                {{ task.enabled ? '已启用' : '已禁用' }}
              </span>
            </p>
            <p class="schedule-last-result" aria-live="polite">
              <strong>最近执行：</strong>
              <span
                v-if="getLastScheduleTriggerResult(task.id)"
                :class="getScheduleTriggerResultClass(task.id)"
              >
                {{ formatScheduleTriggerResult(task.id) }}
              </span>
              <span v-else class="schedule-result-none">本页尚无执行记录</span>
            </p>
          </div>
        </div>
      </div>
    </section>

    <!-- 定时任务编辑模态框 -->
    <div v-if="showScheduleModal" ref="scheduleModalRef" class="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="schedule-modal-title" tabindex="-1" @click.self="closeScheduleModal" @keydown.esc="closeScheduleModal">
      <div class="modal schedule-modal-wide" @click.stop>
        <h3 id="schedule-modal-title">{{ editingScheduleId ? '编辑定时任务' : '新建定时任务' }}</h3>
        <div class="modal-content-split">
          <div class="form-section">
            <div class="form-group">
              <label>任务名称</label>
              <input v-model="scheduleForm.name" type="text" placeholder="例如：每周查经通知" />
            </div>
            <div class="form-group">
              <label>执行时间</label>
              <div class="time-selector">
                <select v-model="scheduleForm.weekday">
                  <option value="*">每日</option>
                  <option :value="0">周日</option>
                  <option :value="1">周一</option>
                  <option :value="2">周二</option>
                  <option :value="3">周三</option>
                  <option :value="4">周四</option>
                  <option :value="5">周五</option>
                  <option :value="6">周六</option>
                </select>
                <input v-model="scheduleForm.time" type="time" />
              </div>
            </div>
            <div class="form-group">
              <label>接收群组 <span class="count-badge">{{ getScheduleFormRecipients().length }}</span></label>
              <div class="recipients-tags">
                <span v-for="(r, i) in getScheduleFormRecipients()" :key="i" class="tag">
                  {{ getGroupName(r) }}
                  <button
                    v-if="scheduleForm.recipients.filter(r => r).length > 0"
                    type="button"
                    @click="removeScheduleRecipient(scheduleForm.recipients.indexOf(r))"
                  >×</button>
                </span>
              </div>
              <select v-if="!scheduleForm.broadcastGroup" @change="handleAddGroup" class="group-selector">
                <option value="">+ 选择群组</option>
                <option v-for="g in groups" :key="g.id || g.jid" :value="g.id || g.jid">
                  {{ g.name || g.subject || g.id || g.jid }}
                </option>
              </select>
              <p v-if="scheduleForm.broadcastGroup" class="shared-group-hint">
                当前任务使用后端共享广播群组 {{ scheduleForm.broadcastGroup }}；此页面展示的是共享组实际成员数。
              </p>
              <p v-else-if="editingScheduleId && scheduleForm.recipients.filter(r => r).length === 0" class="shared-group-hint">
                当前任务使用后端共享广播群组；此页面暂不支持直接编辑共享组成员，请到共享广播群组配置入口维护。
              </p>
            </div>
            <div class="form-group">
              <label>消息模板</label>
              <textarea v-model="scheduleForm.template" rows="6" placeholder="支持变量：{DATE} {WEEKDAY} {CHAPTER} {YEAR} {READING} {SAINT}"></textarea>
              <p class="hint">每日内容变量 {READING}/{SAINT} 需要同时启用下方“读取每日内容”。</p>
            </div>
            <div class="form-group">
              <label>变量配置</label>
              <div class="variables-grid">
                <label class="toggle-label var-item">
                  <input v-model="scheduleForm.variables.includeDailyPlan" type="checkbox" />
                  <span>读取每日内容（用于 {READING}/{SAINT}）</span>
                </label>
                <div class="var-item">
                  <span>起始日期</span>
                  <input v-model="scheduleForm.variables.startDate" type="date" />
                </div>
                <div class="var-item">
                  <span>起始章节</span>
                  <input v-model.number="scheduleForm.variables.startChapter" type="number" min="1" />
                </div>
                <div class="var-item">
                  <span>聚会日</span>
                  <input v-model="scheduleForm.variables.meetingDay" type="text" placeholder="例如：五" />
                </div>
              </div>
            </div>
            <div class="form-group">
              <label class="toggle-label">
                <input type="checkbox" v-model="scheduleForm.enabled" />
                启用任务
              </label>
            </div>
          </div>
          <div class="preview-section">
            <h4>任务预览</h4>
            <div class="preview-card">
              <div class="preview-item">
                <strong>任务名称：</strong>
                <span>{{ scheduleForm.name || '未命名任务' }}</span>
              </div>
              <div class="preview-item">
                <strong>执行时间：</strong>
                <span>{{ getScheduleTimeText() }}</span>
              </div>
              <div class="preview-item">
                <strong>接收群组：</strong>
                <span>
                  {{ getScheduleFormRecipients().length }} 个群组
                  <template v-if="scheduleForm.broadcastGroup">（共享群组 {{ scheduleForm.broadcastGroup }}）</template>
                </span>
              </div>
              <div class="preview-item">
                <strong>消息预览：</strong>
                <div class="message-preview">{{ scheduleForm.template || '（无内容）' }}</div>
              </div>
              <div class="preview-item">
                <strong>状态：</strong>
                <span :class="scheduleForm.enabled ? 'status-enabled' : 'status-disabled'">
                  {{ scheduleForm.enabled ? '✓ 已启用' : '✗ 未启用' }}
                </span>
              </div>
            </div>
          </div>
        </div>
        <div class="modal-actions">
          <button
            type="button"
            class="save-btn"
            :disabled="scheduleSaving || Boolean(editingScheduleId && isScheduleMutating(editingScheduleId))"
            :aria-busy="scheduleSaving"
            @click="handleSaveSchedule"
          >
            {{ scheduleSaving ? '保存中…' : '保存' }}
          </button>
          <button type="button" class="cancel-btn" :disabled="scheduleSaving" @click="closeScheduleModal">取消</button>
        </div>
      </div>
    </div>

    <!-- 模板编辑模态框 -->
    <div v-if="showTemplateModal" ref="templateModalRef" class="modal-overlay modal-overlay-priority" role="dialog" aria-modal="true" aria-labelledby="template-modal-title" tabindex="-1" @click.self="closeTemplateModal" @keydown.esc="closeTemplateModal">
      <div class="utility-modal" @click.stop>
        <h3 id="template-modal-title">{{ editingTemplate ? '编辑模板' : '新增模板' }}</h3>
        <div class="form-row">
          <label>名称</label>
          <input v-model="templateForm.name" type="text" placeholder="模板名称" :disabled="templateMutating" />
        </div>
        <div class="form-row">
          <label>内容</label>
          <textarea v-model="templateForm.content" rows="8" placeholder="模板内容，支持变量：{DATE} {WEEKDAY} {CHAPTER}" :disabled="templateMutating"></textarea>
          <p class="hint">提示：使用 {CHAPTER} 变量可以自动递增章节号</p>
        </div>
        <div class="actions">
          <button type="button" class="save-btn" :disabled="templateMutating" :aria-busy="savingTemplate" @click="saveTemplate">
            {{ savingTemplate ? '保存中…' : '保存' }}
          </button>
          <button type="button" class="cancel-btn" :disabled="templateMutating" @click="closeTemplateModal">取消</button>
        </div>
        <div class="tpl-list" v-if="templates.length">
          <h4>现有模板</h4>
          <div class="tpl-item" v-for="t in templates" :key="t.id">
            <div class="info">
              <strong>{{ t.name }}</strong>
              <small>{{ (t.content || '').slice(0, 50) }}...</small>
            </div>
            <div class="ops">
              <button type="button" class="edit-btn" :disabled="templateMutating" @click="openTemplateEditor(t)">编辑</button>
              <button type="button" class="delete-btn" :disabled="templateMutating" @click="deleteTemplate(t.id)">删除</button>
            </div>
          </div>
        </div>
      </div>
    </div>

  </div>
</template>

<script setup>
import { ref, onMounted, computed, watch } from 'vue';
import { useMessageSender, resolveMessageRecipients } from '../composables/use-message-sender';
import { useFocusTrap } from '../composables/use-focus-trap';
import { useFeedback } from '../composables/use-feedback';
import api from '../services/http-client';
import {
  getFailedSendRecipients,
  MAX_SEND_RECIPIENTS,
} from '../utils/send-result';

const feedback = useFeedback();

const {
  groups,
  selectedGroupIds,
  messageToSend,
  sending,
  selectedTemplate,
  templates,
  showTemplateModal,
  editingTemplate,
  templateForm,
  savingTemplate,
  templateMutating,
  scheduledMessages,
  broadcastGroups,
  showScheduleModal,
  editingScheduleId,
  scheduleForm,
  scheduleSaving,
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
  isScheduleMutating,
  isScheduleTriggering,
  getLastScheduleTriggerResult,
  triggerSchedule,
  instantMessageSending,
  sendInstantMessage,
  sendMessageToGroups,
  normalizeTemplatePlaceholders,
  validateScheduleTemplate,
} = useMessageSender();

const recipientType = ref('groups');
const contacts = ref([]);
const dailyBroadcastGroupKey = 'daily';

const getResolvedRecipients = (task) => {
  if (Array.isArray(task?.resolvedRecipients)) {
    return task.resolvedRecipients;
  }
  return resolveMessageRecipients(task, broadcastGroups.value);
};

const getResolvedRecipientsCount = (task) => getResolvedRecipients(task).length;
const getScheduleFormRecipients = () => {
  const directRecipients = scheduleForm.value.recipients.filter(r => r);
  if (directRecipients.length > 0) {
    return directRecipients;
  }
  if (Array.isArray(scheduleForm.value.resolvedRecipients)) {
    return scheduleForm.value.resolvedRecipients;
  }
  return [];
};

const getRecipientsLabel = (task) => {
  if (task?.broadcastGroup) {
    return `${getResolvedRecipientsCount(task)} 个（共享群组 ${task.broadcastGroup}）`;
  }
  return `${getResolvedRecipientsCount(task)} 个`;
};

const getScheduleTriggerResultClass = (id) => {
  const status = getLastScheduleTriggerResult(id)?.status;
  return `schedule-result-${['success', 'partial', 'failed'].includes(status) ? status : 'failed'}`;
};

const formatScheduleTriggerResult = (id) => {
  const result = getLastScheduleTriggerResult(id);
  if (!result) return '';

  const { total = 0, succeeded = 0, failed = 0 } = result.summary || {};
  if (result.deliveryUnknown) {
    const unknownCount = Math.min(Number(result.unknownCount) || failed, failed);
    if (succeeded > 0) {
      return `部分完成：已确认成功 ${succeeded}/${total}，投递状态未知 ${unknownCount}`;
    }
    if (total > 0) {
      return `投递结果未知：${unknownCount}/${total} 个目标状态未知`;
    }
    return `执行结果未知：${result.message || '请求中断，请先核对接收端'}`;
  }
  if (result.code === 'PERSISTENCE_FAILED') {
    const detail = result.message ? `：${result.message}` : '';
    return `消息已发送，但状态持久化失败${detail}`;
  }
  if (result.status === 'success') {
    return `成功 ${succeeded}/${total}`;
  }
  if (result.status === 'partial') {
    return `部分完成：成功 ${succeeded}/${total}，失败 ${failed}`;
  }

  const detail = result.message || (total > 0 ? `失败 ${failed}/${total}` : '未发送任何消息');
  return `执行失败：${detail}`;
};

const isSharedBroadcastTask = (task) => Boolean(task?.broadcastGroup);
const isDailySharedBroadcastTask = (task) => task?.broadcastGroup === dailyBroadcastGroupKey;

const resetDailyBroadcastMemberForm = () => {
  dailyBroadcastMemberInput.value = '';
  dailyBroadcastMemberMode.value = 'select';
  dailyBroadcastMemberDraft.value = '';
};

const getDailyBroadcastMemberValue = () => {
  if (dailyBroadcastMemberMode.value === 'manual') {
    return dailyBroadcastMemberDraft.value.trim();
  }

  if (dailyBroadcastMemberInput.value === '__manual__') {
    return dailyBroadcastMemberDraft.value.trim();
  }

  return dailyBroadcastMemberInput.value.trim();
};

const handleDailyBroadcastMemberSelect = () => {
  dailyBroadcastMemberMode.value = dailyBroadcastMemberInput.value === '__manual__' ? 'manual' : 'select';
  if (dailyBroadcastMemberMode.value !== 'manual') {
    dailyBroadcastMemberDraft.value = '';
  }
};

const handleAddDailyBroadcastMember = async () => {
  const recipient = getDailyBroadcastMemberValue();
  if (!recipient) {
    feedback.error('请选择群组或输入群组 ID');
    return;
  }

  if (dailyBroadcastRecipients.value.includes(recipient)) {
    feedback.error('该群组已在 daily 共享广播群组中');
    return;
  }

  dailyBroadcastMemberSubmitting.value = true;
  try {
    await addBroadcastGroupMember(dailyBroadcastGroupKey, recipient);
    feedback.success('已加入 daily 共享广播群组');
    resetDailyBroadcastMemberForm();
  } catch (error) {
    console.error('新增 daily 共享广播群组成员失败:', error);
    feedback.error(`新增失败: ${error.message}`);
  } finally {
    dailyBroadcastMemberSubmitting.value = false;
  }
};

const handleRemoveDailyBroadcastMember = async (recipient) => {
  const confirmed = await feedback.confirm(`确定要从 daily 共享广播群组移除 ${getGroupName(recipient)} 吗？`, { variant: 'danger', confirmText: '移除' });
  if (!confirmed) {
    return;
  }

  dailyBroadcastMemberSubmitting.value = true;
  try {
    await removeBroadcastGroupMember(dailyBroadcastGroupKey, recipient);
    feedback.success('已从 daily 共享广播群组移除');
  } catch (error) {
    console.error('移除 daily 共享广播群组成员失败:', error);
    feedback.error(`移除失败: ${error.message}`);
  } finally {
    dailyBroadcastMemberSubmitting.value = false;
  }
};

const dailyBroadcastRecipients = computed(() => getBroadcastGroupRecipients(dailyBroadcastGroupKey));
const dailyBroadcastCandidateIds = computed(() => {
  const existingRecipients = new Set(dailyBroadcastRecipients.value);
  return groups.value
    .map(group => group.id || group.jid)
    .filter(Boolean)
    .filter(groupId => !existingRecipients.has(groupId));
});
const dailyBroadcastCandidateGroups = computed(() => {
  const candidateIds = new Set(dailyBroadcastCandidateIds.value);
  return groups.value.filter(group => candidateIds.has(group.id || group.jid));
});
const dailyBroadcastMemberInput = ref('');
const dailyBroadcastMemberMode = ref('select');
const dailyBroadcastMemberDraft = ref('');
const dailyBroadcastMemberSubmitting = ref(false);

// 模态框焦点管理（焦点陷阱 composable 统一处理 Tab 循环与还原焦点）
const scheduleModalRef = ref(null);
const templateModalRef = ref(null);

useFocusTrap(showScheduleModal, scheduleModalRef);
useFocusTrap(showTemplateModal, templateModalRef);

async function loadContacts() {
  try {
    const [groupsRes, contactsRes] = await Promise.all([
      api.get('/whatsapp/groups'),
      api.get('/whatsapp/contacts')
    ]);

    const groupsData = groupsRes.data || {};
    const contactsData = contactsRes.data || {};
    groups.value = groupsData.groups || [];

    // 从消息记录中提取联系人信息
    let msgData = { messages: [] };
    try {
      const msgRes = await api.get('/whatsapp/message-history', { params: { limit: 1000 } });
      msgData = msgRes.data || { messages: [] };
    } catch (e) {
      console.error('加载消息记录失败:', e?.response?.status);
      contacts.value = contactsData.contacts || [];
      return;
    }

    // 构建联系人映射
    const contactMap = new Map();
    (contactsData.contacts || []).forEach(c => contactMap.set(c.jid, c));

    // 从消息中更新联系人名称
    (msgData.messages || []).forEach(msg => {
      const fromJid = typeof msg.from === 'string' ? msg.from : msg.from?.id;
      const senderName = msg.senderName || msg.from?.name;

      if (fromJid && senderName) {
        const contact = contactMap.get(fromJid);
        if (contact) {
          contact.notify = senderName;
          contact.pushname = senderName;
          contact.name = senderName;
        } else {
          contactMap.set(fromJid, {
            jid: fromJid,
            id: fromJid,
            name: senderName,
            notify: senderName,
            pushname: senderName,
            waid: fromJid.split('@')[0]
          });
        }
      }
    });

    contacts.value = Array.from(contactMap.values());

    // 保存更新后的联系人到后端
    if (contacts.value.length > 0) {
      try {
        await api.post('/whatsapp/contacts', { contacts: contacts.value, groups: groups.value });
      } catch (e) {
        console.error('保存联系人失败:', e);
      }
    }
  } catch (e) {
    console.error('加载联系人失败:', e);
  }
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    // 静默复制，不弹出对话框
  } catch (e) {
    console.error('复制失败:', e);
  }
}

/**
 * 获取联系人的 WhatsApp 号码（纯数字格式）
 * @param {Object} c - 联系人对象
 * @returns {string} 纯数字格式的电话号码
 */
function getWhatsAppNumber(c) {
  const raw = c.waid || (c.jid || '').replace(/@.+$/, '') || '';
  // 返回纯数字格式（移除所有非数字字符）
  return String(raw).replace(/\D/g, '');
}

// 即时发送状态
const instantMessage = ref({
  content: '',
  recipients: [''],
});

const normalizedSendRecipientCount = computed(() => new Set(
  selectedGroupIds.value
    .map(recipient => typeof recipient === 'string' ? recipient.trim() : '')
    .filter(Boolean),
).size);
const sendRecipientLimitExceeded = computed(
  () => normalizedSendRecipientCount.value > MAX_SEND_RECIPIENTS,
);
const instantRecipientCount = computed(() => new Set(
  instantMessage.value.recipients
    .map(recipient => typeof recipient === 'string' ? recipient.trim() : '')
    .filter(Boolean),
).size);
const instantRecipientLimitExceeded = computed(
  () => instantRecipientCount.value > MAX_SEND_RECIPIENTS,
);

// 辅助函数
const addInstantRecipient = () => {
  if (instantMessage.value.recipients.length < MAX_SEND_RECIPIENTS) {
    instantMessage.value.recipients.push('');
  }
};
const removeInstantRecipient = (index) => {
  if (instantMessage.value.recipients.length === 1) {
    instantMessage.value.recipients[0] = '';
  } else {
    instantMessage.value.recipients.splice(index, 1);
  }
};

const removeScheduleRecipient = (index) => {
  if (scheduleForm.value.recipients.length === 1) {
    scheduleForm.value.recipients[0] = '';
  } else {
    scheduleForm.value.recipients.splice(index, 1);
  }
  scheduleForm.value.resolvedRecipients = scheduleForm.value.recipients.filter(r => r);
};

const handleInstantRecipientSelect = (index) => {
  if (instantMessage.value.recipients[index] === 'custom') {
    instantMessage.value.recipients[index] = '';
  }
};

const findGroupById = (value) => groups.value.some(g => (g.id || g.jid) === value);
const isInstantRecipientCustom = (index) => {
  const value = instantMessage.value.recipients[index];
  return !value || !findGroupById(value);
};
const handleSendInstantMessage = async () => {
  const draftSnapshot = {
    content: instantMessage.value.content,
    recipients: [...instantMessage.value.recipients],
  };
  const recipients = draftSnapshot.recipients.map(r => (r || '').trim()).filter(Boolean);
  const result = await sendInstantMessage(draftSnapshot.content, recipients);
  const draftUnchanged = instantMessage.value.content === draftSnapshot.content
    && instantMessage.value.recipients.length === draftSnapshot.recipients.length
    && instantMessage.value.recipients.every((value, index) => value === draftSnapshot.recipients[index]);
  if (!result || !draftUnchanged) return;

  if (result.status === 'success') {
    instantMessage.value.content = '';
    instantMessage.value.recipients = [''];
  } else {
    instantMessage.value.recipients = getFailedSendRecipients(result, recipients);
  }
};

const handleOpenScheduleEditor = (task = null) => {
  if (openScheduleEditor(task) === false) return;

  // 预填充：如果是新建任务且有当前消息内容，则预填充（规范化变量）
  if (!task && messageToSend.value.trim()) {
    scheduleForm.value.template = normalizeTemplatePlaceholders(messageToSend.value);
  }

  // 预填充：如果是新建任务且有选中的群组，则预填充
  if (!task && selectedGroupIds.value.length > 0) {
    scheduleForm.value.recipients = [...selectedGroupIds.value];
  } else if (!scheduleForm.value.recipients.length && !scheduleForm.value.broadcastGroup) {
    scheduleForm.value.recipients = [''];
  }
};


const handleSaveSchedule = async () => {
  scheduleForm.value.template = normalizeTemplatePlaceholders(scheduleForm.value.template || '');
  const validation = validateScheduleTemplate(scheduleForm.value.template, scheduleForm.value.variables || {});
  if (!validation.valid) {
    feedback.error(`模板校验失败：${validation.reason}`);
    return;
  }

  const recipients = scheduleForm.value.recipients.map(r => (r || '').trim()).filter(Boolean);
  scheduleForm.value.recipients = recipients;
  if (!recipients.length && !scheduleForm.value.broadcastGroup) {
    feedback.error('请至少选择一个有效的群组');
    scheduleForm.value.recipients = [''];
    return;
  }
  await saveSchedule();
};

const closeScheduleModal = () => {
  if (scheduleSaving.value) return;
  showScheduleModal.value = false;
};

const closeTemplateModal = () => {
  if (!templateMutating.value) showTemplateModal.value = false;
};

const getGroupName = (jid) => {
  const group = groups.value.find(g => (g.id || g.jid) === jid);
  return group ? (group.name || group.subject || jid) : jid;
};

const handleAddGroup = (e) => {
  const value = e.target.value;
  if (value && !scheduleForm.value.recipients.includes(value)) {
    scheduleForm.value.recipients.push(value);
  }
  e.target.value = '';
};

const getScheduleTimeText = () => {
  const weekday = scheduleForm.value.weekday;
  const time = scheduleForm.value.time;
  const weekText = weekday === '*' ? '每日' : ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][weekday];
  return time ? `${weekText} ${time}` : '未设置';
};

const weekNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const formatScheduleLabel = (task) => {
  const weekdayText = task.weekday === '*' ? '每日' : weekNames[Number(task.weekday)] || '每日';
  return `${weekdayText} ${task.time || '00:00'}`;
};

onMounted(async () => {
  await loadContacts(); // loadContacts内部会同时加载groups和contacts
  loadTemplatesLocal();
  await loadScheduledMessages();
});

// 切换标签页时清空选择，避免混淆
watch(recipientType, () => {
  selectedGroupIds.value = [];
});

const selectAll = () => {
  if (recipientType.value === 'groups') {
    selectedGroupIds.value = groups.value.map(g => g.id || g.jid);
  } else {
    selectedGroupIds.value = contacts.value.map(c => c.jid);
  }
};
const clearAll = () => { selectedGroupIds.value = []; };
</script>

<style scoped src="./MessageSenderPanel.scoped.css"></style>
