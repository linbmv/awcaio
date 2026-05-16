<template>
  <div class="dir-controls">
    <div class="seg-group">
      <span class="seg-label">状态</span>
      <div class="seg">
        <button
          type="button"
          :class="['seg-btn', { active: !archived }]"
          :aria-pressed="!archived"
          @click="archived = false"
        >常用</button>
        <button
          type="button"
          :class="['seg-btn', { active: archived }]"
          :aria-pressed="archived"
          @click="archived = true"
        >归档</button>
      </div>
    </div>

    <label class="dir-controls__wide">
      <span class="seg-label">目录分组</span>
      <input v-model.trim="groupText" type="text" placeholder="用逗号分隔，如：学生, 青年" />
    </label>

    <button type="button" class="save-btn" :disabled="saving" @click="save">
      {{ saving ? '保存中…' : '保存目录设置' }}
    </button>
  </div>
</template>

<script setup>
import { ref, watch } from 'vue'

const props = defineProps({
  contact: { type: Object, required: true },
  saving: { type: Boolean, default: false }
})

const emit = defineEmits(['save'])

const archived = ref(false)
const groupText = ref('')

function applyContact(contact = {}) {
  archived.value = contact.archiveStatus === 'archived'
  groupText.value = Array.isArray(contact.directoryGroupIds) ? contact.directoryGroupIds.join(', ') : ''
}

function normalizeGroupIds(text) {
  return [...new Set(
    String(text || '')
      .split(/[，,;；\n]/)
      .map(item => item.trim())
      .filter(Boolean)
  )]
}

function save() {
  emit('save', {
    archiveStatus: archived.value ? 'archived' : 'active',
    directoryVisibility: 'full',
    directoryGroupIds: normalizeGroupIds(groupText.value)
  })
}

watch(() => props.contact?.id, () => applyContact(props.contact), { immediate: true })
watch(() => [props.contact?.archiveStatus, props.contact?.directoryGroupIds], () => applyContact(props.contact))
</script>

<style scoped>
.dir-controls {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}

.seg-group {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.seg-label {
  font-size: 0.74rem;
  font-weight: 700;
  color: #64748b;
}

.seg {
  display: inline-flex;
  background: #e2e8f0;
  border-radius: 0.5rem;
  padding: 3px;
  width: fit-content;
}

.seg-btn {
  border: 0;
  background: transparent;
  padding: 0.3rem 0.95rem;
  font-size: 0.82rem;
  font-weight: 600;
  color: #64748b;
  cursor: pointer;
  border-radius: 0.375rem;
  transition: background 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}

.seg-btn:hover:not(.active) {
  color: #1e293b;
}

.seg-btn.active {
  background: #fff;
  color: #2563eb;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.dir-controls__wide {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.dir-controls__wide input {
  border: 1px solid #e2e8f0;
  border-radius: 0.5rem;
  padding: 0.45rem 0.7rem;
  font: inherit;
  background: #fff;
  color: #0f172a;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.dir-controls__wide input:focus {
  outline: none;
  border-color: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
}

.save-btn {
  align-self: flex-start;
  border: 0;
  background: #2563eb;
  color: #fff;
  border-radius: 0.5rem;
  padding: 0.45rem 1rem;
  font-size: 0.83rem;
  font-weight: 700;
  cursor: pointer;
  transition: background 0.15s ease, opacity 0.15s ease;
}

.save-btn:hover:not(:disabled) {
  background: #1d4ed8;
}

.save-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
