import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const apiServiceMock = vi.hoisted(() => ({
  listDevotionalBooks: vi.fn(),
  getDevotionalFootnoteSettings: vi.fn(),
  saveDevotionalFootnoteSettings: vi.fn(),
  getDevotionalBook: vi.fn(),
  importDevotionalBook: vi.fn(),
  getDevotionalCalendarByDate: vi.fn(),
  setActiveDevotionalBook: vi.fn(),
  deleteDevotionalBook: vi.fn(),
  saveDevotionalBook: vi.fn(),
  transformDevotionalBook: vi.fn(),
  renderDevotionalPreview: vi.fn(),
}))

vi.mock('../services/api', () => ({ default: apiServiceMock }))

import DevotionalBookImportPanel from './DevotionalBookImportPanel.vue'

enableAutoUnmount(afterEach)

function deferred() {
  let resolve
  let reject
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

async function mountPanel(books = [], activeBookKey) {
  apiServiceMock.listDevotionalBooks.mockResolvedValue({
    data: {
      books,
      ...(activeBookKey === undefined ? {} : { activeBookKey }),
    },
  })
  const wrapper = mount(DevotionalBookImportPanel)
  await flushPromises()
  return wrapper
}

async function fillMinimumDraft(wrapper, { content = '[{"date":"2026-07-15","content":"正文"}]' } = {}) {
  await wrapper.get('#book-key').setValue('kuangye')
  await wrapper.get('#source-text').setValue(content)
}

async function waitForEditorPreview() {
  await new Promise(resolve => setTimeout(resolve, 150))
  await flushPromises()
}

function successfulImportResult(overrides = {}) {
  const result = {
    success: true,
    bookKey: 'kuangye',
    file: 'kuangye-calendar.json',
    added: 1,
    updated: 0,
    skipped: 0,
    total: 1,
    parsed: 1,
    rejected: 0,
    duplicates: 0,
    authoritySynced: true,
    authorityTotal: 1,
    ...overrides,
  }
  if (result.authoritySynced === false && !Object.prototype.hasOwnProperty.call(overrides, 'authorityTotal')) {
    result.authorityTotal = null
  }
  return result
}

function successfulTransformResult(overrides = {}) {
  return {
    success: true,
    bookKey: 'faith-checkbook',
    bookName: '信心的支票簿',
    file: 'faith-checkbook-calendar.json',
    dryRun: true,
    applied: false,
    total: 366,
    changed: 300,
    unchanged: 66,
    converted: 300,
    replaced: 120,
    changedFields: 600,
    replacementCounts: [{ from: '上帝', to: '神', count: 120 }],
    samples: [{
      id: '1-1',
      date: '2026-01-01',
      before: '上帝賜福',
      after: '神赐福',
    }],
    sourceDigest: 'a'.repeat(64),
    resultDigest: 'a'.repeat(64),
    authoritySynced: false,
    authorityTotal: null,
    ...overrides,
  }
}

describe('DevotionalBookImportPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiServiceMock.getDevotionalFootnoteSettings.mockResolvedValue({
      data: {
        enabled: true,
        template: '以上内容选自{作者}{弟兄/姐妹}的《{书名}》，由泛亚基督徒聚会中文读经组按日转载',
        version: 0,
      },
    })
    apiServiceMock.saveDevotionalFootnoteSettings.mockResolvedValue({ data: null })
    apiServiceMock.getDevotionalBook.mockResolvedValue({ data: null })
    apiServiceMock.getDevotionalCalendarByDate.mockResolvedValue({ data: null })
    apiServiceMock.setActiveDevotionalBook.mockResolvedValue({ data: null })
    apiServiceMock.deleteDevotionalBook.mockResolvedValue({ data: null })
    apiServiceMock.saveDevotionalBook.mockResolvedValue({ data: null })
    apiServiceMock.transformDevotionalBook.mockResolvedValue({ data: null })
    apiServiceMock.renderDevotionalPreview.mockResolvedValue({ data: { content: '后端发送预览' } })
  })

  test('同时兼容真实数组与旧 Map 书籍契约，并稳定排序', async () => {
    const arrayWrapper = await mountPanel([
      { key: 'zeta', name: 'Z', file: 'zeta-calendar.json' },
      { key: 'alpha', name: 'A', file: 'alpha-calendar.json' },
    ])
    expect(arrayWrapper.findAll('#existing-book option').map(option => option.text()))
      .toEqual(['请选择', 'alpha · A', 'zeta · Z'])

    arrayWrapper.unmount()
    const mapWrapper = await mountPanel({
      kuangye: { name: '旷野', file: 'kuangye-calendar.json' },
    })
    expect(mapWrapper.get('#existing-book').text()).toContain('kuangye · 旷野')
  })

  test('损坏的 books shape 显式报错，不伪装成空列表', async () => {
    const wrapper = await mountPanel('broken-shape')

    expect(wrapper.get('[role="alert"]').text()).toContain('书籍列表响应格式无效')
    expect(wrapper.findAll('#existing-book option')).toHaveLength(1)
  })

  test('独立编辑并保存圣徒日历脚标模板和发送开关', async () => {
    const wrapper = await mountPanel([])
    const template = '来源：{作者}{弟兄/姐妹}《{书名}》'

    expect(wrapper.get('.footnote-settings input[type="checkbox"]').element.checked).toBe(true)
    expect(wrapper.get('#devotional-footnote-template').element.value).toContain('{书名}')
    expect(wrapper.get('.footnote-settings .secondary-btn').attributes('disabled')).toBeDefined()

    await wrapper.get('.footnote-settings input[type="checkbox"]').setValue(false)
    await wrapper.get('#devotional-footnote-template').setValue(template)
    apiServiceMock.saveDevotionalFootnoteSettings.mockResolvedValueOnce({
      data: { enabled: false, template, version: 1 },
    })
    await wrapper.get('.footnote-settings .secondary-btn').trigger('click')
    await flushPromises()

    expect(apiServiceMock.saveDevotionalFootnoteSettings).toHaveBeenCalledWith({
      enabled: false,
      template,
    })
    expect(wrapper.get('.feedback--success').text()).toContain('已保存圣徒日历脚标设置')
    expect(wrapper.vm.footnoteDirty).toBe(false)
  })

  test('明确显示当前发送书籍、全年覆盖状态，并禁止切换不完整书籍', async () => {
    const wrapper = await mountPanel([
      {
        key: 'kuangye',
        name: '旷野的筵席',
        file: 'kuangye-calendar.json',
        ready: true,
        contentCount: 365,
        coveredDayCount: 365,
        missingDayCount: 0,
      },
      {
        key: 'hmgq',
        name: '荒漠甘泉',
        file: 'hmgq-calendar.json',
        ready: false,
        contentCount: 12,
        coveredDayCount: 12,
        missingDayCount: 353,
      },
    ], 'kuangye')

    expect(wrapper.get('.active-book-label').text()).toContain('旷野的筵席 · 使用中')
    const rows = wrapper.findAll('.book-row')
    const activeRow = rows.find(row => row.text().includes('旷野的筵席'))
    const incompleteRow = rows.find(row => row.text().includes('荒漠甘泉'))
    expect(activeRow.text()).toContain('内容已就绪')
    expect(activeRow.classes()).toContain('book-row--active')
    expect(incompleteRow.text()).toContain('内容不完整')
    expect(incompleteRow.text()).toContain('缺少 353 天')
    const incompleteActions = incompleteRow.findAll('button')
    expect(incompleteActions[0].text()).toBe('预览/编辑')
    expect(incompleteActions[1].attributes('disabled')).toBeDefined()
    expect(incompleteActions[1].text()).toBe('需要先导入')
  })

  test('完整书籍须先预览当天内容并确认，切换成功后刷新当前状态', async () => {
    const books = [
      {
        key: 'kuangye',
        name: '旷野的筵席',
        file: 'kuangye-calendar.json',
        ready: true,
        contentCount: 365,
        coveredDayCount: 365,
        missingDayCount: 0,
      },
      {
        key: 'hmgq',
        name: '荒漠甘泉',
        file: 'hmgq-calendar.json',
        ready: true,
        contentCount: 365,
        coveredDayCount: 365,
        missingDayCount: 0,
      },
    ]
    const wrapper = await mountPanel(books, 'kuangye')
    apiServiceMock.getDevotionalCalendarByDate.mockResolvedValueOnce({
      data: { content: '荒漠甘泉今日内容' },
    })

    const hmgqRow = wrapper.findAll('.book-row').find(row => row.text().includes('荒漠甘泉'))
    await hmgqRow.findAll('button')[1].trigger('click')
    await flushPromises()

    expect(apiServiceMock.getDevotionalCalendarByDate).toHaveBeenCalledWith({
      bookKey: 'hmgq',
      date: wrapper.vm.previewDate,
      forSend: true,
    })
    expect(wrapper.get('.activation-preview').text()).toContain('荒漠甘泉今日内容')
    expect(wrapper.get('.activation-preview .primary-btn').attributes('disabled')).toBeDefined()

    apiServiceMock.setActiveDevotionalBook.mockResolvedValueOnce({
      data: { activeBookKey: 'hmgq', changed: true },
    })
    apiServiceMock.listDevotionalBooks.mockResolvedValueOnce({
      data: { books, activeBookKey: 'hmgq' },
    })
    await wrapper.get('.activation-confirmation input').setValue(true)
    await wrapper.get('.activation-preview .primary-btn').trigger('click')
    await flushPromises()

    expect(apiServiceMock.setActiveDevotionalBook).toHaveBeenCalledWith('hmgq')
    expect(wrapper.get('.active-book-label').text()).toContain('荒漠甘泉 · 使用中')
    expect(wrapper.get('.feedback--success').text()).toContain('已切换每日发送书籍：荒漠甘泉')
    expect(wrapper.find('.activation-preview').exists()).toBe(false)
  })

  test('快速校验直接展示后端真实发送内容', async () => {
    const wrapper = await mountPanel([])
    await wrapper.get('#book-key').setValue('kuangye')
    apiServiceMock.getDevotionalCalendarByDate.mockResolvedValueOnce({
      data: {
        date: wrapper.vm.previewDate,
        content: '后端真实发送内容',
      },
    })

    await wrapper.vm.handleQueryByDate()
    await flushPromises()

    expect(apiServiceMock.getDevotionalCalendarByDate).toHaveBeenLastCalledWith({
      bookKey: 'kuangye',
      date: wrapper.vm.previewDate,
      forSend: true,
    })
    expect(wrapper.get('.preview-result pre').text()).toBe('后端真实发送内容')
  })

  test('非当前书籍经二次确认后物理删除并刷新列表，当前书不可删除', async () => {
    const activeBook = {
      key: 'kuangye',
      name: '旷野的筵席',
      file: 'kuangye-calendar.json',
      ready: true,
      deletable: false,
      contentCount: 365,
      coveredDayCount: 365,
      missingDayCount: 0,
    }
    const removableBook = {
      key: 'old-book',
      name: '待删除书籍',
      file: 'old-book-calendar.json',
      ready: true,
      deletable: true,
      contentCount: 365,
      coveredDayCount: 365,
      missingDayCount: 0,
    }
    const wrapper = await mountPanel([activeBook, removableBook], 'kuangye')
    const rows = wrapper.findAll('.book-row')
    const activeRow = rows.find(row => row.text().includes('旷野的筵席'))
    const removableRow = rows.find(row => row.text().includes('待删除书籍'))

    expect(activeRow.findAll('button')[2].text()).toBe('不可删除')
    expect(activeRow.findAll('button')[2].attributes('disabled')).toBeDefined()
    expect(removableRow.findAll('button')[2].text()).toBe('删除书籍')

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    await removableRow.findAll('button')[2].trigger('click')
    expect(apiServiceMock.deleteDevotionalBook).not.toHaveBeenCalled()

    apiServiceMock.deleteDevotionalBook.mockResolvedValueOnce({
      data: {
        success: true,
        deleted: true,
        bookKey: 'old-book',
        mode: 'deleted',
        fileDeleted: true,
        filesDeleted: 1,
        archivePath: 'backups/devotional-trash/old-book-20260728-000000-abcdef',
      },
    })
    apiServiceMock.listDevotionalBooks.mockResolvedValueOnce({
      data: { books: [activeBook], activeBookKey: 'kuangye' },
    })
    await removableRow.findAll('button')[2].trigger('click')
    await flushPromises()

    expect(confirmSpy).toHaveBeenLastCalledWith(
      '确定删除“待删除书籍”吗？\n\n该书籍的配置和内容文件将被删除，现存内容文件会先归档到数据备份目录。',
    )
    expect(apiServiceMock.deleteDevotionalBook).toHaveBeenCalledWith('old-book')
    expect(wrapper.findAll('.book-row')).toHaveLength(1)
    expect(wrapper.get('.feedback--success').text()).toContain(
      '已删除书籍：待删除书籍；内容已归档至 backups/devotional-trash/old-book-',
    )
    confirmSpy.mockRestore()
  })

  test('当前使用中的书也可按日期预览、编辑并同步发送权威源', async () => {
    const books = [{
      key: 'kuangye',
      name: '旷野的筵席',
      file: 'kuangye-calendar.json',
      ready: true,
      contentCount: 365,
      coveredDayCount: 365,
      missingDayCount: 0,
    }]
    const wrapper = await mountPanel(books, 'kuangye')
    apiServiceMock.getDevotionalCalendarByDate.mockResolvedValueOnce({
      data: {
        id: wrapper.vm.previewDate,
        date: wrapper.vm.previewDate,
        content: '旧正文',
        verse: '旧经文',
      },
    })

    const row = wrapper.get('.book-row')
    expect(row.findAll('button')[0].attributes('disabled')).toBeUndefined()
    expect(row.findAll('button')[1].text()).toBe('当前使用中')
    await row.findAll('button')[0].trigger('click')
    await flushPromises()

    expect(wrapper.get('.book-editor').text()).toContain('旷野的筵席')
    expect(wrapper.get('#editor-content').element.value).toBe('旧正文')
    await wrapper.get('#editor-content').setValue('修改后的正文')
    apiServiceMock.importDevotionalBook.mockResolvedValueOnce({
      data: successfulImportResult({ added: 0, updated: 1 }),
    })
    await wrapper.get('.book-editor .primary-btn').trigger('click')
    await flushPromises()

    expect(apiServiceMock.importDevotionalBook).toHaveBeenCalledWith(expect.objectContaining({
      bookKey: 'kuangye',
      overwrite: true,
      data: [expect.objectContaining({
        date: wrapper.vm.previewDate,
        content: '修改后的正文',
        verse: '旧经文',
      })],
    }))
    expect(wrapper.get('.feedback--success').text()).toContain('并同步当前发送源')
    expect(wrapper.vm.editorDirty).toBe(false)
  })

  test('双语编辑器同时保存两种正文，并按所选模式无标签预览', async () => {
    const books = [{
      key: 'faith-checkbook',
      name: '信心的支票簿',
      author: '司布真',
      citationTitle: '信心的支票簿',
      honorific: '弟兄',
      emoji: '✅',
      file: 'faith-checkbook-calendar.json',
      deliveryLanguage: 'bilingual',
      ready: true,
      bilingualReady: true,
      contentCount: 366,
      coveredDayCount: 365,
      englishCoveredDayCount: 365,
      bilingualCoveredDayCount: 365,
      deliveryMissingDayCount: 0,
    }]
    const wrapper = await mountPanel(books, 'faith-checkbook')
    const initialBackendPreview = '后端双语预览：简体旧正文\n\n--------------------\n\nOld English content'
    apiServiceMock.renderDevotionalPreview.mockResolvedValue({
      data: { content: initialBackendPreview },
    })
    apiServiceMock.getDevotionalCalendarByDate.mockResolvedValueOnce({
      data: {
        id: wrapper.vm.previewDate,
        date: wrapper.vm.previewDate,
        content: '简体旧正文',
        content_en: 'Old English content',
      },
    })
    await wrapper.get('.book-row').findAll('button')[0].trigger('click')
    await flushPromises()
    await waitForEditorPreview()

    const preview = wrapper.get('.delivery-preview pre').text()
    expect(preview).toBe(initialBackendPreview)
    expect(preview).not.toContain('\n中文\n')
    expect(preview).not.toContain('\nEnglish\n')
    expect(apiServiceMock.renderDevotionalPreview).toHaveBeenLastCalledWith(expect.objectContaining({
      book: expect.objectContaining({ deliveryLanguage: 'bilingual' }),
      entry: expect.objectContaining({
        content: '简体旧正文',
        content_en: 'Old English content',
      }),
      date: wrapper.vm.previewDate,
    }))

    const updatedBackendPreview = '后端双语预览：简体新正文\n\n--------------------\n\nNew English content'
    apiServiceMock.renderDevotionalPreview.mockResolvedValue({
      data: { content: updatedBackendPreview },
    })
    await wrapper.get('.editor-language-tabs button:nth-child(2)').trigger('click')
    expect(wrapper.vm.editorLanguageTab).toBe('en')
    await wrapper.get('#editor-content').setValue('简体新正文')
    await wrapper.get('#editor-content-en').setValue('New English content')
    await waitForEditorPreview()
    apiServiceMock.importDevotionalBook.mockResolvedValueOnce({
      data: successfulImportResult({
        bookKey: 'faith-checkbook',
        file: 'faith-checkbook-calendar.json',
        added: 0,
        updated: 1,
        total: 366,
        parsed: 1,
        authorityTotal: 366,
      }),
    })
    await wrapper.get('.book-editor > .actions .primary-btn').trigger('click')
    await flushPromises()
    await waitForEditorPreview()

    expect(apiServiceMock.importDevotionalBook).toHaveBeenCalledWith(expect.objectContaining({
      bookKey: 'faith-checkbook',
      overwrite: true,
      data: [expect.objectContaining({
        content: '简体新正文',
        content_en: 'New English content',
      })],
    }))
    expect(wrapper.vm.editorContentDirty).toBe(false)
    expect(wrapper.get('.delivery-preview pre').text()).toBe(updatedBackendPreview)
  })

  test('编辑器实时预览未保存的标题、署名和全局脚标，并可独立保存书籍元数据', async () => {
    const book = {
      key: 'murray-devotional',
      name: '慕安德烈每日灵修（GloryPress）',
      author: '慕安德烈',
      citationTitle: '每日灵修',
      honorific: '弟兄',
      emoji: '🌾',
      file: 'murray-devotional-calendar.json',
      deliveryLanguage: 'zh',
      ready: true,
      contentCount: 366,
      coveredDayCount: 365,
      deliveryMissingDayCount: 0,
    }
    const wrapper = await mountPanel([book], 'murray-devotional')
    apiServiceMock.renderDevotionalPreview.mockResolvedValue({
      data: { content: '后端初始预览' },
    })
    apiServiceMock.getDevotionalCalendarByDate.mockResolvedValueOnce({
      data: {
        id: wrapper.vm.previewDate,
        date: wrapper.vm.previewDate,
        content: '日日更新\n\n正文\n\n以上内容选自旧作者弟兄的《旧书名》，由旧来源按日转载',
      },
    })
    await wrapper.get('.book-row').findAll('button')[0].trigger('click')
    await flushPromises()
    await waitForEditorPreview()

    const editedBackendPreview = '✨更新的每日灵修✨\n\n日日更新\n\n正文\n\n来源：新作者姐妹《更新的每日灵修》'
    apiServiceMock.renderDevotionalPreview.mockResolvedValue({
      data: { content: editedBackendPreview },
    })
    await wrapper.get('#editor-citation-title').setValue('更新的每日灵修')
    await wrapper.get('#editor-author').setValue('新作者')
    await wrapper.get('#editor-honorific').setValue('姐妹')
    await wrapper.get('#editor-emoji').setValue('✨')
    await wrapper.get('#devotional-footnote-template').setValue('来源：{作者}{弟兄/姐妹}《{书名}》')
    await waitForEditorPreview()

    const preview = wrapper.get('.delivery-preview pre').text()
    expect(preview).toBe(editedBackendPreview)
    expect(preview).not.toContain('旧来源按日转载')
    expect(apiServiceMock.renderDevotionalPreview).toHaveBeenLastCalledWith(expect.objectContaining({
      book: expect.objectContaining({
        author: '新作者',
        citationTitle: '更新的每日灵修',
        honorific: '姐妹',
        emoji: '✨',
      }),
      footnoteSettings: {
        enabled: true,
        template: '来源：{作者}{弟兄/姐妹}《{书名}》',
      },
    }))

    apiServiceMock.saveDevotionalBook.mockResolvedValueOnce({
      data: {
        ...book,
        author: '新作者',
        citationTitle: '更新的每日灵修',
        honorific: '姐妹',
        emoji: '✨',
      },
    })
    apiServiceMock.listDevotionalBooks.mockResolvedValueOnce({
      data: {
        books: [{
          ...book,
          author: '新作者',
          citationTitle: '更新的每日灵修',
          honorific: '姐妹',
          emoji: '✨',
        }],
        activeBookKey: 'murray-devotional',
      },
    })
    await wrapper.get('.delivery-metadata-editor .secondary-btn').trigger('click')
    await flushPromises()

    expect(apiServiceMock.saveDevotionalBook).toHaveBeenCalledWith('murray-devotional', {
      author: '新作者',
      citationTitle: '更新的每日灵修',
      honorific: '姐妹',
      emoji: '✨',
    })
    expect(wrapper.get('.feedback--success').text()).toContain('已保存标题与署名，并同步当前发送源')
    expect(wrapper.vm.editorMetadataDirty).toBe(false)

    apiServiceMock.renderDevotionalPreview.mockResolvedValue({
      data: { content: '✨更新的每日灵修✨\n\n日日更新\n\n正文' },
    })
    await wrapper.get('.footnote-settings input[type="checkbox"]').setValue(false)
    await waitForEditorPreview()
    expect(wrapper.get('.delivery-preview pre').text()).not.toContain('来源：新作者姐妹')
  })

  test('全年英文完整时可保存双语发送模式，且切换预览使用实际双语正文', async () => {
    const bilingualBook = {
      key: 'faith-checkbook',
      name: '信心的支票簿',
      file: 'faith-checkbook-calendar.json',
      deliveryLanguage: 'zh',
      ready: true,
      bilingualReady: true,
      contentCount: 366,
      coveredDayCount: 365,
      englishCoveredDayCount: 365,
      bilingualCoveredDayCount: 365,
      deliveryMissingDayCount: 0,
    }
    const wrapper = await mountPanel([bilingualBook], 'kuangye')
    apiServiceMock.getDevotionalCalendarByDate.mockResolvedValue({
      data: {
        id: wrapper.vm.previewDate,
        date: wrapper.vm.previewDate,
        content: '简体正文',
        content_en: 'English content',
      },
    })
    await wrapper.get('.book-row').findAll('button')[0].trigger('click')
    await flushPromises()

    await wrapper.get('.segmented-control input[value="bilingual"]').setValue(true)
    apiServiceMock.saveDevotionalBook.mockResolvedValueOnce({
      data: { ...bilingualBook, deliveryLanguage: 'bilingual' },
    })
    apiServiceMock.listDevotionalBooks.mockResolvedValueOnce({
      data: {
        books: [{ ...bilingualBook, deliveryLanguage: 'bilingual' }],
        activeBookKey: 'kuangye',
      },
    })
    await wrapper.get('.delivery-mode-editor .secondary-btn').trigger('click')
    await flushPromises()

    expect(apiServiceMock.saveDevotionalBook).toHaveBeenCalledWith('faith-checkbook', {
      deliveryLanguage: 'bilingual',
    })
    expect(wrapper.get('.feedback--success').text()).toContain('已保存发送模式：中英双语')
    expect(wrapper.vm.editorModeDirty).toBe(false)

    const sendPreview = '简体正文\n\n--------------------\n\nEnglish content\n\n发送脚标'
    apiServiceMock.getDevotionalCalendarByDate.mockResolvedValueOnce({
      data: { content: sendPreview },
    })
    await wrapper.get('.book-row').findAll('button')[1].trigger('click')
    await flushPromises()
    const activationContent = wrapper.get('.activation-preview pre').text()
    expect(activationContent).toBe(sendPreview)
    expect(apiServiceMock.getDevotionalCalendarByDate).toHaveBeenLastCalledWith({
      bookKey: 'faith-checkbook',
      date: wrapper.vm.previewDate,
      forSend: true,
    })
    expect(wrapper.get('.activation-preview').text()).toContain('中英双语')
  })

  test('英文未覆盖全年时禁用英文和双语发送模式', async () => {
    const wrapper = await mountPanel([{
      key: 'partial',
      name: '未完整双语书',
      file: 'partial-calendar.json',
      deliveryLanguage: 'zh',
      ready: true,
      contentCount: 365,
      coveredDayCount: 365,
      englishCoveredDayCount: 12,
      bilingualCoveredDayCount: 12,
      missingEnglishDayCount: 353,
      missingBilingualDayCount: 353,
    }])
    apiServiceMock.getDevotionalCalendarByDate.mockResolvedValueOnce({
      data: { id: wrapper.vm.previewDate, date: wrapper.vm.previewDate, content: '简体正文' },
    })
    await wrapper.get('.book-row').findAll('button')[0].trigger('click')
    await flushPromises()

    expect(wrapper.get('.segmented-control input[value="zh"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('.segmented-control input[value="en"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('.segmented-control input[value="bilingual"]').attributes('disabled')).toBeDefined()
  })

  test('整本书繁转简和词语替换必须先预览，再携带摘要确认应用', async () => {
    const books = [{
      key: 'faith-checkbook',
      name: '信心的支票簿',
      file: 'faith-checkbook-calendar.json',
      ready: true,
      contentCount: 366,
      coveredDayCount: 365,
      missingDayCount: 0,
    }]
    const wrapper = await mountPanel(books, 'kuangye')
    apiServiceMock.getDevotionalCalendarByDate.mockResolvedValue({
      data: {
        id: wrapper.vm.previewDate,
        date: wrapper.vm.previewDate,
        content: '上帝賜福',
      },
    })
    await wrapper.get('.book-row').findAll('button')[0].trigger('click')
    await flushPromises()

    apiServiceMock.transformDevotionalBook.mockResolvedValueOnce({
      data: successfulTransformResult(),
    })
    await wrapper.get('.batch-transform .secondary-btn').trigger('click')
    await flushPromises()

    expect(apiServiceMock.transformDevotionalBook).toHaveBeenNthCalledWith(
      1,
      'faith-checkbook',
      {
        toSimplified: true,
        replacements: [{ from: '上帝', to: '神' }],
        dryRun: true,
      },
    )
    expect(wrapper.get('.batch-preview').text()).toContain('将变更300')
    expect(wrapper.get('.batch-preview').text()).toContain('“上帝” → “神”：120 处')
    expect(wrapper.get('.batch-preview').text()).toContain('神赐福')

    apiServiceMock.transformDevotionalBook.mockResolvedValueOnce({
      data: successfulTransformResult({
        dryRun: false,
        applied: true,
        resultDigest: 'b'.repeat(64),
      }),
    })
    await wrapper.get('.batch-confirmation input').setValue(true)
    await wrapper.get('.batch-preview > .primary-btn').trigger('click')
    await flushPromises()

    expect(apiServiceMock.transformDevotionalBook).toHaveBeenNthCalledWith(
      2,
      'faith-checkbook',
      {
        toSimplified: true,
        replacements: [{ from: '上帝', to: '神' }],
        dryRun: false,
        expectedDigest: 'a'.repeat(64),
      },
    )
    expect(wrapper.get('.feedback--success').text()).toContain('已应用整本书变更：更新 300/366 条')
    expect(wrapper.find('.batch-preview').exists()).toBe(false)
  })

  test('编辑器有未保存正文时禁止批量处理，并在关闭前确认丢弃', async () => {
    const wrapper = await mountPanel([{
      key: 'faith-checkbook',
      name: '信心的支票簿',
      file: 'faith-checkbook-calendar.json',
      contentCount: 366,
    }])
    apiServiceMock.getDevotionalCalendarByDate.mockResolvedValueOnce({
      data: {
        id: wrapper.vm.previewDate,
        date: wrapper.vm.previewDate,
        content: '原正文',
      },
    })
    await wrapper.get('.book-row').findAll('button')[0].trigger('click')
    await flushPromises()
    await wrapper.get('#editor-content').setValue('未保存正文')

    expect(wrapper.get('.batch-transform .secondary-btn').attributes('disabled')).toBeDefined()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    await wrapper.get('.book-editor__header .icon-btn').trigger('click')
    expect(wrapper.find('.book-editor').exists()).toBe(true)
    await wrapper.get('.book-editor__header .icon-btn').trigger('click')
    expect(wrapper.find('.book-editor').exists()).toBe(false)
    expect(confirmSpy).toHaveBeenCalledTimes(2)
  })

  test('书籍详情响应的 key 与请求不一致时失败关闭且不覆盖表单', async () => {
    const wrapper = await mountPanel([
      { key: 'kuangye', name: '旷野', file: 'kuangye-calendar.json' },
    ])
    wrapper.vm.form.name = '保留草稿'
    wrapper.vm.selectedBookKey = 'kuangye'
    apiServiceMock.getDevotionalBook.mockResolvedValueOnce({
      data: { key: 'other', name: '错误书籍', file: 'other-calendar.json' },
    })

    await wrapper.vm.handleSelectBook()

    expect(wrapper.vm.form.name).toBe('保留草稿')
    expect(wrapper.get('[role="alert"]').text()).toContain('bookKey 不一致')
  })

  test('导入 payload 只包含实际填写的 metadata', async () => {
    const wrapper = await mountPanel([])
    apiServiceMock.importDevotionalBook.mockResolvedValue({ data: successfulImportResult() })
    await fillMinimumDraft(wrapper)

    await wrapper.get('.primary-btn').trigger('click')
    await flushPromises()

    expect(apiServiceMock.importDevotionalBook).toHaveBeenCalledTimes(1)
    const payload = apiServiceMock.importDevotionalBook.mock.calls[0][0]
    expect(payload).toMatchObject({
      bookKey: 'kuangye',
      overwrite: false,
      defaultYear: new Date().getFullYear(),
      data: [{ date: '2026-07-15', content: '正文' }],
    })
    for (const key of ['name', 'author', 'emoji', 'file', 'note']) {
      expect(payload).not.toHaveProperty(key)
    }
    expect(wrapper.text()).toContain('已同步当前启用书')
  })

  test('导入成功后的列表刷新失败不会把成功事实改写成导入失败', async () => {
    const wrapper = await mountPanel([])
    apiServiceMock.importDevotionalBook.mockResolvedValue({ data: successfulImportResult() })
    apiServiceMock.listDevotionalBooks.mockRejectedValueOnce(new Error('refresh offline'))
    await fillMinimumDraft(wrapper)

    await wrapper.get('.primary-btn').trigger('click')
    await flushPromises()

    expect(wrapper.find('.result-card').exists()).toBe(true)
    expect(wrapper.get('.feedback--success').text()).toContain('导入完成')
    expect(wrapper.get('.feedback--success').text()).toContain('列表刷新失败')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  test('非当前启用书明确显示未改动发送权威源', async () => {
    const wrapper = await mountPanel([])
    apiServiceMock.importDevotionalBook.mockResolvedValue({ data: successfulImportResult({
      rejected: 2,
      duplicates: 1,
      authoritySynced: false,
    }) })
    await fillMinimumDraft(wrapper)

    await wrapper.get('.primary-btn').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('发送权威源未改动')
    expect(wrapper.text()).toContain('非当前启用书')
    expect(wrapper.text()).toContain('无效 2')
    expect(wrapper.text()).toContain('重复日期 1')
  })

  test('overwrite=false 的 existing-wins 条目显示为保留既有而不是静默丢弃', async () => {
    const wrapper = await mountPanel([])
    apiServiceMock.importDevotionalBook.mockResolvedValue({ data: successfulImportResult({
      added: 0,
      skipped: 1,
    }) })
    await fillMinimumDraft(wrapper)

    await wrapper.get('.primary-btn').trigger('click')
    await flushPromises()

    expect(wrapper.get('.feedback--success').text()).toContain('保留既有 1')
    expect(wrapper.get('.result-card').text()).toContain('保留既有')
  })

  test('导入中拒绝重复提交，失败时保留表单与正文', async () => {
    const wrapper = await mountPanel([])
    const pending = deferred()
    apiServiceMock.importDevotionalBook.mockReturnValue(pending.promise)
    await fillMinimumDraft(wrapper, { content: '7月15日\n正文' })

    const first = wrapper.vm.handleImport()
    const second = wrapper.vm.handleImport()
    await flushPromises()

    expect(apiServiceMock.importDevotionalBook).toHaveBeenCalledTimes(1)
    await expect(second).resolves.toBeUndefined()
    pending.reject(new Error('磁盘写入失败'))
    await first
    await flushPromises()

    expect(wrapper.get('#book-key').element.value).toBe('kuangye')
    expect(wrapper.get('#source-text').element.value).toBe('7月15日\n正文')
    expect(wrapper.get('[role="alert"]').text()).toContain('磁盘写入失败')
  })

  test('旧导入响应不会覆盖请求期间形成的新草稿', async () => {
    const wrapper = await mountPanel([])
    const pending = deferred()
    apiServiceMock.importDevotionalBook.mockReturnValue(pending.promise)
    await fillMinimumDraft(wrapper)

    const request = wrapper.vm.handleImport()
    await flushPromises()
    wrapper.vm.form.name = '新草稿书名'
    wrapper.vm.sourceText = '[{"date":"2026-07-16","content":"新正文"}]'
    pending.resolve({ data: successfulImportResult({
      authoritySynced: false,
    }) })
    await request
    await flushPromises()

    expect(wrapper.vm.form.name).toBe('新草稿书名')
    expect(wrapper.vm.sourceText).toContain('2026-07-16')
    expect(wrapper.find('.result-card').exists()).toBe(false)
    expect(wrapper.text()).toContain('结果未覆盖当前草稿')
  })

  test('在请求前拒绝保留文件名与跨书文件冲突', async () => {
    const wrapper = await mountPanel([
      { key: 'other', name: '另一书', file: 'shared-calendar.json' },
    ])
    await fillMinimumDraft(wrapper)

    await wrapper.get('#book-file').setValue('saint-calendar.json')
    await wrapper.get('.primary-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('系统保留文件')

    await wrapper.get('#book-file').setValue('shared-calendar.json')
    await wrapper.get('.primary-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('已被书籍 other 使用')
    expect(apiServiceMock.importDevotionalBook).not.toHaveBeenCalled()
  })

  test('在请求前拒绝超长 bookKey、超长文件名和非 calendar 文件名', async () => {
    const wrapper = await mountPanel([])
    await fillMinimumDraft(wrapper)

    wrapper.vm.form.bookKey = 'a'.repeat(65)
    await wrapper.vm.handleImport()
    expect(wrapper.get('[role="alert"]').text()).toContain('最多 64 个字符')

    wrapper.vm.form.bookKey = 'kuangye'
    wrapper.vm.form.file = `${'a'.repeat(115)}-calendar.json`
    await wrapper.vm.handleImport()
    expect(wrapper.get('[role="alert"]').text()).toContain('最多 128 个字符')

    wrapper.vm.form.file = 'kuangye.json'
    await wrapper.vm.handleImport()
    expect(wrapper.get('[role="alert"]').text()).toContain('*-calendar.json')

    wrapper.vm.form.file = 'Kuangye-calendar.json'
    await wrapper.vm.handleImport()
    expect(wrapper.get('[role="alert"]').text()).toContain('*-calendar.json')

    wrapper.vm.form.file = 'kuangye.v2-calendar.json'
    await wrapper.vm.handleImport()
    expect(wrapper.get('[role="alert"]').text()).toContain('*-calendar.json')
    expect(apiServiceMock.importDevotionalBook).not.toHaveBeenCalled()
  })

  test('200 响应的计数或身份矛盾时失败关闭，不显示伪成功结果', async () => {
    const wrapper = await mountPanel([])
    await fillMinimumDraft(wrapper)

    apiServiceMock.importDevotionalBook.mockResolvedValueOnce({ data: successfulImportResult({
      bookKey: 'other',
    }) })
    await wrapper.get('.primary-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('bookKey 与请求不一致')
    expect(wrapper.find('.result-card').exists()).toBe(false)

    apiServiceMock.importDevotionalBook.mockResolvedValueOnce({ data: successfulImportResult({
      parsed: 1,
      added: 2,
    }) })
    await wrapper.get('.primary-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('计数与解析计数矛盾')
    expect(wrapper.find('.result-card').exists()).toBe(false)

    apiServiceMock.importDevotionalBook.mockResolvedValueOnce({ data: successfulImportResult({
      total: 2,
      authorityTotal: 1,
    }) })
    await wrapper.get('.primary-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('权威源总数与书籍总数不一致')
    expect(wrapper.find('.result-card').exists()).toBe(false)
  })

  test('清空内容会使仍在读取的旧文件结果失效', async () => {
    let reader
    class DeferredFileReader {
      readAsText() {
        reader = this
      }
    }
    vi.stubGlobal('FileReader', DeferredFileReader)

    try {
      const wrapper = await mountPanel([])
      const input = {
        files: [{ name: 'kuangye-calendar.json', size: 128 }],
        value: 'selected',
      }
      const reading = wrapper.vm.handleFileChange({ target: input })
      wrapper.vm.resetSource()
      reader.result = '[{"date":"2026-07-15","content":"旧文件正文"}]'
      reader.onload()
      await reading
      await flushPromises()

      expect(wrapper.vm.sourceText).toBe('')
      expect(wrapper.vm.selectedFileName).toBe('')
      expect(input.value).toBe('')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test.each([
    ['book.txt', '7月15日\n正文'],
    ['book.md', '7月15日\n正文'],
    ['book.json', '[{"date":"2026-07-15","content":"正文"}]'],
  ])('上传 %s 不会被误填为存储文件名且可直接导入', async (fileName, content) => {
    class ImmediateFileReader {
      readAsText(file) {
        this.result = file.content
        this.onload()
      }
    }
    vi.stubGlobal('FileReader', ImmediateFileReader)

    try {
      const wrapper = await mountPanel([])
      apiServiceMock.importDevotionalBook.mockResolvedValue({ data: successfulImportResult() })
      wrapper.vm.form.bookKey = 'kuangye'
      await wrapper.vm.handleFileChange({
        target: {
          files: [{ name: fileName, size: content.length, content }],
          value: 'selected',
        },
      })

      expect(wrapper.vm.form.file).toBe('')
      await wrapper.vm.handleImport()

      expect(apiServiceMock.importDevotionalBook).toHaveBeenCalledTimes(1)
      expect(apiServiceMock.importDevotionalBook.mock.calls[0][0]).not.toHaveProperty('file')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('安全的 calendar JSON 上传名仍可自动填入存储文件名', async () => {
    class ImmediateFileReader {
      readAsText(file) {
        this.result = file.content
        this.onload()
      }
    }
    vi.stubGlobal('FileReader', ImmediateFileReader)

    try {
      const wrapper = await mountPanel([])
      const content = '[{"date":"2026-07-15","content":"正文"}]'
      await wrapper.vm.handleFileChange({
        target: {
          files: [{ name: 'kuangye-calendar.json', size: content.length, content }],
          value: 'selected',
        },
      })

      expect(wrapper.vm.form.file).toBe('kuangye-calendar.json')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('上海跨年时默认年份和预览日期使用新业务日，不受 UTC 旧年影响', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T16:30:00.000Z'))
    try {
      const wrapper = await mountPanel([])

      expect(wrapper.vm.form.defaultYear).toBe(2027)
      expect(wrapper.vm.previewDate).toBe('2027-01-01')
      expect(wrapper.get('#preview-date').element.value).toBe('2027-01-01')
    } finally {
      vi.useRealTimers()
    }
  })
})
