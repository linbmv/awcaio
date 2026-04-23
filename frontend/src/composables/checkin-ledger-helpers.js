export const TYPE_ORDER = ['state_mismatch', 'needs_review_locked', 'missing_checkin', 'unlinked_sender', 'no_keyword', 'candidate_pending', 'auto_success']

export function getTodayLocalDate() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function normalizeIds(values = []) {
  return (Array.isArray(values) ? values : [])
    .map(value => String(value || '').trim())
    .filter(Boolean)
}

export function typeLabel(type) {
  const map = {
    no_keyword: '未识别',
    unlinked_sender: '未关联',
    missing_checkin: '缺打卡',
    needs_review_locked: '待复核锁定',
    state_mismatch: '状态异常',
    candidate_pending: '候选待审',
    auto_success: '自动成功',
  }
  return map[type] || type || '未知'
}

export function typeClass(type) {
  return {
    'type--nokeyword': type === 'no_keyword',
    'type--unlinked': type === 'unlinked_sender',
    'type--missing': type === 'missing_checkin',
    'type--locked': type === 'needs_review_locked',
    'type--mismatch': type === 'state_mismatch',
    'type--success': type === 'auto_success',
  }
}

export function actionHint(item) {
  const map = {
    add_normalization: '加归一/关键词',
    link_sender: '关联成员',
    auto_fix: '自动补录',
    unlock_and_apply: '通过并解锁',
    pass: '可直接通过',
    review: '需人工审核',
  }
  return map[item?.suggestedAction] || ''
}

export default {
  actionHint,
  getTodayLocalDate,
  normalizeIds,
  typeClass,
  typeLabel,
  TYPE_ORDER,
}
