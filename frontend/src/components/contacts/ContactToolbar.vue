<template>
  <div class="contacts-panel__toolbar">
    <div class="search-box">
      <svg class="search-box__icon" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" stroke-width="1.5" />
        <path d="M11 11l3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      </svg>
      <input
        :value="search"
        type="text"
        class="search-box__input"
        placeholder="按姓名或手机号搜索联系人…"
        aria-label="按姓名或手机号搜索联系人"
        @input="handleSearchInput"
      />
    </div>
    <select
      :value="filterGroupId"
      class="filter-select"
      title="按联系人所在 WhatsApp 群筛选"
      aria-label="按联系人所在 WhatsApp 群筛选"
      @change="handleFilterChange"
    >
      <option value="">全部联系人</option>
      <option value="__ungrouped__">未加入任何 WhatsApp 群</option>
      <option v-for="group in groupOptions" :key="group.groupId" :value="group.groupId">
        {{ group.groupName }}
      </option>
    </select>
    <label class="reading-user-filter">
      <input
        type="checkbox"
        :checked="filterReadingUser"
        @change="handleReadingUserFilterChange"
      />
      <span>仅读经用户</span>
    </label>
    <button type="button" class="refresh-btn" @click="$emit('refresh')">刷新</button>
  </div>
</template>

<script setup>
defineProps({
  search: { type: String, default: '' },
  filterGroupId: { type: String, default: '' },
  filterReadingUser: { type: Boolean, default: false },
  groupOptions: { type: Array, default: () => [] }
})

const emit = defineEmits(['update:search', 'update:filterGroupId', 'update:filterReadingUser', 'change', 'refresh'])

function handleSearchInput(event) {
  emit('update:search', event.target.value.trim())
  emit('change')
}

function handleFilterChange(event) {
  emit('update:filterGroupId', event.target.value)
  emit('change')
}

function handleReadingUserFilterChange(event) {
  emit('update:filterReadingUser', event.target.checked)
  emit('change')
}
</script>

<style scoped>
.contacts-panel__toolbar {
  display: flex;
  gap: 0.6rem;
  flex-wrap: wrap;
}

.search-box {
  flex: 1;
  min-width: 220px;
  position: relative;
}

.search-box__icon {
  position: absolute;
  left: 0.7rem;
  top: 50%;
  transform: translateY(-50%);
  width: 16px;
  height: 16px;
  color: #94a3b8;
  pointer-events: none;
}

.search-box__input {
  width: 100%;
  border: 1px solid #cbd5e1;
  border-radius: 0.6rem;
  padding: 0.55rem 0.85rem 0.55rem 2.1rem;
  font-size: 0.92rem;
  background: #fff;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.search-box__input:focus {
  outline: none;
  border-color: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
}

.filter-select {
  border: 1px solid #cbd5e1;
  border-radius: 0.6rem;
  padding: 0.55rem 0.75rem;
  min-width: 140px;
  font-size: 0.9rem;
  color: #334155;
  background: #fff;
}

.reading-user-filter {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.55rem 0.75rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.6rem;
  background: #fff;
  cursor: pointer;
  font-size: 0.9rem;
  color: #334155;
  user-select: none;
}

.reading-user-filter input[type="checkbox"] {
  width: 16px;
  height: 16px;
  cursor: pointer;
  accent-color: #2563eb;
}

.reading-user-filter:hover {
  background: #f8fafc;
}

.refresh-btn {
  border: 1px solid #cbd5e1;
  background: #fff;
  color: #1e293b;
  padding: 0.55rem 1rem;
  border-radius: 0.6rem;
  cursor: pointer;
  font-weight: 600;
}

.refresh-btn:hover {
  background: #f1f5f9;
}

@media (max-width: 768px) {
  .contacts-panel__toolbar {
    flex-direction: column;
  }
}
</style>
