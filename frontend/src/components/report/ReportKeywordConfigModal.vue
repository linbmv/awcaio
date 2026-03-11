<template>
  <Teleport to="body">
    <div v-if="modelValue" class="modal-overlay" @click.self="$emit('update:modelValue', false)">
      <div class="modal-content keywords-modal" @click.stop>
        <h3 class="modal-header">关键词管理</h3>
        <div class="keywords-editor">
          <div v-for="(kw, idx) in localKeywords" :key="idx" class="keyword-row">
            <input v-model="localKeywords[idx]" placeholder="输入关键词" class="keyword-input" />
            <button @click="localKeywords.splice(idx, 1)" class="btn-remove">×</button>
          </div>
          <button @click="localKeywords.push('')" class="btn-add">+ 添加关键词</button>
        </div>
        <div class="modal-actions">
          <button @click="handleSave" class="btn-primary" :disabled="saving">
            {{ saving ? '保存中...' : '保存' }}
          </button>
          <button @click="$emit('update:modelValue', false)" class="btn-secondary">取消</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref, watch } from 'vue'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  keywords: { type: Array, default: () => [] },
  config: { type: Object, default: null }
})

const emit = defineEmits(['update:modelValue', 'save'])

const localKeywords = ref([])
const saving = ref(false)

watch(() => props.modelValue, (open) => {
  if (open) {
    localKeywords.value = [...props.keywords]
  }
})

async function handleSave() {
  saving.value = true
  try {
    const filtered = localKeywords.value.filter(k => k.trim())
    emit('save', { ...(props.config || {}), keywords: filtered })
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 1100;
  background: rgba(0, 0, 0, 0.4);
  display: flex;
  justify-content: center;
  align-items: center;
}

.modal-content {
  background: white;
  border-radius: 0.75rem;
  padding: 1.5rem;
  max-width: 500px;
  width: 90%;
  max-height: 80vh;
  overflow-y: auto;
  box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
}

.modal-header {
  margin: 0 0 1rem;
  font-size: 1.125rem;
  font-weight: 600;
  color: #1e293b;
}

.keywords-editor {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.keyword-row {
  display: flex;
  gap: 0.5rem;
}

.keyword-input {
  flex: 1;
  padding: 0.5rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.375rem;
  font-size: 0.875rem;
}

.btn-remove {
  padding: 0.25rem 0.5rem;
  border: 1px solid #fecaca;
  border-radius: 0.375rem;
  background: #fef2f2;
  color: #dc2626;
  cursor: pointer;
  font-size: 1rem;
}

.btn-add {
  padding: 0.5rem;
  border: 1px dashed #cbd5e1;
  border-radius: 0.375rem;
  background: white;
  color: #64748b;
  cursor: pointer;
  font-size: 0.8125rem;
}

.btn-add:hover { background: #f8fafc; }

.modal-actions {
  display: flex;
  gap: 0.5rem;
  justify-content: flex-end;
  margin-top: 1rem;
  padding-top: 0.75rem;
  border-top: 1px solid #f1f5f9;
}

.btn-primary,
.btn-secondary {
  padding: 0.5rem 1rem;
  border: none;
  border-radius: 0.5rem;
  cursor: pointer;
  font-size: 0.875rem;
  font-weight: 500;
}

.btn-primary {
  background: #2563eb;
  color: white;
}

.btn-primary:hover:not(:disabled) { background: #1d4ed8; }

.btn-secondary {
  background: #f1f5f9;
  color: #475569;
  border: 1px solid #e2e8f0;
}

.btn-secondary:hover { background: #e2e8f0; }

button:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
