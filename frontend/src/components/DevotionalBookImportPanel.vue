<template>
  <section class="devotional-import-panel" aria-label="属灵书籍导入面板">
    <header class="panel-header">
      <div>
        <h3>属灵书籍导入</h3>
        <p>上传或粘贴书籍内容，自动解析并写入圣徒日历数据。</p>
      </div>
      <button type="button" class="refresh-btn" :disabled="booksLoading" @click="loadBooks">
        {{ booksLoading ? '刷新中...' : '刷新书籍列表' }}
      </button>
    </header>

    <p v-if="errorMessage" class="feedback feedback--error" role="alert" aria-live="assertive">{{ errorMessage }}</p>
    <p v-else-if="successMessage" class="feedback feedback--success" role="status" aria-live="polite">{{ successMessage }}</p>

    <div class="panel-grid">
      <div class="card">
        <h4>1. 书籍配置</h4>

        <div class="field-row">
          <label for="book-key">bookKey</label>
          <input
            id="book-key"
            v-model.trim="form.bookKey"
            type="text"
            placeholder="例如：kuangye"
            autocomplete="off"
          />
        </div>

        <div class="field-row">
          <label for="book-name">书名</label>
          <input id="book-name" v-model.trim="form.name" type="text" placeholder="例如：荒漠甘泉" />
        </div>

        <div class="two-cols">
          <div class="field-row">
            <label for="book-author">作者</label>
            <input id="book-author" v-model.trim="form.author" type="text" placeholder="可选" />
          </div>
          <div class="field-row">
            <label for="book-emoji">emoji</label>
            <input id="book-emoji" v-model.trim="form.emoji" type="text" placeholder="可选" />
          </div>
        </div>

        <div class="two-cols">
          <div class="field-row">
            <label for="book-suffix">后缀</label>
            <input id="book-suffix" v-model.trim="form.suffix" type="text" placeholder="可选" />
          </div>
          <div class="field-row">
            <label for="book-file">存储文件名</label>
            <input id="book-file" v-model.trim="form.file" type="text" placeholder="例如：kuangye-calendar.json" />
          </div>
        </div>

        <div class="two-cols">
          <div class="field-row">
            <label for="default-year">默认年份</label>
            <input id="default-year" v-model.number="form.defaultYear" type="number" min="1900" max="2999" />
          </div>
          <label class="checkbox-row">
            <input v-model="form.overwrite" type="checkbox" />
            <span>覆盖同日期已有内容</span>
          </label>
        </div>

        <div class="field-row">
          <label for="book-note">备注</label>
          <textarea id="book-note" v-model.trim="form.note" rows="3" placeholder="可选"></textarea>
        </div>

        <div class="field-row">
          <label for="existing-book">载入已有书籍配置</label>
          <select id="existing-book" v-model="selectedBookKey" @change="handleSelectBook">
            <option value="">请选择</option>
            <option v-for="book in books" :key="book.key" :value="book.key">
              {{ book.key }}{{ book.name ? ` · ${book.name}` : '' }}
            </option>
          </select>
        </div>
      </div>

      <div class="card">
        <h4>2. 导入内容</h4>

        <div class="field-row">
          <label for="source-file">上传文本/JSON 文件</label>
          <input
            id="source-file"
            type="file"
            accept=".txt,.json,.md,text/plain,application/json"
            @change="handleFileChange"
          />
          <small v-if="selectedFileName" class="muted">当前文件：{{ selectedFileName }}</small>
        </div>

        <div class="field-row">
          <label for="source-text">导入内容（支持 JSON 或纯文本）</label>
          <textarea
            id="source-text"
            v-model="sourceText"
            rows="14"
            placeholder="可直接粘贴 JSON 数组/对象，或按日期分段的文本内容"
          ></textarea>
        </div>

        <div class="actions">
          <button type="button" class="primary-btn" :disabled="importing" @click="handleImport">
            {{ importing ? '导入中...' : '开始导入' }}
          </button>
          <button type="button" class="secondary-btn" :disabled="importing" @click="resetSource">
            清空内容
          </button>
        </div>

        <div v-if="importResult" class="result-card">
          <h5>导入结果</h5>
          <div class="result-grid">
            <span>bookKey</span>
            <strong>{{ importResult.bookKey || '-' }}</strong>
            <span>新增</span>
            <strong>{{ importResult.added ?? 0 }}</strong>
            <span>更新</span>
            <strong>{{ importResult.updated ?? 0 }}</strong>
            <span>总条数</span>
            <strong>{{ importResult.total ?? 0 }}</strong>
            <span>解析条数</span>
            <strong>{{ importResult.parsed ?? 0 }}</strong>
          </div>
        </div>
      </div>

      <div class="card">
        <h4>3. 快速校验</h4>
        <p class="muted">导入后可按日期查询当前书籍内容，确认解析结果。</p>

        <div class="two-cols">
          <div class="field-row">
            <label for="preview-date">日期</label>
            <input id="preview-date" v-model="previewDate" type="date" />
          </div>
          <div class="actions align-end">
            <button type="button" class="secondary-btn" :disabled="querying" @click="handleQueryByDate">
              {{ querying ? '查询中...' : '按日期查询' }}
            </button>
          </div>
        </div>

        <div v-if="previewResult" class="preview-result">
          <p><strong>{{ previewResult.date || previewDate }}</strong></p>
          <pre>{{ previewResult.content || '该日期暂无内容' }}</pre>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import apiService from '../services/api'

