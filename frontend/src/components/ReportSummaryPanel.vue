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
      <button :disabled="!selectedGroupId || statisticsLoading" @click="checkAndRefresh" class="btn-primary">
        {{ statisticsLoading ? '正在检查...' : '检查' }}
      </button>
      <button :disabled="!selectedGroupId || updateLoading" @click="updateStatistics" class="btn-secondary">
        {{ updateLoading ? '正在更新...' : '更新' }}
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
          <li
            v-for="m in messages"
            :key="m.id"
            class="message-item"
            :class="{ highlight: selectedKey && keyFromMessage(m) === selectedKey }"
            @click="selectedKey = keyFromMessage(m)"
          >
            <div class="msg-header">
              <span class="sender" :title="m.from?.name || m.from?.id">
                {{ m.from?.name || m.from?.id }}
              </span>
              <span class="jid" v-if="m.from?.id" :title="m.from.id">({{ m.from.id }})</span>
              <button
                v-if="m.from?.id"
                class="btn-link"
                title="关联此发送者到读经用户"
                @click.stop="associateSender(m)"
              >关联</button>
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
          <div class="header-actions">
            <small v-if="recordsLoading">加载中...</small>
            <button @click="enableAutoCheckin" class="btn-enable">启用</button>
            <button @click="disableAutoCheckin" class="btn-disable">禁用</button>
          </div>
        </div>
        <div v-if="recordsError" class="error">{{ recordsError }}</div>

        <!-- 打卡记录表格 -->
        <div v-if="!autoRecords.length && !recordsLoading" class="empty">暂无记录</div>
        <table class="records-table" v-if="autoRecords.length">
          <thead>
            <tr>
              <th>用户</th>
              <th>发送者</th>
              <th>日期</th>
              <th>时间</th>
              <th>来源</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="r in autoRecords"
              :key="`${r.whatsappId}-${r.date}`"
              :class="{ highlight: selectedKey && keyFromRecord(r) === selectedKey }"
              @click="selectedKey = keyFromRecord(r)"
            >
              <td>{{ getUserName(r) }}</td>
              <td>{{ getSenderDisplayName(r.whatsappId) || r.whatsappId.split('@')[0] }}</td>
              <td>{{ r.date }}</td>
              <td>{{ formatTimestamp(r.timestamp) }}</td>
              <td>
                <span class="source-badge" :class="getSourceLabel(r).toLowerCase()">
                  {{ getSourceLabel(r) }}
                </span>
              </td>
              <td>
                <button
                  v-if="!isUserAssociated(r)"
                  @click.stop="associateUser(r)"
                  class="associate-btn"
                >
                  关联
                </button>
                <button
                  v-else
                  @click.stop="associateUser(r)"
                  class="associate-btn associated"
                >
                  已关联
                </button>
                <button
                  @click.stop="toggleRecordLock(r)"
                  class="lock-btn"
                  :class="{ locked: r.locked }"
                  :title="r.locked ? '点击解锁' : '点击锁定'"
                >
                  {{ r.locked ? '🔒' : '🔓' }}
                </button>
              </td>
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

const messages = ref([]);
const records = ref([]);
const autoRecords = ref([]); // 自动统计的结果
const messagesLoading = ref(false);
const recordsLoading = ref(false);
const messagesError = ref('');
const recordsError = ref('');
const statisticsLoading = ref(false);
const statisticsError = ref('');
const updateLoading = ref(false);
const lastStatisticsResult = ref(null); // 最后一次统计结果
const selectedKey = ref(''); // 联动高亮键

const canQuery = computed(() => !!selectedGroupId.value);

// 发送者姓名映射表（性能优化：避免重复查找）
const senderNameMap = computed(() => {
  const map = new Map();
  messages.value.forEach(msg => {
    const id = msg?.from?.id;
    if (id && !map.has(id)) {
      map.set(id, msg.from.name || msg.from.pushName || msg.from.notify || id);
    }
  });
  return map;
});

