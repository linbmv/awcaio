<template>
  <div class="report-summary-panel">
    <header class="panel-header">
      <h2>📊 报告汇总</h2>
    </header>

    <section class="toolbar">
      <div class="field">
        <label>群组</label>
        <select v-model="selectedGroupId">
          <option value="">请选择群组</option>
          <option v-for="g in groups" :key="g.id" :value="g.id">
            {{ g.name || g.subject || g.id }}
          </option>
        </select>
      </div>
      <div class="field">
        <label>开始日期</label>
        <input type="date" v-model="fromDate" />
      </div>
      <div class="field">
        <label>结束日期</label>
        <input type="date" v-model="toDate" />
      </div>
      <button :disabled="!canQuery || statisticsLoading" @click="refreshAll" class="btn-primary">
        {{ statisticsLoading ? '正在统计...' : '统计并刷新' }}
      </button>
    </section>

    <div v-if="statisticsError" class="error" style="margin-bottom: 20px;">{{ statisticsError }}</div>

    <main class="content">
      <section class="messages-section">
        <div class="section-header">
          <h3>💬 消息记录</h3>
          <small v-if="messagesLoading">加载中...</small>
        </div>
        <div v-if="messagesError" class="error">{{ messagesError }}</div>
        <div v-if="!messages.length && !messagesLoading" class="empty">暂无消息</div>
        <ul class="message-list">
          <li v-for="m in messages" :key="m.id" class="message-item">
            <div class="msg-header">
              <span class="sender" :title="m.from?.name || m.from?.id">
                {{ m.from?.name || m.from?.id }}
              </span>
              <time class="timestamp">{{ formatTimestamp(m.timestamp) }}</time>
            </div>
            <div class="msg-content">{{ m.message }}</div>
            <div v-if="m.detectedKeywords?.length" class="keywords">
              <span class="keyword" v-for="k in m.detectedKeywords" :key="k">{{ k }}</span>
            </div>
          </li>
        </ul>
      </section>

      <section class="records-section">
        <div class="section-header">
          <h3>✅ 打卡记录</h3>
          <small v-if="recordsLoading">加载中...</small>
        </div>
        <div v-if="recordsError" class="error">{{ recordsError }}</div>
        <div v-if="!records.length && !recordsLoading" class="empty">暂无记录</div>
        <table class="records-table" v-if="records.length">
          <thead>
            <tr>
              <th>用户</th>
              <th>WhatsApp ID</th>
              <th>日期</th>
              <th>时间</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in records" :key="r.messageId">
              <td>{{ r.userName || '-' }}</td>
              <td class="jid">{{ r.whatsappId }}</td>
              <td>{{ r.date }}</td>
              <td>{{ formatTimestamp(r.timestamp) }}</td>
            </tr>
          </tbody>
        </table>
      </section>
    </main>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';

const baseURL = import.meta.env.VITE_API_BASE || '/api';

const groups = ref([]);
const selectedGroupId = ref('');
const fromDate = ref('');
const toDate = ref('');

const messages = ref([]);
const records = ref([]);
const messagesLoading = ref(false);
const recordsLoading = ref(false);
const messagesError = ref('');
const recordsError = ref('');
const statisticsLoading = ref(false);
const statisticsError = ref('');

const canQuery = computed(() => !!selectedGroupId.value && !!fromDate.value && !!toDate.value);

// 设置默认日期范围（最近7天）
function setDefaultDateRange() {
  const end = new Date();
  const start = new Date(end.getTime() - 6 * 24 * 3600 * 1000);
  fromDate.value = start.toISOString().split('T')[0];
  toDate.value = end.toISOString().split('T')[0];
}

// 格式化时间戳
function formatTimestamp(ts) {
  if (!ts) return '-';
  try {
    const d = typeof ts === 'number' ? new Date(ts) : new Date(ts);
    return d.toLocaleString('zh-CN');
  } catch {
    return String(ts);
  }
}

// 加载群组列表
async function loadGroups() {
  try {
    const res = await fetch(`${baseURL}/whatsapp/contacts`);
    const data = await res.json();
    groups.value = data.groups || [];
    if (groups.value.length > 0 && !selectedGroupId.value) {
      selectedGroupId.value = groups.value[0].id;
    }
  } catch (e) {
    console.error('加载群组失败:', e);
  }
}