const books = ref([])
const booksLoading = ref(false)
const importing = ref(false)
const querying = ref(false)
const selectedFileName = ref('')
const selectedBookKey = ref('')
const sourceText = ref('')
const importResult = ref(null)
const previewResult = ref(null)
const errorMessage = ref('')
const successMessage = ref('')

const form = ref({
  bookKey: '',
  name: '',
  author: '',
  emoji: '',
  suffix: '',
  file: '',
  note: '',
  defaultYear: new Date().getFullYear(),
  overwrite: false
})

const previewDate = ref(new Date().toISOString().split('T')[0])

function clearFeedback() {
  errorMessage.value = ''
  successMessage.value = ''
}

function setError(message) {
  errorMessage.value = message || '操作失败'
  successMessage.value = ''
}

function setSuccess(message) {
  successMessage.value = message || '操作成功'
  errorMessage.value = ''
}

function resolveErrorMessage(error, fallback = '请求失败') {
  return error?.response?.data?.error
    || error?.response?.data?.message
    || error?.message
    || fallback
}

async function loadBooks() {
  booksLoading.value = true
  try {
    const response = await apiService.listDevotionalBooks()
    books.value = Array.isArray(response?.data?.books) ? response.data.books : []
  } catch (error) {
    setError(resolveErrorMessage(error, '加载书籍列表失败'))
  } finally {
    booksLoading.value = false
  }
}

function applyBook(book) {
  form.value.bookKey = String(book?.key || '').trim()
  form.value.name = String(book?.name || '').trim()
  form.value.author = String(book?.author || '').trim()
  form.value.emoji = String(book?.emoji || '').trim()
  form.value.suffix = String(book?.suffix || '').trim()
  form.value.file = String(book?.file || '').trim()
  form.value.note = String(book?.note || '').trim()
}

async function handleSelectBook() {
  if (!selectedBookKey.value) return
  clearFeedback()
  try {
    const response = await apiService.getDevotionalBook(selectedBookKey.value)
    const book = response?.data
    if (!book) {
      throw new Error('书籍配置不存在')
    }
    applyBook(book)
    setSuccess(`已载入书籍配置：${book.key || selectedBookKey.value}`)
  } catch (error) {
    setError(resolveErrorMessage(error, '载入书籍配置失败'))
  }
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('文件读取失败'))
    reader.readAsText(file, 'utf-8')
  })
}

async function handleFileChange(event) {
  const input = event?.target
  const file = input?.files?.[0]
  if (!file) return

  try {
    const content = await readFileAsText(file)
    sourceText.value = content
    selectedFileName.value = file.name
    if (!String(form.value.file || '').trim()) {
      form.value.file = file.name
    }
    setSuccess(`已加载文件：${file.name}`)
  } catch (error) {
    setError(resolveErrorMessage(error, '读取文件失败'))
  } finally {
    if (input) {
      input.value = ''
    }
  }
}

function buildImportPayload() {
  const bookKey = String(form.value.bookKey || '').trim()
  if (!bookKey) {
    throw new Error('请先填写 bookKey')
  }

  const source = String(sourceText.value || '').trim()
  if (!source) {
    throw new Error('请先粘贴或上传导入内容')
  }

  const payload = {
    bookKey,
    overwrite: form.value.overwrite === true
  }

  if (form.value.defaultYear) {
    payload.defaultYear = Number(form.value.defaultYear)
  }

  for (const key of ['name', 'author', 'emoji', 'suffix', 'file', 'note']) {
    const value = String(form.value[key] || '').trim()
    if (value) {
      payload[key] = value
    }
  }

  try {
    payload.data = JSON.parse(source)
  } catch {
    payload.text = source
  }

  return payload
}