// 唯一发送者列表
const uniqueSenders = computed(() => {
  const senders = new Map();
  messages.value.forEach(msg => {
    const id = msg?.from?.id;
    if (id && !senders.has(id)) {
      const displayName = msg.from.name || msg.from.pushName || msg.from.notify || id;
      const isAssociated = users.value.some(u => u.whatsapp_contact_id === id);
      senders.set(id, { whatsappId: id, displayName, isAssociated });
    }
  });
  return Array.from(senders.values());
});

// 计算属性：比较历史记录和自动统计结果
const matchedRecords = computed(() => {
  // 使用Map加速查找，避免O(n^2)复杂度
  const autoRecordMap = new Map();
  autoRecords.value.forEach(auto => {
    autoRecordMap.set(`${auto.whatsappId}-${auto.date}`, auto);
  });

  const matched = [];
  records.value.forEach(historyRecord => {
    const key = `${historyRecord.whatsappId}-${historyRecord.date}`;
    const autoRecord = autoRecordMap.get(key);
    if (autoRecord) {
      matched.push({...historyRecord, source: 'matched'});
    }
  });
  return matched;
});

const onlyInAutoRecords = computed(() => {
  // 使用Map加速查找，避免O(n^2)复杂度
  const historyRecordMap = new Map();
  records.value.forEach(history => {
    historyRecordMap.set(`${history.whatsappId}-${history.date}`, history);
  });

  return autoRecords.value.filter(autoRecord => {
    const key = `${autoRecord.whatsappId}-${autoRecord.date}`;
    return !historyRecordMap.has(key);
  }).map(record => ({...record, source: 'auto'}));
});

const onlyInHistoryRecords = computed(() => {
  // 使用Map加速查找，避免O(n^2)复杂度
  const autoRecordMap = new Map();
  autoRecords.value.forEach(auto => {
    autoRecordMap.set(`${auto.whatsappId}-${auto.date}`, auto);
  });

  return records.value.filter(historyRecord => {
    const key = `${historyRecord.whatsappId}-${historyRecord.date}`;
    return !autoRecordMap.has(key);
  }).map(record => ({...record, source: 'history'}));
});

const differentRecords = computed(() => {
  // 使用Map加速查找，避免O(n^2)复杂度
  const autoRecordMap = new Map();
  autoRecords.value.forEach(auto => {
    autoRecordMap.set(`${auto.whatsappId}-${auto.date}`, auto);
  });

  // 找出在两个列表中都存在但内容不同的记录
  const different = [];

  records.value.forEach(historyRecord => {
    const key = `${historyRecord.whatsappId}-${historyRecord.date}`;
    const autoRecord = autoRecordMap.get(key);

    // 比较关键字段，如果不同则加入差异列表
    if (autoRecord &&
        (autoRecord.timestamp !== historyRecord.timestamp ||
         autoRecord.content !== historyRecord.content)) {
      different.push({...historyRecord, source: 'different'});
    }
  });

  return different;
});

// 用户列表
const users = ref([]);

// 加载用户列表
async function loadUsers() {
  try {
    const res = await fetch(`${baseURL}/users`);
    if (res.ok) {
      users.value = await res.json();
    } else {
      console.error('加载用户列表失败');
    }
  } catch (e) {
    console.error('加载用户列表失败:', e);
  }
}

// 获取用户名称（从用户关联信息中获取前端用户名称）
function getUserName(record) {
  // 调试：检查users数组和record
  if (users.value.length === 0) {
    console.warn('[getUserName] users数组为空');
  }

  // 通过userId直接查找用户（处理字符串和数字类型不匹配）
  const user = users.value.find(u => String(u.id) === String(record.userId));

  if (!user) {
    console.warn('[getUserName] 找不到用户:', {
      userId: record.userId,
      usersCount: users.value.length,
      firstUserId: users.value[0]?.id
    });
  }

  return user ? user.name : `未知用户(${record.userId})`;
}


// 格式化时间戳
function formatTimestamp(ts) {
  if (!ts) return '-';
  try {
    const d = typeof ts === 'number' ? new Date(ts) : new Date(ts);
    return d.toLocaleTimeString('zh-CN'); // 只显示时间部分
  } catch {
    return String(ts);
  }
}

