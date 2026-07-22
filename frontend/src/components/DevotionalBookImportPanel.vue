<template>
  <section class="devotional-import-panel" aria-label="属灵书籍导入面板">
    <header class="panel-header">
      <div>
        <h3>属灵书籍导入</h3>
        <p>上传或粘贴书籍内容，写入书籍主数据；当前启用书会同步发送权威源。</p>
      </div>
      <button
        type="button"
        class="refresh-btn"
        :disabled="booksLoading || footnoteLoading || footnoteSaving || importing"
        @click="refreshManagementData"
      >
        {{ booksLoading || footnoteLoading ? '刷新中...' : '刷新管理数据' }}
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

      <section class="footnote-settings" aria-labelledby="footnote-settings-heading">
        <div class="footnote-settings__header">
          <h5 id="footnote-settings-heading">圣徒日历脚标</h5>
          <label class="checkbox-row">
            <input
              v-model="footnoteForm.enabled"
              type="checkbox"
              :disabled="footnoteLoading || footnoteSaving"
            />
            <span>发送时附加脚标</span>
          </label>
        </div>
        <div class="field-row">
          <label for="devotional-footnote-template">脚标模板</label>
          <textarea
            id="devotional-footnote-template"
            v-model="footnoteForm.template"
            rows="3"
            maxlength="1000"
            :disabled="footnoteLoading || footnoteSaving"
          ></textarea>
        </div>
        <div class="actions">
          <button
            type="button"
            class="secondary-btn"
            :disabled="!footnoteDirty || footnoteLoading || footnoteSaving"
            @click="handleSaveFootnoteSettings"
          >
            {{ footnoteSaving ? '保存中...' : '保存脚标设置' }}
          </button>
        </div>
      </section>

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
            <span class="status-badge status-badge--language">
              {{ deliveryLanguageLabel(book.deliveryLanguage) }}
            </span>
            <span class="book-row__coverage">
              {{ book.contentCount }} 条 · 简体 {{ book.coveredDayCount }}/365 · 英文 {{ book.englishCoveredDayCount || 0 }}/365
              <template v-if="!book.ready"> · 当前模式缺少 {{ book.deliveryMissingDayCount }} 天</template>
            </span>
          </div>
          <div class="book-row__actions">
            <button
              type="button"
              class="secondary-btn"
              :disabled="!book.contentCount || editorLoading || editorSaving || batchApplying"
              @click="handleOpenEditor(book)"
            >
              {{ editorBook?.key === book.key && editorLoading ? '读取中...' : '预览/编辑' }}
            </button>
            <button
              type="button"
              class="secondary-btn"
              :disabled="book.active || !book.ready || switching || activationPreviewLoading || batchApplying"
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
            <button
              type="button"
              class="danger-btn"
              :title="book.active ? '当前使用中的书籍不能删除，请先切换' : '永久删除书籍配置和内容文件'"
              :disabled="book.active || !book.deletable || deletingBookKey || switching || editorSaving || batchApplying"
              @click="handleDeleteBook(book)"
            >
              {{ deletingBookKey === book.key
                ? '处理中...'
                : book.active
                  ? '不可删除'
                  : '删除书籍' }}
            </button>
          </div>
        </div>
      </div>

      <section v-if="editorBook" class="book-editor" aria-labelledby="book-editor-heading">
        <header class="book-editor__header">
          <div>
            <h4 id="book-editor-heading">{{ editorBook.emoji || '📖' }} {{ editorBook.name }}</h4>
            <span class="book-row__key">{{ editorBook.key }} · {{ editorBook.file }}</span>
          </div>
          <button
            type="button"
            class="icon-btn"
            title="关闭编辑器"
            aria-label="关闭编辑器"
            :disabled="editorSaving || batchApplying"
            @click="handleCloseEditor"
          >
            ×
          </button>
        </header>

        <div class="editor-toolbar">
          <div class="field-row editor-date-field">
            <label for="editor-date">日期</label>
            <input id="editor-date" v-model="editorDate" type="date" :disabled="editorLoading || editorSaving || batchApplying" />
          </div>
          <button
            type="button"
            class="secondary-btn"
            :disabled="editorLoading || editorSaving || batchApplying"
            @click="handleLoadEditorDate"
          >
            {{ editorLoading ? '读取中...' : '读取日期' }}
          </button>
        </div>

        <section class="delivery-mode-editor" aria-labelledby="delivery-mode-heading">
          <div>
            <h5 id="delivery-mode-heading">发送模式</h5>
            <p class="muted">预览与每日发送使用同一模式。</p>
          </div>
          <div class="segmented-control" role="radiogroup" aria-label="发送模式">
            <label
              v-for="option in deliveryLanguageOptions"
              :key="option.value"
              :class="{ 'segmented-control__option--active': editorDeliveryLanguage === option.value }"
            >
              <input
                v-model="editorDeliveryLanguage"
                type="radio"
                name="editor-delivery-language"
                :value="option.value"
                :disabled="editorSaving || !canUseDeliveryLanguage(editorBook, option.value)"
              />
              <span>{{ option.label }}</span>
            </label>
          </div>
          <button
            type="button"
            class="secondary-btn"
            :disabled="!editorModeDirty || editorContentDirty || editorSaving || editorLoading || !canUseDeliveryLanguage(editorBook, editorDeliveryLanguage)"
            @click="handleSaveDeliveryLanguage"
          >
            {{ editorModeSaving ? '保存中...' : '保存发送模式' }}
          </button>
        </section>

        <section class="delivery-metadata-editor" aria-labelledby="delivery-metadata-heading">
          <h5 id="delivery-metadata-heading">标题与署名</h5>
          <div class="two-cols">
            <div class="field-row">
              <label for="editor-citation-title">引用书名</label>
              <input
                id="editor-citation-title"
                v-model.trim="editorMetadataForm.citationTitle"
                type="text"
                maxlength="200"
                :disabled="editorLoading || editorSaving || batchApplying"
              />
            </div>
            <div class="field-row">
              <label for="editor-author">作者</label>
              <input
                id="editor-author"
                v-model.trim="editorMetadataForm.author"
                type="text"
                maxlength="200"
                :disabled="editorLoading || editorSaving || batchApplying"
              />
            </div>
          </div>
          <div class="two-cols">
            <div class="field-row">
              <label for="editor-honorific">作者称谓</label>
              <select
                id="editor-honorific"
                v-model="editorMetadataForm.honorific"
                :disabled="editorLoading || editorSaving || batchApplying"
              >
                <option value="弟兄">弟兄</option>
                <option value="姐妹">姐妹</option>
                <option value="弟兄/姐妹">弟兄/姐妹</option>
              </select>
            </div>
            <div class="field-row">
              <label for="editor-emoji">标题图标</label>
              <input
                id="editor-emoji"
                v-model.trim="editorMetadataForm.emoji"
                type="text"
                maxlength="20"
                :disabled="editorLoading || editorSaving || batchApplying"
              />
            </div>
          </div>
          <button
            type="button"
            class="secondary-btn"
            :disabled="!editorMetadataDirty || editorLoading || editorSaving || batchApplying"
            @click="handleSaveEditorMetadata"
          >
            {{ editorMetadataSaving ? '保存中...' : '保存标题与署名' }}
          </button>
        </section>

        <div class="editor-language-tabs" role="tablist" aria-label="正文语言">
          <button
            type="button"
            role="tab"
            :aria-selected="editorLanguageTab === 'zh'"
            :class="{ 'editor-language-tab--active': editorLanguageTab === 'zh' }"
            @click="editorLanguageTab = 'zh'"
          >
            简体正文
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="editorLanguageTab === 'en'"
            :class="{ 'editor-language-tab--active': editorLanguageTab === 'en' }"
            @click="editorLanguageTab = 'en'"
          >
            英文正文
          </button>
        </div>

        <div v-show="editorLanguageTab === 'zh'" class="field-row">
          <label for="editor-content">简体正文</label>
          <textarea
            id="editor-content"
            v-model="editorContent"
            rows="16"
            :disabled="editorLoading || editorSaving || batchApplying || !editorItem"
          ></textarea>
        </div>
        <div v-show="editorLanguageTab === 'en'" class="field-row">
          <label for="editor-content-en">英文正文</label>
          <textarea
            id="editor-content-en"
            v-model="editorEnglishContent"
            rows="16"
            :disabled="editorLoading || editorSaving || batchApplying || !editorItem"
          ></textarea>
        </div>
        <div class="actions">
          <button
            type="button"
            class="primary-btn"
            :disabled="!editorItem || !editorContentDirty || editorLoading || editorSaving || batchApplying"
            @click="handleSaveEditorDate"
          >
            {{ editorSaving && !editorModeSaving ? '保存中...' : '保存当日双语正文' }}
          </button>
        </div>

        <section v-if="editorItem" class="delivery-preview" aria-labelledby="delivery-preview-heading">
          <h5 id="delivery-preview-heading">发送预览</h5>
          <pre>{{ editorDeliveryPreview || '当前发送模式没有可预览正文' }}</pre>
        </section>

        <section class="batch-transform" aria-labelledby="batch-transform-heading">
          <div class="batch-transform__heading">
            <h5 id="batch-transform-heading">整本书批量处理</h5>
            <span class="muted">{{ editorBook.contentCount }} 条</span>
          </div>

          <label class="checkbox-row batch-checkbox">
            <input
              v-model="batchForm.toSimplified"
              type="checkbox"
              :disabled="batchPreviewLoading || batchApplying"
              @change="invalidateBatchPreview"
            />
            <span>繁体中文转换为简体中文</span>
          </label>

          <div class="replacement-list">
            <div v-for="(replacement, index) in batchForm.replacements" :key="index" class="replacement-row">
              <div class="field-row">
                <label :for="`replacement-from-${index}`">查找</label>
                <input
                  :id="`replacement-from-${index}`"
                  v-model="replacement.from"
                  type="text"
                  maxlength="100"
                  :disabled="batchPreviewLoading || batchApplying"
                  @input="invalidateBatchPreview"
                />
              </div>
              <span class="replacement-arrow" aria-hidden="true">→</span>
              <div class="field-row">
                <label :for="`replacement-to-${index}`">替换为</label>
                <input
                  :id="`replacement-to-${index}`"
                  v-model="replacement.to"
                  type="text"
                  maxlength="100"
                  :disabled="batchPreviewLoading || batchApplying"
                  @input="invalidateBatchPreview"
                />
              </div>
              <button
                type="button"
                class="icon-btn replacement-remove"
                title="删除这组替换"
                :aria-label="`删除第 ${index + 1} 组替换`"
                :disabled="batchPreviewLoading || batchApplying"
                @click="removeReplacement(index)"
              >
                ×
              </button>
            </div>
          </div>

          <div class="actions">
            <button
              type="button"
              class="icon-btn"
              title="添加词语替换"
              aria-label="添加词语替换"
              :disabled="batchForm.replacements.length >= 20 || batchPreviewLoading || batchApplying"
              @click="addReplacement"
            >
              +
            </button>
            <button
              type="button"
              class="secondary-btn"
              :disabled="batchPreviewLoading || batchApplying || editorDirty"
              :title="editorDirty ? '请先保存或放弃当前日期的修改' : '预览整本书变更'"
              @click="handlePreviewBatchTransform"
            >
              {{ batchPreviewLoading ? '预览中...' : '预览批量变更' }}
            </button>
          </div>

          <div v-if="batchPreview" class="batch-preview" aria-live="polite">
            <div class="batch-summary">
              <span>总条数</span><strong>{{ batchPreview.total }}</strong>
              <span>将变更</span><strong>{{ batchPreview.changed }}</strong>
              <span>繁简转换</span><strong>{{ batchPreview.converted }}</strong>
              <span>词语替换</span><strong>{{ batchPreview.replaced }}</strong>
            </div>
            <p v-for="replacement in batchPreview.replacementCounts" :key="replacement.from" class="muted batch-replacement-count">
              “{{ replacement.from }}” → “{{ replacement.to }}”：{{ replacement.count }} 处
            </p>
            <div v-for="sample in batchPreview.samples" :key="`${sample.id}-${sample.date}`" class="batch-sample">
              <strong>{{ sample.date }}</strong>
              <div class="batch-sample__columns">
                <pre>{{ sample.before }}</pre>
                <pre>{{ sample.after }}</pre>
              </div>
            </div>
            <label v-if="batchPreview.changed > 0" class="checkbox-row batch-confirmation">
              <input v-model="batchConfirmed" type="checkbox" :disabled="batchApplying" />
              <span>确认将预览结果写入整本书</span>
            </label>
            <button
              v-if="batchPreview.changed > 0"
              type="button"
              class="primary-btn"
              :disabled="!batchConfirmed || batchApplying || editorDirty"
              @click="handleApplyBatchTransform"
            >
              {{ batchApplying ? '应用中...' : '应用整本书变更' }}
            </button>
          </div>
        </section>
      </section>

      <div v-if="activationPreview" class="activation-preview" role="region" aria-live="polite">
        <div>
          <strong>{{ activationPreview.bookName }} · {{ activationPreview.date }} · {{ deliveryLanguageLabel(activationPreview.deliveryLanguage) }}</strong>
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
            <label for="book-citation-title">引用书名</label>
            <input id="book-citation-title" v-model.trim="form.citationTitle" type="text" placeholder="留空时使用书名" />
          </div>
          <div class="field-row">
            <label for="book-honorific">作者称谓</label>
            <select id="book-honorific" v-model="form.honorific">
              <option value="">弟兄/姐妹</option>
              <option value="弟兄">弟兄</option>
              <option value="姐妹">姐妹</option>
            </select>
          </div>
        </div>

        <div class="field-row">
          <label for="book-delivery-language">发送模式</label>
          <select id="book-delivery-language" v-model="form.deliveryLanguage">
            <option v-for="option in deliveryLanguageOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </div>

        <div class="field-row">
          <label for="book-file">存储文件名</label>
          <input id="book-file" v-model.trim="form.file" type="text" maxlength="128" placeholder="例如：kuangye-calendar.json" />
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
          <pre>{{ renderDevotionalSendContent(previewResult, form.deliveryLanguage, form, previewDate, footnoteForm) || '该日期暂无内容' }}</pre>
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
const deletingBookKey = ref('')
const footnoteLoading = ref(false)
const footnoteSaving = ref(false)
const editorLoading = ref(false)
const editorSaving = ref(false)
const editorModeSaving = ref(false)
const editorMetadataSaving = ref(false)
const batchPreviewLoading = ref(false)
const batchApplying = ref(false)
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
const editorBook = ref(null)
const editorItem = ref(null)
const editorContent = ref('')
const editorOriginalContent = ref('')
const editorEnglishContent = ref('')
const editorOriginalEnglishContent = ref('')
const editorLanguageTab = ref('zh')
const editorDeliveryLanguage = ref('zh')
const editorOriginalDeliveryLanguage = ref('zh')
const editorMetadataForm = ref({ author: '', citationTitle: '', honorific: '弟兄/姐妹', emoji: '' })
const editorOriginalMetadata = ref({ author: '', citationTitle: '', honorific: '弟兄/姐妹', emoji: '' })
const batchPreview = ref(null)
const batchConfirmed = ref(false)
const batchForm = ref({
  toSimplified: true,
  replacements: [{ from: '上帝', to: '神' }]
})
const errorMessage = ref('')
const successMessage = ref('')