// 加载消息列表
async function loadMessages() {
  messagesError.value = '';
  messagesLoading.value = true;
  try {
    const params = new URLSearchParams({
      chatId: selectedGroupId.value,
      fromDate: `${fromDate.value}T00:00:00.000Z`,
      toDate: `${toDate.value}T23:59:59.999Z`
    });
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/messages?${params}`);
    if (!res.ok) throw new Error('加载失败');
    const data = await res.json();
    messages.value = Array.isArray(data?.messages) ? data.messages : [];
  } catch (e) {
    messagesError.value = e.message || '加载消息失败';
  } finally {
    messagesLoading.value = false;
  }
}

// 加载打卡记录
async function loadRecords() {
  recordsError.value = '';
  recordsLoading.value = true;
  try {
    const params = new URLSearchParams({
      chatId: selectedGroupId.value,
      fromDate: fromDate.value,
      toDate: toDate.value
    });
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/records?${params}`);
    if (!res.ok) throw new Error('加载失败');
    const data = await res.json();
    records.value = Array.isArray(data?.records) ? data.records : [];
  } catch (e) {
    recordsError.value = e.message || '加载记录失败';
  } finally {
    recordsLoading.value = false;
  }
}

// 触发统计分析
async function triggerStatistics() {
  statisticsError.value = '';
  statisticsLoading.value = true;
  try {
    const res = await fetch(`${baseURL}/statistics-to-channel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupId: selectedGroupId.value })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.message || '统计请求失败');
    }
    // 可选：在这里显示一个成功提示
  } catch (e) {
    statisticsError.value = e.message || '执行统计时出错';
  } finally {
    statisticsLoading.value = false;
  }
}

// 刷新所有数据
async function refreshAll() {
  if (!canQuery.value) return;

  // 1. 先触发批量统计
  await triggerStatistics();

  // 2. 如果统计出错，可以选择不继续刷新
  if (statisticsError.value) {
    // 这里也可以选择即使统计出错也继续刷新列表
    // return;
  }

  // 3. 然后刷新两个列表
  await Promise.all([loadMessages(), loadRecords()]);
}

onMounted(async () => {
  setDefaultDateRange();
  await loadGroups();
  if (canQuery.value) {
    await refreshAll();
  }
});
</script>

<style scoped>
.report-summary-panel {
  padding: 20px;
  max-width: 1400px;
  margin: 0 auto;
}

.panel-header {
  margin-bottom: 20px;
  padding-bottom: 10px;
  border-bottom: 2px solid #3498db;
}

.panel-header h2 {
  margin: 0;
  color: #2c3e50;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: flex-end;
  padding: 15px;
  background: #f8f9fa;
  border-radius: 8px;
  margin-bottom: 20px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 160px;
}

.field label {
  font-size: 13px;
  font-weight: bold;
  color: #2c3e50;
}

.field select,
.field input {
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

.btn-primary,
.btn-secondary {
  padding: 8px 16px;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  font-size: 14px;
  transition: background 0.2s;
}

.btn-primary {
  background: #007bff;
  color: white;
}

.btn-primary:hover:not(:disabled) {
  background: #0056b3;
}

.btn-secondary {
  background: #6c757d;
  color: white;
}

.btn-secondary:hover:not(:disabled) {
  background: #5a6268;
}

button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.content {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
}

@media (max-width: 960px) {
  .content {
    grid-template-columns: 1fr;
  }
}

.messages-section,
.records-section {
  background: white;
  border: 1px solid #e0e0e0;
  border-radius: 8px;
  padding: 15px;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
}

.section-header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid #e0e0e0;
}

.section-header h3 {
  margin: 0;
  color: #2c3e50;
  font-size: 16px;
}

.section-header small {
  color: #6c757d;
  font-size: 12px;
}

.error {
  color: #dc3545;
  padding: 8px;
  background: #f8d7da;
  border-radius: 4px;
  margin-bottom: 10px;
  font-size: 13px;
}

.empty {
  text-align: center;
  color: #6c757d;
  padding: 30px;
  font-style: italic;
}

.message-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 60vh;
  overflow-y: auto;
}

.message-item {
  border: 1px solid #e0e0e0;
  border-radius: 6px;
  padding: 10px;
  background: #fafafa;
}

.msg-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
}

.sender {
  font-weight: bold;
  color: #2c3e50;
  font-size: 13px;
}

.timestamp {
  font-size: 11px;
  color: #6c757d;
}

.msg-content {
  margin: 8px 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 14px;
  color: #333;
}

.keywords {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 6px;
}

.keyword {
  background: #e3f2fd;
  color: #1976d2;
  padding: 2px 8px;
  border-radius: 12px;
  font-size: 11px;
  font-weight: 500;
}

.records-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.records-table th,
.records-table td {
  border: 1px solid #e0e0e0;
  padding: 8px;
  text-align: left;
}

.records-table th {
  background: #f8f9fa;
  font-weight: bold;
  color: #2c3e50;
}

.records-table .jid {
  font-family: monospace;
  font-size: 11px;
  color: #6c757d;
}
</style>
