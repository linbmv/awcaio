<template>
  <div class="message-sender-panel">

    <section class="groups-section">
      <h3>选择接收者</h3>
      <div class="recipient-tabs">
        <button @click="recipientType = 'groups'" :class="{ active: recipientType === 'groups' }">群组</button>
        <button @click="recipientType = 'contacts'" :class="{ active: recipientType === 'contacts' }">个人</button>
      </div>
      <div class="group-actions">
        <button @click="selectAll">全选</button>
        <button @click="clearAll">清空</button>
        <button @click="showPhoneManager = true" class="manage-btn">📱 管理手机号</button>
      </div>
      <div v-if="recipientType === 'groups'" class="groups-list">
        <label v-for="g in groups" :key="g.id" class="group-item">
          <input type="checkbox" :value="g.id" v-model="selectedGroupIds" />
          <span class="name">{{ g.name }}</span>
          <span class="id" @click.stop="copyToClipboard(g.id)" title="点击复制JID">{{ g.id }}</span>
        </label>
        <div v-if="!groups.length" class="empty">暂无群组数据</div>
      </div>
      <div v-else class="groups-list">
        <label v-for="c in contacts" :key="c.jid" class="group-item">
          <input type="checkbox" :value="c.jid" v-model="selectedGroupIds" />
          <span class="name">{{ c.notify || c.pushname || c.name || c.waid }}</span>
          <span class="id" @click.stop="copyToClipboard(getWhatsAppNumber(c))" title="点击复制号码">{{ getWhatsAppNumber(c) }}</span>
        </label>
        <div v-if="!contacts.length" class="empty">暂无联系人数据</div>
      </div>
    </section>

    <section class="template-section">
      <h3>消息模板</h3>
      <div class="template-controls">
        <select v-model="selectedTemplate" class="template-select">
          <option value="">选择模板...</option>
          <option v-for="t in templates" :key="t.id" :value="t.id">{{ t.name }}</option>
        </select>
        <button @click="applyTemplate" class="apply-btn">应用模板</button>
        <button @click="openTemplateEditor()" class="manage-btn">管理模板</button>
      </div>
      <textarea v-model="messageToSend" rows="8" placeholder="输入要发送的消息" class="message-input"></textarea>
    </section>

    <section class="send-section">
      <button class="send-btn" @click="sendMessageToGroups">发送到选中群组</button>
    </section>

    <!-- 即时发送区域 -->
    <section class="instant-send-section">
      <div class="section-header">
        <h3>即时发送</h3>
      </div>
      <div class="instant-send-form">
        <div class="form-row column">
          <label>消息内容</label>
          <textarea v-model="instantMessage.content" rows="5" placeholder="输入要发送的消息内容"></textarea>
        </div>
        <div class="form-row column">
          <label>接收群组</label>
          <div class="recipients-input">
            <div v-for="(recipient, index) in instantMessage.recipients" :key="`instant-${index}`" class="recipient-row">
              <select v-model="instantMessage.recipients[index]" @change="handleInstantRecipientSelect(index)">
                <option value="">选择群组或输入自定义ID</option>
                <option v-for="g in groups" :key="g.id || g.jid" :value="g.id || g.jid">
                  {{ g.name || g.subject || g.id || g.jid }}
                </option>
                <option value="custom">手动输入群组ID或变量</option>
              </select>
              <input
                v-if="isInstantRecipientCustom(index)"
                v-model="instantMessage.recipients[index]"
                type="text"
                placeholder="输入群组JID或 ${WHATSAPP_GROUP_1}"
              />
              <button v-if="instantMessage.recipients.length > 1" type="button" class="btn-remove" @click="removeInstantRecipient(index)">-</button>
            </div>
            <button type="button" class="btn-small" @click="addInstantRecipient">+ 添加群组</button>
          </div>
        </div>
        <button class="send-instant-btn" type="button" @click="handleSendInstantMessage">发送即时消息</button>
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
              <button type="button" :class="task.enabled ? 'btn-disable' : 'btn-enable'" @click="toggleSchedule(task)">
                {{ task.enabled ? '禁用' : '启用' }}
              </button>
              <button type="button" class="btn-edit" @click="handleOpenScheduleEditor(task)">编辑</button>
              <button type="button" class="btn-trigger" @click="triggerSchedule(task.id)">立即触发</button>
              <button type="button" class="btn-delete" @click="deleteSchedule(task.id)">删除</button>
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
              <strong>状态：</strong>
              <span :class="task.enabled ? 'status-enabled' : 'status-disabled'">
                {{ task.enabled ? '已启用' : '已禁用' }}
              </span>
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
              <textarea v-model="scheduleForm.template" rows="6" placeholder="支持变量：{DATE} {WEEKDAY} {CHAPTER} {MEETING_DAY}"></textarea>
            </div>
            <div class="form-group">
              <label>变量配置</label>
              <div class="variables-grid">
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
          <button type="button" class="save-btn" @click="handleSaveSchedule">保存</button>
          <button type="button" class="cancel-btn" @click="closeScheduleModal">取消</button>
        </div>
      </div>
    </div>

    <!-- 模板编辑模态框 -->
    <div v-if="showTemplateModal" style="position: fixed; top: 0; left: 0; right: 0; bottom: 0; z-index: 99999; background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center;" @click.self="showTemplateModal=false">
      <div @click.stop style="background: white; padding: 30px; border-radius: 8px; max-width: 700px; width: 90%; max-height: 80vh; overflow-y: auto; box-shadow: 0 4px 20px rgba(0,0,0,0.3);">
        <h3>{{ editingTemplate ? '编辑模板' : '新增模板' }}</h3>
        <div class="form-row">
          <label>名称</label>
          <input v-model="templateForm.name" type="text" placeholder="模板名称" />
        </div>
        <div class="form-row">
          <label>内容</label>
          <textarea v-model="templateForm.content" rows="8" placeholder="模板内容，支持变量：{DATE} {WEEKDAY} {CHAPTER}"></textarea>
          <p class="hint">提示：使用 {CHAPTER} 变量可以自动递增章节号</p>
        </div>
        <div class="actions">
          <button @click="saveTemplate" class="save-btn">保存</button>
          <button @click="showTemplateModal=false" class="cancel-btn">取消</button>
        </div>
        <div class="tpl-list" v-if="templates.length">
          <h4>现有模板</h4>
          <div class="tpl-item" v-for="t in templates" :key="t.id">
            <div class="info">
              <strong>{{ t.name }}</strong>
              <small>{{ (t.content || '').slice(0, 50) }}...</small>
            </div>
            <div class="ops">
              <button @click="openTemplateEditor(t)" class="edit-btn">编辑</button>
              <button @click="deleteTemplate(t.id)" class="delete-btn">删除</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 手机号管理模态框 -->
    <div v-if="showPhoneManager" style="position: fixed; top: 0; left: 0; right: 0; bottom: 0; z-index: 99999; background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center;" @click.self="showPhoneManager=false">
      <div @click.stop style="background: white; padding: 30px; border-radius: 8px; max-width: 700px; width: 90%; max-height: 80vh; overflow-y: auto; box-shadow: 0 4px 20px rgba(0,0,0,0.3);">
        <h3>📱 手机号管理</h3>
        <p class="hint">为联系人添加手机号，以便使用标准格式发送消息（更可靠）</p>
        <p v-if="!contacts.length" style="color: red; font-size: 20px; font-weight: bold;">暂无联系人数据，请先切换到"个人"标签页加载联系人</p>

        <div class="phone-list">
          <div v-for="c in contacts" :key="c.jid" class="phone-item">
            <div class="contact-info">
              <div class="contact-name">
                <strong>{{ c.notify || c.pushname || c.name || c.waid || c.jid.split('@')[0] }}</strong>
                <small class="jid-display">({{ c.jid }})</small>
              </div>
            </div>
            <div class="phone-input-group">
              <input
                v-model="phoneNumbers[c.jid]"
                type="tel"
                placeholder="输入手机号（如：6588989678）"
                @input="markPhoneChanged(c.jid)"
                class="phone-input"
              />
              <button
                v-if="phoneNumbers[c.jid] && phoneNumbers[c.jid].trim()"
                @click="savePhoneNumber(c.jid)"
                class="save-phone-btn"
                :disabled="!phoneChanged[c.jid]"
              >
                {{ phoneChanged[c.jid] ? '保存' : '✓' }}
              </button>
            </div>
          </div>
        </div>

        <div class="actions">
          <button @click="showPhoneManager=false" class="cancel-btn">关闭</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted, computed, watch, nextTick } from 'vue';
