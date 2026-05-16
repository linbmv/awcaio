<template>
  <section class="contact-photo" aria-label="联系人照片">
    <div class="photo-preview">
      <img v-if="photoUrl" :src="photoUrl" alt="联系人照片" />
      <span v-else>{{ initials }}</span>
    </div>
    <div class="photo-actions">
      <input
        ref="fileInputRef"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        @change="handleFileChange"
      />
      <div class="photo-buttons">
        <button type="button" :disabled="uploading || !selectedFile" @click="uploadPhoto">
          {{ uploading ? '上传中...' : '上传照片' }}
        </button>
        <button type="button" :disabled="uploading || !photoUrl" @click="removePhoto">删除照片</button>
      </div>
      <p class="photo-hint">支持 JPG、PNG、WebP，最大 2MB。</p>
      <p v-if="errorMessage" class="photo-error">{{ errorMessage }}</p>
    </div>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useContactProfiles } from '../../composables/use-contact-profiles'

const props = defineProps({
  contactId: { type: String, required: true },
  contactName: { type: String, default: '' },
  photo: { type: Object, default: () => ({}) }
})

const emit = defineEmits(['updated'])

const { getContactPhotoBlob, uploadContactPhoto, deleteContactPhoto } = useContactProfiles()
const fileInputRef = ref(null)
const selectedFile = ref(null)
const photoUrl = ref('')
const uploading = ref(false)
const errorMessage = ref('')

const initials = computed(() => String(props.contactName || '?').trim().slice(0, 2) || '?')

function revokePhotoUrl() {
  if (photoUrl.value) {
    URL.revokeObjectURL(photoUrl.value)
    photoUrl.value = ''
  }
}

async function loadPhoto() {
  revokePhotoUrl()
  errorMessage.value = ''
  try {
    const blob = await getContactPhotoBlob(props.contactId)
    if (blob) {
      photoUrl.value = URL.createObjectURL(blob)
    }
  } catch (error) {
    errorMessage.value = error.message || '加载照片失败'
  }
}

function handleFileChange(event) {
  errorMessage.value = ''
  const file = event.target.files?.[0] || null
  if (!file) {
    selectedFile.value = null
    return
  }
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    selectedFile.value = null
    errorMessage.value = '只支持 JPG、PNG 或 WebP 图片'
    return
  }
  if (file.size > 2 * 1024 * 1024) {
    selectedFile.value = null
    errorMessage.value = '照片不能超过 2MB'
    return
  }
  selectedFile.value = file
}

async function uploadPhoto() {
  if (!selectedFile.value) return
  uploading.value = true
  errorMessage.value = ''
  try {
    const payload = await uploadContactPhoto(props.contactId, selectedFile.value)
    selectedFile.value = null
    if (fileInputRef.value) fileInputRef.value.value = ''
    await loadPhoto()
    emit('updated', payload.photo)
  } catch (error) {
    errorMessage.value = error.message || '上传照片失败'
  } finally {
    uploading.value = false
  }
}

async function removePhoto() {
  uploading.value = true
  errorMessage.value = ''
  try {
    const payload = await deleteContactPhoto(props.contactId)
    selectedFile.value = null
    if (fileInputRef.value) fileInputRef.value.value = ''
    revokePhotoUrl()
    emit('updated', payload.photo)
  } catch (error) {
    errorMessage.value = error.message || '删除照片失败'
  } finally {
    uploading.value = false
  }
}

watch(() => [props.contactId, props.photo?.updatedAt], () => {
  if (props.contactId) loadPhoto()
}, { immediate: true })

onBeforeUnmount(revokePhotoUrl)
</script>

<style scoped>
.contact-photo {
  display: flex;
  gap: 1rem;
  align-items: center;
}

.photo-preview {
  width: 96px;
  height: 96px;
  border-radius: 999px;
  background: #e2e8f0;
  display: grid;
  place-items: center;
  overflow: hidden;
  color: #475569;
  font-weight: 700;
  flex: 0 0 auto;
}

.photo-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.photo-actions {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.photo-actions input {
  max-width: 260px;
}

.photo-buttons {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.photo-buttons button {
  border: 1px solid #cbd5e1;
  background: #fff;
  border-radius: 0.5rem;
  padding: 0.45rem 0.75rem;
  cursor: pointer;
}

.photo-buttons button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.photo-hint,
.photo-error {
  margin: 0;
  font-size: 0.82rem;
}

.photo-hint {
  color: #64748b;
}

.photo-error {
  color: #b91c1c;
}
</style>