const DEFAULT_FOOTNOTE_TEMPLATE = '以上内容选自{作者}{弟兄/姐妹}的《{书名}》，由泛亚基督徒聚会中文读经组按日转载'
const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024
const MAX_IMPORT_TEXT_BYTES = 1_900_000
const MAX_BOOK_KEY_LENGTH = 64
const MAX_BOOK_FILE_LENGTH = 128
const SAFE_BOOK_KEY_REGEX = /^[a-z0-9][a-z0-9_-]*$/
const SAFE_JSON_FILE_REGEX = /^[a-z0-9][a-z0-9_-]*-calendar\.json$/
const deliveryLanguageOptions = Object.freeze([
  { value: 'zh', label: '仅简体' },
  { value: 'en', label: '仅英文' },
  { value: 'bilingual', label: '中英双语' }
])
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
let editorRequestSequence = 0
let batchRequestSequence = 0

const initialShanghaiDate = getShanghaiDateString()
const editorDate = ref(initialShanghaiDate)
const form = ref({
  bookKey: '',
  name: '',
  author: '',
  emoji: '',
  citationTitle: '',
  honorific: '',
  file: '',
  note: '',
  deliveryLanguage: 'zh',
  defaultYear: Number(initialShanghaiDate.slice(0, 4)),
  overwrite: false
})
const footnoteForm = ref({ enabled: true, template: DEFAULT_FOOTNOTE_TEMPLATE })
const originalFootnoteSettings = ref({ enabled: true, template: DEFAULT_FOOTNOTE_TEMPLATE })

