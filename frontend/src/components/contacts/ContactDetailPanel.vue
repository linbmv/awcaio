<template>
  <div class="contact-detail-modal" aria-label="联系人详细资料">
    <header class="modal-header">
      <div class="header-title">
        <h3>{{ contactName }}</h3>
        <span class="header-sub">编辑联系人资料、家庭关系与照片</span>
      </div>
      <button type="button" class="close-icon-btn" @click="$emit('close')" aria-label="关闭">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
      </button>
    </header>

    <transition name="fade">
      <div
        v-if="errorMessage || successMessage"
        class="msg-banner"
        :class="errorMessage ? 'msg-banner--error' : 'msg-banner--success'"
      >{{ errorMessage || successMessage }}</div>
    </transition>

    <div class="modal-body">
      <div v-if="loading" class="loading-state">加载中…</div>

      <template v-else>
        <ContactPhotoUploader
          :contact-id="contact.id"
          :contact-name="contactName"
          :photo="profile.photo"
          @updated="handlePhotoUpdated"
        />

        <ContactProfileForm :form="form" @submit="handleSave" />

        <!-- 目录设置 -->
        <section class="form-section">
          <h4 class="section-title">目录设置</h4>
          <ContactDirectoryControls
            :contact="contact"
            :saving="savingDirectory"
            @save="emit('save-directory', $event)"
          />
        </section>

        <!-- 家庭关系 -->
        <section class="form-section form-section--last">
          <h4 class="section-title">家庭关系</h4>
          <ContactRelationshipEditor
            :contact-id="contact.id"
            :contacts="contacts"
            :relationships="relationships"
            @updated="loadProfile"
          />
        </section>
      </template>
    </div>

    <footer class="modal-footer">
      <button type="button" class="btn btn--ghost" @click="$emit('close')">关闭</button>
      <button type="button" class="btn btn--primary" :disabled="saving || loading" @click="handleSave">
        {{ saving ? '保存中…' : '保存详细资料' }}
      </button>
    </footer>
  </div>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import ContactDirectoryControls from './ContactDirectoryControls.vue'
import ContactPhotoUploader from './ContactPhotoUploader.vue'
import ContactProfileForm from './ContactProfileForm.vue'
import ContactRelationshipEditor from './ContactRelationshipEditor.vue'
import { useContactProfiles } from '../../composables/use-contact-profiles'
import { updateContact } from '../../services/contacts-api'
import { bestName } from '../../utils/contact-display'

const props = defineProps({
  contact: { type: Object, required: true },
  contacts: { type: Array, default: () => [] },
  savingDirectory: { type: Boolean, default: false }
})

const emit = defineEmits(['close', 'save-directory', 'contact-updated'])

const { getContactProfile, updateContactProfile } = useContactProfiles()
const loading = ref(false)
const saving = ref(false)
const errorMessage = ref('')
const successMessage = ref('')
const profile = ref({})
const relationships = ref([])

const form = reactive({
  englishName: '',
  gender: 'unknown',
  homeAddress: '',
  email: '',
  baptized: null,
  baptizedLocation: '',
  baptizedDate: '',
  decided: null,
  decidedLocation: '',
  decidedDate: '',
  faithCategory: 'unknown',
  churchMinistry: '',
  churchStatus: 'unknown',
  birthDate: '',
  attendanceStartDate: '',
  mobilePhone: '',
  homePhone: ''
})

const HOME_PHONE_PATTERN = /住宅|家庭|家用|home|house|residential/i
const INTERNAL_PHONE_PATTERN = /whatsapp\s*id|jid|lid|群|group/i

// 把 phones 条目中数字与任一 @lid 本地段相同的视为"幻影手机号"，前端
// 既不展示也不允许保存。后端已有同名 isLidLocalNumber 工具兜底，这里
// 只是确保编辑面板看不到、不会被回写。
function lidLocalDigits(jid) {
  const s = String(jid || '').trim()
  if (!s.endsWith('@lid')) return ''
  return s.split('@')[0].split(':')[0].replace(/\D/g, '')
}
function collectLidLocals(contact) {
  const jids = Array.isArray(contact?.whatsappJids) ? contact.whatsappJids : []
  return jids.map(j => lidLocalDigits(j?.jid)).filter(Boolean)
}
function isLidPhantomPhone(number, lidLocals) {
  const digits = String(number || '').replace(/\D/g, '')
  return Boolean(digits) && lidLocals.includes(digits)
}

const contactName = computed(() => {
  const name = bestName(props.contact)
  return name && name !== '-' ? name : props.contact?.id || '???'
})

function applyProfile(nextProfile = {}) {
  profile.value = nextProfile
  form.englishName = nextProfile.englishName || ''
  form.gender = nextProfile.gender || 'unknown'
  form.homeAddress = nextProfile.homeAddress || ''
  form.email = nextProfile.email || ''
  form.baptized = nextProfile.baptized ?? null
  form.baptizedLocation = nextProfile.baptizedLocation || ''
  form.baptizedDate = nextProfile.baptizedDate || ''
  form.decided = nextProfile.decided ?? null
  form.decidedLocation = nextProfile.decidedLocation || ''
  form.decidedDate = nextProfile.decidedDate || ''
  form.faithCategory = nextProfile.faithCategory || 'unknown'
  form.churchMinistry = nextProfile.churchMinistry || ''
  form.churchStatus = nextProfile.churchStatus || 'unknown'
  form.birthDate = nextProfile.birthDate || ''
  form.attendanceStartDate = nextProfile.attendanceStartDate || ''
}

