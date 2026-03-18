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
      <button @click="handleConnectionToggle" class="connect-btn" :class="{ 'disconnect-btn': isConnected }">
        {{ isConnected ? '🔌 断开连接' : '🔗 连接 WhatsApp' }}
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

  </div>
</template>

<script>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import QRCode from 'qrcode';
import { getAuthHeaders } from '../services/api';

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
    const showQRCode = ref(false);
    const qrCodeDataURL = ref(''); // 存储二维码的DataURL
    const cacheInfo = ref({ source: '', lastUpdate: '' }); // 缓存信息

    // 错误状态
    const groupError = ref(''); // 群组加载错误信息

    // 消息历史记录
    const messageHistory = ref([]);
    const selectedHistoryGroupId = ref('');

    // 折叠状态
    const showTemplateManager = ref(false);

    // 计算属性
    const connectionStatus = computed(() => isConnected.value ? 'connected' : 'disconnected');
    const connectionText = computed(() => isConnected.value ? '已连接' : '未连接');

    
    // 方法
    const connectWhatsApp = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';

        // 先调用 connect API 启动连接
        const connectRes = await fetch(`${baseURL}/whatsapp/connect`, {
          method: 'POST',
          headers: getAuthHeaders()
        });

        if (!connectRes.ok) {
          console.error('启动连接失败:', connectRes.status);
          alert('启动 WhatsApp 连接失败，请检查服务状态');
          return;
        }

        // 检查服务连接状态
        const response = await fetch(`${baseURL}/whatsapp/status`, {
          headers: getAuthHeaders()
        });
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
        const response = await fetch(`${baseURL}/whatsapp/qr`, {
          headers: getAuthHeaders()
        });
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
          // 没有二维码，提示用户手动重置
          console.warn('⚠️ 未获取到二维码，请点击"重置连接"按钮');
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
        groupError.value = ''; // 清除之前的错误
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/groups`, {
          headers: getAuthHeaders()
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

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
        // 设置用户友好的错误信息
        if (error.name === 'TypeError' && error.message.includes('fetch')) {
          groupError.value = '网络连接失败，请检查网络连接或服务器状态';
        } else if (error.message.includes('500')) {
          groupError.value = '服务器内部错误，请稍后重试';
        } else if (error.message.includes('401')) {
          groupError.value = '身份验证失败，请重新登录';
        } else if (error.message.includes('403')) {
          groupError.value = '权限不足，无法访问群组信息';
        } else {
          groupError.value = `加载群组失败: ${error.message}`;
        }
      }
    };

    const loadUsers = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/users`, {
          headers: getAuthHeaders()
        });
        const result = await response.json();
        users.value = result;
      } catch (error) {
        console.error('加载用户失败:', error);
      }
    };

    const loadStatistics = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/statistics`, {
          headers: getAuthHeaders()
        });
        const result = await response.json();
        statistics.value = result;
      } catch (error) {
        console.error('加载统计失败:', error);
      }
    };



    
    const loadMessageHistory = async () => {
      try {
        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const params = new URLSearchParams({ limit: 100 });
        if (selectedHistoryGroupId.value) {
          params.append('groupId', selectedHistoryGroupId.value);
        }
        const response = await fetch(`${baseURL}/whatsapp/message-history?${params}`, {
          headers: getAuthHeaders()
        });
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

    // 处理连接/断开切换
    const handleConnectionToggle = async () => {
      if (isConnected.value) {
        // 已连接，询问是否断开
        const confirmed = confirm('确定要断开WhatsApp连接吗？这将删除认证文件。');
        if (!confirmed) return;

        try {
          const baseURL = import.meta.env.VITE_API_BASE || '/api';
          const response = await fetch(`${baseURL}/whatsapp/logout`, {
            method: 'POST',
            headers: getAuthHeaders()
          });

          if (response.ok) {
            isConnected.value = false;
            alert('已断开连接');
          } else {
            alert('断开失败');
          }
        } catch (error) {
          console.error('断开连接失败:', error);
          alert('断开连接失败');
        }
      } else {
        // 未连接，显示二维码
        await connectWhatsApp();
      }
    };

    // 重置连接并重新扫码
    const resetAndReconnect = async () => {
      try {
        const confirmed = confirm('确定要重新扫码吗？这将清除当前的连接状态。');
        if (!confirmed) return;

        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/whatsapp/reset`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...getAuthHeaders()
          }
        });

        if (response.ok) {
          const result = await response.json();
          alert(result.message || '连接已重置');
          await loadQRCode();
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


    // 定时器引用
    let statusCheckInterval = null;

    // 开始定时检查连接状态
    const startStatusCheck = () => {
      if (statusCheckInterval) return;
      statusCheckInterval = setInterval(async () => {
        try {
          const baseURL = import.meta.env.VITE_API_BASE || '/api';
          const response = await fetch(`${baseURL}/whatsapp/status`, {
            headers: getAuthHeaders()
          });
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
        const response = await fetch(`${baseURL}/whatsapp/status`, {
          headers: getAuthHeaders()
        });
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
      showQRCode,
      qrCodeDataURL,
      cacheInfo,
      groupError,
      messageHistory,
      selectedHistoryGroupId,
      showTemplateManager,
      connectionStatus,
      connectionText,
      connectWhatsApp,
      handleConnectionToggle,
      refreshConnection,
      resetAndReconnect,
      loadMessageHistory,
      formatDate,
      formatShortDate,
      formatPhoneNumber
    };
  }
};
</script>

<style scoped src="./WhatsAppPanel.scoped.css"></style>