// 构造联动键
function keyFromRecord(record) {
  const jid = String(record?.whatsappId || '').trim();
  const date = String(record?.date || '').trim();
  return `${jid}-${date}`;
}
function keyFromMessage(m) {
  const jid = String(m?.from?.id || '').trim();
  try {
    const date = new Date(m?.timestamp).toISOString().split('T')[0];
    return `${jid}-${date}`;
  } catch {
    return `${jid}-`;
  }
}

// 获取来源标签
function getSourceLabel(record) {
  const src = String(record.source || '').toLowerCase();
  if (src.includes('proxy')) return '代报';
  if (src.startsWith('whatsapp-auto') || record.autoDetected === true) return '自动';
  if (record.source === 'history' || record.source === 'manual') return '手动';
  if (record.source === 'matched') return '自动';
  if (record.source === 'different') {
    const isInAuto = autoRecords.value.some(auto => auto.whatsappId === record.whatsappId && auto.date === record.date);
    return isInAuto ? '自动' : '手动';
  }
  return record.locked ? '手动' : '自动';
}

// 检查用户是否已关联
function isUserAssociated(record) {
  if (!record.whatsappId) return false;
  const user = users.value.find(u => u.whatsapp_contact_id === record.whatsappId);
  return !!user;
}

// 获取关联的用户信息
function getAssociatedUser(record) {
  if (!record.whatsappId) return null;
  return users.value.find(u => u.whatsapp_contact_id === record.whatsappId);
}

// 从消息列表中根据 whatsappId 查找发送者真实姓名（使用 computed Map 优化性能）
function getSenderDisplayName(whatsappId) {
  return senderNameMap.value.get(whatsappId) || null;
}