function applyPhones() {
  const phones = Array.isArray(props.contact?.phones) ? props.contact.phones : []
  const lidLocals = collectLidLocals(props.contact)
  const visible = phones.filter(p => !isLidPhantomPhone(p?.number, lidLocals))
  const homeEntry = visible.find(p => HOME_PHONE_PATTERN.test(p?.label || ''))
  const mobileEntry = visible.find(p => p !== homeEntry && !INTERNAL_PHONE_PATTERN.test(p?.label || ''))
  form.mobilePhone = mobileEntry?.number || ''
  form.homePhone = homeEntry?.number || ''
}

async function loadProfile() {
  if (!props.contact?.id) return
  loading.value = true
  errorMessage.value = ''
  try {
    const payload = await getContactProfile(props.contact.id)
    applyProfile(payload.profile || {})
    applyPhones()
    relationships.value = Array.isArray(payload.relationships) ? payload.relationships : []
  } catch (error) {
    errorMessage.value = error.message || '加载联系人详情失败'
  } finally {
    loading.value = false
  }
}

function buildPhonesPayload() {
  const existing = Array.isArray(props.contact?.phones) ? [...props.contact.phones] : []
  const lidLocals = collectLidLocals(props.contact)
  // 保存路径同步过滤 LID 幻影：避免编辑面板把历史脏数据原样回写
  const sanitized = existing.filter(p => !isLidPhantomPhone(p?.number, lidLocals))
  const homeEntry = sanitized.find(p => HOME_PHONE_PATTERN.test(p?.label || ''))
  const internalEntries = sanitized.filter(p => INTERNAL_PHONE_PATTERN.test(p?.label || ''))
  const others = sanitized.filter(p => p !== homeEntry && !INTERNAL_PHONE_PATTERN.test(p?.label || ''))
  const mobileEntry = others[0] || null
  const remainder = others.slice(1)

  const next = [...internalEntries]
  const mobile = form.mobilePhone.trim()
  if (mobile && !isLidPhantomPhone(mobile, lidLocals)) {
    next.push({
      ...(mobileEntry || {}),
      number: mobile,
      label: mobileEntry?.label || '手机',
      isPrimary: true
    })
  }
  const home = form.homePhone.trim()
  if (home && !isLidPhantomPhone(home, lidLocals)) {
    next.push({
      ...(homeEntry || {}),
      number: home,
      label: homeEntry?.label || '住宅',
      isPrimary: false
    })
  }
  for (const item of remainder) {
    if (!item?.number) continue
    next.push({ ...item, isPrimary: false })
  }
  return next
}

function phonesDiffer(nextPhones) {
  const current = Array.isArray(props.contact?.phones) ? props.contact.phones : []
  if (current.length !== nextPhones.length) return true
  for (let i = 0; i < nextPhones.length; i += 1) {
    const a = current[i] || {}
    const b = nextPhones[i] || {}
    if ((a.number || '') !== (b.number || '')) return true
    if ((a.label || '') !== (b.label || '')) return true
    if (Boolean(a.isPrimary) !== Boolean(b.isPrimary)) return true
  }
  return false
}

async function saveContactPhones() {
  const nextPhones = buildPhonesPayload()
  if (!phonesDiffer(nextPhones)) return false
  await updateContact(props.contact.id, { phones: nextPhones }, '???????')
  return true
}

async function handleSave() {
  if (saving.value) return
  saving.value = true
  errorMessage.value = ''
  successMessage.value = ''
  try {
    const isBaptized = form.baptized === true
    const profilePayload = {
      englishName: form.englishName,
      gender: form.gender,
      homeAddress: form.homeAddress,
      email: form.email,
      birthDate: form.birthDate,
      baptized: form.baptized,
      baptizedLocation: isBaptized ? form.baptizedLocation : '',
      baptizedDate: isBaptized ? form.baptizedDate : '',
      // 受浸已包含决志：受浸 = true 时强制覆盖决志字段（决志 = true、清空日期与地点，
      // 由前端继续展示"决志地点 = 受浸地点"则交给用户决定，此处只保证数据一致）。
      decided: isBaptized ? true : form.decided,
      decidedLocation: isBaptized ? '' : (form.decided === true ? form.decidedLocation : ''),
      decidedDate: isBaptized ? '' : (form.decided === true ? form.decidedDate : ''),
      faithCategory: form.faithCategory,
      churchMinistry: form.churchMinistry,
      churchStatus: form.churchStatus,
      attendanceStartDate: form.attendanceStartDate
    }
    const payload = await updateContactProfile(props.contact.id, profilePayload)
    applyProfile(payload.profile || {})
    const phonesChanged = await saveContactPhones()
    successMessage.value = '联系人详细资料已保存'
    setTimeout(() => { successMessage.value = '' }, 3000)
    if (phonesChanged) emit('contact-updated')
  } catch (error) {
    errorMessage.value = error.message || '保存联系人详情失败'
    setTimeout(() => { errorMessage.value = '' }, 5000)
  } finally {
    saving.value = false
  }
}

function handlePhotoUpdated(photo) {
  profile.value = { ...profile.value, photo }
}

watch(() => props.contact?.id, () => loadProfile(), { immediate: true })
watch(() => props.contact?.phones, () => applyPhones(), { deep: true })
</script>

<style scoped src="./ContactDetailPanel.scoped.css"></style>
