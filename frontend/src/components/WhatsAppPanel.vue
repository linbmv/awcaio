<template>
  <div class="whatsapp-panel">
    <h2>📱 WhatsApp 管理面板</h2>

    <!-- 连接状态 -->
    <div class="connection-status">
      <div class="status-indicator" :class="connectionStatus">
        <span class="status-dot"></span>
        <span class="status-text">{{ connectionText }}</span>
      </div>
      <div v-if="cacheInfo.source" class="cache-info">
        <span class="cache-badge" :class="cacheInfo.source">
          {{ cacheInfo.source === 'live' ? '🟢 实时数据' : '💾 离线缓存' }}
        </span>
        <span v-if="cacheInfo.lastUpdate" class="cache-time">
          更新于: {{ formatDate(cacheInfo.lastUpdate) }}
        </span>
      </div>
      <button v-if="!isConnected && !showQRCode" @click="connectWhatsApp" class="connect-btn">
        🔗 连接 WhatsApp
      </button>
    </div>

    <!-- 二维码显示 -->
    <div v-if="showQRCode" class="qr-code-section">
      <h3>📱 扫描二维码登录 WhatsApp</h3>
      <p>请使用手机上的 WhatsApp 扫描下方二维码以完成连接</p>
      <div class="qr-code-container">
        <div v-if="qrCodeDataURL" class="qr-code-image">
          <img :src="qrCodeDataURL" alt="WhatsApp QR Code" />
        </div>
        <div v-else class="qr-code-placeholder">
          <span class="qr-icon">📱</span>
          <p>请稍候，正在生成二维码...</p>
        </div>
      </div>
      <div class="qr-code-actions">
        <button @click="resetAndReconnect" class="reset-btn">- 重置连接</button>
        <button @click="refreshConnection" class="refresh-btn">🔄 刷新连接状态</button>
      </div>
    </div>

    <!-- 主要功能区域 -->
    <div class="main-content">


      <!-- 定时任务管理（可折叠） -->
      <div class="section collapsible">
        <h3 @click="showScheduledTasks = !showScheduledTasks" class="collapsible-header">
          ⏰ 定时任务管理 <span class="toggle-icon">{{ showScheduledTasks ? '▼' : '▶' }}</span>
        </h3>
        <div v-show="showScheduledTasks" class="scheduled-tasks">
          <div class="task-controls">
            <button @click="loadScheduledTasks" class="refresh-btn">
              🔄 刷新任务列表
            </button>
            <button @click="openTaskModal()" class="add-task-btn">
              + 添加定时任务
            </button>
          </div>

          <div class="task-list">
            <div v-for="task in scheduledTasks" :key="task.id" class="task-item">
              <div class="task-header">
                <h4>{{ task.name }}</h4>
                <div class="task-actions">
                  <button @click="toggleTask(task)" :class="task.enabled ? 'btn-disable' : 'btn-enable'">
                    {{ task.enabled ? '禁用' : '启用' }}
                  </button>
                  <button @click="openTaskModal(task)" class="btn-edit">编辑</button>
                  <button @click="triggerTask(task)" class="btn-trigger">立即执行</button>
                  <button @click="deleteTask(task)" class="btn-delete">删除</button>
                </div>
              </div>
              <div class="task-info">
                <p><strong>执行时间：</strong>每周{{ weekdayName(task.weekday) }} {{ task.time }}</p>
                <p><strong>目标群组：</strong>{{ task.recipients?.length || 0 }} 个</p>
                <p><strong>状态：</strong><span :class="task.enabled ? 'status-enabled' : 'status-disabled'">{{ task.enabled ? '已启用' : '已禁用' }}</span></p>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 群组ID列表（可折叠） -->
      <div class="section collapsible">
        <h3 @click="showGroupList = !showGroupList" class="collapsible-header">
          📋 WhatsApp 群组列表 <span class="toggle-icon">{{ showGroupList ? '▼' : '▶' }}</span>
        </h3>
        <div v-show="showGroupList" class="groups-list">
          <div v-for="group in groups" :key="group.jid || group.id" class="group-item">
            <div class="group-info">
              <h4 class="group-name">{{ group.name || group.subject || '未命名群组' }}</h4>
              <span class="group-id">{{ group.jid || group.id }}</span>
            </div>
            <button @click="copyToClipboard(group.jid || group.id)" class="copy-btn">📋 复制ID</button>
          </div>
        </div>
      </div>

      <!-- 用户关联管理（可折叠） -->
      <div class="section collapsible">
        <h3 @click="showUserMapping = !showUserMapping" class="collapsible-header">
          🔗 读经用户关联 <span class="toggle-icon">{{ showUserMapping ? '▼' : '▶' }}</span>
        </h3>
        <div v-show="showUserMapping" class="user-mapping">
          <div class="mapping-controls">
            <button @click="refreshUserMapping" class="refresh-btn">
              🔄 刷新关联状态
            </button>
            <button @click="showMappingModal = true" class="mapping-btn">
              + 手动关联用户
            </button>
          </div>

          <div class="mapping-list">
            <div v-for="user in users" :key="user.id" class="mapping-item">
              <span class="user-name">{{ user.name }}</span>
              <span class="mapping-status" :class="{ 'mapped': user.whatsapp_contact_id }">
                {{ user.whatsapp_contact_id ? '✅ 已关联' : '❌ 未关联' }}
              </span>
              <button v-if="!user.whatsapp_contact_id" @click="openMappingModal(user)" class="link-btn">
                关联
              </button>
              <button v-else @click="unlinkUser(user.id)" class="unlink-btn">
                取消关联
              </button>
            </div>
          </div>
        </div>
      </div>

    </div>

    <!-- 任务编辑模态框 -->
    <div v-if="showTaskModal" class="modal-overlay" @click="closeTaskModal">
      <div class="modal-content" @click.stop>
        <h3>{{ editingTask ? '编辑任务' : '添加新任务' }}</h3>

        <div class="form-group">
          <label>任务名称：</label>
          <input v-model="taskForm.name" type="text" placeholder="例如：每日读经计划" class="form-input" />
        </div>

        <div class="form-group">
          <label>执行时间：</label>
          <div class="time-selector">
            <select v-model="taskForm.weekday" class="form-input">
              <option :value="'*'">每天</option>
              <option :value="0">周日</option>
              <option :value="1">周一</option>
              <option :value="2">周二</option>
              <option :value="3">周三</option>
              <option :value="4">周四</option>
              <option :value="5">周五</option>
              <option :value="6">周六</option>
            </select>
            <input v-model="taskForm.time" type="time" class="form-input" />
          </div>
        </div>

        <div class="form-group">
          <label>目标群组：</label>
          <div class="recipients-input">
            <div v-for="(recipient, index) in taskForm.recipients" :key="index" class="recipient-row">
              <select v-model="taskForm.recipients[index]" class="group-select">
                <option value="">选择群组</option>
                <option v-for="group in groups" :key="group.jid || group.id" :value="group.jid || group.id">
                  {{ group.name || group.subject || group.jid || group.id }}
                </option>
              </select>
              <button @click="removeRecipient(index)" class="btn-remove" v-if="taskForm.recipients.length > 1">-</button>
            </div>
            <button @click="addRecipient" class="btn-small">+ 添加群组</button>
          </div>
        </div>

        <div class="form-group">
          <label>消息模板：</label>
          <textarea v-model="taskForm.template" rows="8" placeholder="输入消息内容" class="form-textarea"></textarea>
          <p class="hint">支持变量：{DATE} {WEEKDAY} {CHAPTER} {YEAR}</p>
        </div>

        <div class="modal-actions">
          <button @click="saveTask" class="save-btn">保存</button>
          <button @click="closeTaskModal" class="cancel-btn">取消</button>
        </div>
      </div>
    </div>

    <!-- 用户关联模态框 -->
    <div v-if="showMappingModal" class="modal-overlay" @click="closeMappingModal">
      <div class="modal-content" @click.stop>
        <h3>关联读经用户: {{ selectedUser?.name }}</h3>

        <div class="search-section">
          <input v-model="contactSearch" placeholder="搜索WhatsApp联系人..." class="search-input" />
        </div>

        <div class="contact-list">
          <div v-for="contact in filteredContacts" :key="contact.jid" class="contact-item">
            <span class="name">{{ contact.notify || contact.pushname || contact.name || contact.waid }}</span>
            <span class="number">{{ contact.jid }}</span>
            <button @click="linkUser(selectedUser.id, contact.jid)" class="link-btn">
              关联此联系人
            </button>
          </div>
        </div>

        <button @click="closeMappingModal" class="close-btn">关闭</button>
      </div>
    </div>

  </div>