// 快速关联
async function quickAssociate(sender) {
  const unassociatedUsers = users.value.filter(u => !u.whatsapp_contact_id);
  if (unassociatedUsers.length === 0) {
    alert('所有用户都已关联');
    return;
  }
  const userName = prompt(`关联 ${sender.displayName} 到哪个用户？\n可选用户：\n${unassociatedUsers.map((u, i) => `${i + 1}. ${u.name}`).join('\n')}\n\n请输入序号：`);
  if (!userName) return;
  const idx = parseInt(userName) - 1;
  if (idx < 0 || idx >= unassociatedUsers.length) {
    alert('无效的序号');
    return;
  }
  const user = unassociatedUsers[idx];
  try {
    const res = await fetch(`${baseURL}/whatsapp/link-contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readingUserId: user.id, whatsappId: sender.whatsappId })
    });
    if (res.ok) {
      await loadUsers();
      alert(`已关联 ${sender.displayName} 到 ${user.name}`);
    }
  } catch (e) {
    alert('关联失败：' + e.message);
  }
}

// 快速取消关联
async function quickUnlink(sender) {
  const user = users.value.find(u => u.whatsapp_contact_id === sender.whatsappId);
  if (!user) return;
  if (!confirm(`确定取消 ${sender.displayName} 与 ${user.name} 的关联？`)) return;
  try {
    const res = await fetch(`${baseURL}/whatsapp/link-contact`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readingUserId: user.id })
    });
    if (res.ok) {
      await loadUsers();
      alert('已取消关联');
    }
  } catch (e) {
    alert('取消关联失败：' + e.message);
  }
}

// 启用自动打卡
async function enableAutoCheckin() {
  try {
    const res = await fetch('/api/auto-checkin/enable', { method: 'POST' })
    const data = await res.json()
    alert(data.message || '自动打卡已启用')
  } catch (e) {
    alert('启用失败：' + (e.message || e))
  }
}

// 禁用自动打卡
async function disableAutoCheckin() {
  try {
    const res = await fetch('/api/auto-checkin/disable', { method: 'POST' })
    const data = await res.json()
    alert(data.message || '自动打卡已禁用')
  } catch (e) {
    alert('禁用失败：' + (e.message || e))
  }
}

// 关联消息发送者到读经用户
async function associateSender(message) {
  try {
    const jid = message?.from?.id;
    if (!jid) {
      alert('无法获取发送者 JID');
      return;
    }

    const unassociatedUsers = users.value.filter(u => !u.whatsapp_contact_id);
    if (unassociatedUsers.length === 0) {
      alert('所有用户都已关联，无法创建新的关联');
      return;
    }

    const modalOverlay = document.createElement('div');
    modalOverlay.className = 'modal-overlay';
    const modalBox = document.createElement('div');
    modalBox.className = 'user-select-modal';
    const titleEl = document.createElement('h3');
    titleEl.textContent = '选择要关联的用户';
    const selectElement = document.createElement('select');
    selectElement.className = 'modal-select';
    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = '请选择用户';
    selectElement.appendChild(defaultOpt);
    for (const u of unassociatedUsers) {
      const opt = document.createElement('option');
      opt.value = u.id;
      opt.textContent = u.name;
      selectElement.appendChild(opt);
    }
    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const confirmBtn = document.createElement('button');
    confirmBtn.className = 'modal-btn modal-btn-confirm';
    confirmBtn.textContent = '确认';
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'modal-btn modal-btn-cancel';
    cancelBtn.textContent = '取消';
    actions.appendChild(confirmBtn);
    actions.appendChild(cancelBtn);
    modalBox.appendChild(titleEl);
    modalBox.appendChild(selectElement);
    modalBox.appendChild(actions);
    modalOverlay.appendChild(modalBox);
    document.body.appendChild(modalOverlay);

    return new Promise((resolve) => {
      confirmBtn.onclick = async () => {
        const userId = selectElement.value;
        if (!userId) {
          alert('请选择一个用户');
          return;
        }
        const user = unassociatedUsers.find(u => u.id === parseInt(userId));
        document.body.removeChild(modalOverlay);
        try {
          const res = await fetch(`${baseURL}/whatsapp/link-contact`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ readingUserId: parseInt(userId), whatsappId: jid })
          });
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || '关联失败');
          }
          alert(`已将 ${user?.name || '用户'} 关联到 ${jid}`);
          await loadUsers();
          resolve();
        } catch (e) {
          console.error('关联发送者失败:', e);
          alert('关联失败：' + (e.message || e));
          resolve();
        }
      };
      cancelBtn.onclick = () => {
        document.body.removeChild(modalOverlay);
        resolve();
      };
    });
  } catch (e) {
    console.error('关联发送者失败:', e);
    alert('关联失败：' + (e.message || e));
  }
}

// 关联用户
async function associateUser(record) {
  if (!record.whatsappId) {
    alert('没有有效的WhatsApp ID');
    return;
  }

  // 检查是否已关联
  const associatedUser = users.value.find(u => u.whatsapp_contact_id === record.whatsappId);

  if (associatedUser) {
    // 如果已关联，提供取消关联选项
    const confirmUnlink = confirm(`WhatsApp ID: ${record.whatsappId} 已关联到用户 "${associatedUser.name}"\n\n是否取消关联？`);
    if (confirmUnlink) {
      try {
        const res = await fetch(`${baseURL}/whatsapp/link-contact`, {
          method: 'DELETE', // 修正：使用 DELETE 方法
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            readingUserId: associatedUser.id
          })
        });

        if (res.ok) {
          const data = await res.json();
          if (data.success) {
            // 更新本地用户列表
            const userIndex = users.value.findIndex(u => u.id === associatedUser.id);
            if (userIndex !== -1) {
              users.value[userIndex].whatsapp_contact_id = null;
            }
            alert(`用户 "${associatedUser.name}" 的关联已取消`);
          } else {
            alert(data.message || '取消关联失败');
          }
        } else {
          const errorData = await res.json();
          alert(errorData.message || '取消关联失败');
        }
      } catch (error) {
        console.error('取消关联失败:', error);
        alert('取消关联失败: ' + error.message);
      }
    }
    return;
  }

  // 如果未关联，提供关联选项
  // 获取所有未关联的用户
  const unassociatedUsers = users.value.filter(u => !u.whatsapp_contact_id);

  if (unassociatedUsers.length === 0) {
    alert('所有用户都已关联，无法创建新的关联');
    return;
  }

  // 创建安全的模态框（避免 innerHTML 注入）
  const modalOverlay = document.createElement('div');
  modalOverlay.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(0,0,0,0.5);
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 10000;
    font-family: Arial, sans-serif;
  `;
  const modalBox = document.createElement('div');
  modalBox.className = 'user-select-modal';
  const titleEl = document.createElement('h3');
  const senderName = getSenderDisplayName(record.whatsappId) || record.whatsappId;
  titleEl.textContent = `关联发送者: ${senderName}`;
  const selectElement = document.createElement('select');
  selectElement.id = 'userSelect';
  const defaultOpt = document.createElement('option');
  defaultOpt.value = '';
  defaultOpt.textContent = '请选择用户';
  selectElement.appendChild(defaultOpt);
  for (const u of unassociatedUsers) {
    const opt = document.createElement('option');
    opt.value = u.id;
    opt.textContent = u.name;
    selectElement.appendChild(opt);
  }
  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const confirmBtn = document.createElement('button');
  confirmBtn.id = 'confirmBtn';
  confirmBtn.textContent = '确认关联';
  const cancelBtn = document.createElement('button');
  cancelBtn.id = 'cancelBtn';
  cancelBtn.textContent = '取消';
  actions.appendChild(confirmBtn);
  actions.appendChild(cancelBtn);
  modalBox.appendChild(titleEl);
  modalBox.appendChild(selectElement);
  modalBox.appendChild(actions);
  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  // 使用具名函数，便于清理事件监听器，避免内存泄漏
  function handleEsc(e) {
    if (e.key === 'Escape') {
      closeModal();
    }
  }

  function removeListeners() {
    try {
      confirmBtn.removeEventListener('click', handleConfirm);
      cancelBtn.removeEventListener('click', closeModal);
      modalOverlay.removeEventListener('click', onOverlayClick);
      document.removeEventListener('keydown', handleEsc);
    } catch (_) {}
  }

  function onOverlayClick(e) {
    if (e.target === modalOverlay) {
      closeModal();
    }
  }

  function closeModal() {
    removeListeners();
    if (modalOverlay.parentNode) {
      modalOverlay.parentNode.removeChild(modalOverlay);
    }
  }

  const handleConfirm = async () => {
    const selectedUserId = selectElement.value;
    if (!selectedUserId) {
      alert('请选择一个用户');
      return;
    }

    // 查找选中的用户
    const user = unassociatedUsers.find(u => String(u.id) === String(selectedUserId));
    if (!user) {
      alert('未找到匹配的用户');
      return;
    }

    try {
      // 调用API关联用户
      const res = await fetch(`${baseURL}/whatsapp/link-contact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          readingUserId: user.id,
          whatsappId: record.whatsappId
        })
      });

      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          // 更新本地用户列表
          const userIndex = users.value.findIndex(u => u.id === user.id);
          if (userIndex !== -1) {
            users.value[userIndex].whatsapp_contact_id = record.whatsappId;
          }
          alert(`用户 "${user.name}" 已成功关联到 WhatsApp ID: ${record.whatsappId}`);
        } else {
          alert(data.message || '关联失败');
        }
      } else {
        const errorData = await res.json();
        alert(errorData.message || '关联失败');
      }
    } catch (error) {
      console.error('关联用户失败:', error);
      alert('关联失败: ' + error.message);
    } finally {
      closeModal();
    }
  };

  // 添加事件监听器
  confirmBtn.addEventListener('click', handleConfirm);
  cancelBtn.addEventListener('click', closeModal);

  // 点击背景关闭模态框
  modalOverlay.addEventListener('click', onOverlayClick);

  // ESC键关闭模态框
  document.addEventListener('keydown', handleEsc);

  // 不再使用已废弃的 DOMNodeRemoved 事件，统一在 closeModal 中做清理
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
      chatId: selectedGroupId.value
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
    const params = new URLSearchParams();
    if (selectedGroupId.value) params.set('chatId', selectedGroupId.value);
    params.set('sourceType', 'manual');
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/records?${params.toString()}`);
    if (!res.ok) throw new Error('加载失败');
    const data = await res.json();
    // 初始化锁定状态
    const recordsWithLock = Array.isArray(data?.records) ? data.records.map(r => ({ ...r, locked: r.locked || false })) : [];
    records.value = recordsWithLock;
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
    const finalGroupId = selectedGroupId.value || import.meta.env.VITE_STATS_GROUP_ID || import.meta.env.VITE_WHATSAPP_STATS_GROUP_ID || '';
    if (!finalGroupId) {
      throw new Error('请先选择群组或配置默认群组ID');
    }
    const res = await fetch(`${baseURL}/statistics-to-channel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupId: finalGroupId })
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

// 检查并刷新数据（自动统计）
async function checkAndRefresh() {
  if (!canQuery.value) return;

  // 1. 先触发批量统计
  await triggerStatistics();

  // 2. 如果统计出错，可以选择不继续刷新
  if (statisticsError.value) {
    // 这里也可以选择即使统计出错也继续刷新列表
    // return;
  }

  // 3. 然后刷新消息列表
  await loadMessages();

  // 4. 加载自动统计的打卡记录
  await loadAutoRecords();
}

// 切换记录锁定状态
async function toggleRecordLock(record) {
  try {
    // 本地更新锁定状态
    record.locked = !record.locked;

    // 发送API请求更新服务器上的锁定状态
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/toggle-lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        groupId: selectedGroupId.value,
        whatsappId: record.whatsappId,
        date: record.date,
        locked: record.locked
      })
    });

    if (!res.ok) {
      // 如果API请求失败，回滚本地更改
      record.locked = !record.locked;
      throw new Error('更新锁定状态失败');
    }

    const data = await res.json();
    if (!data.success) {
      // 如果API返回失败，回滚本地更改
      record.locked = !record.locked;
      throw new Error(data.message || '更新锁定状态失败');
    }

    // 成功更新锁定状态
    console.log(`记录锁定状态已更新: ${record.whatsappId} - ${record.locked ? '已锁定' : '已解锁'}`);
  } catch (error) {
    console.error('切换记录锁定状态失败:', error);
    alert('更新锁定状态失败: ' + error.message);
  }
}

// 加载自动统计的打卡记录
async function loadAutoRecords() {
  recordsError.value = '';
  recordsLoading.value = true;
  try {
    const params = new URLSearchParams();
    if (selectedGroupId.value) params.set('chatId', selectedGroupId.value);
    params.set('sourceType', 'auto');
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/records?${params.toString()}`);
    if (!res.ok) throw new Error('加载失败');
    const data = await res.json();
    // 初始化锁定状态
    const recordsWithLock = Array.isArray(data?.records) ? data.records.map(r => ({ ...r, locked: r.locked || false })) : [];
    autoRecords.value = recordsWithLock;
    lastStatisticsResult.value = [...autoRecords.value]; // 保存最后一次统计结果
  } catch (e) {
    recordsError.value = e.message || '加载自动统计记录失败';
  } finally {
    recordsLoading.value = false;
  }
}

// 更新统计（将自动统计结果写入最终统计报告）
async function updateStatistics() {
  if (!lastStatisticsResult.value) {
    alert('请先执行检查以获取最新统计结果');
    return;
  }

  if (!confirm('确定要更新统计结果吗？这将覆盖当前的打卡记录。')) {
    return;
  }

  updateLoading.value = true;
  try {
    // 这里调用API将统计结果保存到最终报告中
    // 使用当前日期作为fromDate和toDate，或者根据需要调整日期范围
    const today = new Date().toISOString().split('T')[0];
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/update-records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        groupId: selectedGroupId.value,
        fromDate: today,  // 添加fromDate参数
        toDate: today,    // 添加toDate参数
        records: lastStatisticsResult.value
      })
    });

    if (res.ok) {
      const data = await res.json();
      if (data.success) {
        // 更新手动记录为最新结果
        records.value = [...lastStatisticsResult.value];
        alert('统计结果已更新！');
      } else {
        alert(data.message || '更新失败');
      }
    } else {
      alert('更新失败');
    }
  } catch (e) {
    console.error('更新统计结果失败:', e);
    alert('更新失败：' + e.message);
  } finally {
    updateLoading.value = false;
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
  await loadUsers(); // 先加载用户列表
  await loadGroups();
  if (canQuery.value) {
    await loadRecords(); // 加载历史记录
    await checkAndRefresh(); // 检查并加载自动统计结果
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
  justify-content: space-between;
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

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.btn-enable, .btn-disable {
  padding: 6px 16px;
  border: none;
  border-radius: 4px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-enable {
  background: #28a745;
  color: white;
}

.btn-enable:hover {
  background: #218838;
  transform: translateY(-1px);
  box-shadow: 0 2px 4px rgba(40, 167, 69, 0.3);
}

.btn-disable {
  background: #dc3545;
  color: white;
}

.btn-disable:hover {
  background: #c82333;
  transform: translateY(-1px);
  box-shadow: 0 2px 4px rgba(220, 53, 69, 0.3);
}

/* 对话框样式 */
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(4px);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 10000;
  animation: fadeIn 0.2s ease-out;
}

@keyframes fadeIn {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.user-select-modal {
  background: white;
  border-radius: 12px;
  padding: 24px;
  min-width: 400px;
  max-width: 90vw;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
  animation: slideUp 0.3s ease-out;
}

@keyframes slideUp {
  from {
    transform: translateY(20px);
    opacity: 0;
  }
  to {
    transform: translateY(0);
    opacity: 1;
  }
}

.user-select-modal h3 {
  margin: 0 0 20px 0;
  color: #2c3e50;
  font-size: 18px;
  font-weight: 600;
}

.modal-select {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid #ddd;
  border-radius: 6px;
  font-size: 14px;
  margin-bottom: 20px;
  transition: border-color 0.2s;
}

.modal-select:focus {
  outline: none;
  border-color: #007bff;
  box-shadow: 0 0 0 3px rgba(0, 123, 255, 0.1);
}

.modal-actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
}

.modal-btn {
  padding: 8px 20px;
  border: none;
  border-radius: 6px;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
}

.modal-btn-confirm {
  background: #007bff;
  color: white;
}

.modal-btn-confirm:hover {
  background: #0056b3;
  transform: translateY(-1px);
  box-shadow: 0 2px 8px rgba(0, 123, 255, 0.3);
}

.modal-btn-cancel {
  background: #6c757d;
  color: white;
}

.modal-btn-cancel:hover {
  background: #5a6268;
  transform: translateY(-1px);
  box-shadow: 0 2px 8px rgba(108, 117, 125, 0.3);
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
  cursor: pointer;
  transition: all 0.2s;
}

.message-item:hover {
  background: #f0f0f0;
}

.highlight {
  outline: 2px solid #ff9800;
  box-shadow: 0 0 0 2px rgba(255,152,0,0.2);
  background: #fff8e1 !important;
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

.jid {
  font-family: monospace;
  font-size: 11px;
  color: #6c757d;
  background: #f8f9fa;
  padding: 1px 4px;
  border-radius: 3px;
  margin: 0 5px;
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

.associated-user {
  display: inline-block;
  margin-left: 8px;
  padding: 1px 6px;
  background: #e8f5e9;
  color: #2e7d32;
  border-radius: 10px;
  font-size: 10px;
  font-weight: bold;
}

/* 比较统计卡片 */
.comparison-stats {
  display: flex;
  gap: 10px;
  margin-bottom: 20px;
  flex-wrap: wrap;
}

.stat-card {
  flex: 1;
  min-width: 100px;
  padding: 12px;
  border-radius: 8px;
  text-align: center;
  background: #f8f9fa;
  border: 1px solid #e9ecef;
}

.stat-card.total { background: #e3f2fd; border-color: #bbdefb; }
.stat-card.matched { background: #e8f5e9; border-color: #c8e6c9; }
.stat-card.different { background: #fff3e0; border-color: #ffe0b2; }
.stat-card.only-in-auto { background: #f3e5f5; border-color: #e1bee7; }
.stat-card.only-in-history { background: #e0f2f1; border-color: #b2dfdb; }

.stat-card .label {
  display: block;
  font-size: 12px;
  color: #6c757d;
  margin-bottom: 4px;
}

.stat-card .value {
  display: block;
  font-size: 18px;
  font-weight: bold;
  color: #2c3e50;
}

.stat-card .desc {
  display: block;
  font-size: 10px;
  color: #6c757d;
  margin-top: 4px;
}

.lock-btn {
  background: #f8f9fa;
  border: 1px solid #dee2e6;
  border-radius: 4px;
  padding: 2px 6px;
  cursor: pointer;
  font-size: 14px;
  transition: all 0.2s;
}

.lock-btn:hover {
  background: #e9ecef;
  border-color: #adb5bd;
}

.lock-btn.locked {
  background: #e3f2fd;
  border-color: #2196f3;
  color: #1976d2;
}

/* 关联按钮 */
.associate-btn {
  background: #f8f9fa;
  border: 1px solid #dee2e6;
  border-radius: 3px;
  padding: 2px 6px;
  cursor: pointer;
  font-size: 11px;
  transition: all 0.2s;
  min-width: 45px;
  text-align: center;
  margin-right: 4px;
}

.associate-btn:hover:not(:disabled) {
  background: #e9ecef;
  border-color: #adb5bd;
}

.associate-btn.associated {
  background: #e8f5e9;
  border-color: #4caf50;
  color: #2e7d32;
}

.associate-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 用户选择模态框 */
.user-select-modal {
  background: white;
  padding: 20px;
  border-radius: 8px;
  min-width: 300px;
  max-width: 400px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
}

.user-select-modal h3 {
  margin: 0 0 15px 0;
  color: #2c3e50;
  font-size: 16px;
}

.user-select-modal select {
  width: 100%;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
  margin-bottom: 15px;
}

.modal-actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
}

.modal-actions button {
  padding: 8px 16px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 14px;
}

.modal-actions button#confirmBtn {
  background: #007bff;
  color: white;
}

.modal-actions button#confirmBtn:hover {
  background: #0056b3;
}

.modal-actions button#cancelBtn {
  background: #6c757d;
  color: white;
}

.modal-actions button#cancelBtn:hover {
  background: #545b62;
}

/* 比较表格容器 */
.comparison-table-container {
  overflow-x: auto;
}

.comparison-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  margin-top: 10px;
}

.comparison-table th,
.comparison-table td {
  border: 1px solid #e0e0e0;
  padding: 8px;
  text-align: left;
}

.comparison-table th {
  background: #f8f9fa;
  font-weight: bold;
  color: #2c3e50;
  position: sticky;
  top: 0;
}

/* 不同类型记录的行样式 */
.matched-record {
  background-color: #e8f5e9;
}

.only-auto-record {
  background-color: #e3f2fd;
}

.only-history-record {
  background-color: #fff3e0;
}

.different-record {
  background-color: #ffebee;
}

/* 状态徽章 */
.status-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 12px;
  font-size: 11px;
  font-weight: bold;
}

.status-badge.matched {
  background: #4caf50;
  color: white;
}

.status-badge.only-auto {
  background: #2196f3;
  color: white;
}

.status-badge.only-history {
  background: #ff9800;
  color: white;
}

.status-badge.different {
  background: #f44336;
  color: white;
}

/* 发送者关联管理列表 */
.mapping-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 15px;
  padding: 10px;
  background: #f8f9fa;
  border-radius: 6px;
}

.mapping-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
  background: white;
  border-radius: 4px;
  border: 1px solid #e0e0e0;
}

