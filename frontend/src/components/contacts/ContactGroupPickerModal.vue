<template>
  <div v-if="open" class="group-picker-backdrop" @click.self="$emit('cancel')">
    <div class="group-picker" role="dialog" aria-modal="true" aria-labelledby="group-picker-title">
      <header class="group-picker__header">
        <h3 id="group-picker-title">按群组同步联系人</h3>
        <button type="button" class="group-picker__close" aria-label="关闭" @click="$emit('cancel')">×</button>
      </header>
      <p class="group-picker__hint">
        勾选要同步的群组（可多选），仅会更新这些群成员对应的联系人，不会触碰手机通讯录。
      </p>

      <div class="group-picker__toolbar">
        <input
          v-model="search"
          type="search"
          class="group-picker__search"
          placeholder="搜索群组名称…"
          aria-label="搜索群组名称"
        />
        <div class="group-picker__bulk">
          <button type="button" @click="selectAllVisible">本列表全选</button>
          <button type="button" @click="clearSelection">清空选择</button>
        </div>
      </div>

      <div v-if="!groups.length" class="group-picker__empty">
        当前没有可用的群组成员快照。请先在「群组管理」或运行一次群组同步后再试。
      </div>
      <div v-else-if="!filteredGroups.length" class="group-picker__empty">没有匹配的群组</div>
      <ul v-else class="group-picker__list">
        <li
          v-for="group in filteredGroups"
          :key="group.groupId"
          class="group-picker__item"
          :class="{ 'is-selected': selectedSet.has(group.groupId) }"
        >
          <label>
            <input
              type="checkbox"
              :checked="selectedSet.has(group.groupId)"
              @change="toggle(group.groupId)"
            />
            <span class="group-picker__name">{{ group.groupName || group.groupId }}</span>
            <span v-if="group.memberCount != null" class="group-picker__count">{{ group.memberCount }} 人</span>
          </label>
        </li>
      </ul>

      <footer class="group-picker__footer">
        <span class="group-picker__count-line">已选 {{ selectedSet.size }} / {{ groups.length }} 个群组</span>
        <div class="group-picker__actions">
          <button type="button" class="btn btn--ghost" @click="$emit('cancel')">取消</button>
          <button
            type="button"
            class="btn btn--primary"
            :disabled="!selectedSet.size || syncing"
            @click="confirm"
          >
            {{ syncing ? '同步中…' : `同步所选群组（${selectedSet.size}）` }}
          </button>
        </div>
      </footer>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'

const props = defineProps({
  open: { type: Boolean, default: false },
  groups: { type: Array, default: () => [] },
  syncing: { type: Boolean, default: false }
})

const emit = defineEmits(['cancel', 'confirm'])

const search = ref('')
const selectedSet = ref(new Set())

watch(() => props.open, (isOpen) => {
  if (isOpen) {
    search.value = ''
    selectedSet.value = new Set()
  }
})

const filteredGroups = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  if (!keyword) return props.groups
  return props.groups.filter(group =>
    String(group.groupName || group.groupId || '').toLowerCase().includes(keyword)
  )
})

function toggle(groupId) {
  const next = new Set(selectedSet.value)
  if (next.has(groupId)) next.delete(groupId)
  else next.add(groupId)
  selectedSet.value = next
}

function selectAllVisible() {
  const next = new Set(selectedSet.value)
  for (const group of filteredGroups.value) next.add(group.groupId)
  selectedSet.value = next
}

function clearSelection() {
  selectedSet.value = new Set()
}

function confirm() {
  if (!selectedSet.value.size) return
  emit('confirm', Array.from(selectedSet.value))
}
</script>

<style scoped>
.group-picker-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 6vh 1rem 2rem;
  z-index: 60;
  overflow-y: auto;
}

.group-picker {
  width: min(560px, 100%);
  background: #fff;
  border-radius: 0.75rem;
  padding: 1.1rem 1.1rem 0.9rem;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  box-shadow: 0 24px 48px rgba(15, 23, 42, 0.22);
  max-height: 80vh;
}

.group-picker__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.group-picker__header h3 {
  margin: 0;
  font-size: 1.1rem;
  color: #0f172a;
}

.group-picker__close {
  border: none;
  background: transparent;
  font-size: 1.4rem;
  line-height: 1;
  cursor: pointer;
  color: #64748b;
}

.group-picker__hint {
  margin: 0;
  font-size: 0.82rem;
  color: #92400e;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 0.5rem;
  padding: 0.5rem 0.75rem;
}

.group-picker__toolbar {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  flex-wrap: wrap;
}

.group-picker__search {
  flex: 1;
  min-width: 180px;
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  padding: 0.45rem 0.75rem;
  font-size: 0.88rem;
}

.group-picker__bulk {
  display: flex;
  gap: 0.4rem;
}

.group-picker__bulk button {
  padding: 0.4rem 0.7rem;
  border: 1px solid #cbd5e1;
  background: #fff;
  border-radius: 0.4rem;
  cursor: pointer;
  font-size: 0.8rem;
  color: #1e293b;
}

.group-picker__bulk button:hover {
  background: #f1f5f9;
}

.group-picker__empty {
  padding: 1.6rem 1rem;
  text-align: center;
  color: #64748b;
  background: #f8fafc;
  border: 1px dashed #cbd5e1;
  border-radius: 0.5rem;
}

.group-picker__list {
  list-style: none;
  margin: 0;
  padding: 0.25rem;
  overflow-y: auto;
  border: 1px solid #e2e8f0;
  border-radius: 0.5rem;
  flex: 1;
}

.group-picker__item {
  padding: 0;
}

.group-picker__item label {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  padding: 0.5rem 0.6rem;
  border-radius: 0.4rem;
  cursor: pointer;
  font-size: 0.9rem;
  color: #0f172a;
}

.group-picker__item label:hover {
  background: #f1f5f9;
}

.group-picker__item.is-selected label {
  background: #eff6ff;
}

.group-picker__name {
  flex: 1;
  word-break: break-all;
}

.group-picker__count {
  font-size: 0.78rem;
  color: #64748b;
}

.group-picker__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.group-picker__count-line {
  font-size: 0.82rem;
  color: #475569;
}

.group-picker__actions {
  display: flex;
  gap: 0.5rem;
}

.btn {
  border: 1px solid transparent;
  padding: 0.45rem 0.95rem;
  border-radius: 0.5rem;
  cursor: pointer;
  font-size: 0.88rem;
  font-weight: 600;
}

.btn--ghost {
  border-color: #cbd5e1;
  background: #fff;
  color: #1e293b;
}

.btn--ghost:hover {
  background: #f1f5f9;
}

.btn--primary {
  background: #2563eb;
  color: #fff;
}

.btn--primary:hover:not(:disabled) {
  background: #1d4ed8;
}

.btn--primary:disabled {
  background: #93c5fd;
  cursor: not-allowed;
}
</style>
