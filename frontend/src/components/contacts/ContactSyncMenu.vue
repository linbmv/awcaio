<template>
  <div class="sync-menu" :class="{ 'sync-menu--open': open }">
    <button
      type="button"
      class="sync-menu__trigger"
      :disabled="busy"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click.stop="$emit('toggle')"
    >
      <span v-if="syncing">同步中…</span>
      <span v-else-if="importingUsers">初始化中…</span>
      <span v-else-if="importingSpreadsheet">导入中…</span>
      <span v-else-if="exportingSpreadsheet">导出中…</span>
      <span v-else>同步与初始化</span>
      <svg class="caret" viewBox="0 0 12 12" aria-hidden="true">
        <path
          d="M2 4l4 4 4-4"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </button>
    <div v-if="open" class="sync-menu__panel" role="menu" @click.stop>
      <button type="button" class="sync-menu__item" :disabled="syncing" @click="$emit('sync')">
        <strong>从 WhatsApp 同步（全部）</strong>
        <span>抓取 WhatsApp 全部联系人，含手机通讯录</span>
      </button>
      <button type="button" class="sync-menu__item" :disabled="syncing" @click="$emit('sync-groups-only')">
        <strong>仅从群组同步</strong>
        <span>只同步监控群组成员，跳过手机通讯录</span>
      </button>
      <button type="button" class="sync-menu__item" :disabled="syncing" @click="$emit('pick-groups')">
        <strong>按群组同步…</strong>
        <span>选择指定群组进行同步，跳过其他人</span>
      </button>
      <button type="button" class="sync-menu__item" :disabled="importingUsers" @click="$emit('import-users')">
        <strong>补齐历史读经用户</strong>
        <span>仅用于旧数据修复，日常请以联系人为主</span>
      </button>
      <button
        type="button"
        class="sync-menu__item"
        :disabled="importingSpreadsheet"
        @click="$emit('import-spreadsheet')"
      >
        <strong>从 Excel 导入</strong>
        <span>按手机号/姓名合并联系人资料</span>
      </button>
      <button
        type="button"
        class="sync-menu__item"
        :disabled="exportingSpreadsheet"
        @click="$emit('export-spreadsheet')"
      >
        <strong>导出 Excel</strong>
        <span>导出当前联系人与详情字段</span>
      </button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  open: { type: Boolean, default: false },
  syncing: { type: Boolean, default: false },
  importingUsers: { type: Boolean, default: false },
  importingSpreadsheet: { type: Boolean, default: false },
  exportingSpreadsheet: { type: Boolean, default: false }
})

defineEmits(['toggle', 'sync', 'sync-groups-only', 'pick-groups', 'import-users', 'import-spreadsheet', 'export-spreadsheet'])

const busy = computed(() =>
  props.syncing || props.importingUsers || props.importingSpreadsheet || props.exportingSpreadsheet
)
</script>

<style scoped>
.sync-menu {
  position: relative;
}

.sync-menu__trigger {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  border: 1px solid #cbd5e1;
  background: #fff;
  color: #1e293b;
  padding: 0.5rem 0.9rem;
  border-radius: 0.6rem;
  cursor: pointer;
  font-weight: 600;
}

.sync-menu__trigger:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.sync-menu__trigger .caret {
  width: 12px;
  height: 12px;
  transition: transform 0.15s ease;
}

.sync-menu--open .sync-menu__trigger .caret {
  transform: rotate(180deg);
}

.sync-menu__panel {
  position: absolute;
  top: calc(100% + 0.4rem);
  right: 0;
  min-width: 220px;
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 0.75rem;
  box-shadow: 0 16px 32px rgba(15, 23, 42, 0.12);
  padding: 0.35rem;
  z-index: 30;
  display: flex;
  flex-direction: column;
}

.sync-menu__item {
  background: transparent;
  border: 0;
  padding: 0.55rem 0.75rem;
  text-align: left;
  border-radius: 0.5rem;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  color: #1e293b;
}

.sync-menu__item strong {
  font-size: 0.92rem;
}

.sync-menu__item span {
  font-size: 0.78rem;
  color: #64748b;
}

.sync-menu__item:hover:not(:disabled) {
  background: #f1f5f9;
}

.sync-menu__item:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

@media (max-width: 768px) {
  .sync-menu__trigger {
    width: 100%;
    justify-content: center;
  }

  .sync-menu__panel {
    left: 0;
    right: 0;
  }
}
</style>
