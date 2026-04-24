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
              <button class="btn-close" @click="$emit('close')" title="关闭">×</button>
            </div>
          </header>

          <div class="drawer-body">
            <div v-if="!detailState" class="drawer-placeholder">
              <p>点击"刷新数据"加载群组详情</p>
            </div>

            <template v-else>
              <section class="detail-section">
                <h4>概览</h4>
                <div class="detail-stats">
                  <span>消息 {{ detailState.messages?.length || 0 }}</span>
                  <span>记录 {{ detailState.records?.length || 0 }}</span>
                  <span>自动 {{ detailState.autoRecords?.length || 0 }}</span>
                  <span>待提醒 {{ statisticsPreview?.summary?.remindableUsers || 0 }}</span>
                </div>
              </section>

              <section class="detail-section">
                <h4>读经提醒预览</h4>
                <div v-if="statisticsPreviewError" class="empty-hint">{{ statisticsPreviewError }}</div>
                <div v-else-if="!statisticsPreview" class="empty-hint">暂无提醒预览数据</div>
                <template v-else>
                  <div class="preview-meta">
                    <span>成员来源：{{ resolvePreviewSource(statisticsPreview.source) }}</span>
                    <span>生成时间：{{ formatDateTime(statisticsPreview.generatedAt) }}</span>
                    <span>快照时间：{{ formatDateTime(statisticsPreview.snapshot?.syncedAt) }}</span>
                  </div>

                  <div class="preview-summary-grid">
                    <div class="preview-card">
                      <span class="preview-card-label">待提醒</span>
                      <strong class="preview-card-value">{{ statisticsPreview.summary?.remindableUsers || 0 }}</strong>
                    </div>
                    <div class="preview-card">
                      <span class="preview-card-label">真实 mention</span>
                      <strong class="preview-card-value">{{ statisticsPreview.summary?.mentionableUsers || 0 }}</strong>
                    </div>
                    <div class="preview-card">
                      <span class="preview-card-label">文本 @姓名</span>
                      <strong class="preview-card-value">{{ statisticsPreview.summary?.textOnlyUsers || 0 }}</strong>
                    </div>
                    <div class="preview-card">
                      <span class="preview-card-label">群成员快照</span>
                      <strong class="preview-card-value">{{ statisticsPreview.snapshot?.memberCount || 0 }}</strong>
                    </div>
                  </div>

                  <div class="preview-text-block">
                    <div class="preview-block-title">最终发送文案</div>
                    <pre class="preview-text">{{ statisticsPreview.text || '暂无文案' }}</pre>
                  </div>

                  <div v-if="previewBreakdown.length" class="preview-breakdown">
                    <div class="preview-block-title">提醒分桶</div>
                    <ul class="preview-breakdown-list">
                      <li
                        v-for="item in previewBreakdown"
                        :key="item.days"
                        class="preview-breakdown-item"
                      >
                        <div class="preview-breakdown-top">
                          <span class="preview-breakdown-label">{{ formatBreakdownLabel(item.days) }}</span>
                          <span class="preview-breakdown-count">{{ item.count }} 人</span>
                        </div>
                        <div class="preview-breakdown-badges">
                          <span class="preview-badge">真实 mention {{ item.mentionableCount }}</span>
                          <span class="preview-badge preview-badge--muted">文本 @姓名 {{ item.textOnlyCount }}</span>
                        </div>
                      </li>
                    </ul>
                  </div>

                  <div class="preview-recipients">
                    <div class="preview-recipient-card">
                      <div class="preview-block-title">真实 mention 名单</div>
                      <div v-if="!statisticsPreview.mentionableUsers?.length" class="empty-hint">暂无可真实 mention 的读经用户</div>
                      <ul v-else class="recipient-list">
                        <li
                          v-for="user in statisticsPreview.mentionableUsers"
                          :key="user.userId || user.mentionJid || user.name"
                          class="recipient-item"
                        >
                          <div class="recipient-main">
                            <span class="recipient-name">{{ user.name }}</span>
                            <span class="recipient-meta">{{ user.textLabel }}</span>
                          </div>
                          <div class="recipient-side">
                            <button
                              v-if="resolveTimelineUser(user)"
                              class="btn-inline"
                              @click="$emit('open-timeline', resolveTimelineUser(user))"
                            >时间线</button>
                            <span class="recipient-jid">{{ user.mentionJid }}</span>
                          </div>
                        </li>
                      </ul>
                    </div>

                    <div class="preview-recipient-card">
                      <div class="preview-block-title">文本 @姓名 名单</div>
                      <div v-if="!statisticsPreview.textOnlyUsers?.length" class="empty-hint">暂无文本 @姓名 用户</div>
                      <ul v-else class="recipient-list">
                        <li
                          v-for="user in statisticsPreview.textOnlyUsers"
                          :key="user.userId || user.name"
                          class="recipient-item"
                        >
                          <div class="recipient-main">
                            <span class="recipient-name">{{ user.name }}</span>
                            <span class="recipient-meta">{{ user.textLabel }}</span>
                          </div>
                          <div class="recipient-side">
                            <button
                              v-if="resolveTimelineUser(user)"
                              class="btn-inline"
                              @click="$emit('open-timeline', resolveTimelineUser(user))"
                            >时间线</button>
                            <span class="recipient-jid recipient-jid--muted">当前群内无可用 JID</span>
                          </div>
                        </li>
                      </ul>
                    </div>
                  </div>
                </template>
              </section>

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
                      v-if="resolveTimelineUser(r)"
                      class="btn-lock btn-lock--secondary"
                      @click="$emit('open-timeline', resolveTimelineUser(r))"
                    >
                      时间线
                    </button>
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
  detailLoading: { type: Boolean, default: false },
  users: { type: Array, default: () => [] }
})

