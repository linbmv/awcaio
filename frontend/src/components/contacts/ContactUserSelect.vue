<template>
  <select
    class="link-select link-select--full"
    :class="{ 'link-select--cta': cta }"
    :aria-label="label"
    @change="handleChange"
  >
    <option value="">{{ label }}</option>
    <option v-for="user in users" :key="user.id" :value="user.id" :disabled="user.disabled">
      {{ user.name }}{{ user.linkedContactName ? `（已关联：${user.linkedContactName}）` : '' }}{{ user._matchHint ? ' ★' : '' }}
    </option>
  </select>
</template>

<script setup>
defineProps({
  users: { type: Array, default: () => [] },
  label: { type: String, required: true },
  cta: { type: Boolean, default: false }
})

const emit = defineEmits(['select'])

function handleChange(event) {
  const value = event.target.value
  if (!value) return
  event.target.value = ''
  emit('select', value)
}
</script>
