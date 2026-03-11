<template>
  <Teleport to="body">
    <Transition name="drawer">
      <div v-if="modelValue" class="drawer-overlay" @click.self="$emit('close')">
        <aside class="drawer-panel">
          <header class="drawer-header">
            <h3 class="drawer-title">{{ groupMeta?.name || groupMeta?.subject || groupId || '群组详情' }}</h3>
            <div class="drawer-actions">
              <button class="btn-drawer" :disabled="detailLoading" @click="$emit('refresh')">
                {{ detailLoading ? '刷新中...' : '刷新数据' }}
              </button>
              <button class="btn-drawer btn-drawer--secondary" @click="$emit('rerun-statistics')">
                补跑统计
              </button>
              <button class="btn-drawer btn-drawer--secondary" @click="$emit('audit')">
                审核打卡
              </button>
              <button class="btn-close" @click="$emit('close')" title="关闭">×</button>
            </div>
          </header>

          <div class="drawer-body">
            <!-- 阶段 1：空壳占位，阶段 2 接入真实详情 -->
            <div v-if="!detailState" class="drawer-placeholder">
              <p>点击"刷新数据"加载群组详情</p>
            </div>

            <template v-else>
              <!-- 概览区 -->
              <section class="detail-section">
                <h4>概览</h4>
                <div class="detail-stats">
                  <span>消息 {{ detailState.messages?.length || 0 }}</span>
                  <span>记录 {{ detailState.records?.length || 0 }}</span>
                  <span>自动 {{ detailState.autoRecords?.length || 0 }}</span>
                </div>
              </section>

              <!-- 消息列表 -->
              <section class="detail-section">
                <h4>消息 ({{ detailState.messages?.length || 0 }})</h4>
                <div v-if="!detailState.messages?.length" class="empty-hint">暂无消息</div>
                <ul v-else class="message-list">
                  <li
                    v-for="m in detailState.messages"
                    :key="m.id"
                    class="message-item"
                  >
                    <div class="msg-meta">
                      <span class="msg-sender">{{ m.from?.name || m.from?.id }}</span>
                      <button
                        v-if="m.from?.id"
                        class="btn-associate"
                        @click="$emit('associate-sender', m)"
                      >关联</button>
                      <span class="msg-time">{{ formatTime(m.timestamp) }}</span>
                    </div>
                    <div class="msg-content">{{ m.message }}</div>
                    <div v-if="m.detectedKeywords?.length" class="msg-keywords">
                      <span class="keyword" v-for="k in m.detectedKeywords" :key="k">{{ k }}</span>
                    </div>
                  </li>
                </ul>
              </section>

              <!-- 打卡记录 -->
              <section class="detail-section">
                <h4>打卡记录 ({{ detailState.records?.length || 0 }})</h4>
                <div v-if="!detailState.records?.length" class="empty-hint">暂无记录</div>
                <ul v-else class="record-list">
                  <li
                    v-for="r in detailState.records"
                    :key="r.id || (r.whatsappId + '-' + r.date)"
                    class="record-item"
                  >
                    <span class="record-user">{{ r.userName || r.userId }}</span>
                    <span class="record-date">{{ r.date }}</span>
                    <span class="record-lock" :class="{ locked: r.locked }">
                      {{ r.locked ? '已锁' : '未锁' }}
                    </span>
                    <button
                      class="btn-lock"
                      @click="$emit('toggle-lock', r)"
                    >
                      {{ r.locked ? '解锁' : '锁定' }}
                    </button>
                  </li>
                </ul>
              </section>
            </template>
          </div>
        </aside>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  groupId: { type: String, default: '' },
  groupMeta: { type: Object, default: null },
  detailState: { type: Object, default: null },
  users: { type: Array, default: () => [] },
  detailLoading: { type: Boolean, default: false }
})

defineEmits(['close', 'refresh', 'rerun-statistics', 'audit', 'toggle-lock', 'associate-sender'])

function formatTime(ts) {
  if (!ts) return '-'
  const d = typeof ts === 'number' ? new Date(ts) : new Date(ts)
  return d.toLocaleTimeString('zh-CN')
}
</script>

<style scoped>
.drawer-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  background: rgba(0, 0, 0, 0.3);
  display: flex;
  justify-content: flex-end;
}

.drawer-panel {
  width: min(560px, 90vw);
  height: 100vh;
  background: white;
  box-shadow: -4px 0 24px rgba(0, 0, 0, 0.12);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.75rem 1rem;
  border-bottom: 1px solid #e2e8f0;
  background: #f8fafc;
  flex-shrink: 0;
  flex-wrap: wrap;
}