defineEmits(['close', 'refresh', 'rerun-statistics', 'toggle-lock', 'associate-sender', 'open-timeline'])

const statisticsPreview = computed(() => props.detailState?.statisticsPreview || null)
const statisticsPreviewError = computed(() => props.detailState?.statisticsPreviewError || '')
const previewBreakdown = computed(() => {
  const items = statisticsPreview.value?.breakdown
  return Array.isArray(items) ? items.filter(item => item?.count > 0) : []
})

function formatTime(ts) {
  if (!ts) return '-'
  const d = typeof ts === 'number' ? new Date(ts) : new Date(ts)
  return d.toLocaleTimeString('zh-CN')
}

function formatDateTime(value) {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '-'
  return date.toLocaleString('zh-CN')
}

function formatBreakdownLabel(days) {
  return Number(days) === 1 ? '今日未读' : `${days}日未读`
}

function resolvePreviewSource(source) {
  if (source === 'live-or-cache') return '实时或缓存成员'
  if (source === 'snapshot') return '本地快照'
  return '未获取到成员名单'
}

function resolveTimelineUser(candidate = {}) {
  const candidateId = String(candidate?.userId || candidate?.id || '').trim()
  if (!candidateId) return null
  return props.users.find(user => String(user?.id || '').trim() === candidateId)
    || {
      id: candidateId,
      name: candidate?.userName || candidate?.name || candidateId,
    }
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
  flex-wrap: wrap;
}

.detail-stats span {
  font-weight: 500;
}

.preview-meta {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin-bottom: 0.75rem;
  font-size: 0.75rem;
  color: #64748b;
}

.preview-summary-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
  margin-bottom: 0.75rem;
}

.preview-card {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.5rem;
  background: #f8fafc;
}

.preview-card-label {
  font-size: 0.75rem;
  color: #64748b;
}

.preview-card-value {
  font-size: 1rem;
  color: #0f172a;
}

.preview-text-block,
.preview-breakdown,
.preview-recipient-card {
  border: 1px solid #e2e8f0;
  border-radius: 0.5rem;
  background: #fff;
}

.preview-block-title {
  padding: 0.625rem 0.75rem;
  border-bottom: 1px solid #f1f5f9;
  font-size: 0.8125rem;
  font-weight: 600;
  color: #334155;
}

.preview-text {
  margin: 0;
  padding: 0.75rem;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: inherit;
  font-size: 0.8125rem;
  line-height: 1.6;
  color: #334155;
  background: #f8fafc;
}

.preview-breakdown {
  margin-top: 0.75rem;
}

.preview-breakdown-list,
.recipient-list,
.message-list,
.record-list {
  list-style: none;
  padding: 0;
  margin: 0;
}

.preview-breakdown-list {
  display: flex;
  flex-direction: column;
}

.preview-breakdown-item {
  padding: 0.625rem 0.75rem;
  border-top: 1px solid #f8fafc;
}

.preview-breakdown-item:first-child {
  border-top: none;
}

.preview-breakdown-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  font-size: 0.8125rem;
}

.preview-breakdown-label {
  font-weight: 600;
  color: #334155;
}

.preview-breakdown-count {
  color: #475569;
}

.preview-breakdown-badges {
  display: flex;
  gap: 0.375rem;
  flex-wrap: wrap;
  margin-top: 0.5rem;
}

.preview-badge {
  padding: 0.125rem 0.375rem;
  border-radius: 999px;
  background: #dbeafe;
  color: #1d4ed8;
  font-size: 0.6875rem;
  font-weight: 500;
}

.preview-badge--muted {
  background: #f1f5f9;
  color: #475569;
}

.preview-recipients {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
  margin-top: 0.75rem;
}

.recipient-item {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.625rem 0.75rem;
  border-top: 1px solid #f8fafc;
}

.recipient-item:first-child {
  border-top: none;
}

.recipient-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.recipient-side {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.recipient-name {
  font-size: 0.8125rem;
  font-weight: 600;
  color: #334155;
}

.recipient-meta,
.recipient-jid {
  font-size: 0.75rem;
  color: #64748b;
}

.recipient-jid--muted {
  color: #94a3b8;
}

.empty-hint {
  color: #94a3b8;
  font-size: 0.8125rem;
  padding: 0.5rem 0;
}

.message-list,
.record-list {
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

.btn-associate:hover {
  background: #dbeafe;
}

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

.btn-lock--secondary,
.btn-inline {
  border-color: #cbd5e1;
  color: #475569;
}

.btn-inline {
  padding: 0.125rem 0.5rem;
  border: 1px solid #e2e8f0;
  border-radius: 999px;
  background: white;
  font-size: 0.6875rem;
  cursor: pointer;
  flex-shrink: 0;
}

.btn-inline:hover,
.btn-lock--secondary:hover {
  background: #f8fafc;
}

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

@media (max-width: 640px) {
  .preview-summary-grid,
  .preview-recipients {
    grid-template-columns: 1fr;
  }
}
</style>