const previewDate = ref(initialShanghaiDate)
const activeBook = computed(() => books.value.find(book => book.key === activeBookKey.value) || null)
const footnoteDirty = computed(() => {
  return footnoteForm.value.enabled !== originalFootnoteSettings.value.enabled
    || footnoteForm.value.template.trim() !== originalFootnoteSettings.value.template
})
const editorContentDirty = computed(() => (
  Boolean(editorItem.value)
  && (
    editorContent.value !== editorOriginalContent.value
    || editorEnglishContent.value !== editorOriginalEnglishContent.value
  )
))
const editorModeDirty = computed(() => (
  Boolean(editorBook.value)
  && editorDeliveryLanguage.value !== editorOriginalDeliveryLanguage.value
))
const editorMetadataDirty = computed(() => (
  Boolean(editorBook.value)
  && ['author', 'citationTitle', 'honorific', 'emoji'].some(field => (
    String(editorMetadataForm.value[field] || '').trim()
      !== String(editorOriginalMetadata.value[field] || '').trim()
  ))
))
const editorDirty = computed(() => (
  editorContentDirty.value || editorModeDirty.value || editorMetadataDirty.value
))
const editorPreviewBook = computed(() => ({
  ...(editorBook.value || {}),
  ...editorMetadataForm.value
}))
const editorDeliveryPreview = computed(() => renderDevotionalSendContent({
  content: editorContent.value,
  content_en: editorEnglishContent.value
}, editorDeliveryLanguage.value, editorPreviewBook.value, editorDate.value, footnoteForm.value))

function deliveryLanguageLabel(value) {
  return deliveryLanguageOptions.find(option => option.value === value)?.label || '仅简体'
}

function renderDeliveryContent(item, deliveryLanguage = 'zh') {
  const chineseContent = removeDevotionalFootnote(item?.content)
  const englishContent = removeDevotionalFootnote(item?.content_en)
  if (deliveryLanguage === 'en') return englishContent
  if (deliveryLanguage === 'bilingual') {
    return [chineseContent, englishContent].filter(Boolean).join('\n\n--------------------\n\n')
  }
  return chineseContent
}

