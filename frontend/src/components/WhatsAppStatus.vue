<template>
  <div class="whatsapp-status">
    <div
      class="status-icon"
      :class="iconClass"
      :title="iconTitle"
      @click="handleIconClick"
    >
      📱
    </div>

    <Teleport to="body">
      <div
        v-if="showQRModal"
        ref="dialogRef"
        class="qr-fullscreen"
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-dialog-title"
        tabindex="-1"
        @keydown.esc="closeQRModal"
      >
        <div class="qr-content" @click.stop>
          <button class="btn-close-top" aria-label="关闭弹窗" @click="closeQRModal">×</button>

          <h3 id="qr-dialog-title">扫码登录 WhatsApp</h3>
          <p class="qr-subtitle">请在手机 WhatsApp 中打开“设置 → 已连接设备”，选择“连接设备”后扫码。</p>

          <div class="qr-frame">
            <img v-if="qrCodeDataURL" :src="qrCodeDataURL" alt="WhatsApp QR Code" class="qr-image" />
            <div v-else class="qr-placeholder">
              <span class="qr-icon">📱</span>
              <p>{{ status.connected ? '已连接，正在同步状态...' : '正在生成二维码...' }}</p>
            </div>
          </div>

          <div class="qr-tips">
            <span>状态：{{ statusText }}</span>
            <span>二维码会自动刷新</span>
          </div>

          <div class="qr-actions">
            <button class="btn-close" @click="closeQRModal">先关闭</button>
            <button class="btn-reset" @click="resetAndReconnect">重置并重新生成</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted, computed, nextTick, watch } from 'vue';
import QRCode from 'qrcode';
import { getAuthHeaders } from '../services/api';

const showQRModal = ref(false);
const qrCodeDataURL = ref('');
const dialogRef = ref(null);

const status = ref({
  connected: false,
  phase: 'disconnected',
  hasQR: false,
  isConnecting: false
});

let statusCheckInterval = null;
let qrRefreshInterval = null;
let lastQRString = '';

const baseURL = import.meta.env.VITE_API_BASE || '/api';

const iconClass = computed(() => {
  if (showQRModal.value) return 'scanning';
  return status.value.connected ? 'connected' : 'disconnected';
});

const iconTitle = computed(() => {
  if (status.value.connected) return 'WhatsApp 已连接';
  if (showQRModal.value) return '扫码登录进行中';
  return 'WhatsApp 未连接，点击扫码';
});

const statusText = computed(() => {
  if (status.value.connected) return '已连接';
  if (status.value.phase === 'connecting') return '连接中';
  if (status.value.phase === 'qr_ready') return '等待扫码';
  return '未连接';
});

async function checkStatus() {
  try {
    const response = await fetch(`${baseURL}/whatsapp/status`, {
      headers: getAuthHeaders()
    });
    const result = await response.json();

    status.value = {
      connected: !!result.connected,
      phase: result.phase || 'disconnected',
      hasQR: !!result.hasQR,
      isConnecting: !!result.isConnecting
    };

    if (status.value.connected && showQRModal.value) {
      closeQRModal();
    }
  } catch (error) {
    console.error('检查状态失败:', error);
  }
}

async function loadQRCode() {
  try {
    const response = await fetch(`${baseURL}/whatsapp/qr`, {
      headers: getAuthHeaders()
    });
    const result = await response.json();

    if (result.connected) {
      status.value.connected = true;
      closeQRModal();
      return;
    }

    if (result.hasQR && result.qrCode && result.qrCode !== lastQRString) {
      lastQRString = result.qrCode;
      qrCodeDataURL.value = await QRCode.toDataURL(result.qrCode, {
        width: 340,
        margin: 1,
        color: { dark: '#000000', light: '#ffffff' }
      });
    }
  } catch (error) {
    console.error('获取二维码失败:', error);
  }
}

function startQRCodeRefresh() {
  if (qrRefreshInterval) return;
  qrRefreshInterval = setInterval(async () => {
    if (!showQRModal.value || status.value.connected) return;
    await checkStatus();
    if (!status.value.connected) {
      await loadQRCode();
    }
  }, 4000);
}

function stopQRCodeRefresh() {
  if (qrRefreshInterval) {
    clearInterval(qrRefreshInterval);
    qrRefreshInterval = null;
  }
}

