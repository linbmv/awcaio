import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const apiServiceMock = vi.hoisted(() => ({
  listDevotionalBooks: vi.fn(),
  getDevotionalBook: vi.fn(),
  importDevotionalBook: vi.fn(),
  getDevotionalCalendarByDate: vi.fn(),
  setActiveDevotionalBook: vi.fn(),
}))

vi.mock('../services/api', () => ({ default: apiServiceMock }))

import DevotionalBookImportPanel from './DevotionalBookImportPanel.vue'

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

describe('DevotionalBookImportPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiServiceMock.getDevotionalBook.mockResolvedValue({ data: null })
    apiServiceMock.getDevotionalCalendarByDate.mockResolvedValue({ data: null })
    apiServiceMock.setActiveDevotionalBook.mockResolvedValue({ data: null })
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
    expect(incompleteRow.get('button').attributes('disabled')).toBeDefined()
    expect(incompleteRow.get('button').text()).toBe('需要先导入')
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
    await hmgqRow.get('button').trigger('click')
    await flushPromises()

    expect(apiServiceMock.getDevotionalCalendarByDate).toHaveBeenCalledWith({
      bookKey: 'hmgq',
      date: wrapper.vm.previewDate,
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
    for (const key of ['name', 'author', 'emoji', 'suffix', 'file', 'note']) {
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