function normalizeDevotionalBookTitle(value = '') {
  return String(value || '').trim().replace(/^《+|》+$/g, '').trim()
}

function resolveDevotionalBookTitle(book = {}, item = {}) {
  return normalizeDevotionalBookTitle(
    book?.citationTitle || book?.name || item?.bookName || item?.source
  ) || '圣徒日历'
}

function resolveDevotionalMonthDay(date = '', item = {}) {
  const rawDate = String(date || item?.date || item?.id || '').trim()
  const match = rawDate.match(/^(?:\d{4}-)?(\d{1,2})-(\d{1,2})$/)
  if (!match) return ''
  const month = Number(match[1])
  const day = Number(match[2])
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1 || day > 31) {
    return ''
  }
  return `${month}.${day}`
}

function isLikelyDevotionalFootnote(value = '') {
  const normalized = String(value || '').trim()
  return normalized.startsWith('以上') && normalized.includes('按日转载')
}

function removeDevotionalFootnote(value = '') {
  const paragraphs = String(value || '').trimEnd().split(/\n{2,}/)
  if (isLikelyDevotionalFootnote(paragraphs[paragraphs.length - 1])) paragraphs.pop()
  return paragraphs.filter(Boolean).join('\n\n').trim()
}

function removeExistingDevotionalTitleLayer(content = '', book = {}, item = {}, date = '') {
  const normalizedContent = String(content || '').trimStart()
  const [firstLine = '', ...remainingLines] = normalizedContent.split('\n')
  const monthDay = resolveDevotionalMonthDay(date, item)
  if (!firstLine.trim() || !monthDay) return normalizedContent

  const [month, day] = monthDay.split('.')
  const hasMatchingDate = [
    `${month}.${day}`,
    `${month}．${day}`,
    `${month}月${day}日`
  ].some(token => firstLine.includes(token))
  if (!hasMatchingDate) return normalizedContent

  const knownTitles = [book?.citationTitle, book?.name, item?.bookName, item?.source]
    .map(normalizeDevotionalBookTitle)
    .filter(Boolean)
  if (!knownTitles.some(title => firstLine.includes(title))) return normalizedContent
  return remainingLines.join('\n').trimStart()
}

function applyDevotionalTitleLayer(content = '', book = {}, item = {}, date = '') {
  const bookTitle = resolveDevotionalBookTitle(book, item)
  const monthDay = resolveDevotionalMonthDay(date, item)
  const emoji = String(book?.emoji || '').trim() || '📖'
  const titleLayer = monthDay ? `${emoji}${bookTitle} ${monthDay}${emoji}` : `${emoji}${bookTitle}${emoji}`
  const body = removeExistingDevotionalTitleLayer(content, book, item, date).trim()
  return body ? `${titleLayer}\n\n${body}` : titleLayer
}

function resolveDevotionalHonorific(value = '') {
  const normalized = String(value || '').trim()
  const hasBrother = normalized.includes('弟兄')
  const hasSister = normalized.includes('姐妹')
  if (hasBrother && !hasSister) return '弟兄'
  if (hasSister && !hasBrother) return '姐妹'
  return '弟兄/姐妹'
}

function renderDevotionalFootnote(template = '', book = {}, item = {}) {
  const normalizedTemplate = String(template || '').trim()
  if (!normalizedTemplate) return ''
  return normalizedTemplate
    .replace(/\{作者\}/g, String(book?.author || item?.author || '').trim())
    .replace(/\{弟兄\/姐妹\}/g, resolveDevotionalHonorific(book?.honorific || item?.honorific))
    .replace(/\{书名\}/g, resolveDevotionalBookTitle(book, item))
    .trim()
}

function renderDevotionalSendContent(
  item,
  deliveryLanguage = 'zh',
  book = {},
  date = '',
  footnoteSettings = {}
) {
  const deliveryContent = renderDeliveryContent(item, deliveryLanguage)
  if (!deliveryContent) return ''
  const content = applyDevotionalTitleLayer(deliveryContent, book, item, date)
  if (footnoteSettings?.enabled === false) return content
  const footnote = renderDevotionalFootnote(footnoteSettings?.template, book, item)
  return footnote ? `${content}\n\n${footnote}` : content
}

function canUseDeliveryLanguage(book, deliveryLanguage) {
  if (!book) return false
  if (deliveryLanguage === 'en') return Number(book.englishCoveredDayCount || 0) >= 365
  if (deliveryLanguage === 'bilingual') return book.bilingualReady === true
    || Number(book.bilingualCoveredDayCount || 0) >= 365
  return Number(book.coveredDayCount || 0) >= 365
}

function normalizeEditorMetadata(book = {}) {
  return {
    author: String(book?.author || '').trim(),
    citationTitle: resolveDevotionalBookTitle(book),
    honorific: resolveDevotionalHonorific(book?.honorific),
    emoji: String(book?.emoji || '').trim() || '📖'
  }
}

function applyEditorMetadata(book = {}) {
  const metadata = normalizeEditorMetadata(book)
  editorMetadataForm.value = { ...metadata }
  editorOriginalMetadata.value = { ...metadata }
}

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
      file,
      deliveryLanguage: ['zh', 'en', 'bilingual'].includes(book.deliveryLanguage)
        ? book.deliveryLanguage
        : 'zh',
      coveredDayCount: Number(book.coveredDayCount || 0),
      missingDayCount: Number(book.missingDayCount ?? 365),
      englishCoveredDayCount: Number(book.englishCoveredDayCount || 0),
      missingEnglishDayCount: Number(book.missingEnglishDayCount ?? 365),
      bilingualCoveredDayCount: Number(book.bilingualCoveredDayCount || 0),
      missingBilingualDayCount: Number(book.missingBilingualDayCount ?? 365),
      deliveryCoveredDayCount: Number(book.deliveryCoveredDayCount ?? book.coveredDayCount ?? 0),
      deliveryMissingDayCount: Number(book.deliveryMissingDayCount ?? book.missingDayCount ?? 365),
      bilingualReady: book.bilingualReady === true,
      deletable: book.deletable === undefined ? book.active !== true : book.deletable === true,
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

