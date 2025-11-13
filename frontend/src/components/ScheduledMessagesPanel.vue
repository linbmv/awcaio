<template>
  <div class="scheduled-messages-panel">
    <h3>定期消息管理</h3>

    <!-- 消息列表 -->
    <div class="messages-list">
      <div v-for="msg in messages" :key="msg.id" class="message-card">
        <div class="message-header">
          <h4>{{ msg.name }}</h4>
          <div class="message-actions">
            <button @click="toggleMessage(msg)" :class="msg.enabled ? 'btn-disable' : 'btn-enable'">
              {{ msg.enabled ? '禁用' : '启用' }}
            </button>
            <button @click="editMessage(msg)" class="btn-edit">编辑</button>
            <button @click="triggerMessage(msg)" class="btn-trigger">立即发送</button>
            <button @click="deleteMessage(msg)" class="btn-delete">删除</button>
          </div>
        </div>
        <div class="message-info">
          <p><strong>发送时间：</strong>每周{{ weekdayName(msg.weekday) }} {{ msg.time }}</p>
          <p><strong>接收群组：</strong>{{ msg.recipients.length }} 个</p>
          <p><strong>状态：</strong><span :class="msg.enabled ? 'status-enabled' : 'status-disabled'">{{ msg.enabled ? '已启用' : '已禁用' }}</span></p>
        </div>
      </div>
    </div>

    <!-- 添加新消息按钮 -->
    <button @click="showAddModal = true" class="btn-add">+ 添加新消息</button>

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
            <input
              v-for="(recipient, index) in formData.recipients"
              :key="index"
              v-model="formData.recipients[index]"
              type="text"
              placeholder="群组ID或环境变量 ${WHATSAPP_GROUP_1}"
            />
            <button @click="addRecipient" class="btn-small">+ 添加群组</button>
          </div>
        </div>

        <div class="form-group">
          <label>消息模板：</label>
          <select v-model="selectedTemplate" @change="applyTemplate" class="template-selector">
            <option value="">选择预设模板...</option>
            <option v-for="tpl in templates" :key="tpl.id" :value="tpl.id">{{ tpl.name }}</option>
          </select>
          <textarea v-model="formData.template" rows="8" placeholder="输入消息内容，支持变量：{DATE} {WEEKDAY} {CHAPTER} {YEAR}"></textarea>
          <p class="hint">支持的变量：{DATE} {WEEKDAY} {CHAPTER} {YEAR}</p>
        </div>

        <div class="form-group">
          <label>变量配置：</label>
          <div class="variables-config">
            <div class="variable-item">
              <label>起始日期：</label>
              <input v-model="formData.variables.startDate" type="date" />
            </div>
            <div class="variable-item">
              <label>起始章节：</label>
              <input v-model.number="formData.variables.startChapter" type="number" />
            </div>
            <div class="variable-item">
              <label>聚会日：</label>
              <input v-model="formData.variables.meetingDay" type="text" placeholder="例如：五" />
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
export default {
  name: 'ScheduledMessagesPanel',
  props: {
    adminSecret: {
      type: String,
      required: true
    }
  },
  data() {
    return {
      messages: [],
      templates: [],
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
      }
    };
  },
  mounted() {
    this.loadMessages();
  },
  methods: {
    async loadMessages() {
      try {
        const response = await fetch('/api/scheduled-messages', {
          headers: {
            'Authorization': `Bearer ${this.adminSecret}`
          }
        });
        const data = await response.json();
        this.messages = data.messages || [];
        this.templates = data.templates || [];
      } catch (error) {
        alert('加载消息失败：' + error.message);
      }
    },
    weekdayName(day) {
      const names = ['日', '一', '二', '三', '四', '五', '六'];
      return names[day];
    },
    async toggleMessage(msg) {
      try {
        const response = await fetch(`/api/scheduled-messages?id=${msg.id}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.adminSecret}`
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
      if (!confirm(`确定删除消息"${msg.name}"吗？`)) return;

      try {
        const response = await fetch(`/api/scheduled-messages?id=${msg.id}`, {
          method: 'DELETE',
          headers: {
            'Authorization': `Bearer ${this.adminSecret}`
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
      if (!confirm(`确定立即发送消息"${msg.name}"吗？`)) return;

      try {
        const response = await fetch(`/api/trigger-message?id=${msg.id}`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${this.adminSecret}`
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
    async saveMessage() {
      try {
        const method = this.editingMessage ? 'PUT' : 'POST';
        const url = this.editingMessage
          ? `/api/scheduled-messages?id=${this.editingMessage.id}`
          : '/api/scheduled-messages';

        const response = await fetch(url, {
          method,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.adminSecret}`
          },
          body: JSON.stringify({
            ...this.formData,
            enabled: this.editingMessage ? this.editingMessage.enabled : false,
            timezone: 'Asia/Shanghai'
          })
        });

        if (response.ok) {
          await this.loadMessages();
          this.closeModal();
          alert('保存成功');
        }
      } catch (error) {
        alert('保存失败：' + error.message);
      }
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

.message-header h4 {
  margin: 0;
}

.message-actions {
  display: flex;
  gap: 8px;
}

.message-actions button {
  padding: 5px 12px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

.btn-enable { background: #4CAF50; color: white; }
.btn-disable { background: #f44336; color: white; }
.btn-edit { background: #2196F3; color: white; }
.btn-trigger { background: #FF9800; color: white; }
.btn-delete { background: #9E9E9E; color: white; }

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

.form-group {
  margin-bottom: 20px;
}

.form-group label {
  display: block;
  margin-bottom: 8px;
  font-weight: bold;
}

.form-group input,
.form-group select,
.form-group textarea {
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

.recipients-input {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.template-selector {
  margin-bottom: 10px;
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

.hint {
  font-size: 12px;
  color: #666;
  margin-top: 5px;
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

.btn-small {
  padding: 8px 12px;
  background: #2196F3;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}
</style>
