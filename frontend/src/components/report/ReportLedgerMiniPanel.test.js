import { describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ReportLedgerMiniPanel from './ReportLedgerMiniPanel.vue'

const {
  ledgerMock,
  opsMock,
} = vi.hoisted(() => ({
  ledgerMock: {
    actionHint: vi.fn(() => ''),
    actionLoading: false,
    allSelectableChecked: false,
    businessDate: '2026-04-23',
    canBatchAccept: true,
    canBatchAutoFix: false,
    canBatchDismiss: false,
    canBatchKeyword: false,
    canBatchLock: false,
    canBatchNormalization: false,
    canBatchPass: false,
    canBatchRepair: true,
    devotionalUsers: [{ id: 'u1', name: '敏姜' }],
    error: '',
    expandedIds: [],
    filteredRows: [{
      id: 'state-1',
      type: 'state_mismatch',
      groupName: '测试群',
      userId: 'u1',
      userName: '敏姜',
      rawText: '读经完成',
      parsedDate: '2026-04-23',
      mismatchReason: 'isRead:false→true',
      mismatchDetails: {
        currentSummary: '未读2天',
        expectedSummary: '已读',
        conflictSource: '卡片手工修改',
      },
    }],
    groupedRows: [{
      type: 'state_mismatch',
      items: [{
        id: 'state-1',
        type: 'state_mismatch',
        groupName: '测试群',
        userId: 'u1',
        userName: '敏姜',
        rawText: '读经完成',
        parsedDate: '2026-04-23',
        mismatchReason: 'isRead:false→true',
        mismatchDetails: {
          currentSummary: '未读2天',
          expectedSummary: '已读',
          conflictSource: '卡片手工修改',
        },
      }],
    }],
    hasGroups: true,
    keyword: '',
    loadLedger: vi.fn(),
    loading: false,
    mode: 'exceptions',
    noKeywordSuggestions: { topPhrases: [] },
    passIds: vi.fn(),
    rootCauseSummary: { total: 1, groups: [{ type: 'state_mismatch', count: 1 }] },
    selectedIds: ['state-1'],
    selectedRows: [{ id: 'state-1', userId: 'u1' }],
    selectableIds: ['state-1'],
    stats: { total: 1, exception: 1, success: 0 },
    timelineByUserId: { u1: [{ id: 't1', label: '人工裁定', createdAt: new Date().toISOString() }] },
    timelineLoadingByUserId: {},
    toggleAllSelectable: vi.fn(),
    toggleExpanded: vi.fn(),
    toggleOne: vi.fn(),
    typeClass: vi.fn(() => ({ 'type--mismatch': true })),
    typeFilter: '',
    typeLabel: vi.fn(type => type === 'state_mismatch' ? '状态异常' : type),
    acceptCurrentRows: vi.fn(),
    addKeywordRows: vi.fn(),
    addNormalizationRows: vi.fn(),
    autoFixRows: vi.fn(),
    dismissRows: vi.fn(),
    lockRecordRows: vi.fn(),
  },
  opsMock: {
    linkUser: vi.fn(),
    toggleRecordLock: vi.fn(),
  },
}))

vi.mock('../../composables/use-checkin-ledger', () => ({
  useCheckinLedger: () => ledgerMock,
}))

vi.mock('../../composables/use-report-operations', () => ({
  useReportOperations: () => opsMock,
}))

describe('ReportLedgerMiniPanel', () => {
  test('展示根因分组并支持接受当前状态按钮', async () => {
    const wrapper = mount(ReportLedgerMiniPanel)

    expect(wrapper.text()).toContain('状态异常 1')
    expect(wrapper.text()).toContain('接受当前状态')

    const buttons = wrapper.findAll('.btn-inline')
    expect(buttons.length).toBeGreaterThan(1)
    await buttons[1].trigger('click')

    expect(ledgerMock.acceptCurrentRows).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'state-1' }),
    ])
  })
})
