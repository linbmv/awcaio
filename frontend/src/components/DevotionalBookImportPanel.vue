<template>
  <section class="devotional-import-panel" aria-label="属灵书籍导入面板">
    <header class="panel-header">
      <div>
        <h3>属灵书籍导入</h3>
        <p>上传或粘贴书籍内容，写入书籍主数据；当前启用书会同步发送权威源。</p>
      </div>
      <button type="button" class="refresh-btn" :disabled="booksLoading || importing" @click="loadBooks">
        {{ booksLoading ? '刷新中...' : '刷新书籍列表' }}
      </button>
    </header>

    <p v-if="errorMessage" class="feedback feedback--error" role="alert" aria-live="assertive">{{ errorMessage }}</p>
    <p v-else-if="successMessage" class="feedback feedback--success" role="status" aria-live="polite">{{ successMessage }}</p>

    <section class="book-management-panel" aria-labelledby="book-management-heading">
      <div class="management-header">
        <div>
          <h4 id="book-management-heading">当前发送书籍</h4>
          <p class="muted">只有覆盖全年日期的书籍可以切换为每日发送来源。</p>
        </div>
        <strong v-if="activeBook" class="active-book-label">
          {{ activeBook.emoji || '📖' }} {{ activeBook.name }} · 使用中
        </strong>
        <strong v-else-if="activeBookKey" class="active-book-label active-book-label--warning">
          {{ activeBookKey }} · 配置缺失
        </strong>
      </div>

      <div class="book-list" role="list">
        <p v-if="!booksLoading && books.length === 0" class="book-list__empty">暂无书籍配置</p>
        <div
          v-for="book in books"
          :key="book.key"
          class="book-row"
          :class="{ 'book-row--active': book.active }"
          role="listitem"
        >
          <div class="book-row__identity">
            <strong>{{ book.emoji || '📖' }} {{ book.name }}</strong>
            <span class="book-row__key">{{ book.key }} · {{ book.file }}</span>
          </div>
          <div class="book-row__status">
            <span v-if="book.active" class="status-badge status-badge--active">使用中</span>
            <span class="status-badge" :class="book.ready ? 'status-badge--ready' : 'status-badge--pending'">
              {{ book.ready ? '内容已就绪' : '内容不完整' }}
            </span>
            <span class="book-row__coverage">
              {{ book.contentCount }} 条 · 覆盖 {{ book.coveredDayCount }}/365 天
              <template v-if="!book.ready"> · 缺少 {{ book.missingDayCount }} 天</template>
            </span>
          </div>
          <button
            type="button"
            class="secondary-btn book-row__action"
            :disabled="book.active || !book.ready || switching || activationPreviewLoading"
            @click="handlePrepareSwitch(book)"
          >
            {{ book.active
              ? '当前使用中'
              : !book.ready
                ? '需要先导入'
                : activationPreviewBookKey === book.key
                  ? '读取预览中...'
                  : '预览并切换' }}
          </button>
        </div>
      </div>

      <div v-if="activationPreview" class="activation-preview" role="region" aria-live="polite">
        <div>
          <strong>{{ activationPreview.bookName }} · {{ activationPreview.date }}</strong>
          <pre>{{ activationPreview.content }}</pre>
        </div>
        <label class="checkbox-row activation-confirmation">
          <input v-model="activationConfirmed" type="checkbox" :disabled="switching" />
          <span>我已确认预览内容，将每日发送切换到这本书</span>
        </label>
        <button
          type="button"
          class="primary-btn"
          :disabled="!activationConfirmed || switching"
          @click="handleConfirmSwitch"
        >
          {{ switching ? '切换中...' : '确认切换' }}
        </button>
      </div>
    </section>

    <fieldset class="panel-grid" :disabled="importing">
      <div class="card">
        <h4>1. 书籍配置</h4>

        <div class="field-row">
          <label for="book-key">bookKey</label>
          <input
            id="book-key"
            v-model.trim="form.bookKey"
            type="text"
            maxlength="64"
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
            <input id="book-file" v-model.trim="form.file" type="text" maxlength="128" placeholder="例如：kuangye-calendar.json" />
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
          <select id="existing-book" v-model="selectedBookKey" :disabled="bookLoading" @change="handleSelectBook">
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
          <small class="muted">单个文件最大约 2 MB；JSON 文件会在浏览器先校验格式。</small>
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
            <span>保留既有</span>
            <strong>{{ importResult.skipped ?? 0 }}</strong>
            <span>总条数</span>
            <strong>{{ importResult.total ?? 0 }}</strong>
            <span>解析条数</span>
            <strong>{{ importResult.parsed ?? 0 }}</strong>
            <span>无效条数</span>
            <strong>{{ importResult.rejected ?? 0 }}</strong>
            <span>重复日期</span>
            <strong>{{ importResult.duplicates ?? 0 }}</strong>
            <span>发送权威源</span>
            <strong>{{ importResult.authoritySynced ? '已同步当前启用书' : '未改动' }}</strong>
          </div>
          <p v-if="importResult.authoritySynced === false" class="muted result-note">
            本次导入的是非当前启用书，仅更新该书籍文件，不会改变每日发送内容。
          </p>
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
    </fieldset>
  </section>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import apiService from '../services/api'