</template>

<script>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import QRCode from 'qrcode';

export default {
  name: 'WhatsAppPanel',
  components: {
  },
  setup() {
    // 状态
    const isConnected = ref(false);
    const groups = ref([]);
    const users = ref([]);
    const statistics = ref({});
    const showMappingModal = ref(false);
    const selectedUser = ref(null);
    const contactSearch = ref('');
    const contacts = ref([]);
    const showQRCode = ref(false);
    const qrCodeDataURL = ref(''); // 存储二维码的DataURL
    const cacheInfo = ref({ source: '', lastUpdate: '' }); // 缓存信息

    // 消息历史记录
    const messageHistory = ref([]);
    const selectedHistoryGroupId = ref('');

    // 折叠状态
    const showGroupList = ref(false);
    const showUserMapping = ref(false);
    const showTemplateManager = ref(false);
    const showScheduledTasks = ref(false);

    // 定时任务相关
    const scheduledTasks = ref([]);
    const showTaskModal = ref(false);
    const editingTask = ref(null);
    const taskForm = ref({
      name: '',
      weekday: '*',
      time: '09:00',
      recipients: [''],
      template: '',
      enabled: true
    });

    // 计算属性
    const connectionStatus = computed(() => isConnected.value ? 'connected' : 'disconnected');
    const connectionText = computed(() => isConnected.value ? '已连接' : '未连接');

    const filteredContacts = computed(() => {
      if (!contactSearch.value) return contacts.value;
      return contacts.value.filter(contact =>
        contact.notify?.toLowerCase().includes(contactSearch.value.toLowerCase()) ||
        contact.pushname?.toLowerCase().includes(contactSearch.value.toLowerCase())
      );
    });

    // 方法
    const connectWhatsApp = async () => {
      try {
        // 检查服务连接状态
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/status`);
        const result = await response.json();

        isConnected.value = result.connected;

        if (result.connected) {
          // 已连接：加载最新数据
          await loadGroups();
          await loadUsers();
          await loadStatistics();
          showQRCode.value = false;
          qrCodeDataURL.value = '';
          stopStatusCheck();
        } else {
          // 未连接：显示二维码并启动连接
          showQRCode.value = true;
          await loadQRCode();
          startStatusCheck();
        }
      } catch (error) {
        console.error('连接检查失败:', error);
        // API失败：仍然尝试加载本地数据
        isConnected.value = false;
        await loadGroups();
        showQRCode.value = false;
      }
    };

    // 获取并生成二维码
    const loadQRCode = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/qr`);
        const result = await response.json();

        if (result.hasQR && result.qrCode) {
          // 使用qrcode库生成二维码图像
          qrCodeDataURL.value = await QRCode.toDataURL(result.qrCode, {
            width: 300,
            margin: 2,
            color: {
              dark: '#000000',
              light: '#ffffff'
            }
          });
        } else {
          qrCodeDataURL.value = '';
        }
      } catch (error) {
        console.error('获取二维码失败:', error);
        qrCodeDataURL.value = '';
      }
    };

    // 自动刷新二维码（如果需要）
    const autoRefreshQRCode = async () => {
      // 只有在未连接且需要显示二维码时才刷新
      if (showQRCode.value && !isConnected.value) {
        console.log('🔄 自动刷新二维码...');
        await loadQRCode();
      } else {
        // 如果已经连接但仍在显示二维码，隐藏它并停止刷新
        if (isConnected.value && showQRCode.value) {
          showQRCode.value = false;
          stopQRCodeRefresh();
        }
      }
    };

    // 设置二维码自动刷新定时器（例如每分钟刷新一次）
    let qrRefreshInterval = null;
    const startQRCodeRefresh = () => {
      if (qrRefreshInterval) {
        clearInterval(qrRefreshInterval);
      }
      // 每60秒自动刷新一次二维码，防止过期
      qrRefreshInterval = setInterval(autoRefreshQRCode, 60000);
    };

    // 停止二维码刷新定时器
    const stopQRCodeRefresh = () => {
      if (qrRefreshInterval) {
        clearInterval(qrRefreshInterval);
        qrRefreshInterval = null;
      }
    };

    const loadGroups = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/groups`);
        const result = await response.json();
        groups.value = result.groups || [];

        // 保存缓存信息
        if (result.source) {
          cacheInfo.value = {
            source: result.source,
            lastUpdate: result.lastUpdate || ''
          };
        }
      } catch (error) {
        console.error('加载群组失败:', error);
        groups.value = [];
      }
    };

    const loadUsers = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/users`);
        const result = await response.json();
        users.value = result;
      } catch (error) {
        console.error('加载用户失败:', error);
      }
    };

    const loadStatistics = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/statistics`);
        const result = await response.json();
        statistics.value = result;
      } catch (error) {
        console.error('加载统计失败:', error);
      }
    };



    const openMappingModal = (user) => {
      selectedUser.value = user;
      showMappingModal.value = true;
      loadContacts();
    };

    const closeMappingModal = () => {
      showMappingModal.value = false;
      selectedUser.value = null;
      contactSearch.value = '';
    };

    const loadContacts = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/contacts`);
        const result = await response.json();
        contacts.value = result.contacts || [];
      } catch (error) {
        console.error('加载联系人失败:', error);
      }
    };

    const linkUser = async (userId, whatsappContactId) => {
      try {
        // 简单JID校验以改善用户体验（后端仍会再次校验）
        const valid = /^[0-9]{6,20}@s\.whatsapp\.net$/.test(whatsappContactId) ||
                      /^[0-9]{6,20}@c\.us$/.test(whatsappContactId) ||
                      /^[0-9-]{6,30}@g\.us$/.test(whatsappContactId);
        if (!valid) {
          alert('无效的WhatsApp JID格式，请检查（示例：1234567890@s.whatsapp.net 或 1234567890@c.us 或 xxx@g.us）');
          return;
        }
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/link-contact`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            readingUserId: userId,
            whatsappId: whatsappContactId
          })
        });

        if (response.ok) {
          const result = await response.json();
          const user = users.value.find(u => u.id === userId);
          if (user) {
            user.whatsapp_contact_id = whatsappContactId;
          }
          closeMappingModal();
          alert(result.message || '关联成功！');
        }
      } catch (error) {
        console.error('关联失败:', error);
        alert('关联失败，请重试');
      }
    };

    const unlinkUser = async (userId) => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/link-contact`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            readingUserId: userId
          })
        });

        if (response.ok) {
          const user = users.value.find(u => u.id === userId);
          if (user) {
            user.whatsapp_contact_id = null;
          }
          alert('已取消关联');
        }
      } catch (error) {
        console.error('取消关联失败:', error);
      }
    };

    const refreshUserMapping = async () => {
      await loadUsers();
      await loadStatistics();
    };

    const loadMessageHistory = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const params = new URLSearchParams({ limit: 100 });
        if (selectedHistoryGroupId.value) {
          params.append('groupId', selectedHistoryGroupId.value);
        }
        const response = await fetch(`${baseURL}/whatsapp/message-history?${params}`);
        const result = await response.json();
        messageHistory.value = result.messages || [];
      } catch (error) {
        console.error('加载消息历史失败:', error);
        messageHistory.value = [];
      }
    };

    const refreshConnection = async () => {
      await connectWhatsApp();
    };

    // 重置连接并重新扫码
    const resetAndReconnect = async () => {
      try {
        const confirmed = confirm('确定要重新扫码吗？这将清除当前的连接状态。');
        if (!confirmed) return;

        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/reset`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' }
        });

        if (response.ok) {
          const result = await response.json();
          alert(result.message || '连接已重置');
          // 重新加载二维码
          await loadQRCode();
          // 重新开始状态检查
          startStatusCheck();
        } else {
          const error = await response.json();
          alert('重置失败：' + (error.error || '未知错误'));
        }
      } catch (error) {
        console.error('重置连接失败:', error);
        alert('重置连接失败，请检查网络连接');
      }
    };

    const formatDate = (date) => {
      if (!date) return '未知';
      return new Date(date).toLocaleString();
    };

    const formatShortDate = (date) => {
      return new Date(date).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
    };

    const formatPhoneNumber = (waid) => {
      if (!waid) return '';
      const cleaned = waid.replace(/\D/g, '');
      if (cleaned.length < 8) return waid;

      // 识别国家代码
      let countryCode = '';
      let number = '';

      if (cleaned.startsWith('65') && cleaned.length >= 10) {
        // 新加坡 +65 XXXX XXXX
        countryCode = '65';
        number = cleaned.slice(2);
        const formatted = number.slice(0, 4) + ' ' + number.slice(4);
        return `+${countryCode} ${formatted}`;
      } else if (cleaned.startsWith('86') && cleaned.length >= 13) {
        // 中国 +86 XXX XXXX XXXX
        countryCode = '86';
        number = cleaned.slice(2);
        const formatted = number.slice(0, 3) + ' ' + number.slice(3, 7) + ' ' + number.slice(7);
        return `+${countryCode} ${formatted}`;
      } else if (cleaned.startsWith('1') && cleaned.length === 11) {
        // 美国/加拿大 +1 XXX XXX XXXX
        countryCode = '1';
        number = cleaned.slice(1);
        const formatted = number.slice(0, 3) + ' ' + number.slice(3, 6) + ' ' + number.slice(6);
        return `+${countryCode} ${formatted}`;
      } else if (cleaned.length > 10) {
        // 其他国家，假设2位国家代码
        countryCode = cleaned.slice(0, 2);
        number = cleaned.slice(2);
        const formatted = number.slice(0, 4) + ' ' + number.slice(4);
        return `+${countryCode} ${formatted}`;
      }

      // 无国家代码，按4位分组
      return number.slice(0, 4) + ' ' + number.slice(4);
    };

    // 定时任务管理方法
    const loadScheduledTasks = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/scheduled-messages`);
        const result = await response.json();
        scheduledTasks.value = result.messages || [];
      } catch (error) {
        console.error('加载定时任务失败:', error);
        scheduledTasks.value = [];
      }
    };

    const openTaskModal = (task = null) => {
      if (task) {
        editingTask.value = task;
        taskForm.value = {
          name: task.name,
          weekday: task.weekday,
          time: task.time,
          recipients: [...task.recipients],
          template: task.template,
          enabled: task.enabled
        };
      } else {
        editingTask.value = null;
        taskForm.value = {
          name: '',
          weekday: '*',
          time: '09:00',
          recipients: [''],
          template: '',
          enabled: true
        };
      }
      showTaskModal.value = true;
    };

    const closeTaskModal = () => {
      showTaskModal.value = false;
      editingTask.value = null;
    };

    const saveTask = async () => {
      try {
        // 过滤空的接收者
        const validRecipients = taskForm.value.recipients.filter(r => r && r.trim() !== '');

        if (validRecipients.length === 0) {
          alert('请至少选择一个有效的接收群组');
          return;
        }

        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const method = editingTask.value ? 'PUT' : 'POST';
        const url = editingTask.value
          ? `${baseURL}/scheduled-messages?id=${editingTask.value.id}`
          : `${baseURL}/scheduled-messages`;
        const token = localStorage.getItem('adminSecret') || localStorage.getItem('appPassword');

        const response = await fetch(url, {
          method,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({
            ...taskForm.value,
            recipients: validRecipients
          })
        });

        if (response.ok) {
          await loadScheduledTasks();
          closeTaskModal();
          alert(editingTask.value ? '任务已更新' : '任务已创建');
        } else {
          try {
            const error = await response.json();
            alert('保存失败：' + (error.error || '未知错误'));
          } catch (e) {
            const errorText = await response.text();
            alert('保存失败：' + (errorText || '未知服务端错误'));
          }
        }
      } catch (error) {
        console.error('保存任务失败:', error);
        alert('保存任务失败');
      }
    };

    const toggleTask = async (task) => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const token = localStorage.getItem('adminSecret') || localStorage.getItem('appPassword');
        const response = await fetch(`${baseURL}/scheduled-messages?id=${task.id}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({ ...task, enabled: !task.enabled })
        });

        if (response.ok) {
          await loadScheduledTasks();
        }
      } catch (error) {
        console.error('切换任务状态失败:', error);
      }
    };

    const triggerTask = async (task) => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const token = localStorage.getItem('adminSecret') || localStorage.getItem('appPassword');
        const response = await fetch(`${baseURL}/scheduled-messages?action=trigger&id=${task.id}`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token}`
          }
        });

        if (response.ok) {
          alert('任务已触发执行');
        } else {
          const error = await response.json();
          alert('触发任务失败: ' + (error.error || '未知错误'));
        }
      } catch (error) {
        console.error('触发任务失败:', error);
        alert('触发任务失败');
      }
    };

    const deleteTask = async (task) => {
      if (!confirm(`确定要删除任务"${task.name}"吗？`)) return;

      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const token = localStorage.getItem('adminSecret') || localStorage.getItem('appPassword');
        const response = await fetch(`${baseURL}/scheduled-messages?id=${task.id}`, {
          method: 'DELETE',
          headers: {
            'Authorization': `Bearer ${token}`
          }
        });

        if (response.ok) {
          await loadScheduledTasks();
          alert('任务已删除');
        }
      } catch (error) {
        console.error('删除任务失败:', error);
        alert('删除任务失败');
      }
    };

    const addRecipient = () => {
      taskForm.value.recipients.push('');
    };

    const removeRecipient = (index) => {
      taskForm.value.recipients.splice(index, 1);
    };

    const weekdayName = (weekday) => {
      if (weekday === '*') return '天';
      const names = ['日', '一', '二', '三', '四', '五', '六'];
      return names[weekday] || '';
    };

    const copyToClipboard = async (text) => {
      try {
        await navigator.clipboard.writeText(text);
        alert('已复制到剪贴板');
      } catch (error) {
        console.error('复制失败:', error);
        alert('复制失败');
      }
    };


    // 定时器引用
    let statusCheckInterval = null;

    // 开始定时检查连接状态
    const startStatusCheck = () => {
      if (statusCheckInterval) return;
      statusCheckInterval = setInterval(async () => {
        try {
          const baseURL = import.meta.env.VITE_API_BASE || '/api';
          const response = await fetch(`${baseURL}/whatsapp/status`);
          const result = await response.json();

          if (result.connected !== isConnected.value) {
            isConnected.value = result.connected;
            if (result.connected) {
              // 连接成功，加载所有数据
              showQRCode.value = false;
              await Promise.all([
                loadGroups(),
                loadUsers(),
                loadStatistics()
              ]);
              // 停止定时检查和二维码刷新
              if (statusCheckInterval) {
                clearInterval(statusCheckInterval);
                statusCheckInterval = null;
              }
              stopQRCodeRefresh(); // 停止二维码刷新
            } else {
              // 连接断开，显示二维码
              showQRCode.value = true;
              await loadQRCode();
              startQRCodeRefresh(); // 开始二维码刷新
            }
          }
        } catch (error) {
          console.error('检查连接状态失败:', error);
        }
      }, 2000); // 每2秒检查一次
    };

    // 停止定时检查
    const stopStatusCheck = () => {
      if (statusCheckInterval) {
        clearInterval(statusCheckInterval);
        statusCheckInterval = null;
      }
    };

    // 初始化
    onMounted(async () => {

      // 检查连接状态
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/status`);
        const result = await response.json();

        if (result.connected) {
          isConnected.value = true;
          await Promise.all([
            loadGroups(),
            loadUsers(),
            loadStatistics(),
            loadScheduledTasks()
          ]);
          showQRCode.value = false;
        } else {
          // 未连接时显示二维码
          isConnected.value = false;
          showQRCode.value = true;
          await loadQRCode(); // 重要：获取二维码数据
          await loadScheduledTasks(); // 加载定时任务（离线也可以管理）
          startQRCodeRefresh(); // 开始二维码自动刷新
          // 开始定时检查
          startStatusCheck();
        }
      } catch (error) {
        console.error('初始化失败:', error);
        // API请求失败时显示二维码
        showQRCode.value = true;
        startQRCodeRefresh(); // 开始二维码自动刷新
        startStatusCheck();
      }
    });

    // 组件卸载时清理定时器
    onUnmounted(() => {
      stopStatusCheck();
      stopQRCodeRefresh(); // 同时停止二维码刷新定时器
    });

    return {
      isConnected,
      groups,
      users,
      statistics,
      showMappingModal,
      selectedUser,
      contactSearch,
      showQRCode,
      qrCodeDataURL,
      cacheInfo,
      messageHistory,
      selectedHistoryGroupId,
      showGroupList,
      showUserMapping,
      showTemplateManager,
      showScheduledTasks,
      scheduledTasks,
      showTaskModal,
      editingTask,
      taskForm,
      connectionStatus,
      connectionText,
      filteredContacts,
      connectWhatsApp,
      refreshConnection,
      resetAndReconnect,
      openMappingModal,
      closeMappingModal,
      linkUser,
      unlinkUser,
      refreshUserMapping,
      loadMessageHistory,
      formatDate,
      formatShortDate,
      formatPhoneNumber,
      loadScheduledTasks,
      openTaskModal,
      closeTaskModal,
      saveTask,
      toggleTask,
      triggerTask,
      deleteTask,
      addRecipient,
      removeRecipient,
      weekdayName,
      copyToClipboard
    };
  }
};
</script>

<style scoped>
.whatsapp-panel {
  max-width: 1200px;
  margin: 0 auto;
  padding: 20px;
  font-family: Arial, sans-serif;
}

h2 {
  text-align: center;
  color: #2c3e50;
  margin-bottom: 30px;
}

/* 连接状态 */
.connection-status {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 20px;
  background: #f8f9fa;
  border-radius: 8px;
  margin-bottom: 30px;
  flex-wrap: wrap;
}

.status-indicator {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: bold;
}

.status-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #ccc;
}

.status-indicator.connected .status-dot {
  background: #28a745;
}

.status-indicator.disconnected .status-dot {
  background: #dc3545;
}

.goto-sender-btn {
  padding: 10px 16px;
  background: #17a2b8;
  color: white;
  border-radius: 5px;
  text-decoration: none;
  font-weight: bold;
  transition: background 0.2s;
}

.goto-sender-btn:hover {
  background: #138496;
}

.connect-btn {
  padding: 10px 20px;
  background: #007bff;
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
}

.connect-btn:hover {
  background: #0056b3;
}

/* 二维码区域 */
.qr-code-section {
  background: white;
  padding: 30px;
  border-radius: 10px;
  box-shadow: 0 2px 10px rgba(0,0,0,0.1);
  text-align: center;
  margin-bottom: 30px;
}

.qr-code-section h3 {
  margin-top: 0;
  color: #2c3e50;
  margin-bottom: 20px;
}

.qr-code-section p {
  color: #666;
  margin-bottom: 30px;
}

.qr-code-container {
  display: flex;
  justify-content: center;
  margin-bottom: 30px;
}

.qr-code-image {
  width: 300px;
  height: 300px;
  background: white;
  border: 2px solid #ddd;
  border-radius: 10px;
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 10px;
}

.qr-code-image img {
  max-width: 100%;
  max-height: 100%;
}

.qr-code-placeholder {
  width: 300px;
  height: 300px;
  background: #f8f9fa;
  border: 2px dashed #ddd;
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 20px;
}

.qr-icon {
  font-size: 80px;
}

.qr-code-placeholder p {
  color: #666;
  margin: 0;
  font-size: 14px;
}

.qr-code-actions {
  display: flex;
  justify-content: center;
}

.refresh-btn {
  padding: 10px 20px;
  background: #007bff;
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
}

.refresh-btn:hover {
  background: #0056b3;
}

.reset-btn {
  padding: 10px 20px;
  background: #dc3545;
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  margin-right: 10px;
}

.reset-btn:hover {
  background: #c82333;
}

/* 主要内容 */
.main-content {
  display: flex;
  flex-direction: column;
  gap: 30px;
}

/* 区域样式 */
.section {
  background: white;
  padding: 25px;
  border-radius: 10px;
  box-shadow: 0 2px 10px rgba(0,0,0,0.1);
}

.section h3 {
  margin-top: 0;
  color: #2c3e50;
  border-bottom: 2px solid #3498db;
  padding-bottom: 10px;
}

.section-description {
  background: #f8f9fa;
  padding: 15px;
  border-radius: 8px;
  margin-bottom: 20px;
  border-left: 4px solid #3498db;
}

.section-description p {
  margin: 0 0 10px 0;
  color: #555;
  font-size: 14px;
}

.section-description p:last-child {
  margin-bottom: 0;
}

.section-description ul {
  margin: 10px 0 0 20px;
  padding: 0;
}

.section-description li {
  color: #666;
  font-size: 13px;
  margin-bottom: 5px;
}

/* 监控设置 */
.monitoring-controls {
  background: #f8f9fa;
  padding: 15px;
  border-radius: 8px;
  margin-bottom: 20px;
  border-left: 4px solid #28a745;
}

.monitoring-controls h4 {
  margin: 0 0 15px 0;
  color: #2c3e50;
}

.control-group label {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: bold;
  color: #2c3e50;
  cursor: pointer;
}

.control-group input[type="checkbox"] {
  width: 18px;
  height: 18px;
  cursor: pointer;
}

.control-group .hint {
  margin: 10px 0 0 28px;
  font-size: 12px;
  color: #666;
  font-style: italic;
}

/* 打卡列表 */
.checkin-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.checkin-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 15px;
  background: #f8f9fa;
  border-radius: 6px;
  border-left: 3px solid #3498db;
}

.checkin-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.user-name {
  font-weight: bold;
  color: #2c3e50;
}

.whatsapp-user {
  font-size: 12px;
  color: #666;
  font-family: monospace;
}

.time {
  font-size: 11px;
  color: #999;
}

.checkin-status {
  padding: 4px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: bold;
}

.checkin-status.updated {
  background: #d4edda;
  color: #155724;
}

.checkin-status:not(.updated) {
  background: #fff3cd;
  color: #856404;
}

/* 更新日志 */
.auto-update-log {
  margin-top: 20px;
}

.auto-update-log h4 {
  color: #2c3e50;
  margin-bottom: 15px;
}

.log-list {
  max-height: 200px;
  overflow-y: auto;
  border: 1px solid #e0e0e0;
  border-radius: 6px;
}

.log-item {
  padding: 8px 12px;
  border-bottom: 1px solid #f0f0f0;
  display: flex;
  gap: 10px;
  font-size: 12px;
}

.log-item:last-child {
  border-bottom: none;
}

.log-time {
  color: #999;
  white-space: nowrap;
}

.log-message {
  color: #555;
}

/* 可折叠区域 */
.collapsible-header {
  cursor: pointer;
  user-select: none;
  display: flex;
  justify-content: space-between;
  align-items: center;
  transition: color 0.2s;
}

.collapsible-header:hover {
  color: #007bff;
}

.toggle-icon {
  font-size: 14px;
  color: #666;
}

/* 群组多选 */
.message-sender-section {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.group-selector label {
  display: block;
  margin-bottom: 10px;
  font-weight: bold;
  color: #2c3e50;
}

.group-checkboxes {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  background: #f8f9fa;
  border-radius: 6px;
}

.group-checkbox {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.group-checkbox input[type="checkbox"] {
  width: 16px;
  height: 16px;
  cursor: pointer;
}

/* 消息模板 */
.template-selector label {
  display: block;
  margin-bottom: 8px;
  font-weight: bold;
  color: #2c3e50;
}

.template-select {
  width: 100%;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 5px;
  font-size: 14px;
  background: white;
  cursor: pointer;
}

/* 群组列表 */
.groups-list {
  display: flex;
  flex-direction: column;
  gap: 15px;
}

.group-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 15px 20px;
  border: 1px solid #e0e0e0;
  border-radius: 8px;
  background: #fafafa;
  transition: background-color 0.2s;
}

.group-item:hover {
  background: #f0f0f0;
}

.group-info {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.group-name {
  margin: 0;
  color: #2c3e50;
  font-size: 16px;
  font-weight: bold;
}

.group-id {
  font-size: 12px;
  color: #666;
  font-family: monospace;
  background: #e0e0e0;
  padding: 2px 6px;
  border-radius: 4px;
}

/* 群组消息发送区域 */
.group-message-section {
  margin-top: 20px;
}

.message-sender {
  margin-top: 20px;
  padding: 20px;
  background: #f8f9fa;
  border-radius: 8px;
  border: 1px solid #e0e0e0;
}

.sender-controls {
  margin-bottom: 15px;
}

.sender-controls label {
  display: block;
  margin-bottom: 8px;
  font-weight: bold;
  color: #2c3e50;
}

.group-select {
  width: 100%;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 5px;
  font-size: 14px;
  background: white;
}

.message-input-area {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.message-input {
  width: 100%;
  padding: 12px;
  border: 1px solid #ddd;
  border-radius: 5px;
  font-size: 14px;
  font-family: Arial, sans-serif;
  resize: vertical;
  min-height: 100px;
}

.send-btn {
  padding: 12px 24px;
  background: #28a745;
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  font-size: 14px;
  font-weight: bold;
  align-self: flex-end;
  transition: background-color 0.2s;
}

.send-btn:hover:not(:disabled) {
  background: #218838;
}

.send-btn:disabled {
  background: #ccc;
  cursor: not-allowed;
}

/* 任务配置区域 */
.schedule-controls {
  background: #f8f9fa;
  padding: 15px;
  border-radius: 8px;
  margin-bottom: 20px;
  border-left: 4px solid #007bff;
}

.schedule-controls label {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: bold;
  color: #2c3e50;
  cursor: pointer;
  margin-bottom: 10px;
}

.schedule-controls input[type="checkbox"] {
  width: 18px;
  height: 18px;
  cursor: pointer;
}

.group-selection {
  margin-top: 15px;
}

.group-selection label {
  display: block;
  margin-bottom: 8px;
  font-weight: bold;
  color: #2c3e50;
}

.group-selection .group-select {
  width: 100%;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 5px;
  font-size: 14px;
}

/* 任务执行日志 */
.task-execution-log {
  margin-top: 20px;
}

.task-execution-log h4 {
  color: #2c3e50;
  margin-bottom: 15px;
}

.log-item {
  display: flex;
  gap: 15px;
  padding: 12px 15px;
  border-bottom: 1px solid #f0f0f0;
  align-items: center;
  font-size: 13px;
}

.log-item:last-child {
  border-bottom: none;
}

.log-task {
  font-weight: bold;
  color: #2c3e50;
  min-width: 120px;
}

.log-status {
  padding: 4px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: bold;
  min-width: 80px;
  text-align: center;
}

.log-status.success {
  background: #d4edda;
  color: #155724;
}

.log-status.error {
  background: #f8d7da;
  color: #721c24;
}

.log-message {
  color: #555;
  flex: 1;
}

.action-btn {
  flex: 1;
  padding: 8px 12px;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  font-size: 12px;
}

.action-btn:not(.primary) {
  background: #6c757d;
  color: white;
}

.action-btn.primary {
  background: #28a745;
  color: white;
}

.action-btn:hover {
  opacity: 0.9;
}

/* @用户统计 */
.mention-stats {
  min-height: 200px;
}

.empty-state {
  text-align: center;
  color: #666;
  font-style: italic;
  padding: 40px;
}

.ranking-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ranking-item {
  display: flex;
  align-items: center;
  gap: 15px;
  padding: 10px;
  background: #f8f9fa;
  border-radius: 5px;
}

.rank {
  font-weight: bold;
  color: #3498db;
  min-width: 30px;
}

.name {
  flex: 1;
  font-weight: bold;
}

.mentions {
  color: #28a745;
  font-weight: bold;
}

.progress-bar {
  width: 100px;
  height: 8px;
  background: #e0e0e0;
  border-radius: 4px;
  overflow: hidden;
}

.progress {
  height: 100%;
  background: linear-gradient(90deg, #3498db, #2ecc71);
  transition: width 0.3s ease;
}

/* 用户关联 */
.mapping-controls {
  display: flex;
  gap: 15px;
  margin-bottom: 20px;
}

.refresh-btn, .mapping-btn {
  padding: 10px 15px;
  border: none;
  border-radius: 5px;
  cursor: pointer;
}

.refresh-btn {
  background: #6c757d;
  color: white;
}

.mapping-btn {
  background: #007bff;
  color: white;
}

.mapping-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.mapping-item {
  display: flex;
  align-items: center;
  gap: 15px;
  padding: 15px;
  border: 1px solid #e0e0e0;
  border-radius: 5px;
}

.user-name {
  flex: 1;
  font-weight: bold;
}

.mapping-status {
  padding: 4px 8px;
  border-radius: 12px;
  font-size: 12px;
  font-weight: bold;
}

.mapping-status.mapped {
  background: #d4edda;
  color: #155724;
}

.mapping-status:not(.mapped) {
  background: #f8d7da;
  color: #721c24;
}

.link-btn {
  padding: 5px 10px;
  background: #28a745;
  color: white;
  border: none;
  border-radius: 3px;
  cursor: pointer;
  font-size: 12px;
}

.unlink-btn {
  padding: 5px 10px;
  background: #dc3545;
  color: white;
  border: none;
  border-radius: 3px;
  cursor: pointer;
  font-size: 12px;
}

/* 统计报告 */
.statistics-summary {
  margin-bottom: 30px;
}

.summary-card {
  background: #f8f9fa;
  padding: 20px;
  border-radius: 8px;
}

.summary-card h4 {
  margin-top: 0;
  color: #2c3e50;
}

.summary-stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 20px;
}

.stat {
  text-align: center;
}

.stat .label {
  display: block;
  font-size: 14px;
  color: #666;
  margin-bottom: 5px;
}

.stat .value {
  font-size: 24px;
  font-weight: bold;
  color: #2c3e50;
}

.chart-container h4 {
  color: #2c3e50;
  margin-bottom: 15px;
}

.activity-chart {
  display: flex;
  align-items: center;
  gap: 10px;
  overflow-x: auto;
  padding: 10px 0;
}

.activity-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 120px;
}

.date {
  font-size: 12px;
  color: #666;
  min-width: 40px;
}

.bar {
  width: 60px;
  height: 20px;
  background: #e0e0e0;
  border-radius: 10px;
  overflow: hidden;
}

.fill {
  height: 100%;
  background: linear-gradient(90deg, #3498db, #2ecc71);
  transition: width 0.3s ease;
}

.count {
  font-size: 12px;
  font-weight: bold;
  color: #2c3e50;
  min-width: 20px;
}

/* 模态框 */
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 1000;
}

.modal-content {
  background: white;
  border-radius: 10px;
  padding: 30px;
  max-width: 600px;
  width: 90%;
  max-height: 80vh;
  overflow-y: auto;
}

.modal-content h3 {
  margin-top: 0;
  color: #2c3e50;
}

.search-section {
  margin-bottom: 20px;
}

.search-input {
  width: 100%;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 5px;
  font-size: 14px;
}

.contact-list {
  max-height: 300px;
  overflow-y: auto;
  margin-bottom: 20px;
}

.contact-item {
  display: flex;
  align-items: center;
  gap: 15px;
  padding: 10px;
  border-bottom: 1px solid #eee;
}

.contact-item:last-child {
  border-bottom: none;
}

.contact-item .name {
  flex: 1;
  font-weight: bold;
}

.contact-item .number {
  color: #666;
  font-size: 12px;
}

.close-btn {
  padding: 10px 20px;
  background: #6c757d;
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  width: 100%;
}

.close-btn:hover {
  background: #5a6268;
}

/* 模板管理 */
.template-controls {
  display: flex;
  gap: 10px;
}

.template-controls .template-select {
  flex: 1;
}

.manage-btn {
  padding: 10px 15px;
  background: #6c757d;
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}

.manage-btn:hover {
  background: #5a6268;
}

.template-manager {
  display: flex;
  flex-direction: column;
  gap: 15px;
}

.add-template-btn {
  padding: 10px 20px;
  background: #28a745;
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  align-self: flex-start;
}

.add-template-btn:hover {
  background: #218838;
}

.template-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.template-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 15px;
  background: #f8f9fa;
  border-radius: 6px;
  border-left: 3px solid #007bff;
}

.template-info h4 {
  margin: 0 0 5px 0;
  color: #2c3e50;
}

.template-preview {
  margin: 0;
  font-size: 12px;
  color: #666;
}

.template-actions {
  display: flex;
  gap: 8px;
}

.edit-btn, .delete-btn {
  padding: 6px 12px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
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

/* 模板编辑模态框 */
.template-modal {
  max-width: 700px;
}

.form-group {
  margin-bottom: 20px;
}

.form-group label {
  display: block;
  margin-bottom: 8px;
  font-weight: bold;
  color: #2c3e50;
}

.form-input, .form-textarea {
  width: 100%;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 5px;
  font-size: 14px;
  font-family: Arial, sans-serif;
}

.form-textarea {
  resize: vertical;
}

.hint {
  margin: 5px 0 0 0;
  font-size: 12px;
  color: #666;
  font-style: italic;
}

.weekly-schedule {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.schedule-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.day-label {
  min-width: 50px;
  font-weight: bold;
  color: #2c3e50;
}

.schedule-input {
  flex: 1;
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

.schedule-input-small {
  width: 80px;
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

.modal-actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
  margin-top: 20px;
}

.save-btn, .cancel-btn {
  padding: 10px 20px;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  font-size: 14px;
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

/* 缓存信息 */
.cache-info {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  background: white;
  border-radius: 6px;
  border: 1px solid #e0e0e0;
}

.cache-badge {
  font-size: 12px;
  font-weight: bold;
  padding: 4px 8px;
  border-radius: 4px;
}

.cache-badge.live {
  background: #d4edda;
  color: #155724;
}

.cache-badge.cache {
  background: #fff3cd;
  color: #856404;
}

.cache-time {
  font-size: 11px;
  color: #666;
}

/* 定时任务管理 */
.scheduled-tasks {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.task-controls {
  display: flex;
  gap: 15px;
}

.add-task-btn {
  padding: 10px 15px;
  background: #28a745;
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
}

.add-task-btn:hover {
  background: #218838;
}

.task-list {
  display: flex;
  flex-direction: column;
  gap: 15px;
}

.task-item {
  background: #f8f9fa;
  padding: 15px;
  border-radius: 8px;
  border-left: 4px solid #007bff;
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
}

.task-actions {
  display: flex;
  gap: 8px;
}

.btn-disable, .btn-enable, .btn-edit, .btn-trigger, .btn-delete {
  padding: 6px 12px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

.btn-disable {
  background: #ffc107;
  color: #000;
}

.btn-enable {
  background: #28a745;
  color: white;
}

.btn-edit {
  background: #007bff;
  color: white;
}

.btn-trigger {
  background: #17a2b8;
  color: white;
}

.btn-delete {
  background: #dc3545;
  color: white;
}

.task-info p {
  margin: 5px 0;
  font-size: 14px;
  color: #555;
}

.status-enabled {
  color: #28a745;
  font-weight: bold;
}

.status-disabled {
  color: #dc3545;
  font-weight: bold;
}

.time-selector {
  display: flex;
  gap: 10px;
}

.recipients-input {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.recipient-row {
  display: flex;
  gap: 10px;
  align-items: center;
}

.btn-remove {
  padding: 6px 12px;
  background: #dc3545;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
}

.btn-small {
  padding: 6px 12px;
  background: #6c757d;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  align-self: flex-start;
}

.copy-btn {
  padding: 8px 12px;
  background: #17a2b8;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

.copy-btn:hover {
  background: #138496;
}

/* 消息历史记录 */
.message-history {
  display: flex;
  flex-direction: column;
  gap: 15px;
}

.history-controls {
  display: flex;
  gap: 15px;
  align-items: center;
}

.message-list {
  max-height: 500px;
  overflow-y: auto;
  border: 1px solid #e0e0e0;
  border-radius: 8px;
  background: #fafafa;
}

.messages {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 15px;
}

.message-item {
  background: white;
  padding: 12px;
  border-radius: 6px;
  border-left: 3px solid #3498db;
}

.message-header {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-bottom: 8px;
  flex-wrap: wrap;
}

.sender-name {
  font-weight: bold;
  color: #2c3e50;
}

.sender-jid {
  font-size: 11px;
  color: #666;
  font-family: monospace;
  background: #f0f0f0;
  padding: 2px 6px;
  border-radius: 3px;
}

.message-time {
  font-size: 11px;
  color: #999;
  margin-left: auto;
}

.message-content {
  color: #333;
  line-height: 1.5;
  word-wrap: break-word;
}

.message-mentions {
  margin-top: 8px;
  font-size: 12px;
  color: #666;
  font-style: italic;
}
</style>