async function handleImport() {
  importing.value = true
  clearFeedback()

  try {
    const payload = buildImportPayload()
    const response = await apiService.importDevotionalBook(payload)
    importResult.value = response?.data || null

    const added = Number(importResult.value?.added || 0)
    const updated = Number(importResult.value?.updated || 0)
    const total = Number(importResult.value?.total || 0)
    setSuccess(`导入完成：新增 ${added}，更新 ${updated}，总计 ${total}`)

    await loadBooks()
  } catch (error) {
    setError(resolveErrorMessage(error, '导入失败'))
  } finally {
    importing.value = false
  }
}

function resetSource() {
  sourceText.value = ''
  selectedFileName.value = ''
  importResult.value = null
  previewResult.value = null
  clearFeedback()
}

async function handleQueryByDate() {
  clearFeedback()

  const bookKey = String(form.value.bookKey || '').trim()
  if (!bookKey) {
    setError('请先填写或载入 bookKey')
    return
  }

  if (!previewDate.value) {
    setError('请选择查询日期')
    return
  }

  querying.value = true
  try {
    const response = await apiService.getDevotionalCalendarByDate({
      bookKey,
      date: previewDate.value
    })
    previewResult.value = response?.data || null
    setSuccess('查询完成')
  } catch (error) {
    previewResult.value = null
    setError(resolveErrorMessage(error, '查询失败'))
  } finally {
    querying.value = false
  }
}

onMounted(async () => {
  await loadBooks()
})
</script>

<style scoped>
.devotional-import-panel {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.panel-header h3 {
  margin: 0;
  font-size: 1.2rem;
  color: #0f172a;
}

.panel-header p {
  margin: 0.25rem 0 0;
  color: #64748b;
  font-size: 0.9rem;
}

.panel-grid {
  display: grid;
  gap: 1rem;
}

.card {
  border: 1px solid #e2e8f0;
  border-radius: 0.75rem;
  padding: 1rem;
  background: #fff;
}

.card h4 {
  margin: 0 0 0.75rem;
  color: #0f172a;
}

.card h5 {
  margin: 0 0 0.5rem;
  color: #0f172a;
}

.two-cols {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}

.field-row {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  margin-bottom: 0.75rem;
}

.field-row label {
  font-size: 0.85rem;
  color: #334155;
  font-weight: 600;
}

.field-row input,
.field-row select,
.field-row textarea {
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  padding: 0.5rem 0.65rem;
  font-size: 0.9rem;
}

.checkbox-row {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: 1.7rem;
  font-size: 0.9rem;
  color: #334155;
}

.actions {
  display: flex;
  gap: 0.5rem;
}

.align-end {
  align-items: flex-end;
}

.primary-btn,
.secondary-btn,
.refresh-btn {
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  cursor: pointer;
  padding: 0.5rem 0.9rem;
  font-size: 0.9rem;
}

.primary-btn {
  background: #2563eb;
  color: #fff;
  border-color: #2563eb;
}

.primary-btn:hover:not(:disabled) {
  background: #1d4ed8;
}

.secondary-btn,
.refresh-btn {
  background: #fff;
  color: #1e293b;
}

.secondary-btn:hover:not(:disabled),
.refresh-btn:hover:not(:disabled) {
  background: #f8fafc;
}

button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.feedback {
  margin: 0;
  font-size: 0.9rem;
}

.feedback--error {
  color: #dc2626;
}

.feedback--success {
  color: #16a34a;
}

.muted {
  color: #64748b;
  font-size: 0.82rem;
}

.result-card {
  margin-top: 0.9rem;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 0.65rem;
  padding: 0.75rem;
}

.result-grid {
  display: grid;
  grid-template-columns: auto 1fr;
  row-gap: 0.4rem;
  column-gap: 0.65rem;
  font-size: 0.88rem;
}

.result-grid span {
  color: #64748b;
}

.result-grid strong {
  color: #0f172a;
}

.preview-result {
  margin-top: 0.8rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.65rem;
  padding: 0.75rem;
  background: #f8fafc;
}

.preview-result p {
  margin: 0 0 0.5rem;
  color: #0f172a;
}

.preview-result pre {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 0.85rem;
  color: #334155;
}

@media (max-width: 768px) {
  .panel-header {
    flex-direction: column;
    align-items: stretch;
  }

  .two-cols {
    grid-template-columns: 1fr;
  }

  .checkbox-row {
    margin-top: 0;
  }

  .actions {
    flex-wrap: wrap;
  }
}
</style>
