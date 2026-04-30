import { normalizeTimestamp } from '../../utils/normalize-timestamp.js';
const ACTION_SEMANTICS = Object.freeze({
  mark_read: {
    key: 'manual_decision',
    label: '人工裁定',
    description: '管理员将用户直接裁定为已读',
  },
  set_unread_days: {
    key: 'manual_decision',
    label: '人工裁定',
    description: '管理员将用户直接裁定为未读天数',
  },
  freeze_user: {
    key: 'manual_freeze',
    label: '人工冻结',
    description: '管理员手动冻结用户',
  },
  unfreeze_user: {
    key: 'manual_unfreeze',
    label: '人工解冻',
    description: '管理员手动解冻用户',
  },
  apply_record_state: {
    key: 'record_recomputed',
    label: '记录回算',
    description: '系统根据正式打卡记录回算用户状态',
  },
  legacy_snapshot: {
    key: 'snapshot_accepted',
    label: '历史快照裁定',
    description: '历史快照被保留为最终裁定',
  },
  reconcile_snapshot: {
    key: 'daily_reconcile',
    label: '每日对账',
    description: '系统每日对账修复用户状态',
  },
  confirm_checkin_record: {
    key: 'audit_confirmed',
    label: '人工审核入账',
    description: '管理员通过台账确认正式入账',
  },
  auto_checkin_consistency_repair: {
    key: 'system_consistency_repair',
    label: '一致性修复',
    description: '系统发现正式记录已入账但用户卡片未同步后自动修复',
  },
});

const SOURCE_LABELS = Object.freeze({
  admin_card: '前端卡片',
  audit_panel: '后台审核',
  auto_checkin: '自动识别',
  auto_checkin_consistency: '自动一致性修复',
  daily_reconcile: '每日对账',
  legacy_user_snapshot: '历史快照迁移',
});

function formatBooleanLabel(value, yesLabel, noLabel) {
  return value ? yesLabel : noLabel;
}

export function formatReadingStateSummary(state = {}) {
  const frozen = Boolean(state?.frozen);
  const unreadDays = Number.isFinite(Number(state?.unreadDays))
    ? Number(state.unreadDays)
    : (state?.isRead ? 0 : 1);

  if (frozen) {
    return `冻结（未读${unreadDays}天）`;
  }
  if (unreadDays <= 0) {
    return '已读';
  }
  return `未读${Math.max(0, unreadDays)}天`;
}

export function getReadingStateSemantic(action = '', source = '') {
  const semantic = ACTION_SEMANTICS[String(action || '').trim()]
    || ACTION_SEMANTICS[String(source || '').trim()]
    || {
      key: 'unknown',
      label: '状态变更',
      description: '用户状态发生变更',
    };

  return {
    ...semantic,
    sourceLabel: SOURCE_LABELS[String(source || '').trim()] || (source || null),
  };
}

function buildBasisRecord(record = {}) {
  if (!record) return null;
  return {
    id: record?.id ? String(record.id) : null,
    date: record?.date ? String(record.date).slice(0, 10) : null,
    days: Number.isFinite(Number(record?.days)) ? Number(record.days) : 1,
    content: record?.content ? String(record.content) : null,
    source: record?.source ? String(record.source) : null,
    locked: Boolean(record?.locked),
    messageId: record?.messageId ? String(record.messageId) : null,
  };
}

export function inferConflictSource({ latestStateEvent, basisRecord, currentUserState, expectedUserState } = {}) {
  if (basisRecord?.locked) {
    return '记录锁定';
  }
  if (latestStateEvent?.source === 'admin_card') {
    return '卡片手工修改';
  }
  if (latestStateEvent?.source === 'legacy_user_snapshot') {
    return '历史旧状态';
  }
  if (latestStateEvent?.action === 'legacy_snapshot') {
    return '历史快照裁定';
  }
  if (!currentUserState || !expectedUserState) {
    return '未知';
  }
  return '正式记录与当前快照不一致';
}

export function buildStateMismatchDetails({
  currentUserState = null,
  expectedUserState = null,
  latestStateEvent = null,
  basisRecord = null,
} = {}) {
  const currentSummary = currentUserState ? formatReadingStateSummary(currentUserState) : '未知';
  const expectedSummary = expectedUserState ? formatReadingStateSummary(expectedUserState) : '未知';
  const basis = buildBasisRecord(basisRecord);
  const latestSemantic = latestStateEvent
    ? getReadingStateSemantic(latestStateEvent.action, latestStateEvent.source)
    : null;
  const conflictSource = inferConflictSource({
    latestStateEvent,
    basisRecord: basis,
    currentUserState,
    expectedUserState,
  });

  return {
    currentUserState,
    expectedUserState,
    currentSummary,
    expectedSummary,
    basisRecord: basis,
    basisSummary: basis?.date
      ? `${basis.date} ${basis.content || '正式记录'}`
      : null,
    conflictSource,
    latestFinalDecision: latestStateEvent
      ? {
        id: latestStateEvent.id || null,
        action: latestStateEvent.action || null,
        source: latestStateEvent.source || null,
        businessDate: latestStateEvent.businessDate || null,
        timestamp: normalizeTimestamp(latestStateEvent.timestamp) ?? null,
        semantic: latestSemantic,
      }
      : null,
  };
}