import { useMessageSender, resolveMessageRecipients } from '../composables/use-message-sender';
import { getAuthHeaders } from '../services/api';

const {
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
} = useMessageSender();

const recipientType = ref('groups');
const contacts = ref([]);
const baseURL = import.meta.env.VITE_API_BASE || '/api';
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
    alert('请选择群组或输入群组 ID');
    return;
  }

  if (dailyBroadcastRecipients.value.includes(recipient)) {
    alert('该群组已在 daily 共享广播群组中');
    return;
  }

  dailyBroadcastMemberSubmitting.value = true;
  try {
    await addBroadcastGroupMember(dailyBroadcastGroupKey, recipient);
    alert('✅ 已加入 daily 共享广播群组');
    resetDailyBroadcastMemberForm();
  } catch (error) {
    console.error('新增 daily 共享广播群组成员失败:', error);
    alert(`❌ 新增失败: ${error.message}`);
  } finally {
    dailyBroadcastMemberSubmitting.value = false;
  }
};

const handleRemoveDailyBroadcastMember = async (recipient) => {
  if (!confirm(`确定要从 daily 共享广播群组移除 ${getGroupName(recipient)} 吗？`)) {
    return;
  }

  dailyBroadcastMemberSubmitting.value = true;
  try {
    await removeBroadcastGroupMember(dailyBroadcastGroupKey, recipient);
    alert('✅ 已从 daily 共享广播群组移除');
  } catch (error) {
    console.error('移除 daily 共享广播群组成员失败:', error);
    alert(`❌ 移除失败: ${error.message}`);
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

// 手机号管理
const showPhoneManager = ref(false);
const phoneNumbers = ref({});
const phoneChanged = ref({});

// 模态框焦点管理
const scheduleModalRef = ref(null);

// ESC 键全局监听
const handleEscapeKey = (e) => {
  if (e.key === 'Escape' && showScheduleModal.value) {
    closeScheduleModal();
  }
};

// 监听模态框显示状态，自动聚焦和添加 ESC 监听
watch(showScheduleModal, async (newVal) => {
  if (newVal) {
    await nextTick();
    scheduleModalRef.value?.focus();
    window.addEventListener('keydown', handleEscapeKey);
  } else {
    window.removeEventListener('keydown', handleEscapeKey);
  }
});

// 组件卸载时清理监听器
onUnmounted(() => {
  window.removeEventListener('keydown', handleEscapeKey);
});

async function loadContacts() {
  try {
    const res = await fetch(`${baseURL}/whatsapp/contacts`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      console.error('加载联系人失败:', res.status);
      return;
    }
    const data = await res.json();
    groups.value = data.groups || [];

    // 从消息记录中提取联系人信息
    const msgRes = await fetch(`${baseURL}/whatsapp/message-history?limit=1000`, {
      headers: getAuthHeaders()
    });
    if (!msgRes.ok) {
      console.error('加载消息记录失败:', msgRes.status);
      contacts.value = data.contacts || [];
      loadPhoneNumbers();
      return;
    }
    const msgData = await msgRes.json();

    // 构建联系人映射
    const contactMap = new Map();
    (data.contacts || []).forEach(c => contactMap.set(c.jid, c));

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
        await fetch(`${baseURL}/whatsapp/contacts`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...getAuthHeaders()
          },
          body: JSON.stringify({ contacts: contacts.value, groups: groups.value })
        });
      } catch (e) {
        console.error('保存联系人失败:', e);
      }
    }

    // 加载已保存的手机号
    loadPhoneNumbers();
  } catch (e) {
    console.error('加载联系人失败:', e);
  }
}

