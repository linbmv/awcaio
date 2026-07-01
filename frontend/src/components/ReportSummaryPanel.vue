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
      <button :disabled="!selectedGroupId || checkLoading" @click="checkAndRefresh" class="btn-primary">
        {{ checkLoading ? '正在检查...' : '检查' }}
      </button>
      <button @click="auditCheckins" class="btn-secondary" :disabled="auditLoading">
        {{ auditLoading ? '审核中...' : '🔍 审核打卡' }}
      </button>
      <button @click="showKeywordsModal = true" class="btn-secondary">⚙️ 关键词</button>
    </section>

    <!-- 关键词管理模态框 -->
    <div v-if="showKeywordsModal" class="modal-overlay" @click="closeKeywordsModal">
      <div class="modal-content keywords-modal" @click.stop>
        <h3 class="modal-header">⚙️ 关键词管理</h3>
        <div class="keywords-editor">
          <div v-for="(kw, idx) in editingKeywords" :key="idx" class="keyword-row">
            <input v-model="editingKeywords[idx]" placeholder="输入关键词" class="keyword-input" />
            <button @click="removeKeyword(idx)" class="btn-remove">✕</button>
          </div>
          <button @click="addKeyword" class="btn-add">+ 添加关键词</button>
        </div>
        <div class="modal-actions">
          <button @click="saveKeywords" class="btn-primary">保存</button>
          <button @click="closeKeywordsModal" class="btn-secondary">取消</button>
        </div>
      </div>
    </div>

    <div v-if="statisticsError" class="error" style="margin-bottom: 20px;">{{ statisticsError }}</div>

    <!-- 审核结果模态框 -->
    <div v-if="showAuditModal" class="modal-overlay" @click="showAuditModal = false">
      <div class="modal-content audit-modal" @click.stop>
        <h3 class="modal-header">🔍 打卡审核结果</h3>
        <div v-if="auditResult" class="audit-content">
          <div class="audit-stats">
            <div class="stat-item">
              <span class="label">总消息数：</span>
              <span class="value">{{ auditResult.stats?.totalMessages }}</span>
            </div>
            <div class="stat-item">
              <span class="label">包含关键词：</span>
              <span class="value">{{ auditResult.stats?.messagesWithKeyword }}</span>
            </div>
            <div class="stat-item">
              <span class="label">已有打卡记录：</span>
              <span class="value valid">{{ auditResult.stats?.hasCheckin }}</span>
            </div>
            <div class="stat-item">
              <span class="label">缺少打卡记录：</span>
              <span class="value error">{{ auditResult.stats?.missingCheckin }}</span>
            </div>
          </div>
          <div v-if="auditResult.issues?.length" class="audit-issues">
            <h4>问题列表（{{ auditResult.issues.length }} 个）：</h4>
            <ul class="issue-list">
              <li v-for="(issue, idx) in auditResult.issues" :key="idx" class="issue-item">
                <span class="issue-type">{{ issue.type }}</span>
                <span class="issue-message">{{ issue.message }}</span>
                <div class="issue-details">
                  <div><strong>发送者：</strong>{{ issue.details?.sender || '未知' }}</div>
                  <div v-if="issue.details?.userName"><strong>用户：</strong>{{ issue.details.userName }}</div>
                  <div><strong>日期：</strong>{{ issue.details?.date }}</div>
                  <div><strong>消息：</strong>{{ issue.details?.content }}</div>
                  <div><strong>时间：</strong>{{ formatTimestamp(issue.details?.timestamp) }}</div>
                </div>
              </li>
            </ul>
          </div>
          <div v-else class="no-issues">✅ 没有发现问题</div>
          <div v-if="auditResult?.fixed !== undefined" class="fix-result">
            ✅ 已自动修复 {{ auditResult.fixed }} 条记录
          </div>
        </div>
        <div class="modal-actions">
          <button
            v-if="auditResult?.stats?.missingCheckin > 0 && auditResult?.fixed === undefined"
            @click="fixMissingCheckins"
            class="btn-primary"
            :disabled="fixLoading"
          >
            {{ fixLoading ? '修复中...' : '🔧 自动修复' }}
          </button>
          <button @click="showAuditModal = false" class="btn-secondary">关闭</button>
        </div>
      </div>
    </div>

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

    </main>

    <!-- 用户关联管理 -->
    <section class="user-link-section">
      <div class="section-header-collapsible" @click="toggleUserLinkSection">
        <h3>👤 用户关联管理</h3>
        <span class="collapse-icon">{{ showUserLinkSection ? '▼' : '▶' }}</span>
      </div>
      <div v-show="showUserLinkSection">
        <div class="user-link-toolbar">
          <button @click="loadUsersForLinking" class="btn-secondary" :disabled="linkUsersLoading">
            {{ linkUsersLoading ? '加载中...' : '🔄 刷新用户列表' }}
          </button>
        </div>
        <div v-if="linkUsersError" class="error">{{ linkUsersError }}</div>
        <div v-if="!linkUsers.length && !linkUsersLoading" class="empty">暂无用户数据</div>
        <div v-else class="user-link-list">
          <div v-for="user in linkUsers" :key="user.id" class="user-link-item">
            <div class="user-info">
              <div class="user-name">
                <strong>{{ user.name }}</strong>
                <span v-if="user.whatsapp_contact_id" class="badge linked">✓ 已关联</span>
                <span v-else class="badge unlinked">未关联</span>
              </div>
              <div v-if="user.whatsapp_contact_id" class="user-contact">
                <span class="contact-label">WhatsApp:</span>
                <span class="contact-value">{{ user.whatsapp_contact_id }}</span>
              </div>
            </div>
            <div class="user-actions">
              <button
                v-if="!user.whatsapp_contact_id"
                @click="openLinkModal(user)"
                class="link-btn"
              >
                关联联系人
              </button>
              <button
                v-else
                @click="unlinkUserContact(user)"
                class="unlink-btn"
              >
                取消关联
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 设备管理 -->
    <section class="device-section">
      <h3>🔐 设备管理</h3>
      <div v-if="devicesLoading" class="loading">加载中...</div>
      <div v-else-if="devicesError" class="error">{{ devicesError }}</div>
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
              <span>{{ formatDeviceTime(device.lastSeen) }}</span>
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
    </section>

    <!-- 用户关联模态框 -->
    <div v-if="showMappingModal" class="modal-overlay" @click="closeMappingModal">
      <div ref="mappingModalRef" class="modal-content resizable" @click.stop @keydown.esc="closeMappingModal" tabindex="-1">
        <h3 class="modal-header" v-if="selectedUser">关联读经用户: {{ selectedUser.name }}</h3>
        <h3 class="modal-header" v-else-if="pendingWhatsappId">选择要关联的用户</h3>

        <!-- 从用户选择联系人 -->
        <div v-if="selectedUser">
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
        </div>

        <!-- 从消息选择用户 -->
        <div v-else-if="pendingWhatsappId">
          <div class="mapping-list">
            <div v-for="user in users.filter(u => !u.whatsapp_contact_id)" :key="user.id" class="mapping-item">
              <span class="user-name">{{ user.name }}</span>
              <button @click="linkUser(user.id, pendingWhatsappId)" class="link-btn">
                关联
              </button>
            </div>
          </div>
        </div>

        <button @click="closeMappingModal" class="close-btn">关闭</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, watch, onBeforeUnmount, nextTick } from 'vue';
