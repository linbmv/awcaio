<template>
  <div class="whatsapp-status">
    <!-- 状态图标 -->
    <div
      class="status-icon"
      :class="{ connected: isConnected, disconnected: !isConnected }"
      @click="handleClick"
      :title="isConnected ? 'WhatsApp 已连接' : 'WhatsApp 未连接，点击扫码'"
    >
      📱
    </div>

    <!-- 二维码全屏显示 -->
    <div v-if="showQRModal" ref="dialogRef" class="qr-fullscreen" role="dialog" aria-modal="true" aria-labelledby="qr-dialog-title" tabindex="-1" @click="showQRModal = false" @keydown.esc="showQRModal = false">
      <div class="qr-content" @click.stop>
        <!-- 关闭按钮移到右上角 -->
        <button @click="showQRModal = false" class="btn-close-top" aria-label="关闭弹窗">×</button>

        <h3 id="qr-dialog-title">📱 扫描二维码登录 WhatsApp</h3>
        <div v-if="qrCodeDataURL" class="qr-image">
          <img :src="qrCodeDataURL" alt="WhatsApp QR Code" />
        </div>
        <div v-else class="qr-placeholder">
          <span class="qr-icon">📱</span>
          <p>正在生成二维码...</p>
        </div>
        <div class="qr-actions">
          <button @click="resetAndReconnect" class="btn-reset">重置连接</button>
          <button @click="showQRModal = false" class="btn-close">关闭</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted, nextTick, watch } from 'vue';
import QRCode from 'qrcode';
import { getAuthHeaders } from '../services/api';

const isConnected = ref(false);
const showQRModal = ref(false);
const qrCodeDataURL = ref('');
const dialogRef = ref(null);
let statusCheckInterval = null;
let lastQRString = '';

const handleClick = async () => {
  if (!isConnected.value) {
    lastQRString = '';
    qrCodeDataURL.value = '';
    showQRModal.value = true;
    // 异步触发连接（不等待），让后端开始生成 QR
    const baseURL = import.meta.env.VITE_API_BASE || '/api';
    fetch(`${baseURL}/whatsapp/connect`, { method: 'POST', headers: getAuthHeaders() }).catch(() => {});
    // 稍等后端建立连接
    await new Promise(r => setTimeout(r, 2000));
    await loadQRCode();
    startQRCodeRefresh();
  }
};

watch(showQRModal, async (newVal) => {
  if (newVal) {
    await nextTick();
    dialogRef.value?.focus();
  }
});

const loadQRCode = async () => {
  try {
    const baseURL = import.meta.env.VITE_API_BASE || '/api';
    const response = await fetch(`${baseURL}/whatsapp/qr`, {
      headers: getAuthHeaders()
    });
    const result = await response.json();

    if (result.hasQR && result.qrCode && result.qrCode !== lastQRString) {
      lastQRString = result.qrCode;
      qrCodeDataURL.value = await QRCode.toDataURL(result.qrCode, {
        width: 400,
        margin: 2,
        color: { dark: '#000000', light: '#ffffff' }
      });
    }
  } catch (error) {
    console.error('获取二维码失败:', error);
  }
};

const resetAndReconnect = async () => {
  try {
    const baseURL = import.meta.env.VITE_API_BASE || '/api';
    const response = await fetch(`${baseURL}/whatsapp/reset`, {
      method: 'POST',
      headers: getAuthHeaders()
    });

    if (response.ok) {
      setTimeout(() => loadQRCode(), 2000);
    } else {
      console.error('重置连接失败:', response.status);
      qrCodeDataURL.value = '';
    }
  } catch (error) {
    console.error('重置连接失败:', error);
    qrCodeDataURL.value = '';
  }
};

const checkStatus = async () => {
  try {
    const baseURL = import.meta.env.VITE_API_BASE || '/api';
    const response = await fetch(`${baseURL}/whatsapp/status`, {
      headers: getAuthHeaders()
    });
    const result = await response.json();
    isConnected.value = result.connected;

    if (result.connected && showQRModal.value) {
      showQRModal.value = false;
      stopQRCodeRefresh();
    }
  } catch (error) {
    console.error('检查状态失败:', error);
  }
};

let qrRefreshInterval = null;

const startQRCodeRefresh = () => {
  if (qrRefreshInterval) return;
  qrRefreshInterval = setInterval(() => {
    if (showQRModal.value && !isConnected.value) {
      loadQRCode();
    }
  }, 5000);
};

const stopQRCodeRefresh = () => {
  if (qrRefreshInterval) {
    clearInterval(qrRefreshInterval);
    qrRefreshInterval = null;
  }
};

onMounted(() => {
  checkStatus();
  statusCheckInterval = setInterval(checkStatus, 5000);
});

onUnmounted(() => {
  if (statusCheckInterval) clearInterval(statusCheckInterval);
  stopQRCodeRefresh();
});
</script>

<style scoped>
.whatsapp-status {
  position: relative;
}

.status-icon {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 20px;
  cursor: pointer;
  transition: all 0.3s;
  box-shadow: 0 2px 8px rgba(0,0,0,0.1);
}

.status-icon.connected {
  background: #25D366;
}

.status-icon.disconnected {
  background: #e74c3c;
  animation: pulse 2s infinite;
}

.status-icon:hover {
  transform: scale(1.1);
  box-shadow: 0 4px 12px rgba(0,0,0,0.2);
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.7; }
}

.qr-fullscreen {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0,0,0,0.85);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 99999;
  overflow: auto;
  padding: 20px;
}

.qr-content {
  text-align: center;
  position: relative;
  background: rgba(30, 30, 30, 0.95);
  border-radius: 16px;
  padding: 40px 30px 30px;
  max-width: min(480px, 95vw);
  width: 100%;
}

.btn-close-top {
  position: absolute;
  top: -10px;
  right: -10px;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.9);
  border: 2px solid #e74c3c;
  color: #e74c3c;
  font-size: 20px;
  font-weight: bold;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.3s ease;
  z-index: 1;
}

.btn-close-top:hover {
  background: #e74c3c;
  color: white;
  transform: scale(1.1);
}

.qr-content h3 {
  color: white;
  font-size: 24px;
  margin-bottom: 30px;
}

.qr-image img {
  width: min(400px, 90vw);
  height: auto;
  max-height: 70vh;
  border: 4px solid white;
  border-radius: 12px;
  box-shadow: 0 8px 32px rgba(0,0,0,0.3);
}

.qr-placeholder {
  width: min(400px, 90vw);
  height: min(400px, 70vh);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border: 4px dashed rgba(255,255,255,0.5);
  border-radius: 12px;
  background: rgba(255,255,255,0.1);
}

.qr-icon {
  font-size: 64px;
  margin-bottom: 20px;
}

.qr-placeholder p {
  color: white;
  font-size: 18px;
}

.qr-actions {
  display: flex;
  gap: 15px;
  justify-content: center;
  margin-top: 30px;
}

.btn-reset,
.btn-close {
  padding: 12px 30px;
  border: 2px solid white;
  border-radius: 8px;
  cursor: pointer;
  font-size: 16px;
  font-weight: bold;
  transition: all 0.3s;
}

.btn-reset {
  background: rgba(243, 156, 18, 0.9);
  color: white;
}

.btn-reset:hover {
  background: #f39c12;
  transform: scale(1.05);
}

.btn-close {
  background: rgba(255, 255, 255, 0.2);
  color: white;
}

.btn-close:hover {
  background: rgba(255, 255, 255, 0.3);
  transform: scale(1.05);
}
</style>
