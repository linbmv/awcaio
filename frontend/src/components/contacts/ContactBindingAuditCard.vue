<template>
  <section class="audit-card" :class="{ 'audit-card--open': open }">
    <button type="button" class="audit-card__bar" @click="$emit('toggle')">
      <span class="audit-card__label">绑定审计</span>
      <span class="audit-pill audit-pill--ok">完整 {{ audit.complete }}</span>
      <span class="audit-pill audit-pill--warn">缺失 {{ audit.incomplete }}</span>
      <span class="audit-card__spacer"></span>
      <span class="audit-card__refresh" @click.stop="$emit('refresh')">刷新</span>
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
    <div v-if="open" class="audit-card__body">
      <div v-if="audit.incompleteItems?.length" class="audit-card__items">
        <span
          v-for="item in audit.incompleteItems"
          :key="item.userId"
          class="audit-card__item"
          :title="identityTitle(item)"
        >
          {{ item.name }}<em>缺 {{ item.missing.join('、') }}</em>
        </span>
      </div>
      <p v-else class="audit-card__empty">所有用户身份字段已完整绑定。</p>
    </div>
  </section>
</template>

<script setup>
defineProps({
  audit: { type: Object, required: true },
  open: { type: Boolean, default: false }
})

defineEmits(['toggle', 'refresh'])

function identityTitle(item) {
  const contactId = item.whatsappContactId || '未绑定'
  const lid = item.whatsappLid || '未绑定'
  const phone = item.whatsappPhone || '未绑定'
  return `JID: ${contactId}\nLID: ${lid}\n电话: ${phone}`
}
</script>

<style scoped>
.audit-card {
  border: 1px solid #fde68a;
  background: #fffbeb;
  border-radius: 0.75rem;
  overflow: hidden;
}

.audit-card__bar {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  width: 100%;
  padding: 0.65rem 0.9rem;
  background: transparent;
  border: 0;
  cursor: pointer;
  text-align: left;
}

.audit-card__label {
  font-weight: 700;
  color: #92400e;
  font-size: 0.9rem;
}

.audit-card__spacer {
  flex: 1;
}

.audit-card__refresh {
  color: #1d4ed8;
  font-size: 0.8rem;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.audit-card .caret {
  width: 12px;
  height: 12px;
  color: #92400e;
  transition: transform 0.15s ease;
}

.audit-card--open .caret {
  transform: rotate(180deg);
}

.audit-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.18rem 0.6rem;
  border-radius: 9999px;
  font-size: 0.78rem;
  font-weight: 700;
}

.audit-pill--ok {
  background: #dcfce7;
  color: #166534;
}

.audit-pill--warn {
  background: #fef3c7;
  color: #92400e;
}

.audit-card__body {
  padding: 0 0.9rem 0.8rem;
}

.audit-card__items {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.audit-card__item {
  display: inline-flex;
  gap: 0.3rem;
  padding: 0.25rem 0.55rem;
  background: #fff;
  border: 1px solid #fde68a;
  border-radius: 0.4rem;
  color: #9a3412;
  font-size: 0.8rem;
}

.audit-card__item em {
  font-style: normal;
  color: #b45309;
}

.audit-card__empty {
  margin: 0;
  color: #475569;
  font-size: 0.88rem;
}
</style>