import { getShanghaiDateString } from '../utils/shanghai-date'

const books = ref([])
const booksLoading = ref(false)
const bookLoading = ref(false)
const importing = ref(false)
const querying = ref(false)
const switching = ref(false)
const activationPreviewLoading = ref(false)
const activationPreviewBookKey = ref('')
const selectedFileName = ref('')
const selectedBookKey = ref('')
const activeBookKey = ref('')
const activationPreview = ref(null)
const activationConfirmed = ref(false)
const sourceText = ref('')
const importResult = ref(null)
const previewResult = ref(null)
const errorMessage = ref('')
const successMessage = ref('')

const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024
const MAX_IMPORT_TEXT_BYTES = 1_900_000
const MAX_BOOK_KEY_LENGTH = 64
const MAX_BOOK_FILE_LENGTH = 128
const SAFE_BOOK_KEY_REGEX = /^[a-z0-9][a-z0-9_-]*$/
const SAFE_JSON_FILE_REGEX = /^[a-z0-9][a-z0-9_-]*-calendar\.json$/
const RESERVED_DATA_FILES = new Set([
  'reading-plans.json',
  'saint-calendar.json',
  'devotional-books.json',
  'devotional-settings.json'
])
let booksRequestSequence = 0
let bookRequestSequence = 0
let fileReadSequence = 0
let previewRequestSequence = 0

const initialShanghaiDate = getShanghaiDateString()
const form = ref({
  bookKey: '',
  name: '',
  author: '',
  emoji: '',
  suffix: '',
  file: '',
  note: '',
  defaultYear: Number(initialShanghaiDate.slice(0, 4)),
  overwrite: false
})

const previewDate = ref(initialShanghaiDate)
const activeBook = computed(() => books.value.find(book => book.key === activeBookKey.value) || null)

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
  return error?.response?.data?.details?.[0]?.message
    || error?.response?.data?.message
    || error?.response?.data?.error
    || error?.message
    || fallback
}