function loadPhoneNumbers() {
  const saved = localStorage.getItem('contactPhoneNumbers');
  if (saved) {
    try {
      phoneNumbers.value = JSON.parse(saved);
    } catch (e) {
      console.error('加载手机号失败:', e);
    }
  }
}

function markPhoneChanged(jid) {
  phoneChanged.value[jid] = true;
}

async function savePhoneNumber(jid) {
  let phone = phoneNumbers.value[jid]?.trim();
  if (!phone) return;

  // 校验手机号格式：只允许数字和可选的+号
  if (!/^[\d+]+$/.test(phone)) {
    alert('手机号格式错误：只能包含数字和+号');
    return;
  }

  // 标准化：去除+号，确保是纯数字
  phone = phone.replace(/\+/g, '');

  // 长度校验：国际号码通常7-15位
  if (phone.length < 7 || phone.length > 15) {
    alert('手机号长度错误：应为7-15位数字');
    return;
  }

  // 更新为标准化后的号码
  phoneNumbers.value[jid] = phone;

  // 保存到localStorage
  const saved = { ...phoneNumbers.value };
  localStorage.setItem('contactPhoneNumbers', JSON.stringify(saved));

  // 标记为已保存
  phoneChanged.value[jid] = false;

  console.log(`✅ 已保存手机号: ${jid} -> ${phone}@s.whatsapp.net`);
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
  // 优先级：已保存的映射 > waid 字段 > 从 jid 提取
  const raw = phoneNumbers.value?.[c.jid] || c.waid || (c.jid || '').replace(/@.+$/, '') || '';
  // 返回纯数字格式（移除所有非数字字符）
  return String(raw).replace(/\D/g, '');
}

