<template>
  <div class="scheduled-messages-panel">
    <h3>消息管理</h3>

    <!-- 即时发送消息区域 -->
    <div class="instant-send-section">
      <h4>即时发送消息</h4>
      <div class="instant-send-form">
        <div class="form-group">
          <label>消息内容：</label>
          <textarea v-model="instantMessage.content" rows="6" placeholder="输入要发送的消息内容"></textarea>
        </div>

        <div class="form-group">
          <label>接收群组：</label>
          <div class="recipients-input">
            <div v-for="(recipient, index) in instantMessage.recipients" :key="index" class="recipient-row">
              <select
                v-model="instantMessage.recipients[index]"
                class="group-select"
                @change="updateRecipientType(index, 'instant')"
              >
                <option value="">选择群组或输入自定义ID</option>
                <option v-for="group in groups" :key="group.jid" :value="group.jid">
                  {{ group.name || group.subject || group.jid }}
                </option>
                <option value="custom">输入自定义ID或环境变量</option>
              </select>
              <input
                v-if="isCustomRecipient(index, 'instant')"
                v-model="instantMessage.recipients[index]"
                type="text"
                placeholder="输入群组ID或环境变量 ${WHATSAPP_GROUP_1}"
              />
              <button @click="removeInstantRecipient(index)" class="btn-remove" v-if="instantMessage.recipients.length > 1">-</button>
            </div>
            <button @click="addInstantRecipient" class="btn-small">+ 添加群组</button>
          </div>
          <p class="hint">支持选择群组或输入具体的群组ID、环境变量（如：${WHATSAPP_GROUP_1}）</p>
        </div>

        <button @click="sendInstantMessage" class="btn-send-instant" :disabled="!instantMessage.content || !instantMessage.recipients[0]">
          发送即时消息
        </button>
      </div>
    </div>

    <!-- 分隔线 -->
    <div class="divider"></div>

    <!-- 消息列表 -->
    <div class="messages-list">
      <div v-for="msg in messages" :key="msg.id" class="message-card">
        <div class="message-header">
          <div class="message-title-group">
            <h4>{{ msg.name }}</h4>
            <span v-if="isReservedMessage(msg)" class="reserved-badge">系统保留任务</span>
          </div>
          <div class="message-actions">
            <button
              @click="toggleMessage(msg)"
              :class="msg.enabled ? 'btn-disable' : 'btn-enable'"
              :disabled="isReservedMessage(msg)"
              :title="isReservedMessage(msg) ? reservedMessageHint : ''"
            >
              {{ msg.enabled ? '禁用' : '启用' }}
            </button>
            <button
              @click="editMessage(msg)"
              class="btn-edit"
              :disabled="isReservedMessage(msg)"
              :title="isReservedMessage(msg) ? reservedMessageHint : ''"
            >
              编辑
            </button>
            <button @click="triggerMessage(msg)" class="btn-trigger">立即发送</button>
            <button
              @click="deleteMessage(msg)"
              class="btn-delete"
              :disabled="isReservedMessage(msg)"
              :title="isReservedMessage(msg) ? reservedMessageHint : ''"
            >
              删除
            </button>
          </div>
        </div>
        <div class="message-info">
          <p><strong>发送时间：</strong>{{ scheduleText(msg) }}</p>
          <p><strong>接收群组：</strong>{{ recipientLabel(msg) }}</p>
          <p><strong>状态：</strong><span :class="msg.enabled ? 'status-enabled' : 'status-disabled'">{{ msg.enabled ? '已启用' : '已禁用' }}</span></p>
          <p v-if="isReservedMessage(msg)" class="reserved-hint">
            系统保留任务：为避免误改，此任务仅允许"立即发送"测试；禁用/启用、编辑、删除均已锁定。如需修改，请直接维护宿主机的 data/scheduled-messages.json。
          </p>
        </div>
      </div>
    </div>

    <!-- 添加新消息按钮 -->
    <button @click="showAddModal = true" class="btn-add">+ 添加定时消息</button>

    <!-- 编辑/添加消息模态框 -->
    <div v-if="showAddModal || editingMessage" class="modal-overlay" @click.self="closeModal">
      <div class="modal-content">
        <h3>{{ editingMessage ? '编辑消息' : '添加新消息' }}</h3>

        <div class="form-group">
          <label>消息名称：</label>
          <input v-model="formData.name" type="text" placeholder="例如：每周查经通知" />
        </div>

        <div class="form-group">
          <label>发送时间：</label>
          <div class="time-selector">
            <select v-model="formData.weekday">
              <option :value="0">周日</option>
              <option :value="1">周一</option>
              <option :value="2">周二</option>
              <option :value="3">周三</option>
              <option :value="4">周四</option>
              <option :value="5">周五</option>
              <option :value="6">周六</option>
            </select>
            <input v-model="formData.time" type="time" />
          </div>
        </div>

        <div class="form-group">
          <label>接收群组：</label>
          <div class="recipients-input">
            <div v-for="(recipient, index) in formData.recipients" :key="index" class="recipient-row">
              <select
                v-model="formData.recipients[index]"
                class="group-select"
                @change="updateRecipientType(index, 'scheduled')"
              >
                <option value="">选择群组或输入自定义ID</option>
                <option v-for="group in groups" :key="group.jid" :value="group.jid">
                  {{ group.name || group.subject || group.jid }}
                </option>
                <option value="custom">输入自定义ID或环境变量</option>
              </select>
              <input
                v-if="isCustomRecipient(index, 'scheduled')"
                v-model="formData.recipients[index]"
                type="text"
                placeholder="输入群组ID或环境变量 ${WHATSAPP_GROUP_1}"
              />
              <button @click="removeRecipient(index)" class="btn-remove" v-if="formData.recipients.length > 1">-</button>
            </div>
            <button @click="addRecipient" class="btn-small">+ 添加群组</button>
          </div>
          <p class="hint">支持选择群组或输入具体的群组ID、环境变量（如：${WHATSAPP_GROUP_1}）</p>
        </div>

        <div class="form-group">
          <label>消息模板：</label>
          <select v-model="selectedTemplate" @change="applyTemplate" class="template-selector">
            <option value="">选择预设模板...</option>
            <option v-for="tpl in templates" :key="tpl.id" :value="tpl.id">{{ tpl.name }}</option>
          </select>
          <textarea v-model="formData.template" rows="10" placeholder="输入消息内容，支持变量：{DATE} {WEEKDAY} {CHAPTER} {YEAR} {MEETING_DAY}"></textarea>
          <div class="template-hints">
            <p class="hint">支持的变量：</p>
            <ul class="variable-list">
              <li><code>{DATE}</code> - 当前日期（如：11月16日）</li>
              <li><code>{WEEKDAY}</code> - 星期（如：周六）</li>
              <li><code>{CHAPTER}</code> - 根据起始日期和章节自动计算的章节号</li>
              <li><code>{YEAR}</code> - 年份（如：2025）</li>
              <li><code>{MEETING_DAY}</code> - 聚会日（如：周五）</li>
            </ul>
          </div>
          <div class="template-example">
            <p class="hint">示例模板：</p>
            <p class="example-text">各位弟兄姐妹平安！</p>
            <p class="example-text">{DATE} {WEEKDAY} 读经: {CHAPTER}章</p>
            <p class="example-text">请于周{MEETING_DAY}前完成</p>
          </div>
        </div>

        <div class="form-group">
          <label>变量配置：</label>
          <div class="variables-config">
            <div class="variable-item">
              <label>起始日期：</label>
              <input v-model="formData.variables.startDate" type="date" />
              <small class="hint">用于计算章节进度的起始日期</small>
            </div>
            <div class="variable-item">
              <label>起始章节：</label>
              <input v-model.number="formData.variables.startChapter" type="number" min="1" />
              <small class="hint">从第几章开始计算</small>
            </div>
            <div class="variable-item">
              <label>聚会日：</label>
              <input v-model="formData.variables.meetingDay" type="text" placeholder="例如：五" />
              <small class="hint">用于显示的聚会日（如"周五聚会"）</small>
            </div>
          </div>
        </div>

        <div class="modal-actions">
          <button @click="saveMessage" class="btn-save">保存</button>
          <button @click="closeModal" class="btn-cancel">取消</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { resolveMessageRecipients } from '../composables/use-message-sender';