function normalizeBooksPayload(response) {
  const rawBooks = response?.data?.books
  const rawActiveBookKey = String(response?.data?.activeBookKey || '').trim().toLowerCase()
  let entries
  if (Array.isArray(rawBooks)) {
    entries = rawBooks
  } else if (rawBooks && typeof rawBooks === 'object') {
    entries = Object.entries(rawBooks).map(([key, value]) => ({ key, ...(value || {}) }))
  } else {
    throw new Error('书籍列表响应格式无效')
  }

  const normalized = entries.map((book, index) => {
    if (!book || typeof book !== 'object' || Array.isArray(book)) {
      throw new Error(`书籍列表第 ${index + 1} 项格式无效`)
    }
    const key = String(book.key || '').trim().toLowerCase()
    if (key.length > MAX_BOOK_KEY_LENGTH || !SAFE_BOOK_KEY_REGEX.test(key)) {
      throw new Error(`书籍列表包含无效 bookKey：${book.key || '(空)'}`)
    }
    const file = String(book.file || '').trim()
    if (!file) throw new Error(`书籍 ${key} 缺少存储文件名`)
    if (file.length > MAX_BOOK_FILE_LENGTH || !SAFE_JSON_FILE_REGEX.test(file) || RESERVED_DATA_FILES.has(file.toLowerCase())) {
      throw new Error(`书籍 ${key} 包含不安全的存储文件名：${file}`)
    }
    return {
      ...book,
      key,
      name: String(book.name || '').trim() || key,
      file
    }
  })

  const keys = new Set()
  const files = new Map()
  for (const book of normalized) {
    if (keys.has(book.key)) throw new Error(`书籍列表包含重复 bookKey：${book.key}`)
    keys.add(book.key)
    const fileKey = book.file.toLowerCase()
    if (files.has(fileKey) && files.get(fileKey) !== book.key) {
      throw new Error(`书籍列表存在文件冲突：${book.file}`)
    }
    files.set(fileKey, book.key)
  }
  const sorted = normalized.sort((left, right) => left.key.localeCompare(right.key))
  const derivedActiveBookKey = rawActiveBookKey || sorted.find(book => book.active)?.key || ''
  if (rawActiveBookKey && !SAFE_BOOK_KEY_REGEX.test(rawActiveBookKey)) {
    throw new Error('书籍列表返回的当前 bookKey 无效')
  }
  return {
    books: sorted.map(book => ({ ...book, active: book.key === derivedActiveBookKey })),
    activeBookKey: derivedActiveBookKey
  }
}

function requireImportCount(result, field) {
  const value = result[field]
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`导入接口返回的 ${field} 无效`)
  }
  return value
}

function normalizeImportResult(response, requestedBookKey) {
  const result = response?.data
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('导入接口返回格式无效')
  }
  if (result.success !== true) {
    throw new Error(String(result.error || result.message || '导入接口返回失败状态'))
  }

  const bookKey = String(result.bookKey || '').trim().toLowerCase()
  if (bookKey !== requestedBookKey) {
    throw new Error('导入接口返回的 bookKey 与请求不一致')
  }
  const file = String(result.file || '').trim()
  if (file.length > MAX_BOOK_FILE_LENGTH || !SAFE_JSON_FILE_REGEX.test(file) || RESERVED_DATA_FILES.has(file.toLowerCase())) {
    throw new Error('导入接口返回的书籍文件名无效')
  }
  if (typeof result.authoritySynced !== 'boolean') {
    throw new Error('导入接口返回的 authoritySynced 无效')
  }
  let authorityTotal
  if (result.authoritySynced) {
    authorityTotal = requireImportCount(result, 'authorityTotal')
  } else if (result.authorityTotal === null) {
    authorityTotal = null
  } else {
    throw new Error('未同步权威源时 authorityTotal 必须为 null')
  }

  const normalized = {
    ...result,
    bookKey,
    file,
    added: requireImportCount(result, 'added'),
    updated: requireImportCount(result, 'updated'),
    skipped: requireImportCount(result, 'skipped'),
    total: requireImportCount(result, 'total'),
    parsed: requireImportCount(result, 'parsed'),
    rejected: requireImportCount(result, 'rejected'),
    duplicates: requireImportCount(result, 'duplicates'),
    authorityTotal
  }
  if (normalized.added + normalized.updated + normalized.skipped !== normalized.parsed) {
    throw new Error('导入接口返回的新增/更新/保留计数与解析计数矛盾')
  }
  if (normalized.total < normalized.added + normalized.updated) {
    throw new Error('导入接口返回的总数与新增/更新计数矛盾')
  }
  if (normalized.authoritySynced && normalized.authorityTotal !== normalized.total) {
    throw new Error('导入接口返回的权威源总数与书籍总数不一致')
  }
  return normalized
}

async function loadBooks(options = {}) {
  const reportError = options?.reportError !== false
  const requestId = ++booksRequestSequence
  booksLoading.value = true
  try {
    const response = await apiService.listDevotionalBooks()
    const nextBooks = normalizeBooksPayload(response)
    if (requestId !== booksRequestSequence) return { success: false, stale: true }
    books.value = nextBooks.books
    activeBookKey.value = nextBooks.activeBookKey
    if (activationPreview.value && activationPreview.value.bookKey === activeBookKey.value) {
      activationPreview.value = null
      activationConfirmed.value = false
    }
    return { success: true }
  } catch (error) {
    if (requestId === booksRequestSequence && reportError) {
      setError(resolveErrorMessage(error, '加载书籍列表失败'))
    }
    return {
      success: false,
      stale: requestId !== booksRequestSequence,
      error
    }
  } finally {
    if (requestId === booksRequestSequence) booksLoading.value = false
  }
}

