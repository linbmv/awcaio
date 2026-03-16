<template>
  <header class="workbench-header">
    <div class="header-left">
      <h2>多群组运营台</h2>
    </div>
    <div class="header-center">
      <div class="group-selector">
        <label>运营群组</label>
        <div class="group-chips">
          <div
            v-for="(gid, idx) in pinnedGroupIds"
            :key="gid"
            class="group-chip"
          >
            <span class="chip-name">{{ getGroupName(gid) }}</span>
            <button class="chip-remove" @click="removeGroup(idx)" title="移除">×</button>
          </div>
          <div class="add-group">
            <select @change="onAddGroup($event)" :disabled="loading">
              <option value="">+ 添加群组</option>
              <option
                v-for="g in availableGroups"
                :key="g.id"
                :value="g.id"
              >{{ g.name || g.subject || g.id }}</option>
            </select>
          </div>
        </div>
      </div>
    </div>
    <div class="header-right">
      <button class="btn-tool" @click="$emit('open-keywords')">关键词配置</button>
      <button class="btn-tool" @click="$emit('open-devices')">设备管理</button>
    </div>
  </header>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  groups: { type: Array, default: () => [] },
  allGroups: { type: Array, default: () => [] },
  pinnedGroupIds: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false }
})

const emit = defineEmits(['update:pinnedGroupIds', 'open-keywords', 'open-devices'])

const availableGroups = computed(() =>
  (props.allGroups.length > 0 ? props.allGroups : props.groups)
    .filter(g => !props.pinnedGroupIds.includes(g.id))
)

function getGroupName(gid) {
  const g = props.groups.find(x => x.id === gid) || props.allGroups.find(x => x.id === gid)
  return g?.name || g?.subject || gid
}

function onAddGroup(event) {
  const gid = event.target.value
  if (!gid) return
  emit('update:pinnedGroupIds', [...props.pinnedGroupIds, gid])
  event.target.value = ''
}

function removeGroup(idx) {
  const next = [...props.pinnedGroupIds]
  next.splice(idx, 1)
  emit('update:pinnedGroupIds', next)
}
</script>

<style scoped>
.workbench-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.75rem 1rem;
  background: #f8fafc;
  border-radius: 0.75rem;
  border: 1px solid #e2e8f0;
  flex-wrap: wrap;
}

.header-left h2 {
  margin: 0;
  font-size: 1.125rem;
  font-weight: 700;
  color: #0f172a;
  white-space: nowrap;
}

.header-center {
  flex: 1;
  min-width: 0;
}

.group-selector label {
  font-size: 0.75rem;
  font-weight: 600;
  color: #64748b;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  margin-bottom: 0.25rem;
  display: block;
}

.group-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
}

.group-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.25rem 0.5rem;
  background: #e0f2fe;
  color: #0369a1;
  border-radius: 9999px;
  font-size: 0.8125rem;
  font-weight: 500;
}

.chip-remove {
  background: none;
  border: none;
  cursor: pointer;
  color: #0369a1;
  font-size: 1rem;
  line-height: 1;
  padding: 0 0.125rem;
  opacity: 0.6;
  transition: opacity 0.15s;
}

.chip-remove:hover {
  opacity: 1;
}

.add-group select {
  padding: 0.25rem 0.5rem;
  border: 1px dashed #cbd5e1;
  border-radius: 0.5rem;
  font-size: 0.8125rem;
  color: #64748b;
  background: white;
  cursor: pointer;
}

.header-right {
  display: flex;
  gap: 0.5rem;
}

.btn-tool {
  padding: 0.375rem 0.75rem;
  background: white;
  border: 1px solid #e2e8f0;
  border-radius: 0.5rem;
  font-size: 0.8125rem;
  color: #475569;
  cursor: pointer;
  transition: all 0.15s;
}

.btn-tool:hover {
  background: #f1f5f9;
  border-color: #cbd5e1;
}

@media (max-width: 768px) {
  .workbench-header {
    flex-direction: column;
    align-items: stretch;
  }

  .header-right {
    justify-content: flex-end;
  }
}
</style>