async function loadFootnoteSettings(options = {}) {
  const reportError = options?.reportError !== false
  footnoteLoading.value = true
  try {
    const response = await apiService.getDevotionalFootnoteSettings()
    const settings = response?.data
    const template = String(settings?.template || '').trim()
    if (!settings || typeof settings.enabled !== 'boolean' || !template || template.length > 1000) {
      throw new Error('圣徒日历脚标设置响应格式无效')
    }
    const normalized = { enabled: settings.enabled, template }
    footnoteForm.value = { ...normalized }
    originalFootnoteSettings.value = { ...normalized }
    return { success: true }
  } catch (error) {
    if (reportError) setError(resolveErrorMessage(error, '加载圣徒日历脚标设置失败'))
    return { success: false, error }
  } finally {
    footnoteLoading.value = false
  }
}

async function refreshManagementData() {
  await Promise.all([loadBooks(), loadFootnoteSettings()])
}

async function handleSaveFootnoteSettings() {
  if (!footnoteDirty.value || footnoteSaving.value) return
  const template = String(footnoteForm.value.template || '').trim()
  if (!template || template.length > 1000) {
    setError('脚标模板必须是 1-1000 个字符')
    return
  }

  const requested = {
    enabled: footnoteForm.value.enabled === true,
    template
  }
  footnoteSaving.value = true
  clearFeedback()
  try {
    const response = await apiService.saveDevotionalFootnoteSettings(requested)
    const saved = response?.data
    if (!saved || saved.enabled !== requested.enabled || String(saved.template || '').trim() !== template) {
      throw new Error('保存接口返回的圣徒日历脚标设置无效')
    }
    footnoteForm.value = { ...requested }
    originalFootnoteSettings.value = { ...requested }
    activationPreview.value = null
    activationConfirmed.value = false
    setSuccess('已保存圣徒日历脚标设置')
  } catch (error) {
    setError(resolveErrorMessage(error, '保存圣徒日历脚标设置失败'))
  } finally {
    footnoteSaving.value = false
  }
}

function confirmDiscardEditorChanges() {
  return !editorDirty.value || window.confirm('当前编辑器有尚未保存的修改，确定放弃吗？')
}

function invalidateBatchPreview() {
  batchRequestSequence += 1
  batchPreview.value = null
  batchConfirmed.value = false
}

function resetBatchTransform() {
  invalidateBatchPreview()
  batchForm.value = {
    toSimplified: true,
    replacements: [{ from: '上帝', to: '神' }]
  }
}

function addReplacement() {
  if (batchForm.value.replacements.length >= 20) return
  batchForm.value.replacements.push({ from: '', to: '' })
  invalidateBatchPreview()
}

function removeReplacement(index) {
  batchForm.value.replacements.splice(index, 1)
  invalidateBatchPreview()
}

function normalizeEditorItem(response, requestedDate) {
  const item = response?.data
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('该日期暂无可编辑内容')
  }
  const date = String(item.date || '').trim()
  const content = String(item.content || '')
  if (date !== requestedDate || !content.trim()) {
    throw new Error('日期内容响应格式无效')
  }
  return { ...item, date, content, content_en: String(item.content_en || '') }
}

async function loadEditorDate({ skipDiscardConfirmation = false } = {}) {
  const book = editorBook.value
  const requestedDate = String(editorDate.value || '').trim()
  if (!book?.key || !requestedDate || editorLoading.value) return false
  if (!skipDiscardConfirmation && !confirmDiscardEditorChanges()) return false

  const requestId = ++editorRequestSequence
  editorLoading.value = true
  clearFeedback()
  try {
    const response = await apiService.getDevotionalCalendarByDate({
      bookKey: book.key,
      date: requestedDate
    })
    const item = normalizeEditorItem(response, requestedDate)
    if (
      requestId !== editorRequestSequence
      || editorBook.value?.key !== book.key
      || editorDate.value !== requestedDate
    ) return false
    editorItem.value = item
    editorContent.value = item.content
    editorOriginalContent.value = item.content
    editorEnglishContent.value = item.content_en
    editorOriginalEnglishContent.value = item.content_en
    return true
  } catch (error) {
    if (requestId === editorRequestSequence) {
      editorItem.value = null
      editorContent.value = ''
      editorOriginalContent.value = ''
      editorEnglishContent.value = ''
      editorOriginalEnglishContent.value = ''
      setError(resolveErrorMessage(error, '读取日期内容失败'))
    }
    return false
  } finally {
    if (requestId === editorRequestSequence) editorLoading.value = false
  }
}

async function handleOpenEditor(book) {
  if (!book?.key || !book.contentCount || editorLoading.value || editorSaving.value || batchApplying.value) return
  if (editorBook.value?.key !== book.key && !confirmDiscardEditorChanges()) return
  editorRequestSequence += 1
  editorBook.value = { ...book }
  editorDate.value = initialShanghaiDate
  editorItem.value = null
  editorContent.value = ''
  editorOriginalContent.value = ''
  editorEnglishContent.value = ''
  editorOriginalEnglishContent.value = ''
  editorLanguageTab.value = 'zh'
  editorDeliveryLanguage.value = book.deliveryLanguage || 'zh'
  editorOriginalDeliveryLanguage.value = book.deliveryLanguage || 'zh'
  applyEditorMetadata(book)
  resetBatchTransform()
  await loadEditorDate({ skipDiscardConfirmation: true })
}

async function handleLoadEditorDate() {
  await loadEditorDate()
}

function handleCloseEditor({ skipDiscardConfirmation = false } = {}) {
  if (editorSaving.value || batchApplying.value
    || (!skipDiscardConfirmation && !confirmDiscardEditorChanges())) return
  editorRequestSequence += 1
  batchRequestSequence += 1
  editorBook.value = null
  editorItem.value = null
  editorContent.value = ''
  editorOriginalContent.value = ''
  editorEnglishContent.value = ''
  editorOriginalEnglishContent.value = ''
  editorLanguageTab.value = 'zh'
  editorDeliveryLanguage.value = 'zh'
  editorOriginalDeliveryLanguage.value = 'zh'
  editorMetadataForm.value = { author: '', citationTitle: '', honorific: '弟兄/姐妹', emoji: '' }
  editorOriginalMetadata.value = { author: '', citationTitle: '', honorific: '弟兄/姐妹', emoji: '' }
  batchPreview.value = null
  batchConfirmed.value = false
}

