<template>
  <div class="device-manager">
    <h2>🔐 设备管理</h2>
    <p class="hint">管理登录设备，信任的设备可以获得长期访问权限</p>

    <div v-if="loading" class="loading">加载中...</div>
    <div v-else-if="error" class="error">{{ error }}</div>
    <div v-else class="device-list">
      <div v-for="device in devices" :key="device.id" class="device-item">
        <div class="device-info">
          <div class="device-name">
            <strong>{{ device.name }}</strong>
            <span v-if="device.trusted" class="badge trusted">✓ 已信任</span>
          </div>
          <div class="device-details">
            <span>{{ device.deviceType }} · {{ device.browser }}</span>
            <span>IP: {{ device.ip }}</span>
            <span>最后访问: {{ formatTime(device.lastSeen) }}</span>
          </div>
        </div>
        <div class="device-actions">
          <button v-if="!device.trusted" @click="trustDevice(device.id)" class="trust-btn">信任</button>
          <button v-if="device.trusted" @click="revokeDevice(device.id)" class="revoke-btn">撤销</button>
          <button @click="deleteDevice(device.id)" class="delete-btn">删除</button>
        </div>
      </div>
      <div v-if="!devices.length" class="empty">暂无登录设备</div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { getAuthHeaders } from '../services/api';

const baseURL = import.meta.env.VITE_API_BASE || '/api';
const devices = ref([]);
const loading = ref(false);
const error = ref('');

async function loadDevices() {
  loading.value = true;
  error.value = '';
  try {
    const res = await fetch(`${baseURL}/auth/devices`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('加载失败');
    const data = await res.json();
    devices.value = data.devices || [];
  } catch (err) {
    error.value = err.message;
  } finally {
    loading.value = false;
  }
}

async function trustDevice(id) {
  try {
    const res = await fetch(`${baseURL}/auth/devices/${id}/trust`, {
      method: 'POST',
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('操作失败');
    await loadDevices();
  } catch (err) {
    alert('信任设备失败: ' + err.message);
  }
}

async function revokeDevice(id) {
  if (!confirm('确定要撤销此设备的信任吗？')) return;
  try {
    const res = await fetch(`${baseURL}/auth/devices/${id}/revoke`, {
      method: 'POST',
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('操作失败');
    await loadDevices();
  } catch (err) {
    alert('撤销失败: ' + err.message);
  }
}

async function deleteDevice(id) {
  if (!confirm('确定要删除此设备吗？')) return;
  try {
    const res = await fetch(`${baseURL}/auth/devices/${id}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('操作失败');
    await loadDevices();
  } catch (err) {
    alert('删除失败: ' + err.message);
  }
}

function formatTime(isoString) {
  if (!isoString) return '未知';
  const date = new Date(isoString);
  const now = new Date();
  const diff = now - date;
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes}分钟前`;
  if (hours < 24) return `${hours}小时前`;
  if (days < 7) return `${days}天前`;
  return date.toLocaleDateString('zh-CN');
}

onMounted(() => {
  loadDevices();
});
</script>

<style scoped>
.device-manager {
  padding: 20px;
  max-width: 900px;
  margin: 0 auto;
}

h2 {
  margin-bottom: 10px;
}

.hint {
  color: #666;
  margin-bottom: 20px;
}

.loading, .error {
  text-align: center;
  padding: 20px;
}

.error {
  color: red;
}

.device-list {
  display: flex;
  flex-direction: column;
  gap: 15px;
}

.device-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 15px;
  border: 1px solid #ddd;
  border-radius: 8px;
  background: #f9f9f9;
}

.device-info {
  flex: 1;
}

.device-name {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.device-name strong {
  font-size: 16px;
}

.badge {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: normal;
}

.badge.trusted {
  background: #4caf50;
  color: white;
}

.device-details {
  display: flex;
  flex-wrap: wrap;
  gap: 15px;
  font-size: 13px;
  color: #666;
}

.device-actions {
  display: flex;
  gap: 8px;
}

.device-actions button {
  padding: 6px 12px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
}

.trust-btn {
  background: #4caf50;
  color: white;
}

.trust-btn:hover {
  background: #45a049;
}

.revoke-btn {
  background: #ff9800;
  color: white;
}

.revoke-btn:hover {
  background: #e68900;
}

.delete-btn {
  background: #f44336;
  color: white;
}

.delete-btn:hover {
  background: #da190b;
}

.empty {
  text-align: center;
  padding: 40px;
  color: #999;
}
</style>
