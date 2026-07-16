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

<style scoped src="./ReportGroupDetailDrawer.scoped.css"></style>