async function handleSaveEditorDate() {
  const book = editorBook.value
  const item = editorItem.value
  const requestedDate = String(editorDate.value || '').trim()
  const content = String(editorContent.value || '').trim()
  const contentEn = String(editorEnglishContent.value || '').trim()
  if (!book?.key || !item || !editorContentDirty.value || editorSaving.value) return
  if (!content) {
    setError('正文不能为空')
    return
  }

  editorSaving.value = true
  clearFeedback()
  try {
    const response = await apiService.importDevotionalBook({
      bookKey: book.key,
      overwrite: true,
      defaultYear: Number(requestedDate.slice(0, 4)),
      data: [{ ...item, date: requestedDate, content, content_en: contentEn }]
    })
    const result = normalizeImportResult(response, book.key)
    if (result.updated !== 1 || result.added !== 0) {
      throw new Error('保存接口未确认更新当前日期')
    }
    editorItem.value = { ...item, date: requestedDate, content, content_en: contentEn }
    editorContent.value = content
    editorOriginalContent.value = content
    editorEnglishContent.value = contentEn
    editorOriginalEnglishContent.value = contentEn
    invalidateBatchPreview()
    setSuccess(`已保存 ${requestedDate} 正文${result.authoritySynced ? '，并同步当前发送源' : ''}`)
    await loadBooks({ reportError: false })
  } catch (error) {
    setError(resolveErrorMessage(error, '保存日期正文失败'))
  } finally {
    editorSaving.value = false
  }
}

async function handleSaveDeliveryLanguage() {
  const book = editorBook.value
  const deliveryLanguage = editorDeliveryLanguage.value
  if (!book?.key || !editorModeDirty.value || editorSaving.value) return
  if (editorContentDirty.value) {
    setError('请先保存或放弃当前日期的正文修改，再保存发送模式')
    return
  }
  if (!canUseDeliveryLanguage(book, deliveryLanguage)) {
    setError('所选发送模式尚未覆盖全年，不能启用')
    return
  }

  editorSaving.value = true
  editorModeSaving.value = true
  clearFeedback()
  try {
    const response = await apiService.saveDevotionalBook(book.key, { deliveryLanguage })
    const saved = response?.data
    if (!saved || saved.key !== book.key || saved.deliveryLanguage !== deliveryLanguage) {
      throw new Error('保存接口返回的发送模式无效')
    }
    editorOriginalDeliveryLanguage.value = deliveryLanguage
    editorBook.value = { ...book, deliveryLanguage }
    form.value.deliveryLanguage = deliveryLanguage
    await loadBooks({ reportError: false })
    const refreshedBook = books.value.find(item => item.key === book.key)
    if (refreshedBook) editorBook.value = { ...refreshedBook }
    setSuccess(`已保存发送模式：${deliveryLanguageLabel(deliveryLanguage)}${book.active ? '，并同步当前发送源' : ''}`)
  } catch (error) {
    editorDeliveryLanguage.value = editorOriginalDeliveryLanguage.value
    setError(resolveErrorMessage(error, '保存发送模式失败'))
  } finally {
    editorModeSaving.value = false
    editorSaving.value = false
  }
}

async function handleSaveEditorMetadata() {
  const book = editorBook.value
  if (!book?.key || !editorMetadataDirty.value || editorSaving.value) return

  const requested = {
    author: String(editorMetadataForm.value.author || '').trim(),
    citationTitle: normalizeDevotionalBookTitle(editorMetadataForm.value.citationTitle),
    honorific: resolveDevotionalHonorific(editorMetadataForm.value.honorific),
    emoji: String(editorMetadataForm.value.emoji || '').trim()
  }
  if (!requested.author || !requested.citationTitle || !requested.emoji) {
    setError('作者、引用书名和标题图标不能为空')
    return
  }

  editorSaving.value = true
  editorMetadataSaving.value = true
  clearFeedback()
  try {
    const response = await apiService.saveDevotionalBook(book.key, requested)
    const saved = response?.data
    if (!saved || saved.key !== book.key) {
      throw new Error('保存接口返回的书籍配置无效')
    }
    const savedMetadata = normalizeEditorMetadata(saved)
    for (const field of ['author', 'citationTitle', 'honorific', 'emoji']) {
      if (savedMetadata[field] !== requested[field]) {
        throw new Error('保存接口返回的标题与署名不一致')
      }
    }

    editorBook.value = { ...book, ...saved }
    editorMetadataForm.value = { ...savedMetadata }
    editorOriginalMetadata.value = { ...savedMetadata }
    if (form.value.bookKey === book.key) {
      form.value.author = savedMetadata.author
      form.value.citationTitle = savedMetadata.citationTitle
      form.value.honorific = savedMetadata.honorific
      form.value.emoji = savedMetadata.emoji
    }
    await loadBooks({ reportError: false })
    const refreshedBook = books.value.find(item => item.key === book.key)
    if (refreshedBook) editorBook.value = { ...refreshedBook }
    setSuccess(`已保存标题与署名${book.active ? '，并同步当前发送源' : ''}`)
  } catch (error) {
    setError(resolveErrorMessage(error, '保存标题与署名失败'))
  } finally {
    editorMetadataSaving.value = false
    editorSaving.value = false
  }
}

function buildBatchTransformPayload({ dryRun, expectedDigest = '' }) {
  const replacements = batchForm.value.replacements.map((replacement, index) => {
    const from = String(replacement.from || '').trim()
    const to = String(replacement.to || '').trim()
    if (!from && !to) return null
    if (!from || !to) throw new Error(`第 ${index + 1} 组词语替换不完整`)
    if (from === to) throw new Error(`第 ${index + 1} 组词语替换前后相同`)
    return { from, to }
  }).filter(Boolean)
  if (!batchForm.value.toSimplified && replacements.length === 0) {
    throw new Error('请至少启用繁体转简体或填写一组词语替换')
  }
  return {
    toSimplified: batchForm.value.toSimplified === true,
    replacements,
    dryRun,
    ...(expectedDigest ? { expectedDigest } : {})
  }
}

function normalizeBatchTransformResult(response, requestedBookKey, expectedDryRun) {
  const result = response?.data
  if (!result || typeof result !== 'object' || Array.isArray(result) || result.success !== true) {
    throw new Error('批量处理接口返回格式无效')
  }
  if (String(result.bookKey || '').trim() !== requestedBookKey) {
    throw new Error('批量处理接口返回的 bookKey 与请求不一致')
  }
  if (result.dryRun !== expectedDryRun || result.applied !== !expectedDryRun) {
    throw new Error('批量处理接口返回的执行状态无效')
  }
  for (const field of ['total', 'changed', 'unchanged', 'converted', 'replaced', 'changedFields']) {
    if (!Number.isInteger(result[field]) || result[field] < 0) {
      throw new Error(`批量处理接口返回的 ${field} 无效`)
    }
  }
  if (result.changed + result.unchanged !== result.total) {
    throw new Error('批量处理接口返回的条目计数矛盾')
  }
  if (!/^[a-f0-9]{64}$/.test(String(result.sourceDigest || ''))) {
    throw new Error('批量处理接口返回的源摘要无效')
  }
  if (!Array.isArray(result.replacementCounts) || !Array.isArray(result.samples)) {
    throw new Error('批量处理接口返回的预览明细无效')
  }
  return result
}