.user-name {
  flex: 1;
  font-weight: 500;
  color: #2c3e50;
}

.mapping-status {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 12px;
  background: #fff3cd;
  color: #856404;
}

.mapping-status.mapped {
  background: #d4edda;
  color: #155724;
}

.link-btn,
.unlink-btn {
  padding: 4px 12px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  transition: all 0.2s;
}

.link-btn {
  background: #007bff;
  color: white;
}

.link-btn:hover {
  background: #0056b3;
}

.unlink-btn {
  background: #6c757d;
  color: white;
}

.unlink-btn:hover {
  background: #545b62;
}

/* 来源徽章 */
.source-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 12px;
  font-size: 11px;
  font-weight: bold;
}

.source-badge.自动 {
  background: #e3f2fd;
  color: #1976d2;
}

.source-badge.手动 {
  background: #fff3e0;
  color: #f57c00;
}

.source-badge.代报 {
  background: #f3e5f5;
  color: #7b1fa2;
}

/* 响应式设计 */
@media (max-width: 768px) {
  .comparison-stats {
    flex-direction: column;
  }

  .comparison-table {
    font-size: 12px;
  }

  .comparison-table th,
  .comparison-table td {
    padding: 5px;
  }

  .mapping-item {
    flex-wrap: wrap;
  }
}
</style>