async function handleIconClick() {
  if (status.value.connected) return;

  showQRModal.value = true;
  qrCodeDataURL.value = '';
  lastQRString = '';

  fetch(`${baseURL}/whatsapp/connect`, {
    method: 'POST',
    headers: getAuthHeaders()
  }).catch(() => {});

  await nextTick();
  dialogRef.value?.focus();

  await checkStatus();
  await loadQRCode();
  startQRCodeRefresh();
}

function closeQRModal() {
  showQRModal.value = false;
  stopQRCodeRefresh();
}

async function resetAndReconnect() {
  try {
    await fetch(`${baseURL}/whatsapp/reset`, {
      method: 'POST',
      headers: getAuthHeaders()
    });

    qrCodeDataURL.value = '';
    lastQRString = '';

    fetch(`${baseURL}/whatsapp/connect`, {
      method: 'POST',
      headers: getAuthHeaders()
    }).catch(() => {});

    await checkStatus();
    await loadQRCode();
    startQRCodeRefresh();
  } catch (error) {
    console.error('重置连接失败:', error);
  }
}

watch(showQRModal, (visible) => {
  document.body.style.overflow = visible ? 'hidden' : '';
});

onMounted(() => {
  checkStatus();
  statusCheckInterval = setInterval(checkStatus, 5000);
});

onUnmounted(() => {
  if (statusCheckInterval) clearInterval(statusCheckInterval);
  stopQRCodeRefresh();
  document.body.style.overflow = '';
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
  transition: all 0.2s;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
}

.status-icon.connected {
  background: #25d366;
}

.status-icon.disconnected {
  background: #e74c3c;
}

.status-icon.scanning {
  background: #f59e0b;
}

.status-icon:hover {
  transform: scale(1.08);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
}

.qr-fullscreen {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.74);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2147483000;
  padding: 1rem;
}

.qr-content {
  position: relative;
  width: min(460px, calc(100vw - 2rem));
  background: #ffffff;
  border-radius: 20px;
  padding: 2rem 1.5rem 1.5rem;
  border: 1px solid #e2e8f0;
  box-shadow: 0 24px 48px rgba(15, 23, 42, 0.22);
  text-align: center;
}

.btn-close-top {
  position: absolute;
  top: 0.75rem;
  right: 0.75rem;
  width: 32px;
  height: 32px;
  border-radius: 999px;
  border: 1px solid #cbd5e1;
  background: #f8fafc;
  color: #64748b;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.qr-content h3 {
  margin: 0;
  font-size: 1.25rem;
  color: #0f172a;
}

.qr-subtitle {
  margin: 0.625rem auto 1rem;
  max-width: 360px;
  color: #475569;
  font-size: 0.875rem;
  line-height: 1.5;
}

.qr-frame {
  width: 340px;
  height: 340px;
  margin: 0 auto;
  border: 1px solid #e2e8f0;
  border-radius: 14px;
  overflow: hidden;
  background: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
}

.qr-image {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.qr-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: #f8fafc;
}

.qr-icon {
  font-size: 52px;
  margin-bottom: 0.75rem;
}

.qr-placeholder p {
  margin: 0;
  color: #475569;
  font-size: 0.9375rem;
}

.qr-tips {
  margin-top: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  color: #64748b;
  font-size: 0.8125rem;
}

.qr-actions {
  margin-top: 1.25rem;
  display: flex;
  gap: 0.75rem;
  justify-content: center;
}

.btn-reset,
.btn-close {
  min-height: 40px;
  padding: 0.625rem 1rem;
  border-radius: 10px;
  cursor: pointer;
  font-size: 0.875rem;
  font-weight: 600;
}

.btn-reset {
  background: #2563eb;
  color: #ffffff;
  border: none;
}

.btn-close {
  background: #ffffff;
  color: #334155;
  border: 1px solid #cbd5e1;
}

@media (max-width: 640px) {
  .qr-content {
    padding: 1.75rem 1rem 1rem;
    border-radius: 16px;
  }

  .qr-frame {
    width: min(340px, calc(100vw - 4rem));
    height: min(340px, calc(100vw - 4rem));
  }

  .qr-actions {
    flex-direction: column;
  }

  .btn-reset,
  .btn-close {
    width: 100%;
  }
}
</style>
