<template>
  <div class="whatsapp-panel">
    <h2>📱 WhatsApp 管理面板</h2>

    <!-- 连接状态 -->
    <div class="connection-status">
      <div class="status-indicator" :class="connectionStatus">
        <span class="status-dot"></span>
        <span class="status-text">{{ connectionText }}</span>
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
        <button @click="refreshConnection" class="refresh-btn">🔄 刷新连接状态</button>
      </div>
    </div>

    <!-- 主要功能区域 -->
    <div v-if="isConnected" class="main-content">

      <!-- 群组管理 -->
      <div class="section">
        <h3>👥 群组管理</h3>
        <div class="groups-list">
          <div v-if="groups.length === 0" class="empty-state">
            暂无群组数据
          </div>
          <div v-else class="group-item" v-for="group in groups" :key="group.id">
            <div class="group-info">
              <h4 class="group-name">{{ group.name }}</h4>
              <span class="group-id">{{ group.id }}</span>
            </div>
            <div class="group-actions">
              <button @click="toggleMonitoring(group.id)" class="action-btn">
                {{ group.isMonitoring ? '停止监控' : '开始监控' }}
              </button>
              <button @click="sendStatistic(group.id)" class="action-btn primary">
                📊 发送统计
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- @用户统计 -->
      <div class="section">
        <h3>🏷️ @用户统计</h3>
        <div class="section-description">
          <p><strong>功能说明：</strong>监控群组中@用户的频率，统计被@次数最多的用户排名。</p>
          <p><strong>操作方法：</strong></p>
          <ul>
            <li>在需要监控的群组中点击"开始监控"</li>
            <li>系统会自动记录群组内的@消息</li>
            <li>实时更新用户被@次数的排行榜</li>
            <li>可用于分析群组活跃度和用户互动情况</li>
          </ul>
        </div>
        <div class="mention-stats">
          <div v-if="mentionRankings.length === 0" class="empty-state">
            暂无@用户数据 - 请先开始监控群组
          </div>
          <div v-else class="ranking-list">
            <div v-for="(user, index) in mentionRankings" :key="user.key" class="ranking-item">
              <span class="rank">#{{ index + 1 }}</span>
              <span class="name">{{ user.name }}</span>
              <span class="mentions">@ {{ user.count }} 次</span>
              <div class="progress-bar">
                <div class="progress" :style="{ width: user.percentage + '%' }"></div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 用户关联管理 -->
      <div class="section">
        <h3>🔗 读经用户关联</h3>
        <div class="user-mapping">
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

      <!-- 智能统计报告 -->
      <div class="section">
        <h3>📊 智能统计报告</h3>
        <div class="section-description">
          <p><strong>功能说明：</strong>智能监控群组聊天，自动分析用户读经打卡情况，并更新读经状态。</p>
          <p><strong>使用方法：</strong></p>
          <ul>
            <li>在群组管理中开启"开始监控"功能</li>
            <li>系统自动分析群组消息中的读经打卡信息</li>
            <li>匹配WhatsApp用户与读经用户</li>
            <li>自动更新用户的读经状态（isRead=true）</li>
          </ul>
        </div>

        <div class="monitoring-controls">
          <h4>监控设置</h4>
          <div class="control-group">
            <label>
              <input type="checkbox" v-model="enableAutoReadingUpdate" @change="toggleAutoReadingUpdate" />
              启用自动读经状态更新
            </label>
            <p class="hint">开启后，系统会自动将群组中的打卡消息与读经用户关联并更新状态</p>
          </div>
        </div>

        <div class="statistics-summary">
          <div class="summary-card">
            <h4>监控数据</h4>
            <div class="summary-stats">
              <div class="stat">
                <span class="label">监控群组</span>
                <span class="value">{{ monitoredGroupsCount }}</span>
              </div>
              <div class="stat">
                <span class="label">今日打卡</span>
                <span class="value">{{ todayCheckins.length }}</span>
              </div>
              <div class="stat">
                <span class="label">自动更新</span>
                <span class="value">{{ autoUpdatedCount }}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="reading-status-section">
          <h4>今日打卡情况</h4>
          <div v-if="todayCheckins.length === 0" class="empty-state">
            今日暂无打卡记录
          </div>
          <div v-else class="checkin-list">
            <div v-for="checkin in todayCheckins" :key="checkin.id" class="checkin-item">
              <div class="checkin-info">
                <span class="user-name">{{ checkin.userName }}</span>
                <span class="whatsapp-user">WhatsApp: {{ checkin.whatsappUser }}</span>
                <span class="time">{{ formatTime(checkin.timestamp) }}</span>
              </div>
              <div class="checkin-status" :class="{ 'updated': checkin.autoUpdated }">
                {{ checkin.autoUpdated ? '✅ 已自动更新' : '⏳ 待确认' }}
              </div>
            </div>
          </div>
        </div>

        <div class="auto-update-log" v-if="updateLog.length > 0">
          <h4>自动更新日志</h4>
          <div class="log-list">
            <div v-for="log in updateLog" :key="log.id" class="log-item">
              <span class="log-time">{{ formatTime(log.timestamp) }}</span>
              <span class="log-message">{{ log.message }}</span>
            </div>
          </div>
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
            <span class="name">{{ contact.notify || contact.pushname || contact.waid }}</span>
            <span class="number">{{ contact.waid }}</span>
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
  setup() {
    // 状态
    const isConnected = ref(false);
    const groups = ref([]);
    const users = ref([]);
    const statistics = ref({});
    const mentionRankings = ref([]);
    const showMappingModal = ref(false);
    const selectedUser = ref(null);
    const contactSearch = ref('');
    const activityData = ref([]);
    const contacts = ref([]);
    const showQRCode = ref(false);
    const qrCodeDataURL = ref(''); // 存储二维码的DataURL
    const enableAutoReadingUpdate = ref(false);
    const todayCheckins = ref([]);
    const updateLog = ref([]);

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

    // 计算属性：监控群组数量
    const monitoredGroupsCount = computed(() => {
      return groups.value.filter(g => g.isMonitoring).length;
    });

    // 计算属性：自动更新的打卡数量
    const autoUpdatedCount = computed(() => {
      return todayCheckins.value.filter(c => c.autoUpdated).length;
    });

    // 方法
    const connectWhatsApp = async () => {
      try {
        // 检查服务连接状态
        const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
        const response = await fetch(`${baseURL}/whatsapp/status`);
        const result = await response.json();

        if (result.connected) {
          isConnected.value = true;
          await loadGroups();
          await loadUsers();
          await loadStatistics();
          showQRCode.value = false;
          qrCodeDataURL.value = '';
          // 停止定时检查
          stopStatusCheck();
        } else {
          // 如果未连接，显示二维码并启动定时检查
          isConnected.value = false;
          showQRCode.value = true;
          await loadQRCode();
          startStatusCheck();
        }
      } catch (error) {
        console.error('连接检查失败:', error);
        // 如果API请求失败，也显示二维码让用户扫码
        isConnected.value = false;
        showQRCode.value = true;
        startStatusCheck();
      }
    };

    // 获取并生成二维码
    const loadQRCode = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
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

    const loadGroups = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
        const response = await fetch(`${baseURL}/whatsapp/groups`);
        const result = await response.json();
        groups.value = result.groups || [];
      } catch (error) {
        console.error('加载群组失败:', error);
      }
    };

    const loadUsers = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
        const response = await fetch(`${baseURL}/users`);
        const result = await response.json();
        users.value = result;
      } catch (error) {
        console.error('加载用户失败:', error);
      }
    };

    const loadStatistics = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
        const response = await fetch(`${baseURL}/whatsapp/statistics`);
        const result = await response.json();
        statistics.value = result;
        mentionRankings.value = result.mentionRankings || [];
        activityData.value = result.activityData || [];
      } catch (error) {
        console.error('加载统计失败:', error);
      }
    };

    const toggleMonitoring = async (groupId) => {
      try {
        const group = groups.value.find(g => g.id === groupId);
        if (group) {
          const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
          const response = await fetch(`${baseURL}/whatsapp/groups/${groupId}/monitor`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: group.isMonitoring ? 'stop' : 'start' })
          });

          if (response.ok) {
            group.isMonitoring = !group.isMonitoring;
          }
        }
      } catch (error) {
        console.error('切换监控失败:', error);
      }
    };

    const sendStatistic = async (groupId) => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
        const response = await fetch(`${baseURL}/whatsapp/groups/${groupId}/statistic`, {
          method: 'POST'
        });

        if (response.ok) {
          alert('统计消息已发送！');
        }
      } catch (error) {
        console.error('发送统计失败:', error);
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
        const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
        const response = await fetch(`${baseURL}/whatsapp/contacts`);
        const result = await response.json();
        contacts.value = result.contacts || [];
      } catch (error) {
        console.error('加载联系人失败:', error);
      }
    };

    const linkUser = async (userId, whatsappContactId) => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
        const response = await fetch(`${baseURL}/users/${userId}/link-whatsapp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ whatsapp_contact_id: whatsappContactId })
        });

        if (response.ok) {
          const user = users.value.find(u => u.id === userId);
          if (user) {
            user.whatsapp_contact_id = whatsappContactId;
          }
          closeMappingModal();
          alert('关联成功！');
        }
      } catch (error) {
        console.error('关联失败:', error);
        alert('关联失败，请重试');
      }
    };

    const unlinkUser = async (userId) => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
        const response = await fetch(`${baseURL}/users/${userId}/unlink-whatsapp`, {
          method: 'POST'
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

    const refreshConnection = async () => {
      await connectWhatsApp();
    };

    const formatDate = (date) => {
      if (!date) return '未知';
      return new Date(date).toLocaleString();
    };

    const formatShortDate = (date) => {
      return new Date(date).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
    };

    const formatTime = (date) => {
      if (!date) return '未知';
      return new Date(date).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    };

    // 切换自动读经状态更新
    const toggleAutoReadingUpdate = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
        const response = await fetch(`${baseURL}/whatsapp/auto-reading-update`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: enableAutoReadingUpdate.value })
        });

        if (response.ok) {
          updateLog.value.unshift({
            id: Date.now(),
            timestamp: new Date(),
            message: enableAutoReadingUpdate.value ? '已启用自动读经状态更新' : '已禁用自动读经状态更新'
          });
        }
      } catch (error) {
        console.error('切换自动读经更新失败:', error);
        enableAutoReadingUpdate.value = !enableAutoReadingUpdate.value; // 回滚
      }
    };

    // 定时器引用
    let statusCheckInterval = null;

    // 开始定时检查连接状态
    const startStatusCheck = () => {
      if (statusCheckInterval) return;
      statusCheckInterval = setInterval(async () => {
        try {
          const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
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
              // 停止定时检查
              if (statusCheckInterval) {
                clearInterval(statusCheckInterval);
                statusCheckInterval = null;
              }
            } else {
              // 连接断开，显示二维码
              showQRCode.value = true;
              await loadQRCode();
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
        const baseURL = import.meta.env.VITE_API_BASE || 'http://localhost:3001/api';
        const response = await fetch(`${baseURL}/whatsapp/status`);
        const result = await response.json();

        if (result.connected) {
          isConnected.value = true;
          await Promise.all([
            loadGroups(),
            loadUsers(),
            loadStatistics()
          ]);
          showQRCode.value = false;
        } else {
          // 未连接时显示二维码
          isConnected.value = false;
          showQRCode.value = true;
          await loadQRCode(); // 重要：获取二维码数据
          // 开始定时检查
          startStatusCheck();
        }
      } catch (error) {
        console.error('初始化失败:', error);
        // API请求失败时显示二维码
        showQRCode.value = true;
        startStatusCheck();
      }
    });

    // 组件卸载时清理定时器
    onUnmounted(() => {
      stopStatusCheck();
    });

    return {
      isConnected,
      groups,
      users,
      statistics,
      mentionRankings,
      showMappingModal,
      selectedUser,
      contactSearch,
      activityData,
      showQRCode,
      qrCodeDataURL,
      enableAutoReadingUpdate,
      todayCheckins,
      updateLog,
      monitoredGroupsCount,
      autoUpdatedCount,
      connectionStatus,
      connectionText,
      filteredContacts,
      connectWhatsApp,
      refreshConnection,
      toggleMonitoring,
      sendStatistic,
      openMappingModal,
      closeMappingModal,
      linkUser,
      unlinkUser,
      refreshUserMapping,
      toggleAutoReadingUpdate,
      formatDate,
      formatShortDate,
      formatTime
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

.group-actions {
  display: flex;
  gap: 10px;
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
</style>
