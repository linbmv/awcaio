<template>
  <div v-if="show" class="modal-overlay" @click="$emit('close')">
    <div class="modal-content" @click.stop>
      <h4 class="modal-title">关联发送者到用户</h4>
      <div class="modal-row">
        <label>发送者</label>
        <div class="modal-value">{{ target?.senderName || target?.senderId || '-' }}</div>
      </div>
      <div class="modal-row">
        <label>群组</label>
        <div class="modal-value">{{ target?.groupName || target?.groupId || '-' }}</div>
      </div>
      <div class="modal-row">
        <label>选择用户</label>
        <select :value="selectedUserId" class="modal-select" @change="$emit('update:selected-user-id', $event.target.value)">
          <option value="">请选择</option>
          <option v-for="user in users" :key="user.id" :value="user.id">{{ user.name || user.id }}</option>
        </select>
      </div>
      <div class="modal-actions">
        <button class="btn-secondary" @click="$emit('close')">取消</button>
        <button class="btn-primary" :disabled="!selectedUserId || loading" @click="$emit('confirm')">确认关联</button>
      </div>
    </div>
  </div>
</template>

<script setup>
defineProps({
  show: Boolean,
  target: {
    type: Object,
    default: null,
  },
  selectedUserId: {
    type: String,
    default: '',
  },
  users: {
    type: Array,
    default: () => [],
  },
  loading: Boolean,
})

defineEmits(['close', 'confirm', 'update:selected-user-id'])
</script>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 1100;
  background: rgba(15, 23, 42, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
}

.modal-content {
  width: min(28rem, 92vw);
  background: #fff;
  border-radius: 0.75rem;
  padding: 1rem;
  box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
}

.modal-title {
  margin: 0 0 1rem;
  font-size: 1rem;
  font-weight: 700;
  color: #0f172a;
}

.modal-row {
  margin-bottom: 0.875rem;
}

.modal-row label {
  display: block;
  margin-bottom: 0.375rem;
  font-size: 0.75rem;
  color: #64748b;
}

.modal-value {
  font-size: 0.875rem;
  color: #334155;
  word-break: break-word;
}

.modal-select {
  width: 100%;
  padding: 0.4rem 0.65rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  font-size: 0.8125rem;
  background: #fff;
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1rem;
}

.btn-secondary,
.btn-primary {
  border-radius: 0.5rem;
  font-size: 0.8125rem;
  cursor: pointer;
  transition: all 0.15s;
  padding: 0.45rem 0.85rem;
}

.btn-secondary {
  border: 1px solid #e2e8f0;
  background: #fff;
  color: #475569;
}

.btn-primary {
  border: 1px solid #2563eb;
  background: #2563eb;
  color: #fff;
}
</style>