// 即时发送状态
const instantMessage = ref({
  content: '',
  recipients: [''],
});

// 辅助函数
const addInstantRecipient = () => instantMessage.value.recipients.push('');
const removeInstantRecipient = (index) => {
  if (instantMessage.value.recipients.length === 1) {
    instantMessage.value.recipients[0] = '';
  } else {
    instantMessage.value.recipients.splice(index, 1);
  }
};

const addScheduleRecipient = () => scheduleForm.value.recipients.push('');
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

const handleScheduleRecipientSelect = (index) => {
  if (scheduleForm.value.recipients[index] === 'custom') {
    scheduleForm.value.recipients[index] = '';
  }
};

const findGroupById = (value) => groups.value.some(g => (g.id || g.jid) === value);
const isInstantRecipientCustom = (index) => {
  const value = instantMessage.value.recipients[index];
  return !value || !findGroupById(value);
};
const isScheduleRecipientCustom = (index) => {
  const value = scheduleForm.value.recipients[index];
  return !value || !findGroupById(value);
};

const handleSendInstantMessage = async () => {
  const recipients = instantMessage.value.recipients.map(r => (r || '').trim()).filter(Boolean);
  await sendInstantMessage(instantMessage.value.content, recipients);
  instantMessage.value.content = '';
  instantMessage.value.recipients = [''];
};

const handleOpenScheduleEditor = (task = null) => {
  openScheduleEditor(task);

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
    alert(`❌ 模板校验失败：${validation.reason}`);
    return;
  }

  const recipients = scheduleForm.value.recipients.map(r => (r || '').trim()).filter(Boolean);
  scheduleForm.value.recipients = recipients;
  if (!recipients.length && !scheduleForm.value.broadcastGroup) {
    alert('请至少选择一个有效的群组');
    scheduleForm.value.recipients = [''];
    return;
  }
  await saveSchedule();
};

const closeScheduleModal = () => {
  showScheduleModal.value = false;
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

// 已删除 saveAsScheduled 函数（死代码）</script>

<style scoped>
.message-sender-panel {
  max-width: 1100px;
  margin: 0 auto;
  padding: 20px;
  font-family: Arial, sans-serif;
}


.groups-section,
.template-section,
.send-section,
.schedule-section {
  background: white;
  padding: 20px;
  border-radius: 8px;
  box-shadow: 0 2px 8px rgba(0,0,0,0.1);
  margin-bottom: 20px;
}

.groups-section h3,
.template-section h3 {
  margin-top: 0;
  color: #2c3e50;
  border-bottom: 2px solid #3498db;
  padding-bottom: 8px;
}

.group-actions {
  display: flex;
  gap: 10px;
  margin-bottom: 15px;
}

.group-actions button {
  padding: 8px 16px;
  background: #6c757d;
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  transition: background 0.2s;
}

.group-actions button:hover {
  background: #5a6268;
}

.groups-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 10px;
}

.group-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border: 1px solid #e0e0e0;
  border-radius: 6px;
  background: #f8f9fa;
  cursor: pointer;
  transition: background 0.2s;
}

.group-item:hover {
  background: #e9ecef;
}

.group-item input[type="checkbox"] {
  width: 18px;
  height: 18px;
  cursor: pointer;
}

.group-item .name {
  flex: 1;
  font-weight: bold;
  color: #2c3e50;
}

.group-item .id {
  color: #999;
  font-size: 11px;
  font-family: monospace;
  cursor: pointer;
  user-select: all;
  padding: 2px 6px;
  border-radius: 3px;
  transition: all 0.2s;
}