import { getAuthHeaders } from '../services/api';

const baseURL = import.meta.env.VITE_API_BASE || '/api';

const groups = ref([]);
const selectedGroupId = ref('');
const hasInitialized = ref(false);

const messages = ref([]);
const records = ref([]);
const autoRecords = ref([]); // 自动统计的结果
const messagesLoading = ref(false);
const recordsLoading = ref(false);
const messagesError = ref('');
const recordsError = ref('');
const statisticsLoading = ref(false);
const statisticsError = ref('');
const checkLoading = ref(false);
const selectedKey = ref(''); // 联动高亮键

// 关键词管理相关
const showKeywordsModal = ref(false);
const editingKeywords = ref([]);

// 联系人管理相关
const showMappingModal = ref(false);
const selectedUser = ref(null);
const pendingWhatsappId = ref(null); // 待关联的WhatsApp ID
const contactSearch = ref('');
const contacts = ref([]);
const mappingModalRef = ref(null);
let resizeObserver = null;
let saveTimeout = null;

// 审核相关
const showAuditModal = ref(false);
const auditLoading = ref(false);
const auditResult = ref(null);
const fixLoading = ref(false);

// 设备管理相关
const devices = ref([]);
const devicesLoading = ref(false);
const devicesError = ref('');

// 用户关联管理相关
const linkUsers = ref([]);
const linkUsersLoading = ref(false);
const linkUsersError = ref('');
const showUserLinkSection = ref(false); // 默认折叠