.drawer-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
  color: #1e293b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.drawer-actions {
  display: flex;
  gap: 0.375rem;
  align-items: center;
  flex-wrap: wrap;
}

.btn-drawer {
  padding: 0.3rem 0.625rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.375rem;
  background: #2563eb;
  color: white;
  font-size: 0.75rem;
  cursor: pointer;
  transition: background 0.15s;
}

.btn-drawer:hover:not(:disabled) {
  background: #1d4ed8;
}

.btn-drawer--secondary {
  background: white;
  color: #475569;
}

.btn-drawer--secondary:hover {
  background: #f1f5f9;
}

.btn-drawer:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-close {
  background: none;
  border: none;
  font-size: 1.5rem;
  color: #64748b;
  cursor: pointer;
  padding: 0 0.25rem;
  line-height: 1;
}

.btn-close:hover {
  color: #1e293b;
}

.drawer-body {
  flex: 1;
  overflow-y: auto;
  padding: 1rem;
}

.drawer-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: #94a3b8;
  font-size: 0.875rem;
}

.detail-section {
  margin-bottom: 1.25rem;
}

.detail-section h4 {
  margin: 0 0 0.5rem;
  font-size: 0.875rem;
  font-weight: 600;
  color: #334155;
  padding-bottom: 0.375rem;
  border-bottom: 1px solid #f1f5f9;
}

.detail-stats {
  display: flex;
  gap: 1rem;
  font-size: 0.8125rem;
  color: #64748b;
}

.detail-stats span {
  font-weight: 500;
}

.empty-hint {
  color: #94a3b8;
  font-size: 0.8125rem;
  padding: 0.5rem 0;
}

.message-list,
.record-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.message-item {
  padding: 0.5rem;
  border: 1px solid #f1f5f9;
  border-radius: 0.375rem;
  font-size: 0.8125rem;
}

.msg-meta {
  display: flex;
  justify-content: space-between;
  margin-bottom: 0.25rem;
}

.msg-sender {
  font-weight: 600;
  color: #334155;
}

.btn-associate {
  padding: 0.0625rem 0.375rem;
  border: 1px solid #bfdbfe;
  border-radius: 0.25rem;
  background: #eff6ff;
  color: #2563eb;
  font-size: 0.6875rem;
  cursor: pointer;
  flex-shrink: 0;
}

.btn-associate:hover { background: #dbeafe; }

.msg-time {
  color: #94a3b8;
  font-size: 0.75rem;
}

.msg-content {
  color: #475569;
  word-break: break-word;
}

.msg-keywords {
  display: flex;
  gap: 0.25rem;
  margin-top: 0.25rem;
  flex-wrap: wrap;
}

.keyword {
  background: #dbeafe;
  color: #1d4ed8;
  padding: 0.0625rem 0.375rem;
  border-radius: 0.25rem;
  font-size: 0.6875rem;
  font-weight: 500;
}

.record-item {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.375rem 0.5rem;
  border: 1px solid #f1f5f9;
  border-radius: 0.375rem;
  font-size: 0.8125rem;
}

.record-user {
  font-weight: 500;
  color: #334155;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.record-date {
  color: #64748b;
  flex-shrink: 0;
}

.record-lock {
  font-size: 0.75rem;
  padding: 0.0625rem 0.375rem;
  border-radius: 0.25rem;
  flex-shrink: 0;
}

.record-lock.locked {
  background: #fef2f2;
  color: #dc2626;
}

.record-lock:not(.locked) {
  background: #f0fdf4;
  color: #16a34a;
}

.btn-lock {
  padding: 0.1875rem 0.5rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.25rem;
  background: white;
  font-size: 0.75rem;
  cursor: pointer;
  color: #475569;
  flex-shrink: 0;
}

.btn-lock:hover {
  background: #f8fafc;
}

/* 抽屉进出动画 */
.drawer-enter-active,
.drawer-leave-active {
  transition: opacity 0.25s ease;
}

.drawer-enter-active .drawer-panel,
.drawer-leave-active .drawer-panel {
  transition: transform 0.25s ease;
}

.drawer-enter-from {
  opacity: 0;
}

.drawer-enter-from .drawer-panel {
  transform: translateX(100%);
}

.drawer-leave-to {
  opacity: 0;
}

.drawer-leave-to .drawer-panel {
  transform: translateX(100%);
}
</style>
