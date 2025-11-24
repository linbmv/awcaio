<template>
  <div class="message-sender-page">
    <header class="page-header">
      <h2>✉️ 消息发送</h2>
      <router-link to="/" class="back-link">返回主页</router-link>
    </header>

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

    <section class="schedule-section">
      <label class="schedule-toggle">
        <input type="checkbox" v-model="enableSchedule" />
        保存为定时消息
      </label>
      <div v-if="enableSchedule" class="schedule-form">
        <div class="form-row">
          <label>名称</label>
          <input v-model="scheduleForm.name" type="text" placeholder="例如：每周查经通知" />
        </div>
        <div class="form-row">
          <label>发送时间</label>
          <select v-model.number="scheduleForm.weekday">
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
        <div class="form-row">
          <label>变量</label>
          <div class="vars">
            <input v-model="scheduleForm.variables.startDate" type="date" placeholder="起始日期" />
            <input v-model.number="scheduleForm.variables.startChapter" type="number" placeholder="起始章节" />
            <input v-model="scheduleForm.variables.meetingDay" type="text" placeholder="聚会日（例：五）" />
          </div>
        </div>
        <div class="form-row">
          <button class="save-schedule-btn" @click="saveAsScheduled">保存为定时消息</button>
        </div>
      </div>
    </section>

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
          <textarea v-model="templateForm.content" rows="6" placeholder="模板内容，支持变量：{date} {weekday} {book} {chapter}"></textarea>
        </div>
        <div class="form-row">
          <label>每周内容（{book} / {chapter}）</label>
          <div class="weekly">
            <div v-for="(d, idx) in templateForm.weeklySchedule" :key="idx" class="day">
              <span>周{{ d.day === 0 ? '日' : d.day }}</span>
              <input v-model="d.book" placeholder="书卷" />
              <input v-model.number="d.chapter" type="number" placeholder="章" />
            </div>
          </div>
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
              <strong>{{ c.notify || c.name || c.waid }}</strong>
              <small class="jid-display">{{ c.jid }}</small>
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
import { ref, onMounted, computed, watch } from 'vue';
import { useMessageSender } from '../composables/use-message-sender';

const {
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
} = useMessageSender();

const recipientType = ref('groups');
const contacts = ref([]);
const baseURL = import.meta.env.VITE_API_BASE || '/api';

// 手机号管理
const showPhoneManager = ref(false);
const phoneNumbers = ref({});
const phoneChanged = ref({});

const enableSchedule = ref(false);
const scheduleForm = ref({
  name: '',
  weekday: 1,
  time: '10:00',
  variables: {
    startDate: new Date().toISOString().split('T')[0],
    startChapter: 1,
    meetingDay: '五',
  },
});

async function loadContacts() {
  try {
    const token = localStorage.getItem('appPassword') || localStorage.getItem('adminSecret');
    const res = await fetch(`${baseURL}/whatsapp/contacts`, {
      headers: token ? { 'Authorization': `Bearer ${token}` } : {}
    });
    const data = await res.json();
    contacts.value = data.contacts || [];
    groups.value = data.groups || [];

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

onMounted(async () => {
  await loadGroups();
  await loadContacts();
  loadTemplatesLocal();
});

// 切换标签页时清空选择，避免混淆
watch(recipientType, () => {
  selectedGroupIds.value = [];
});

const selectAll = () => {
  if (recipientType.value === 'groups') {
    selectedGroupIds.value = groups.value.map(g => g.id);
  } else {
    selectedGroupIds.value = contacts.value.map(c => c.jid);
  }
};
const clearAll = () => { selectedGroupIds.value = []; };

const saveAsScheduled = async () => {
  try {
    if (!enableSchedule.value) return;
    if (!scheduleForm.value.name.trim()) {
      alert('请填写定时消息名称');
      return;
    }
    const adminSecret = localStorage.getItem('appPassword');
    if (!adminSecret) {
      alert('未登录，无法保存为定时消息');
      return;
    }
    const payload = {
      name: scheduleForm.value.name,
      weekday: scheduleForm.value.weekday,
      time: scheduleForm.value.time,
      recipients: selectedGroupIds.value.length ? [...selectedGroupIds.value] : [''],
      template: messageToSend.value || '',
      variables: { ...scheduleForm.value.variables },
      enabled: false,
      timezone: 'Asia/Shanghai',
    };
    const resp = await fetch(`${baseURL}/scheduled-messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${adminSecret}`,
      },
      body: JSON.stringify(payload),
    });
    if (resp.ok) {
      alert('已保存为定时消息');
    } else {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.error || '保存失败');
    }
  } catch (e) {
    alert('保存失败：' + e.message);
  }
};
</script>

<style scoped>
.message-sender-page {
  max-width: 1100px;
  margin: 0 auto;
  padding: 20px;
  font-family: Arial, sans-serif;
}

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20px;
  padding-bottom: 10px;
  border-bottom: 2px solid #3498db;
}

.page-header h2 {
  margin: 0;
  color: #2c3e50;
}

.back-link {
  color: #007bff;
  text-decoration: none;
  padding: 8px 16px;
  border: 1px solid #007bff;
  border-radius: 5px;
  transition: all 0.2s;
}

.back-link:hover {
  background: #007bff;
  color: white;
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

.schedule-toggle {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: bold;
  color: #2c3e50;
  cursor: pointer;
  margin-bottom: 15px;
}

.schedule-toggle input[type="checkbox"] {
  width: 18px;
  height: 18px;
  cursor: pointer;
}

.schedule-form {
  background: #f8f9fa;
  padding: 15px;
  border-radius: 6px;
  border-left: 4px solid #007bff;
}

.form-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}

.form-row label {
  min-width: 80px;
  font-weight: bold;
  color: #2c3e50;
}

.form-row input[type="text"],
.form-row input[type="date"],
.form-row input[type="time"],
.form-row input[type="number"],
.form-row select {
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

.form-row input[type="text"] {
  flex: 1;
}

.vars {
  display: flex;
  gap: 10px;
  flex: 1;
}

.vars input {
  flex: 1;
}

.save-schedule-btn {
  background: #0069d9;
  color: white;
  border: none;
  padding: 10px 20px;
  border-radius: 5px;
  cursor: pointer;
  font-size: 14px;
  font-weight: bold;
  transition: background 0.2s;
}

.save-schedule-btn:hover {
  background: #0053ad;
}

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
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.contact-info strong {
  color: #2c3e50;
  font-size: 14px;
}

.jid-display {
  color: #999;
  font-size: 12px;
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