.group-item .id:hover {
  background: #e3f2fd;
  color: #1976d2;
}

.recipient-tabs {
  display: flex;
  gap: 10px;
  margin-bottom: 15px;
}

.recipient-tabs button {
  flex: 1;
  padding: 10px;
  border: 2px solid #e0e0e0;
  background: white;
  border-radius: 5px;
  cursor: pointer;
  font-size: 14px;
  font-weight: bold;
  transition: all 0.2s;
}

.recipient-tabs button.active {
  background: #007bff;
  color: white;
  border-color: #007bff;
}

.recipient-tabs button:hover:not(.active) {
  background: #f8f9fa;
  border-color: #007bff;
}

.empty {
  text-align: center;
  color: #666;
  padding: 40px;
  font-style: italic;
}

.template-controls {
  display: flex;
  gap: 10px;
  margin-bottom: 15px;
}

.template-select {
  flex: 1;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 5px;
  font-size: 14px;
  background: white;
  cursor: pointer;
}

.apply-btn,
.manage-btn {
  padding: 10px 16px;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  font-size: 14px;
  transition: background 0.2s;
}

.apply-btn {
  background: #007bff;
  color: white;
}

.apply-btn:hover {
  background: #0056b3;
}

.manage-btn {
  background: #6c757d;
  color: white;
}

.manage-btn:hover {
  background: #5a6268;
}

.message-input {
  width: 100%;
  padding: 12px;
  border: 1px solid #ddd;
  border-radius: 5px;
  font-size: 14px;
  font-family: Arial, sans-serif;
  resize: vertical;
  min-height: 120px;
}

.send-section {
  text-align: center;
}

.send-btn {
  padding: 12px 32px;
  background: #28a745;
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  font-size: 16px;
  font-weight: bold;
  transition: background 0.2s;
}

.send-btn:hover {
  background: #218838;
}

/* 已删除孤儿 CSS：.schedule-toggle, .schedule-form, .vars, .save-schedule-btn */

.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0,0,0,0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}

.modal {
  background: white;
  padding: 24px;
  border-radius: 10px;
  width: 700px;
  max-width: calc(100% - 32px);
  max-height: 80vh;
  overflow-y: auto;
}

.modal h3 {
  margin-top: 0;
  color: #2c3e50;
  border-bottom: 2px solid #3498db;
  padding-bottom: 10px;
}

.modal .form-row {
  flex-direction: column;
  align-items: flex-start;
}

.modal .form-row label {
  margin-bottom: 5px;
}

/* 即时发送和定时任务区域 */
.instant-send-section,
.scheduled-messages-section {
  background: white;
  border-radius: 8px;
  padding: 20px;
  margin-bottom: 20px;
  box-shadow: 0 2px 8px rgba(0,0,0,0.1);
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 15px;
  padding-bottom: 10px;
  border-bottom: 2px solid #eee;
}

.section-header h3 {
  margin: 0;
  color: #2c3e50;
}

.scheduled-controls {
  display: flex;
  gap: 10px;
}

.add-task-btn,
.refresh-btn {
  padding: 8px 16px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 14px;
  transition: all 0.2s;
}

.add-task-btn {
  background: #3498db;
  color: white;
}

.add-task-btn:hover {
  background: #2980b9;
}

.refresh-btn {
  background: #95a5a6;
  color: white;
}

.refresh-btn:hover {
  background: #7f8c8d;
}

.send-instant-btn {
  padding: 10px 24px;
  background: #27ae60;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 14px;
  font-weight: bold;
  transition: all 0.2s;
}

.send-instant-btn:hover {
  background: #229954;
}

.send-instant-btn:disabled {
  background: #95a5a6;
  cursor: not-allowed;
}

/* 任务列表 */
.shared-group-manager-card {
  border: 1px solid #f0e2a3;
  border-radius: 8px;
  background: #fffdf4;
  padding: 16px;
  margin-bottom: 16px;
}

.shared-group-manager-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  margin-bottom: 12px;
}

.shared-group-manager-header h4 {
  margin: 0;
  color: #7a5d00;
}

.shared-group-manager-body {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(280px, 1fr);
  gap: 16px;
}

.shared-group-add-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.shared-group-add-form label {
  font-weight: 600;
  color: #333;
}

.shared-group-add-row {
  display: flex;
  gap: 10px;
}

