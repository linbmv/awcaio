<template>
  <form class="detail-form" @submit.prevent="$emit('submit')">
    <section class="form-section">
      <h4 class="section-title">联系方式</h4>
      <div class="grid-cols-2">
        <label class="input-group">
          <span>英文名</span>
          <input v-model.trim="form.englishName" type="text" placeholder="例如：Andrew Lin" />
        </label>
        <label class="input-group">
          <span>Email</span>
          <input v-model.trim="form.email" type="email" placeholder="name@example.com" />
        </label>
        <label class="input-group">
          <span>出生日期</span>
          <input v-model="form.birthDate" type="date" />
        </label>
        <label class="input-group">
          <span>手机号</span>
          <input v-model.trim="form.mobilePhone" type="tel" placeholder="例如 6590001234" inputmode="tel" />
        </label>
        <label class="input-group">
          <span>住宅电话</span>
          <input v-model.trim="form.homePhone" type="tel" placeholder="例如 6561234567" inputmode="tel" />
        </label>
        <label class="input-group full-row">
          <span>家庭住址</span>
          <textarea v-model.trim="form.homeAddress" rows="2" placeholder="填写详细居住地址"></textarea>
        </label>
      </div>
    </section>

    <section class="form-section">
      <h4 class="section-title">身份与信仰</h4>
      <div class="chip-container">
        <ChipField label="性别" :options="genderOpts" :value="form.gender" @select="form.gender = $event" />
        <ChipField label="身份" :options="categoryOpts" :value="form.faithCategory" @select="form.faithCategory = $event" />
        <ChipField label="当前状态" :options="statusOpts" :value="form.churchStatus" @select="form.churchStatus = $event" />
        <label class="input-group">
          <span>加入聚会</span>
          <input v-model="form.attendanceStartDate" type="date" />
        </label>
      </div>
    </section>

    <section class="form-section">
      <h4 class="section-title">受浸</h4>
      <ChipField :options="baptizedOpts" :value="form.baptized" @select="form.baptized = $event" />
      <transition name="fade">
        <div v-if="form.baptized === true" class="conditional-fields">
          <label class="input-group">
            <span>受浸日期</span>
            <input v-model="form.baptizedDate" type="date" />
          </label>
          <label class="input-group">
            <span>受浸地点</span>
            <input v-model.trim="form.baptizedLocation" type="text" placeholder="例如：新加坡聚会所" />
          </label>
        </div>
      </transition>
    </section>

    <transition name="fade">
      <section v-if="form.baptized !== true" class="form-section">
        <h4 class="section-title">决志</h4>
        <p class="section-hint">已受浸者默认包含决志，无需重复填写；如尚未受浸再填此栏。</p>
        <ChipField :options="decidedOpts" :value="form.decided" @select="form.decided = $event" />
        <transition name="fade">
          <div v-if="form.decided === true" class="conditional-fields">
            <label class="input-group">
              <span>决志日期</span>
              <input v-model="form.decidedDate" type="date" />
            </label>
            <label class="input-group">
              <span>决志地点</span>
              <input v-model.trim="form.decidedLocation" type="text" placeholder="例如：新加坡福音聚会" />
            </label>
          </div>
        </transition>
      </section>
    </transition>

    <section class="form-section">
      <h4 class="section-title">教会职事</h4>
      <label class="input-group full-row">
        <input v-model.trim="form.churchMinistry" type="text" placeholder="例如：儿童服事、事务服事、福音探访" />
      </label>
    </section>
  </form>
</template>

<script setup>
import { h } from 'vue'

// 使用渲染函数定义 ChipField，避免 runtime-only Vue 无法编译 template 字符串。
const ChipField = {
  props: {
    label: { type: String, default: '' },
    options: { type: Array, default: () => [] },
    value: { type: [String, Boolean, null], default: null }
  },
  emits: ['select'],
  setup(props, { emit }) {
    return () => h('div', { class: 'chip-group' }, [
      props.label ? h('span', { class: 'chip-label' }, props.label) : null,
      h('div', { class: 'chips' }, props.options.map(option => h('button', {
        key: String(option.v),
        type: 'button',
        class: ['chip', `chip--${option.color}`, { active: props.value === option.v }],
        'aria-pressed': props.value === option.v,
        onClick: () => emit('select', option.v)
      }, option.l)))
    ])
  }
}

defineProps({
  form: { type: Object, required: true }
})

defineEmits(['submit'])

const genderOpts = [
  { l: '未知', v: 'unknown', color: 'muted' },
  { l: '男', v: 'male', color: 'blue' },
  { l: '女', v: 'female', color: 'pink' }
]
const categoryOpts = [
  { l: '未知', v: 'unknown', color: 'muted' },
  { l: '主内', v: 'believer', color: 'blue' },
  { l: '福音', v: 'gospel_friend', color: 'orange' },
  { l: '访客', v: 'visitor', color: 'slate' }
]
const statusOpts = [
  { l: '未知', v: 'unknown', color: 'muted' },
  { l: '教会', v: 'in_church', color: 'green' },
  { l: '离开', v: 'left', color: 'slate' },
  { l: '天家', v: 'deceased', color: 'dark' }
]
const baptizedOpts = [
  { l: '未知', v: null, color: 'muted' },
  { l: '是', v: true, color: 'green' },
  { l: '否', v: false, color: 'slate' }
]
const decidedOpts = [
  { l: '未知', v: null, color: 'muted' },
  { l: '是', v: true, color: 'green' },
  { l: '否', v: false, color: 'slate' }
]
</script>

<style scoped src="./ContactProfileForm.scoped.css"></style>