function normalizeTimelineItem(item = {}) {
  return {
    id: item.id || `${item.kind || 'timeline'}-${item.timestamp || Date.now()}`,
    kind: item.kind || 'unknown',
    timestamp: normalizeTimestamp(item.timestamp) ?? Date.now(),
    createdAt: item.createdAt || new Date(normalizeTimestamp(item.timestamp) ?? Date.now()).toISOString(),
    label: item.label || '状态变更',
    description: item.description || null,
    source: item.source || null,
    sourceLabel: SOURCE_LABELS[String(item.source || '').trim()] || item.source || null,
    businessDate: item.businessDate || null,
    stateSummary: item.stateSummary || null,
    metadata: item.metadata && typeof item.metadata === 'object' ? { ...item.metadata } : {},
  };
}

export function buildReadingStateTimeline({
  records = [],
  stateEvents = [],
  auditEntries = [],
} = {}) {
  const timeline = [];

  for (const record of records) {
    timeline.push(normalizeTimelineItem({
      id: `record-${record.id || record.messageId || record.timestamp}`,
      kind: 'record',
      timestamp: record.timestamp,
      createdAt: record.createdAt || null,
      label: record?.source?.startsWith('whatsapp-auto') ? '自动入账' : '正式入账',
      description: record?.content || null,
      source: record?.source || 'auto_checkin',
      businessDate: record?.date || null,
      metadata: {
        recordId: record?.id || null,
        days: Number.isFinite(Number(record?.days)) ? Number(record.days) : 1,
        locked: Boolean(record?.locked),
      },
    }));
  }

  for (const event of stateEvents) {
    const semantic = getReadingStateSemantic(event?.action, event?.source);
    timeline.push(normalizeTimelineItem({
      id: `event-${event.id || event.timestamp}`,
      kind: 'decision',
      timestamp: event?.timestamp,
      createdAt: event?.createdAt || null,
      label: semantic.label,
      description: semantic.description,
      source: event?.source || null,
      businessDate: event?.businessDate || null,
      stateSummary: formatReadingStateSummary(event?.state),
      metadata: {
        action: event?.action || null,
        operatorId: event?.operatorId || null,
        operatorRole: event?.operatorRole || null,
        recordId: event?.recordId || null,
      },
    }));
  }

  for (const entry of auditEntries) {
    timeline.push(normalizeTimelineItem({
      id: `audit-${entry.id || entry.timestamp}`,
      kind: 'audit',
      timestamp: entry?.timestamp,
      createdAt: entry?.createdAt || null,
      label: getReadingStateSemantic(entry?.action, entry?.source).label,
      description: getReadingStateSemantic(entry?.action, entry?.source).description,
      source: entry?.source || null,
      businessDate: entry?.businessDate || null,
      stateSummary: entry?.nextState ? formatReadingStateSummary(entry.nextState) : null,
      metadata: {
        action: entry?.action || null,
        previousState: entry?.previousState || null,
        nextState: entry?.nextState || null,
        operatorId: entry?.operatorId || null,
        operatorRole: entry?.operatorRole || null,
      },
    }));
  }

  return timeline.sort((left, right) => {
    if (left.timestamp !== right.timestamp) {
      return right.timestamp - left.timestamp;
    }
    return String(right.id || '').localeCompare(String(left.id || ''));
  });
}

export function decorateUserReadingStateMeta({
  user = {},
  latestStateEvent = null,
  latestAuditEntry = null,
} = {}) {
  const action = latestStateEvent?.action || latestAuditEntry?.action || null;
  const source = latestStateEvent?.source || latestAuditEntry?.source || null;
  const semantic = getReadingStateSemantic(action, source);
  const unreadDays = Number.isFinite(Number(user?.unreadDays))
    ? Number(user.unreadDays)
    : (user?.isRead ? 0 : 1);
  return {
    currentSummary: formatReadingStateSummary(user),
    semanticKey: semantic.key,
    semanticLabel: semantic.label,
    semanticDescription: semantic.description,
    source,
    sourceLabel: semantic.sourceLabel,
    updatedAt: latestAuditEntry?.createdAt || latestStateEvent?.createdAt || null,
    updatedBy: latestAuditEntry?.operatorId || latestStateEvent?.operatorId || null,
    action,
    statusTone: formatBooleanLabel(Boolean(user?.frozen), 'frozen', unreadDays <= 0 ? 'read' : 'unread'),
  };
}

export function buildRootCauseSummary(rows = []) {
  const summary = {
    total: Array.isArray(rows) ? rows.length : 0,
    groups: [],
  };

  const counts = new Map();
  for (const row of rows || []) {
    const key = String(row?.type || 'unknown');
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  summary.groups = [...counts.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((left, right) => right.count - left.count || left.type.localeCompare(right.type));
  return summary;
}

export default {
  buildReadingStateTimeline,
  buildRootCauseSummary,
  buildStateMismatchDetails,
  decorateUserReadingStateMeta,
  formatReadingStateSummary,
  getReadingStateSemantic,
};