const canQuery = computed(() => !!selectedGroupId.value);

const filteredContacts = computed(() => {
  if (!contactSearch.value) return contacts.value;
  const searchTerm = contactSearch.value.toLowerCase();
  return contacts.value.filter(contact =>
    contact.notify?.toLowerCase().includes(searchTerm) ||
    contact.pushname?.toLowerCase().includes(searchTerm) ||
    contact.name?.toLowerCase().includes(searchTerm) ||
    contact.waid?.toLowerCase().includes(searchTerm) ||
    contact.jid?.toLowerCase().includes(searchTerm)
  );
});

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



// 用户列表
const users = ref([]);

// 加载用户列表
async function loadUsers() {
  try {
    const res = await fetch(`${baseURL}/users`, {
      headers: getAuthHeaders()
    });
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


// 从消息列表中根据 whatsappId 查找发送者真实姓名（使用 computed Map 优化性能）
function getSenderDisplayName(whatsappId) {
  return senderNameMap.value.get(whatsappId) || null;
}

// 联系人管理函数
function openMappingModal(user) {
  selectedUser.value = user;
  showMappingModal.value = true;
  loadContacts();

  nextTick(() => {
    const modal = mappingModalRef.value;
    if (!modal) return;

    // 恢复保存的尺寸（限制在视口范围内）
    const saved = localStorage.getItem('mappingModalSize');
    if (saved) {
      try {
        const { width, height } = JSON.parse(saved);
        const maxWidth = window.innerWidth * 0.9;
        const maxHeight = window.innerHeight * 0.9;

        if (width) modal.style.width = Math.min(parseInt(width), maxWidth) + 'px';
        if (height) modal.style.height = Math.min(parseInt(height), maxHeight) + 'px';
      } catch (e) {
        console.error('恢复模态框尺寸失败:', e);
      }
    }

    // 监听尺寸变化（防抖）
    resizeObserver = new ResizeObserver(() => {
      if (saveTimeout) clearTimeout(saveTimeout);
      saveTimeout = setTimeout(() => {
        saveModalSize(modal);
      }, 300);
    });
    resizeObserver.observe(modal);

    // 聚焦模态框以接收键盘事件
    modal.focus();
  });
}

function closeMappingModal() {
  // 清理observer
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  if (saveTimeout) {
    clearTimeout(saveTimeout);
    saveTimeout = null;
  }

  // 保存最终尺寸
  if (mappingModalRef.value) {
    saveModalSize(mappingModalRef.value);
  }

  showMappingModal.value = false;
  selectedUser.value = null;
  pendingWhatsappId.value = null;
  contactSearch.value = '';
}

function saveModalSize(modal) {
  const rect = modal.getBoundingClientRect();
  localStorage.setItem('mappingModalSize', JSON.stringify({
    width: rect.width + 'px',
    height: rect.height + 'px'
  }));
}

// 组件卸载时清理
onBeforeUnmount(() => {
  if (resizeObserver) {
    resizeObserver.disconnect();
  }
  if (saveTimeout) {
    clearTimeout(saveTimeout);
  }
});

// 拖动功能已禁用 - 模态框居中固定
// function startDrag(e) {
//   // 模态框现在居中固定，不允许拖动
//   return;
// }

async function loadContacts() {
  try {
    const res = await fetch(`${baseURL}/whatsapp/contacts`, {
      headers: getAuthHeaders()
    });
    const result = await res.json();
    contacts.value = result.contacts || [];
  } catch (e) {
    console.error('加载联系人失败:', e);
  }
}

async function linkUser(userId, whatsappContactId) {
  try {
    // JID校验 - 允许个人用户JID、群组JID和LID
    const valid = /^[0-9]{6,20}@s\.whatsapp\.net$/.test(whatsappContactId) ||
                  /^[0-9]{6,20}@c\.us$/.test(whatsappContactId) ||
                  /^[0-9-]{6,30}@g\.us$/.test(whatsappContactId) ||
                  /^[0-9-]{6,30}@lid$/.test(whatsappContactId);
    if (!valid) {
      alert('无效的WhatsApp JID格式，支持的格式：\n' +
            '- 个人用户：@s.whatsapp.net 或 @c.us\n' +
            '- 群组：@g.us\n' +
            '- LID：@lid');
      return;
    }
    const res = await fetch(`${baseURL}/whatsapp/link-contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({
        readingUserId: userId,
        whatsappId: whatsappContactId
      })
    });

    if (res.ok) {
      const result = await res.json();
      const user = users.value.find(u => u.id === userId);
      if (user) {
        user.whatsapp_contact_id = whatsappContactId;
      }
      closeMappingModal();
      alert(result.message || '关联成功！');
    }
  } catch (e) {
    console.error('关联失败:', e);
    alert('关联失败，请重试');
  }
}

async function unlinkUser(userId) {
  try {
    const res = await fetch(`${baseURL}/whatsapp/link-contact`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({
        readingUserId: userId
      })
    });

    if (res.ok) {
      const user = users.value.find(u => u.id === userId);
      if (user) {
        user.whatsapp_contact_id = null;
      }
      alert('已取消关联');
    }
  } catch (e) {
    console.error('取消关联失败:', e);
  }
}





// 关联消息发送者到读经用户
function associateSender(message) {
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

  // 使用统一的模态框
  pendingWhatsappId.value = jid;
  openMappingModal(null);
}

// 审核打卡记录
async function auditCheckins() {
  auditLoading.value = true;
  try {
    const res = await fetch(`${baseURL}/audit-checkins`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ days: 7 })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.success === false) {
      throw new Error(data?.message || '审核接口请求失败');
    }
    auditResult.value = data;
    showAuditModal.value = true;
  } catch (error) {
    console.error('审核失败:', error);
    alert('审核失败: ' + error.message);
  } finally {
    auditLoading.value = false;
  }
}

async function fixMissingCheckins() {
  fixLoading.value = true;
  try {
    const res = await fetch(`${baseURL}/audit-checkins`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ days: 7, autoFix: true })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.success === false) {
      throw new Error(data?.message || '修复失败');
    }
    auditResult.value = data;
    alert(`✅ 成功修复 ${data.fixed} 条记录`);
  } catch (error) {
    console.error('修复失败:', error);
    alert('修复失败: ' + error.message);
  } finally {
    fixLoading.value = false;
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
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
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
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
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
    const res = await fetch(`${baseURL}/whatsapp/contacts`, {
      headers: getAuthHeaders()
    });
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
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/messages?${params}`, {
      headers: getAuthHeaders()
    });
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
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/records?${params.toString()}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('加载失败');
    const data = await res.json();

    // 计算昨天和今天的日期
    const today = new Date().toISOString().split('T')[0];
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    // 过滤只保留昨天和今天的记录
    const recordsWithLock = Array.isArray(data?.records)
      ? data.records
          .filter(r => r.date === today || r.date === yesterday)
          .map(r => ({ ...r, locked: r.locked || false }))
      : [];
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
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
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
  if (!canQuery.value || checkLoading.value) return;
  checkLoading.value = true;
  try {
    await Promise.all([loadMessages(), loadAutoRecords(), loadRecords()]);
  } finally {
    checkLoading.value = false;
  }
}

// 切换记录锁定状态
async function toggleRecordLock(record) {
  try {
    // 本地更新锁定状态
    record.locked = !record.locked;

    // 发送API请求更新服务器上的锁定状态
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/toggle-lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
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
    const res = await fetch(`${baseURL}/whatsapp/auto-checkin/records?${params.toString()}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('加载失败');
    const data = await res.json();
    // 初始化锁定状态
    const recordsWithLock = Array.isArray(data?.records) ? data.records.map(r => ({ ...r, locked: r.locked || false })) : [];
    autoRecords.value = recordsWithLock;
  } catch (e) {
    recordsError.value = e.message || '加载自动统计记录失败';
  } finally {
    recordsLoading.value = false;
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

// 关键词管理函数
const currentConfig = ref(null); // 保存完整配置

async function loadKeywords() {
  // 硬编码的预置关键词
  const defaultKeywords = [
    '读经完成',
    '日读经完成',
    '天读经完成',
    '补读完成',
    '天补读完成',
    '日补读完成'
  ];

  try {
    const res = await fetch(`${baseURL}/reading-report-config`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      throw new Error('加载关键词失败');
    }
    const config = await res.json();
    currentConfig.value = config; // 保存完整配置
    // 合并预置关键词和用户自定义关键词
    const userKeywords = config.keywords || [];
    const allKeywords = [...new Set([...defaultKeywords, ...userKeywords])];
    editingKeywords.value = allKeywords;
  } catch (e) {
    console.error('加载关键词失败:', e);
    // 失败时使用预置关键词
    editingKeywords.value = [...defaultKeywords];
  }
}

function addKeyword() {
  editingKeywords.value.push('');
}

function removeKeyword(idx) {
  editingKeywords.value.splice(idx, 1);
}

async function saveKeywords() {
  try {
    const filtered = editingKeywords.value.filter(k => k.trim());

    // 合并现有配置，只更新 keywords 字段
    const updatedConfig = {
      ...(currentConfig.value || {}),
      keywords: filtered
    };

    const res = await fetch(`${baseURL}/reading-report-config`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify(updatedConfig)
    });
    if (res.ok) {
      alert('关键词已保存');
      closeKeywordsModal();
    } else {
      alert('保存失败');
    }
  } catch (e) {
    console.error('保存关键词失败:', e);
    alert('保存失败: ' + e.message);
  }
}

function closeKeywordsModal() {
  showKeywordsModal.value = false;
}

// 设备管理函数
async function loadDevices() {
  devicesLoading.value = true;
  devicesError.value = '';
  try {
    const res = await fetch(`${baseURL}/auth/devices`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('加载失败');
    const data = await res.json();
    devices.value = data.devices || [];
  } catch (err) {
    devicesError.value = err.message;
  } finally {
    devicesLoading.value = false;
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

function formatDeviceTime(isoString) {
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

// 用户关联管理函数
function toggleUserLinkSection() {
  showUserLinkSection.value = !showUserLinkSection.value;
}

async function loadUsersForLinking() {
  linkUsersLoading.value = true;
  linkUsersError.value = '';
  try {
    const res = await fetch(`${baseURL}/users`, {
      headers: getAuthHeaders()
    });
    if (res.ok) {
      const data = await res.json();
      linkUsers.value = data.users || [];
    } else {
      linkUsersError.value = '加载用户列表失败';
    }
  } catch (error) {
    console.error('加载用户列表失败:', error);
    linkUsersError.value = '加载失败: ' + error.message;
  } finally {
    linkUsersLoading.value = false;
  }
}

async function openLinkModal(user) {
  selectedUser.value = user;
  showMappingModal.value = true;
  await loadContacts();
}

async function unlinkUserContact(user) {
  if (!confirm(`确定要取消 "${user.name}" 与 WhatsApp 的关联吗？`)) {
    return;
  }

  try {
    const res = await fetch(`${baseURL}/whatsapp/link-contact`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ readingUserId: user.id })
    });

    if (res.ok) {
      alert(`已取消 "${user.name}" 的关联`);
      await loadUsersForLinking();
    } else {
      const error = await res.json();
      alert(error.error || '取消关联失败');
    }
  } catch (error) {
    console.error('取消关联失败:', error);
    alert('取消关联失败: ' + error.message);
  }
}

onMounted(async () => {
  await loadUsers(); // 先加载用户列表
  await loadGroups();
  await loadKeywords(); // 加载关键词
  await loadDevices(); // 加载设备列表
  await loadUsersForLinking(); // 加载用户关联列表
  if (canQuery.value) {
    await checkAndRefresh(); // 检查并加载自动统计结果
    await loadRecords(); // 加载打卡记录
  }
  hasInitialized.value = true; // 标记初始化完成
});

// 监听群组选择变化，自动加载数据
watch(selectedGroupId, async (newGroupId) => {
  if (!hasInitialized.value) return; // 初始化阶段跳过，避免重复加载
  if (newGroupId) {
    // 群组改变时自动加载消息和记录数据
    await Promise.all([
      loadMessages(),
      loadAutoRecords(),
      loadRecords()
    ]);
  }
}, { immediate: false });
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

/* 联系人模块样式 */
.section {
  background: white;
  border: 1px solid #e0e0e0;
  border-radius: 8px;
  padding: 15px;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
  margin-bottom: 20px;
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

/* 联系人模态框 */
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

.modal-content {
  background: white;
  border-radius: 10px;
  padding: 30px;
  width: 500px;
  height: 400px;
  overflow-y: auto;
  position: relative;
  resize: both;
  min-width: 300px;
  min-height: 200px;
  max-width: 90vw;
  max-height: 90vh;
}

.modal-header {
  margin-top: 0;
  color: #2c3e50;
  cursor: default;
  user-select: none;
  padding-bottom: 10px;
  border-bottom: 1px solid #e0e0e0;
  margin-bottom: 15px;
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

/* 发送者关联管理列表 - 特殊样式覆盖 */
.sender-mapping-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 15px;
  padding: 10px;
  background: #f8f9fa;
  border-radius: 6px;
}

.sender-mapping-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
  background: white;
  border-radius: 4px;
  border: 1px solid #e0e0e0;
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

/* 关键词管理模态框 */
.keywords-modal {
  width: 500px;
  max-height: 600px;
}

.keywords-editor {
  margin: 20px 0;
  max-height: 400px;
  overflow-y: auto;
}

.audit-modal {
  width: 700px;
  max-height: 80vh;
}

.audit-content {
  margin: 20px 0;
  max-height: 60vh;
  overflow-y: auto;
}

.audit-stats {
  margin-bottom: 20px;
  padding: 15px;
  background: #f5f5f5;
  border-radius: 8px;
}

.stat-item {
  display: flex;
  justify-content: space-between;
  padding: 8px 0;
  border-bottom: 1px solid #e0e0e0;
}

.stat-item:last-child {
  border-bottom: none;
}

.stat-item .label {
  font-weight: 500;
  color: #666;
}

.stat-item .value {
  font-weight: 600;
}

.stat-item .value.valid {
  color: #4caf50;
}

.stat-item .value.warning {
  color: #ff9800;
}

.stat-item .value.error {
  color: #f44336;
}

.audit-issues h4 {
  margin-bottom: 10px;
  color: #333;
}

.issue-list {
  list-style: none;
  padding: 0;
}

.issue-item {
  padding: 12px;
  margin-bottom: 10px;
  background: #fff3cd;
  border-left: 4px solid #ff9800;
  border-radius: 4px;
}

.issue-type {
  display: inline-block;
  padding: 2px 8px;
  background: #ff9800;
  color: white;
  border-radius: 3px;
  font-size: 12px;
  margin-right: 8px;
}

.issue-message {
  font-weight: 500;
  color: #333;
}

.issue-details {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid #e0e0e0;
  font-size: 13px;
  color: #666;
}

.issue-details div {
  margin: 4px 0;
}

.no-issues {
  text-align: center;
  padding: 40px;
  font-size: 18px;
  color: #4caf50;
}

.keyword-row {
  display: flex;
  gap: 10px;
  margin-bottom: 10px;
  align-items: center;
}

.keyword-input {
  flex: 1;
  padding: 8px 12px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

.btn-remove {
  padding: 6px 10px;
  background: #dc3545;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
}

.btn-remove:hover {
  background: #c82333;
}

.btn-add {
  width: 100%;
  padding: 10px;
  background: #28a745;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 14px;
  margin-top: 10px;
}

.btn-add:hover {
  background: #218838;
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

  .keywords-modal {
    width: 90vw;
  }
}

/* 设备管理样式 */
.device-section {
  margin-top: 30px;
  padding: 20px;
  background: #f9f9f9;
  border-radius: 8px;
}

.device-section h3 {
  margin-bottom: 15px;
  color: #2c3e50;
}

/* 用户关联管理样式 */
.user-link-section {
  margin-top: 30px;
  padding: 20px;
  background: #f0f8ff;
  border-radius: 8px;
}

.user-link-section h3 {
  margin: 0;
  color: #2c3e50;
}

.section-header-collapsible {
  display: flex;
  justify-content: space-between;
  align-items: center;
  cursor: pointer;
  user-select: none;
  padding: 5px 0;
  margin-bottom: 15px;
}

.section-header-collapsible:hover {
  opacity: 0.8;
}

.collapse-icon {
  font-size: 14px;
  color: #666;
  transition: transform 0.2s;
}

.user-link-toolbar {
  margin-bottom: 15px;
}

.user-link-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.user-link-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 15px;
  background: white;
  border: 1px solid #ddd;
  border-radius: 6px;
  transition: box-shadow 0.2s;
}

.user-link-item:hover {
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
}

.user-info {
  flex: 1;
}

.user-name {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.user-name strong {
  font-size: 16px;
  color: #2c3e50;
}

.badge {
  padding: 4px 10px;
  border-radius: 12px;
  font-size: 12px;
  font-weight: 500;
}

.badge.linked {
  background: #4CAF50;
  color: white;
}

.badge.unlinked {
  background: #9e9e9e;
  color: white;
}

.user-contact {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: #666;
}

.contact-label {
  font-weight: 500;
  color: #555;
}

.contact-value {
  font-family: monospace;
  background: #f5f5f5;
  padding: 2px 8px;
  border-radius: 4px;
}

.user-actions {
  display: flex;
  gap: 8px;
}

.link-btn {
  padding: 8px 16px;
  border: none;
  border-radius: 6px;
  background: #4CAF50;
  color: white;
  cursor: pointer;
  font-size: 14px;
  transition: background 0.2s;
}

.link-btn:hover {
  background: #45a049;
}

.unlink-btn {
  padding: 8px 16px;
  border: none;
  border-radius: 6px;
  background: #ff9800;
  color: white;
  cursor: pointer;
  font-size: 14px;
  transition: background 0.2s;
}

.unlink-btn:hover {
  background: #e68900;
}

.device-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.device-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px;
  background: white;
  border: 1px solid #ddd;
  border-radius: 6px;
}

.device-info {
  flex: 1;
}

.device-name {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.device-name strong {
  font-size: 15px;
}

.badge {
  padding: 2px 6px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: normal;
}

.badge.trusted {
  background: #4caf50;
  color: white;
}

.device-details {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
  color: #666;
}

.device-actions {
  display: flex;
  gap: 6px;
}

.device-actions button {
  padding: 5px 10px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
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

.device-section .empty {
  text-align: center;
  padding: 30px;
  color: #999;
}
</style>