.shared-group-manual-input {
  width: 100%;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 6px;
  font-size: 14px;
}

.shared-group-form-hint,
.shared-group-edit-path {
  margin: 0;
  font-size: 13px;
  color: #666;
  line-height: 1.6;
}

.shared-group-tags {
  min-height: 60px;
}

.shared-group-empty {
  padding: 16px;
}

.task-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.task-item {
  border: 1px solid #ddd;
  border-radius: 6px;
  padding: 15px;
  background: #f9f9f9;
  transition: all 0.2s;
}

.task-item:hover {
  box-shadow: 0 2px 8px rgba(0,0,0,0.1);
}

.task-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
}

.task-header h4 {
  margin: 0;
  color: #2c3e50;
  font-size: 16px;
}

.task-actions {
  display: flex;
  gap: 8px;
}

.btn-small {
  padding: 6px 12px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  transition: all 0.2s;
}

.btn-enable {
  background: #27ae60;
  color: white;
}

.btn-enable:hover {
  background: #229954;
}

.btn-disable {
  background: #e74c3c;
  color: white;
}

.btn-disable:hover {
  background: #c0392b;
}

.btn-edit {
  background: #3498db;
  color: white;
}

.btn-edit:hover {
  background: #2980b9;
}

.btn-trigger {
  background: #f39c12;
  color: white;
}

.btn-trigger:hover {
  background: #e67e22;
}

.btn-delete {
  background: #95a5a6;
  color: white;
}

.btn-delete:hover {
  background: #7f8c8d;
}

.task-info {
  display: flex;
  gap: 15px;
  font-size: 13px;
  color: #666;
}

.status-enabled {
  color: #27ae60;
  font-weight: bold;
}

.status-disabled {
  color: #e74c3c;
  font-weight: bold;
}

/* 定时任务模态框 */
.schedule-modal-wide {
  background: white;
  border-radius: 12px;
  width: 90%;
  max-width: 1200px;
  max-height: 90vh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  box-shadow: 0 8px 32px rgba(0,0,0,0.2);
}

.schedule-modal-wide h3 {
  padding: 20px 30px;
  margin: 0;
  border-bottom: 1px solid #e0e0e0;
  font-size: 20px;
}

.modal-content-split {
  display: grid;
  grid-template-columns: 1fr 400px;
  gap: 30px;
  padding: 30px;
  overflow-y: auto;
}

.form-section {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.form-group label {
  font-weight: 600;
  color: #333;
  display: flex;
  align-items: center;
  gap: 8px;
}

.count-badge {
  background: #4CAF50;
  color: white;
  padding: 2px 8px;
  border-radius: 12px;
  font-size: 12px;
  font-weight: bold;
}

.recipients-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-height: 32px;
  padding: 8px;
  background: #f5f5f5;
  border-radius: 6px;
}

.recipients-tags .tag {
  background: #2196F3;
  color: white;
  padding: 4px 8px;
  border-radius: 4px;
  font-size: 13px;
  display: flex;
  align-items: center;
  gap: 6px;
}

.recipients-tags .tag button {
  background: none;
  border: none;
  color: white;
  font-size: 16px;
  cursor: pointer;
  padding: 0;
  width: 16px;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.group-selector {
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 6px;
  font-size: 14px;
}

.variables-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
}

.var-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.var-item span {
  font-size: 13px;
  color: #666;
}

.var-item input {
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 4px;
}

.preview-section {
  background: #f8f9fa;
  padding: 20px;
  border-radius: 8px;
  border: 1px solid #e0e0e0;
}

.preview-section h4 {
  margin: 0 0 16px 0;
  color: #333;
  font-size: 16px;
}