export default {
  name: 'ScheduledMessagesPanel',
  props: {
    adminSecret: {
      type: String,
      required: false
    }
  },
  data() {
    return {
      messages: [],
      templates: [],
      broadcastGroups: {},
      groups: [], // 添加群组列表
      showAddModal: false,
      editingMessage: null,
      selectedTemplate: '',
      formData: {
        name: '',
        weekday: 1,
        time: '10:00',
        recipients: [''],
        template: '',
        variables: {
          startDate: new Date().toISOString().split('T')[0],
          startChapter: 1,
          meetingDay: '五'
        }
      },
      instantMessage: {
        content: '',
        recipients: ['']
      }
    };
  },
  computed: {
    authToken() {
      const token = localStorage.getItem('adminAccessToken') || localStorage.getItem('adminSecret');
      return token || '';
    },
    reservedMessageHint() {
      return '系统保留任务，请通过宿主机的 data/scheduled-messages.json 维护';
    }
  },
  mounted() {
    this.loadMessages();
    this.loadGroups();
  },
  methods: {
    async loadMessages() {
      if (!this.authToken) {
        console.warn('未检测到认证信息，部分功能可能受限');
        return;
      }
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/scheduled-messages`, {
          headers: {
            'Authorization': `Bearer ${this.authToken}`
          }
        });
        const data = await response.json();
        this.broadcastGroups = data.broadcastGroups && typeof data.broadcastGroups === 'object'
          ? data.broadcastGroups
          : {};
        this.messages = data.messages || [];
        this.templates = data.templates || [];
      } catch (error) {
        alert('加载消息失败：' + error.message);
      }
    },
    async loadGroups() {
      if (!this.authToken) return;
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/contacts`, {
          headers: {
            'Authorization': `Bearer ${this.authToken}`
          }
        });
        const data = await response.json();
        this.groups = data.groups || [];
      } catch (error) {
        console.error('加载群组失败：', error);
      }
    },
    isReservedMessage(msg) {
      return msg?.id === 'daily-reading-plan' || msg?.id === 'daily-saint-calendar';
    },
    scheduleText(msg) {
      if (msg?.weekday === '*') {
        return `每天 ${msg.time}`;
      }
      return `每周${this.weekdayName(msg.weekday)} ${msg.time}`;
    },
    recipientCount(msg) {
      return resolveMessageRecipients(msg, this.broadcastGroups).length;
    },
    recipientLabel(msg) {
      if (msg?.broadcastGroup) {
        return `${this.recipientCount(msg)} 个（共享群组 ${msg.broadcastGroup}）`;
      }
      return `${this.recipientCount(msg)} 个`;
    },
    async toggleMessage(msg) {
      if (this.isReservedMessage(msg)) {
        alert(this.reservedMessageHint);
        return;
      }
      if (!this.authToken) {
        alert('未检测到认证信息，请重新登录');
        return;
      }
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/scheduled-messages?id=${msg.id}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.authToken}`
          },
          body: JSON.stringify({ enabled: !msg.enabled })
        });
        if (response.ok) {
          await this.loadMessages();
          alert(msg.enabled ? '已禁用' : '已启用');
        }
      } catch (error) {
        alert('操作失败：' + error.message);
      }
    },
    editMessage(msg) {
      if (this.isReservedMessage(msg)) {
        alert(this.reservedMessageHint);
        return;
      }
      this.editingMessage = msg;
      this.formData = {
        name: msg.name,
        weekday: msg.weekday,
        time: msg.time,
        recipients: [...msg.recipients],
        template: msg.template,
        variables: { ...msg.variables }
      };
    },
    async deleteMessage(msg) {
      if (this.isReservedMessage(msg)) {
        alert(this.reservedMessageHint);
        return;
      }
      if (!this.authToken) {
        alert('未检测到认证信息，请重新登录');
        return;
      }
      if (!confirm(`确定删除消息"${msg.name}"吗？`)) return;

      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/scheduled-messages?id=${msg.id}`, {
          method: 'DELETE',
          headers: {
            'Authorization': `Bearer ${this.authToken}`
          }
        });
        if (response.ok) {
          await this.loadMessages();
          alert('删除成功');
        }
      } catch (error) {
        alert('删除失败：' + error.message);
      }
    },
    async triggerMessage(msg) {
      if (!this.authToken) {
        alert('未检测到认证信息，请重新登录');
        return;
      }
      if (!confirm(`确定立即发送消息"${msg.name}"吗？`)) return;

      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/trigger-message?id=${msg.id}`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${this.authToken}`
          }
        });
        if (response.ok) {
          alert('消息已发送');
        }
      } catch (error) {
        alert('发送失败：' + error.message);
      }
    },
    applyTemplate() {
      const template = this.templates.find(t => t.id === this.selectedTemplate);
      if (template) {
        this.formData.template = template.template;
      }
    },
    addRecipient() {
      this.formData.recipients.push('');
    },
    removeRecipient(index) {
      if (this.formData.recipients.length > 1) {
        this.formData.recipients.splice(index, 1);
      }
    },
    async saveMessage() {
      if (!this.authToken) {
        alert('未检测到认证信息，请重新登录');
        return;
      }
      try {
        const processedRecipients = this.formData.recipients.map(recipient => {
          return recipient === 'custom' ? '' : recipient;
        }).filter(recipient => recipient && recipient.trim() !== '');

        if (processedRecipients.length === 0) {
          alert('请至少选择一个有效的接收群组');
          return;
        }

        const method = this.editingMessage ? 'PUT' : 'POST';
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const url = this.editingMessage
          ? `${baseURL}/scheduled-messages?id=${this.editingMessage.id}`
          : `${baseURL}/scheduled-messages`;

        const response = await fetch(url, {
          method,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.authToken}`
          },
          body: JSON.stringify({
            ...this.formData,
            recipients: processedRecipients,
            enabled: this.editingMessage ? this.editingMessage.enabled : false,
            timezone: 'Asia/Shanghai'
          })
        });

        if (response.ok) {
          await this.loadMessages();
          this.closeModal();
          alert('保存成功');
        } else {
            const error = await response.json();
            alert('保存失败：' + (error.error || '未知错误'));
        }
      } catch (error) {
        alert('保存失败：' + error.message);
      }
    },
    addInstantRecipient() {
      this.instantMessage.recipients.push('');
    },
    removeInstantRecipient(index) {
      if (this.instantMessage.recipients.length > 1) {
        this.instantMessage.recipients.splice(index, 1);
      }
    },
    async sendInstantMessage() {
      if (!this.authToken) {
        alert('未检测到认证信息，请重新登录');
        return;
      }
      if (!this.instantMessage.content || !this.instantMessage.recipients[0]) {
        alert('请填写消息内容和接收群组');
        return;
      }

      const processedRecipients = this.instantMessage.recipients.map(recipient => {
        return recipient === 'custom' ? '' : recipient;
      }).filter(recipient => recipient && recipient.trim() !== '');

      if (processedRecipients.length === 0) {
        alert('请至少选择一个有效的接收群组');
        return;
      }

      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/instant-message/send-instant-message`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.authToken}`
          },
          body: JSON.stringify({
            content: this.instantMessage.content,
            recipients: processedRecipients
          })
        });

        if (response.ok) {
          alert('消息已发送');
          this.instantMessage.content = '';
          this.instantMessage.recipients = [''];
        } else {
          const result = await response.json();
          alert('发送失败：' + (result.error || '未知错误'));
        }
      } catch (error) {
        alert('发送失败：' + error.message);
      }
    },
    updateRecipientType(index, type) {
      if (type === 'instant') {
        if (this.instantMessage.recipients[index] === 'custom') {
          // 如果选择了"自定义"，临时设置为空字符串，稍后用户会输入
          this.instantMessage.recipients[index] = '';
        }
      } else if (type === 'scheduled') {
        if (this.formData.recipients[index] === 'custom') {
          // 如果选择了"自定义"，临时设置为空字符串，稍后用户会输入
          this.formData.recipients[index] = '';
        }
      }
    },
    isCustomRecipient(index, type) {
      if (type === 'instant') {
        return this.instantMessage.recipients[index] === '' ||
               !this.groups.some(group => group.jid === this.instantMessage.recipients[index]);
      } else if (type === 'scheduled') {
        return this.formData.recipients[index] === '' ||
               !this.groups.some(group => group.jid === this.formData.recipients[index]);
      }
      return false;
    },
    closeModal() {
      this.showAddModal = false;
      this.editingMessage = null;
      this.selectedTemplate = '';
      this.formData = {
        name: '',
        weekday: 1,
        time: '10:00',
        recipients: [''],
        template: '',
        variables: {
          startDate: new Date().toISOString().split('T')[0],
          startChapter: 1,
          meetingDay: '五'
        }
      };
    }
  }
};
</script>

<style scoped>
.scheduled-messages-panel {
  padding: 20px;
}

.instant-send-section {
  background: #f8f9fa;
  border: 1px solid #e9ecef;
  border-radius: 8px;
  padding: 20px;
  margin-bottom: 30px;
}

.instant-send-section h4 {
  margin-top: 0;
  margin-bottom: 15px;
  color: #2c3e50;
  font-size: 16px;
  font-weight: bold;
}

.instant-send-form {
  display: flex;
  flex-direction: column;
  gap: 15px;
}

.btn-send-instant {
  padding: 12px 20px;
  background: #28a745;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 14px;
  font-weight: bold;
  align-self: flex-start;
  transition: background-color 0.2s;
}

.btn-send-instant:hover:not(:disabled) {
  background: #218838;
}

.btn-send-instant:disabled {
  background: #6c757d;
  cursor: not-allowed;
}

.divider {
  height: 1px;
  background: #e9ecef;
  margin: 30px 0;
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

.recipient-row input {
  flex: 1;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

.group-select {
  flex: 1;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
  background: white;
  cursor: pointer;
}

.btn-remove {
  padding: 8px 10px;
  background: #f44336;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  min-width: 30px;
}

.btn-remove:hover {
  background: #d32f2f;
}

.btn-small {
  padding: 8px 12px;
  background: #2196F3;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  align-self: flex-start;
}

.btn-small:hover {
  background: #1976D2;
}

.hint {
  font-size: 12px;
  color: #666;
  margin-top: 5px;
  margin-bottom: 10px;
}

.form-group {
  margin-bottom: 15px;
}

.form-group label {
  display: block;
  margin-bottom: 8px;
  font-weight: bold;
  color: #2c3e50;
}

.form-group textarea {
  width: 100%;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
  font-family: Arial, sans-serif;
  resize: vertical;
}

.messages-list {
  display: grid;
  gap: 15px;
  margin-bottom: 20px;
}

.message-card {
  border: 1px solid #ddd;
  border-radius: 8px;
  padding: 15px;
  background: white;
}

.message-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
}

.message-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.reserved-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  background: #fff3cd;
  color: #8a6d3b;
  font-size: 12px;
  font-weight: bold;
}

.message-actions {
  display: flex;
  gap: 8px;
}

.message-header h4 {
  margin: 0;
}

.message-actions button {
  padding: 5px 12px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

.message-actions button:disabled {
  background: #d6d6d6;
  color: #666;
  cursor: not-allowed;
}

.btn-enable { background: #4CAF50; color: white; }
.btn-disable { background: #f44336; color: white; }
.btn-edit { background: #2196F3; color: white; }
.btn-trigger { background: #FF9800; color: white; }
.btn-delete { background: #9E9E9E; color: white; }

.reserved-hint {
  color: #8a6d3b;
  background: #fff8e1;
  border-left: 3px solid #f0c36d;
  padding: 8px 10px;
  border-radius: 4px;
}

.message-info p {
  margin: 5px 0;
  font-size: 14px;
}

.status-enabled { color: #4CAF50; font-weight: bold; }
.status-disabled { color: #f44336; font-weight: bold; }

.btn-add {
  width: 100%;
  padding: 12px;
  background: #4CAF50;
  color: white;
  border: none;
  border-radius: 8px;
  cursor: pointer;
  font-size: 16px;
}

.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0,0,0,0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.modal-content {
  background: white;
  padding: 30px;
  border-radius: 12px;
  max-width: 600px;
  width: 90%;
  max-height: 90vh;
  overflow-y: auto;
}

.form-group input,
.form-group select {
  width: 100%;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

.time-selector {
  display: flex;
  gap: 10px;
}

.time-selector select,
.time-selector input {
  flex: 1;
}

.variables-config {
  display: grid;
  gap: 10px;
}

.variable-item {
  display: flex;
  align-items: center;
  gap: 10px;
}

.variable-item label {
  min-width: 80px;
  margin: 0;
}

.template-hints {
  margin-top: 10px;
}

.variable-list {
  margin: 5px 0 10px 20px;
  padding: 0;
  font-size: 12px;
  color: #555;
}

.variable-list li {
  margin-bottom: 5px;
  line-height: 1.4;
}

.variable-list code {
  background: #f0f0f0;
  padding: 2px 4px;
  border-radius: 3px;
  font-family: monospace;
}

.template-example {
  margin-top: 10px;
  padding: 10px;
  background: #f9f9f9;
  border-left: 3px solid #2196F3;
  border-radius: 4px;
}

.example-text {
  margin: 3px 0;
  font-size: 13px;
  color: #444;
  font-style: italic;
}

.modal-actions {
  display: flex;
  gap: 10px;
  margin-top: 20px;
}

.btn-save {
  flex: 1;
  padding: 12px;
  background: #4CAF50;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
}

.btn-cancel {
  flex: 1;
  padding: 12px;
  background: #9E9E9E;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
}
</style>