async function handlePreviewBatchTransform() {
  const book = editorBook.value
  if (!book?.key || batchPreviewLoading.value || batchApplying.value) return
  if (editorDirty.value) {
    setError('请先保存或放弃当前日期的修改，再预览整本书批量处理')
    return
  }

  const requestId = ++batchRequestSequence
  batchPreviewLoading.value = true
  batchPreview.value = null
  batchConfirmed.value = false
  clearFeedback()
  try {
    const payload = buildBatchTransformPayload({ dryRun: true })
    const response = await apiService.transformDevotionalBook(book.key, payload)
    const result = normalizeBatchTransformResult(response, book.key, true)
    if (requestId !== batchRequestSequence || editorBook.value?.key !== book.key) return
    batchPreview.value = result
    setSuccess(result.changed > 0
      ? `批量预览完成：${result.changed}/${result.total} 条将发生变化`
      : '批量预览完成：没有内容需要变更')
  } catch (error) {
    if (requestId === batchRequestSequence) {
      setError(resolveErrorMessage(error, '批量处理预览失败'))
    }
  } finally {
    if (requestId === batchRequestSequence) batchPreviewLoading.value = false
  }
}

async function handleApplyBatchTransform() {
  const book = editorBook.value
  const preview = batchPreview.value
  if (!book?.key || !preview || !batchConfirmed.value || batchApplying.value) return
  if (editorDirty.value) {
    setError('请先保存或放弃当前日期的修改，再应用整本书批量处理')
    return
  }

  batchApplying.value = true
  clearFeedback()
  try {
    const payload = buildBatchTransformPayload({
      dryRun: false,
      expectedDigest: preview.sourceDigest
    })
    const response = await apiService.transformDevotionalBook(book.key, payload)
    const result = normalizeBatchTransformResult(response, book.key, false)
    batchPreview.value = null
    batchConfirmed.value = false
    editorOriginalContent.value = editorContent.value
    await loadEditorDate({ skipDiscardConfirmation: true })
    await loadBooks({ reportError: false })
    setSuccess(`已应用整本书变更：更新 ${result.changed}/${result.total} 条${result.authoritySynced ? '，并同步当前发送源' : ''}`)
  } catch (error) {
    setError(resolveErrorMessage(error, '应用整本书批量处理失败'))
  } finally {
    batchApplying.value = false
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
      date: initialShanghaiDate,
      forSend: true
    })
    const content = String(response?.data?.content || '').trim()
    if (!content) throw new Error('目标书籍没有当天内容，不能切换')
    activationPreview.value = {
      bookKey: book.key,
      bookName: book.name,
      date: initialShanghaiDate,
      content,
      deliveryLanguage: book.deliveryLanguage || 'zh'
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

async function handleDeleteBook(book) {
  if (!book?.key || book.active || !book.deletable || deletingBookKey.value) return
  if (editorBook.value?.key === book.key && !confirmDiscardEditorChanges()) return

  if (!window.confirm(`确定永久删除“${book.name}”吗？\n\n该书籍的配置和全部内容文件将被物理删除。`)) return

  deletingBookKey.value = book.key
  clearFeedback()
  try {
    const response = await apiService.deleteDevotionalBook(book.key)
    const result = response?.data
    if (!result || result.deleted !== true || result.bookKey !== book.key) {
      throw new Error('删除接口返回格式无效')
    }
    if (editorBook.value?.key === book.key) {
      handleCloseEditor({ skipDiscardConfirmation: true })
    }
    if (activationPreview.value?.bookKey === book.key) {
      activationPreview.value = null
      activationConfirmed.value = false
    }
    const refresh = await loadBooks({ reportError: false })
    const message = `已物理删除书籍：${book.name}`
    setSuccess(!refresh.success && !refresh.stale
      ? `${message}；书籍列表刷新失败，请稍后手动刷新`
      : message)
  } catch (error) {
    setError(resolveErrorMessage(error, '删除书籍失败'))
  } finally {
    deletingBookKey.value = ''
  }
}

function applyBook(book) {
  form.value.bookKey = String(book?.key || '').trim()
  form.value.name = String(book?.name || '').trim()
  form.value.author = String(book?.author || '').trim()
  form.value.emoji = String(book?.emoji || '').trim()
  form.value.citationTitle = String(book?.citationTitle || '').trim()
  form.value.honorific = String(book?.honorific || '').trim()
  form.value.file = String(book?.file || '').trim()
  form.value.note = String(book?.note || '').trim()
  form.value.deliveryLanguage = ['zh', 'en', 'bilingual'].includes(book?.deliveryLanguage)
    ? book.deliveryLanguage
    : 'zh'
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

  for (const key of [
    'name',
    'author',
    'emoji',
    'citationTitle',
    'honorific',
    'file',
    'note',
    'deliveryLanguage'
  ]) {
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
  await refreshManagementData()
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

.footnote-settings {
  display: grid;
  grid-template-columns: minmax(12rem, 0.55fr) minmax(20rem, 1.45fr) auto;
  align-items: end;
  gap: 0.8rem;
  padding-block: 0.85rem;
  border-block: 1px solid #e2e8f0;
}

.footnote-settings__header {
  align-self: center;
}

.footnote-settings__header h5 {
  margin: 0 0 0.55rem;
  color: #0f172a;
  font-size: 0.9rem;
}

.footnote-settings .field-row,
.footnote-settings .actions {
  margin: 0;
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

.book-row__actions {
  display: grid;
  grid-template-columns: repeat(3, minmax(7rem, auto));
  gap: 0.45rem;
}

.book-row__actions button {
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

.status-badge--language {
  color: #334155;
  background: #e2e8f0;
}

.book-editor {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
  padding: 1rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.5rem;
  background: #fff;
}

.book-editor__header,
.batch-transform__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.book-editor__header h4,
.batch-transform__heading h5 {
  margin: 0;
  color: #0f172a;
}

.icon-btn {
  display: inline-grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  flex: 0 0 2.25rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.4rem;
  background: #fff;
  color: #334155;
  cursor: pointer;
  font-size: 1.15rem;
  line-height: 1;
}

.icon-btn:hover:not(:disabled) {
  background: #f8fafc;
}

.editor-toolbar {
  display: flex;
  align-items: flex-end;
  gap: 0.6rem;
}

.editor-date-field {
  width: min(18rem, 100%);
  margin-bottom: 0;
}

.delivery-mode-editor {
  display: grid;
  grid-template-columns: minmax(9rem, 1fr) auto auto;
  align-items: center;
  gap: 0.75rem;
  padding-block: 0.75rem;
  border-block: 1px solid #e2e8f0;
}

.delivery-mode-editor h5,
.delivery-preview h5 {
  margin: 0;
  color: #0f172a;
  font-size: 0.9rem;
}

.delivery-mode-editor p {
  margin: 0.2rem 0 0;
}

.delivery-metadata-editor {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding-block: 0.75rem;
  border-bottom: 1px solid #e2e8f0;
}

.delivery-metadata-editor h5 {
  margin: 0;
  color: #0f172a;
  font-size: 0.9rem;
}

.segmented-control {
  display: inline-grid;
  grid-template-columns: repeat(3, minmax(5.2rem, 1fr));
  overflow: hidden;
  border: 1px solid #cbd5e1;
  border-radius: 0.4rem;
  background: #fff;
}

.segmented-control label {
  position: relative;
  display: grid;
  place-items: center;
  min-height: 2.25rem;
  padding: 0.35rem 0.65rem;
  border-right: 1px solid #cbd5e1;
  color: #475569;
  cursor: pointer;
  font-size: 0.82rem;
  font-weight: 600;
  white-space: nowrap;
}

.segmented-control label:last-child {
  border-right: 0;
}

.segmented-control input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.segmented-control label:has(input:focus-visible) {
  outline: 2px solid #0284c7;
  outline-offset: -2px;
}

.segmented-control label:has(input:disabled) {
  color: #94a3b8;
  cursor: not-allowed;
  background: #f8fafc;
}

.segmented-control__option--active {
  color: #0f172a !important;
  background: #e0f2fe !important;
}

.editor-language-tabs {
  display: flex;
  gap: 0;
  border-bottom: 1px solid #cbd5e1;
}

.editor-language-tabs button {
  min-width: 7rem;
  padding: 0.55rem 0.85rem;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: #64748b;
  cursor: pointer;
  font-size: 0.86rem;
  font-weight: 650;
}

.editor-language-tabs .editor-language-tab--active {
  border-bottom-color: #0284c7;
  color: #0369a1;
}

.delivery-preview {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 0.8rem;
  border: 1px solid #dbe3ed;
  border-radius: 0.4rem;
  background: #f8fafc;
}

.delivery-preview pre {
  max-height: 24rem;
  margin: 0;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: #1e293b;
  font: inherit;
  font-size: 0.86rem;
  line-height: 1.65;
}

.batch-transform {
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  margin-top: 0.35rem;
  padding-top: 1rem;
  border-top: 1px solid #e2e8f0;
}

.batch-checkbox,
.batch-confirmation {
  margin-top: 0;
}

.replacement-list {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.replacement-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto;
  align-items: end;
  gap: 0.55rem;
}

.replacement-row .field-row {
  margin-bottom: 0;
}

.replacement-arrow {
  padding-bottom: 0.55rem;
  color: #64748b;
}

.replacement-remove {
  margin-bottom: 0.05rem;
}

.batch-preview {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 0.85rem;
  border: 1px solid #bfdbfe;
  border-radius: 0.5rem;
  background: #f8fbff;
}

.batch-summary {
  display: grid;
  grid-template-columns: repeat(4, auto minmax(2rem, 1fr));
  gap: 0.35rem 0.55rem;
  font-size: 0.84rem;
}

.batch-summary span {
  color: #64748b;
}

.batch-summary strong {
  color: #0f172a;
}

.batch-replacement-count {
  margin: 0;
}

.batch-sample {
  min-width: 0;
}

.batch-sample > strong {
  display: block;
  margin-bottom: 0.35rem;
  color: #334155;
  font-size: 0.82rem;
}

.batch-sample__columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.55rem;
}

.batch-sample pre {
  max-height: 10rem;
  margin: 0;
  padding: 0.6rem;
  overflow: auto;
  border: 1px solid #e2e8f0;
  border-radius: 0.4rem;
  background: #fff;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: inherit;
  font-size: 0.8rem;
  color: #334155;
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
.danger-btn,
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

.danger-btn {
  border-color: #fecaca;
  background: #fff;
  color: #b91c1c;
}

.secondary-btn:hover:not(:disabled),
.refresh-btn:hover:not(:disabled) {
  background: #f8fafc;
}

.danger-btn:hover:not(:disabled) {
  border-color: #fca5a5;
  background: #fef2f2;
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
  .footnote-settings {
    grid-template-columns: minmax(0, 1fr);
    align-items: stretch;
  }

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

  .book-row__actions {
    grid-template-columns: minmax(0, 1fr);
  }

  .book-row__actions button {
    width: 100%;
  }

  .activation-preview {
    grid-template-columns: minmax(0, 1fr);
  }

  .two-cols {
    grid-template-columns: 1fr;
  }

  .editor-toolbar {
    align-items: stretch;
    flex-direction: column;
  }

  .editor-date-field {
    width: 100%;
  }

  .delivery-mode-editor {
    grid-template-columns: minmax(0, 1fr);
    align-items: stretch;
  }

  .segmented-control {
    width: 100%;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .segmented-control label {
    min-width: 0;
    padding-inline: 0.35rem;
    white-space: normal;
    text-align: center;
  }

  .replacement-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .replacement-row .field-row {
    grid-column: 1 / -1;
  }

  .replacement-arrow {
    display: none;
  }

  .replacement-remove {
    grid-column: 2;
    grid-row: 1;
    justify-self: end;
  }

  .batch-summary {
    grid-template-columns: auto minmax(2rem, 1fr);
  }

  .batch-sample__columns {
    grid-template-columns: minmax(0, 1fr);
  }

  .checkbox-row {
    margin-top: 0;
  }

  .actions {
    flex-wrap: wrap;
  }
}
</style>