.preview-card {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.preview-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.preview-item strong {
  color: #666;
  font-size: 13px;
  font-weight: 600;
}

.preview-item span {
  color: #333;
  font-size: 14px;
}

.message-preview {
  background: white;
  padding: 12px;
  border-radius: 6px;
  border: 1px solid #ddd;
  white-space: pre-wrap;
  font-size: 13px;
  color: #333;
  min-height: 80px;
}

.status-enabled {
  color: #4CAF50;
  font-weight: 600;
}

.status-disabled {
  color: #999;
}

.shared-group-hint {
  margin: 8px 0 0;
  color: #8a6d3b;
  background: #fff8e1;
  border-left: 3px solid #f0c36d;
  padding: 8px 10px;
  border-radius: 4px;
  font-size: 13px;
}

.time-selector {
  display: flex;
  gap: 10px;
}

.time-selector select {
  flex: 1;
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

.recipients-input {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.recipient-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.recipient-row select,
.recipient-row input {
  flex: 1;
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

.btn-remove {
  padding: 6px 12px;
  background: #e74c3c;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  transition: all 0.2s;
}

.btn-remove:hover {
  background: #c0392b;
}

.variables-config {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.variable-item {
  display: flex;
  gap: 10px;
  align-items: center;
}

.variable-item label {
  min-width: 100px;
  font-size: 14px;
  color: #555;
}

.variable-item input {
  flex: 1;
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

.form-row.column {
  flex-direction: column;
  align-items: flex-start;
}

.toggle-label {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  font-size: 14px;
}

.toggle-label input[type="checkbox"] {
  width: 18px;
  height: 18px;
  cursor: pointer;
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 20px;
  padding-top: 15px;
  border-top: 1px solid #eee;
}

.modal .form-row input,
.modal .form-row textarea {
  width: 100%;
}

.modal textarea {
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 5px;
  font-size: 14px;
  font-family: Arial, sans-serif;
  resize: vertical;
}

.weekly {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
  width: 100%;
}

.day {
  display: flex;
  align-items: center;
  gap: 8px;
}

.day span {
  min-width: 40px;
  font-weight: bold;
  color: #2c3e50;
}

.day input {
  flex: 1;
  padding: 6px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 13px;
}

.actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
  margin-top: 20px;
  padding-top: 15px;
  border-top: 1px solid #e0e0e0;
}

.save-btn,
.cancel-btn {
  padding: 10px 20px;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  font-size: 14px;
  transition: background 0.2s;
}

.save-btn {
  background: #28a745;
  color: white;
}

.save-btn:hover {
  background: #218838;
}

.cancel-btn {
  background: #6c757d;
  color: white;
}

.cancel-btn:hover {
  background: #5a6268;
}

.tpl-list {
  border-top: 1px solid #e0e0e0;
  margin-top: 20px;
  padding-top: 15px;
}

.tpl-list h4 {
  margin-top: 0;
  color: #2c3e50;
}

.tpl-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px;
  border: 1px solid #e0e0e0;
  border-radius: 6px;
  margin-bottom: 10px;
  background: #f8f9fa;
}

.tpl-item .info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.tpl-item .info strong {
  color: #2c3e50;
}

.tpl-item .info small {
  color: #666;
  font-size: 12px;
}

.tpl-item .ops {
  display: flex;
  gap: 8px;
}

.edit-btn,
.delete-btn {
  padding: 6px 12px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  transition: background 0.2s;
}

.edit-btn {
  background: #007bff;
  color: white;
}

.edit-btn:hover {
  background: #0056b3;
}

.delete-btn {
  background: #dc3545;
  color: white;
}

.delete-btn:hover {
  background: #c82333;
}

/* 手机号管理样式 */
.phone-manager-modal {
  max-width: 700px;
  max-height: 80vh;
  overflow-y: auto;
}

.phone-manager-modal .hint {
  color: #666;
  font-size: 14px;
  margin-bottom: 20px;
  padding: 10px;
  background: #f8f9fa;
  border-left: 3px solid #3498db;
}

.phone-list {
  display: flex;
  flex-direction: column;
  gap: 15px;
  margin-bottom: 20px;
}

.phone-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px;
  border: 1px solid #ddd;
  border-radius: 5px;
  background: #f9f9f9;
}

.contact-info {
  flex: 1;
}

.contact-name {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.contact-info strong {
  color: #2c3e50;
  font-size: 14px;
}

.jid-display {
  color: #999;
  font-size: 11px;
  font-family: monospace;
}

.phone-input-group {
  display: flex;
  gap: 8px;
  align-items: center;
}

.phone-input {
  width: 200px;
  padding: 6px 10px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

.phone-input:focus {
  outline: none;
  border-color: #3498db;
}

.save-phone-btn {
  padding: 6px 12px;
  background: #28a745;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
  transition: all 0.2s;
}

.save-phone-btn:hover:not(:disabled) {
  background: #218838;
}

.save-phone-btn:disabled {
  background: #6c757d;
  cursor: not-allowed;
  opacity: 0.6;
}
</style>