async function handlePrepareSwitch(book) {
  if (!book?.key || book.active || !book.ready || activationPreviewLoading.value) return
  clearFeedback()
  activationPreviewLoading.value = true
  activationPreviewBookKey.value = book.key
  activationPreview.value = null
  activationConfirmed.value = false
  try {
    const response = await apiService.getDevotionalCalendarByDate({
      bookKey: book.key,
      date: initialShanghaiDate
    })
    const content = String(response?.data?.content || '').trim()
    if (!content) throw new Error('目标书籍没有当天内容，不能切换')
    activationPreview.value = {
      bookKey: book.key,
      bookName: book.name,
      date: initialShanghaiDate,
      content
    }
  } catch (error) {
    setError(resolveErrorMessage(error, '读取目标书籍当天内容失败'))
  } finally {
    activationPreviewLoading.value = false
    activationPreviewBookKey.value = ''
  }
}

async function handleConfirmSwitch() {
  const target = activationPreview.value
  if (!target || !activationConfirmed.value || switching.value) return
  switching.value = true
  clearFeedback()
  try {
    const response = await apiService.setActiveDevotionalBook(target.bookKey)
    const result = response?.data
    if (!result || result.activeBookKey !== target.bookKey) {
      throw new Error('切换接口返回的当前书籍与请求不一致')
    }
    activationPreview.value = null
    activationConfirmed.value = false
    setSuccess(`已切换每日发送书籍：${target.bookName}`)
    const refresh = await loadBooks({ reportError: false })
    if (!refresh.success && !refresh.stale) {
      setSuccess(`${successMessage.value}；书籍状态刷新失败，请稍后手动刷新`)
    }
  } catch (error) {
    setError(resolveErrorMessage(error, '切换当前书籍失败'))
  } finally {
    switching.value = false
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
  const requestedBookKey = selectedBookKey.value
  const requestId = ++bookRequestSequence
  bookLoading.value = true
  clearFeedback()
  try {
    const response = await apiService.getDevotionalBook(requestedBookKey)
    const book = response?.data
    if (!book || typeof book !== 'object' || Array.isArray(book)) {
      throw new Error('书籍配置不存在')
    }
    if (String(book.key || '').trim() !== requestedBookKey) {
      throw new Error('书籍详情响应与请求的 bookKey 不一致')
    }
    if (requestId !== bookRequestSequence || selectedBookKey.value !== requestedBookKey) return
    applyBook(book)
    setSuccess(`已载入书籍配置：${book.key || requestedBookKey}`)
  } catch (error) {
    if (requestId === bookRequestSequence) {
      setError(resolveErrorMessage(error, '载入书籍配置失败'))
    }
  } finally {
    if (requestId === bookRequestSequence) bookLoading.value = false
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
  const requestId = ++fileReadSequence

  try {
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      throw new Error(`文件过大：最大允许 ${Math.floor(MAX_IMPORT_FILE_BYTES / 1024 / 1024)} MB`)
    }
    const content = await readFileAsText(file)
    if (requestId !== fileReadSequence) return
    if (file.name.toLowerCase().endsWith('.json')) {
      try {
        JSON.parse(content)
      } catch {
        throw new Error('JSON 文件格式无效，请修正语法后重试')
      }
    }
    sourceText.value = content
    selectedFileName.value = file.name
    const storageFileCandidate = String(file.name || '').trim()
    if (
      !String(form.value.file || '').trim()
      && storageFileCandidate.length <= MAX_BOOK_FILE_LENGTH
      && SAFE_JSON_FILE_REGEX.test(storageFileCandidate)
      && !RESERVED_DATA_FILES.has(storageFileCandidate.toLowerCase())
    ) {
      form.value.file = storageFileCandidate
    }
    setSuccess(`已加载文件：${file.name}`)
  } catch (error) {
    if (requestId === fileReadSequence) {
      setError(resolveErrorMessage(error, '读取文件失败'))
    }
  } finally {
    if (input) {
      input.value = ''
    }
  }
}

function buildImportPayload() {
  const bookKey = String(form.value.bookKey || '').trim()
  if (bookKey.length > MAX_BOOK_KEY_LENGTH || !SAFE_BOOK_KEY_REGEX.test(bookKey)) {
    throw new Error('bookKey 最多 64 个字符，只能使用小写字母、数字、下划线和连字符，且必须以字母或数字开头')
  }

  const source = String(sourceText.value || '').trim()
  if (!source) {
    throw new Error('请先粘贴或上传导入内容')
  }
  if (new TextEncoder().encode(source).byteLength > MAX_IMPORT_TEXT_BYTES) {
    throw new Error('导入内容过大，请将单次请求控制在约 1.9 MB 以内')
  }

  const payload = {
    bookKey,
    overwrite: form.value.overwrite === true
  }

  if (form.value.defaultYear) {
    const defaultYear = Number(form.value.defaultYear)
    if (!Number.isInteger(defaultYear) || defaultYear < 1900 || defaultYear > 2999) {
      throw new Error('默认年份必须是 1900-2999 的整数')
    }
    payload.defaultYear = defaultYear
  }

  for (const key of ['name', 'author', 'emoji', 'suffix', 'file', 'note']) {
    const value = String(form.value[key] || '').trim()
    if (value) {
      payload[key] = value
    }
  }

  if (payload.file) {
    if (
      payload.file.length > MAX_BOOK_FILE_LENGTH
      || !SAFE_JSON_FILE_REGEX.test(payload.file)
      || payload.file.includes('/')
      || payload.file.includes('\\')
    ) {
      throw new Error('存储文件名最多 128 个字符，必须是安全的 *-calendar.json 文件名且不能包含路径')
    }
    if (RESERVED_DATA_FILES.has(payload.file.toLowerCase())) {
      throw new Error(`存储文件名 ${payload.file} 为系统保留文件，不能使用`)
    }
    const conflict = books.value.find(book => (
      book.key !== bookKey
      && String(book.file || '').trim().toLowerCase() === payload.file.toLowerCase()
    ))
    if (conflict) throw new Error(`存储文件名已被书籍 ${conflict.key} 使用`)
  }

  try {
    payload.data = JSON.parse(source)
  } catch (error) {
    if (selectedFileName.value.toLowerCase().endsWith('.json') || /^[\[{]/.test(source)) {
      throw new Error(`JSON 格式无效：${error.message}`)
    }
    payload.text = source
  }

  return payload
}

async function handleImport() {
  if (importing.value) return
  importing.value = true
  clearFeedback()

  try {
    const payload = buildImportPayload()
    const draftFingerprint = JSON.stringify({ form: form.value, sourceText: sourceText.value })
    const response = await apiService.importDevotionalBook(payload)
    const nextImportResult = normalizeImportResult(response, payload.bookKey)
    if (draftFingerprint !== JSON.stringify({ form: form.value, sourceText: sourceText.value })) {
      setSuccess('导入已完成；检测到表单内容已变化，结果未覆盖当前草稿')
      return
    }
    importResult.value = nextImportResult

    const added = Number(importResult.value?.added || 0)
    const updated = Number(importResult.value?.updated || 0)
    const skipped = Number(importResult.value?.skipped || 0)
    const total = Number(importResult.value?.total || 0)
    const rejected = Number(importResult.value?.rejected || 0)
    const duplicates = Number(importResult.value?.duplicates || 0)
    const warnings = [
      rejected > 0 ? `无效 ${rejected}` : '',
      duplicates > 0 ? `重复日期 ${duplicates}` : '',
      skipped > 0 ? `保留既有 ${skipped}` : ''
    ].filter(Boolean)
    setSuccess(`导入完成：新增 ${added}，更新 ${updated}，总计 ${total}${warnings.length ? `；${warnings.join('，')}` : ''}`)

    const refresh = await loadBooks({ reportError: false })
    if (!refresh.success && !refresh.stale) {
      setSuccess(`${successMessage.value}；书籍列表刷新失败，请稍后手动刷新`)
    }
  } catch (error) {
    setError(resolveErrorMessage(error, '导入失败'))
  } finally {
    importing.value = false
  }
}

function resetSource() {
  fileReadSequence += 1
  sourceText.value = ''
  selectedFileName.value = ''
  importResult.value = null
  previewResult.value = null
  clearFeedback()
}

async function handleQueryByDate() {
  if (querying.value) return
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
  const requestId = ++previewRequestSequence
  const requestedBookKey = bookKey
  const requestedDate = previewDate.value
  try {
    const response = await apiService.getDevotionalCalendarByDate({
      bookKey: requestedBookKey,
      date: requestedDate
    })
    if (
      requestId !== previewRequestSequence
      || String(form.value.bookKey || '').trim() !== requestedBookKey
      || previewDate.value !== requestedDate
    ) return
    previewResult.value = response?.data || null
    setSuccess('查询完成')
  } catch (error) {
    if (requestId === previewRequestSequence) {
      previewResult.value = null
      setError(resolveErrorMessage(error, '查询失败'))
    }
  } finally {
    if (requestId === previewRequestSequence) querying.value = false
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

.book-management-panel {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
  padding: 1rem 0;
  border-block: 1px solid #e2e8f0;
}

.management-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.management-header h4 {
  margin: 0;
  color: #0f172a;
  font-size: 1rem;
}

.management-header p {
  margin: 0.25rem 0 0;
}

.active-book-label {
  flex: none;
  color: #166534;
  font-size: 0.88rem;
}

.active-book-label--warning {
  color: #b45309;
}

.book-list {
  overflow: hidden;
  border: 1px solid #dbe3ed;
  border-radius: 0.5rem;
  background: #fff;
}

.book-list__empty {
  margin: 0;
  padding: 1rem;
  color: #64748b;
  font-size: 0.88rem;
  text-align: center;
}

.book-row {
  display: grid;
  grid-template-columns: minmax(12rem, 1fr) minmax(15rem, 1.25fr) auto;
  align-items: center;
  gap: 1rem;
  min-width: 0;
  padding: 0.8rem 0.9rem;
  border-bottom: 1px solid #e2e8f0;
}

.book-row:last-child {
  border-bottom: 0;
}

.book-row--active {
  background: #f0fdf4;
  box-shadow: inset 3px 0 #16a34a;
}

.book-row__identity,
.book-row__status {
  display: flex;
  min-width: 0;
}

.book-row__identity {
  flex-direction: column;
  gap: 0.2rem;
  color: #0f172a;
}

.book-row__key,
.book-row__coverage {
  overflow-wrap: anywhere;
  color: #64748b;
  font-size: 0.78rem;
}

.book-row__status {
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem 0.45rem;
}

.book-row__coverage {
  flex-basis: 100%;
}

.book-row__action {
  width: 7.5rem;
  white-space: nowrap;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  min-height: 1.5rem;
  padding: 0.15rem 0.45rem;
  border-radius: 0.35rem;
  font-size: 0.76rem;
  font-weight: 700;
}

.status-badge--active {
  color: #166534;
  background: #dcfce7;
}

.status-badge--ready {
  color: #155e75;
  background: #cffafe;
}

.status-badge--pending {
  color: #92400e;
  background: #fef3c7;
}

.activation-preview {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  gap: 0.85rem 1rem;
  padding: 0.9rem;
  border: 1px solid #bfdbfe;
  border-radius: 0.5rem;
  background: #f8fbff;
}

.activation-preview > div {
  grid-column: 1 / -1;
  min-width: 0;
  color: #0f172a;
}

.activation-preview pre {
  max-height: 14rem;
  margin: 0.55rem 0 0;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: inherit;
  font-size: 0.85rem;
  color: #334155;
}

.activation-confirmation {
  min-width: 0;
  margin: 0;
}

.panel-grid {
  display: grid;
  gap: 1rem;
  min-inline-size: 0;
  margin: 0;
  padding: 0;
  border: 0;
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

.result-note {
  margin: 0.75rem 0 0;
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

  .management-header {
    align-items: flex-start;
    flex-direction: column;
  }

  .book-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.65rem;
  }

  .book-row__action {
    width: 100%;
  }

  .activation-preview {
    grid-template-columns: minmax(0, 1fr);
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
