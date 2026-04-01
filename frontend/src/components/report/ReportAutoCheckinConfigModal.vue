<template>
  <Teleport to="body">
    <div v-if="modelValue" class="modal-overlay" @click.self="$emit('update:modelValue', false)">
      <div class="modal-content config-modal" @click.stop>
        <h3 class="modal-header">打卡识别配置</h3>

        <section class="config-section">
          <div class="section-header">
            <h4>关键词</h4>
            <button @click="localKeywords.push('')" class="btn-add" type="button">+ 添加关键词</button>
          </div>
          <div class="section-body keywords-editor">
            <div v-if="localKeywords.length === 0" class="empty-hint">暂无关键词</div>
            <div v-for="(kw, idx) in localKeywords" :key="`kw-${idx}`" class="keyword-row">
              <input v-model="localKeywords[idx]" placeholder="输入关键词" class="keyword-input" />
              <button @click="localKeywords.splice(idx, 1)" class="btn-remove" type="button">×</button>
            </div>
          </div>
        </section>

        <section class="config-section">
          <div class="section-header">
            <h4>归一规则</h4>
            <button @click="localRules.push({ from: '', to: '', enabled: true })" class="btn-add" type="button">+ 添加归一规则</button>
          </div>
          <div class="section-body rules-editor">
            <div v-if="localRules.length === 0" class="empty-hint">暂无归一规则</div>
            <div v-for="(rule, idx) in localRules" :key="ruleKey(rule, idx)" class="rule-row">
              <label class="toggle">
                <input v-model="localRules[idx].enabled" type="checkbox" />
                <span>{{ localRules[idx].enabled ? '启用' : '禁用' }}</span>
              </label>
              <input v-model="localRules[idx].from" placeholder="from（原文）" class="rule-input" />
              <span class="arrow">→</span>
              <input v-model="localRules[idx].to" placeholder="to（目标）" class="rule-input" />
              <button @click="localRules.splice(idx, 1)" class="btn-remove" type="button">×</button>
            </div>
          </div>
        </section>

        <div class="modal-actions">
          <button @click="handleSave" class="btn-primary" :disabled="saving" type="button">
            {{ saving ? '保存中...' : '保存' }}
          </button>
          <button @click="$emit('update:modelValue', false)" class="btn-secondary" type="button">取消</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref, watch } from 'vue'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  config: { type: Object, default: null }
})

const emit = defineEmits(['update:modelValue', 'save'])

const localKeywords = ref([])
const localRules = ref([])
const saving = ref(false)

function normalizeRule(raw = {}) {
  return {
    from: String(raw?.from || ''),
    to: String(raw?.to || ''),
    enabled: raw?.enabled !== false,
  }
}

function ruleKey(rule, idx) {
  return `${String(rule?.from || '').trim()}__${String(rule?.to || '').trim()}__${idx}`
}

function resetDraftFromConfig(config = {}) {
  localKeywords.value = Array.isArray(config?.keywords) ? [...config.keywords] : []
  localRules.value = Array.isArray(config?.normalizationRules)
    ? config.normalizationRules.map(normalizeRule)
    : []
}

watch(() => props.modelValue, (open) => {
  if (open) {
    resetDraftFromConfig(props.config || {})
  }
}, { immediate: true })

async function handleSave() {
  saving.value = true
  try {
    const keywords = localKeywords.value
      .map(keyword => String(keyword || '').trim())
      .filter(Boolean)

    const normalizationRules = localRules.value
      .map(normalizeRule)
      .map(rule => ({
        from: rule.from.trim(),
        to: rule.to.trim(),
        enabled: rule.enabled !== false,
      }))
      .filter(rule => rule.from && rule.to)

    emit('save', {
      ...(props.config || {}),
      keywords,
      normalizationRules,
    })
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
  max-width: 880px;
  width: 92%;
  max-height: 82vh;
  overflow-y: auto;
  box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
}

.modal-header {
  margin: 0 0 1rem;
  font-size: 1.125rem;
  font-weight: 600;
  color: #1e293b;
}

.config-section + .config-section {
  margin-top: 1.25rem;
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.75rem;
}

.section-header h4 {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
  color: #334155;
}

.section-body {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.empty-hint {
  color: #64748b;
  font-size: 0.875rem;
  padding: 0.75rem;
  border: 1px dashed #cbd5e1;
  border-radius: 0.5rem;
  background: #f8fafc;
}

.keyword-row,
.rule-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.rule-row {
  padding: 0.5rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.5rem;
  background: #ffffff;
}

.keyword-input,
.rule-input {
  flex: 1;
  min-width: 0;
  padding: 0.5rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.375rem;
  font-size: 0.875rem;
}

.toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-width: 72px;
  font-size: 0.75rem;
  color: #475569;
}

.arrow {
  color: #64748b;
  font-weight: 700;
}

.btn-remove {
  padding: 0.25rem 0.5rem;
  border: 1px solid #fecaca;
  border-radius: 0.375rem;
  background: #fef2f2;
  color: #dc2626;
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
}

.btn-add {
  padding: 0.5rem 0.75rem;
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
