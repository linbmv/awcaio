import { normalizeJid, normalizePhoneForMapping } from '../../../api/_lib/user-mapping.js';
import { getReminderDays, isUserCardRead } from '../checkin/checkin-state-engine.js';

// 统计聚合服务：后端统一统计口径，供 API 和发送流程复用

const REMINDER_DAY_BUCKET_COUNT = 7;

function isDevotionalUser(user) {
  return Boolean(user) && user.isDevotionalUser !== false;
}

function isStatisticsParticipant(user) {
  return isDevotionalUser(user);
}

function resolveReminderIdentity(user = {}, normalizedJid = null) {
  const preferredName = String(user.name || user.username || '').trim();
  if (preferredName) {
    return {
      displayName: preferredName,
      jidLocalPart: normalizedJid ? normalizedJid.split('@')[0] : '',
    };
  }

  if (normalizedJid) {
    return {
      displayName: normalizedJid.split('@')[0],
      jidLocalPart: normalizedJid.split('@')[0],
    };
  }

  const normalizedPhone = String(user.whatsapp_phone || user.phone || '').trim();
  if (normalizedPhone) {
    return {
      displayName: normalizedPhone,
      jidLocalPart: '',
    };
  }

  return {
    displayName: '未命名用户',
    jidLocalPart: '',
  };
}

function jidLocalPart(jid) {
  return String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

function mentionLabel(jid, displayName) {
  const local = jidLocalPart(jid);
  return local ? `@${local}` : `@${displayName}`;
}

function phoneJid(phone) {
  const normalizedPhone = normalizePhoneForMapping(phone);
  return normalizedPhone ? `${normalizedPhone}@s.whatsapp.net` : null;
}

function addIndex(index, key, jid) {
  const normalizedKey = String(key || '').trim();
  if (!normalizedKey || !jid) return;

  const matchingJids = index.localToJids.get(normalizedKey) || new Set();
  matchingJids.add(jid);
  index.localToJids.set(normalizedKey, matchingJids);
}

function buildGroupMemberIdentityIndex(groupMembers = []) {
  const index = {
    exactJids: new Set(),
    localToJids: new Map(),
  };
  for (const member of groupMembers) {
    const normalizedJid = normalizeJid(member?.jid || member?.id || member?.whatsappId);
    if (!normalizedJid) continue;

    index.exactJids.add(normalizedJid);
    addIndex(index, jidLocalPart(normalizedJid), normalizedJid);
    addIndex(index, normalizePhoneForMapping(member?.phone), normalizedJid);
  }
  return index;
}

function buildMentionCandidates(user = {}) {
  return [
    normalizeJid(user?.whatsapp_lid),
    normalizeJid(user?.whatsapp_contact_id),
    phoneJid(user?.whatsapp_phone || user?.phone),
  ].filter(Boolean);
}

function resolveGroupMentionJid(user = {}, groupMemberIndex) {
  const candidates = buildMentionCandidates(user);

  for (const jid of candidates) {
    if (groupMemberIndex.exactJids.has(jid)) return jid;
  }

  for (const jid of candidates) {
    const matchingJids = groupMemberIndex.localToJids.get(jidLocalPart(jid));
    if (matchingJids?.size === 1) {
      return matchingJids.values().next().value;
    }
  }

  return null;
}

function normalizeGroupId(groupId) {
  return String(groupId || '').trim();
}

function normalizeMonitoredGroupIds(groupIds = []) {
  const normalized = [];
  const seen = new Set();

  for (const groupId of Array.isArray(groupIds) ? groupIds : []) {
    const value = normalizeGroupId(groupId);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    normalized.push(value);
  }

  return normalized;
}

function addLocalGroup(localToGroups, key, groupId) {
  const normalizedKey = String(key || '').trim();
  if (!normalizedKey) return;

  const groups = localToGroups.get(normalizedKey) || new Set();
  groups.add(groupId);
  localToGroups.set(normalizedKey, groups);
}

/**
 * 构建监控群唯一归属索引。monitoredGroupIds 的原始顺序就是业务优先级：
 * 同一 exact LID/JID 同时出现在多个群时，只归属到顺序中的第一个群。
 * 本地号/手机号别名若跨群命中则保留歧义，不擅自选择归属。
 */
export function buildStatisticsGroupOwnershipContext({
  monitoredGroupIds = [],
  groupSnapshots = [],
} = {}) {
  const normalizedGroupIds = normalizeMonitoredGroupIds(monitoredGroupIds);
  const snapshotByGroupId = new Map(
    (Array.isArray(groupSnapshots) ? groupSnapshots : [])
      .map(snapshot => [normalizeGroupId(snapshot?.groupId), snapshot])
      .filter(([groupId]) => Boolean(groupId)),
  );
  const exactJidToGroup = new Map();
  const localToGroups = new Map();

  for (const groupId of normalizedGroupIds) {
    const memberIndex = buildGroupMemberIdentityIndex(snapshotByGroupId.get(groupId)?.members || []);
    for (const jid of memberIndex.exactJids) {
      if (!exactJidToGroup.has(jid)) {
        exactJidToGroup.set(jid, groupId);
      }
    }
    for (const key of memberIndex.localToJids.keys()) {
      addLocalGroup(localToGroups, key, groupId);
    }
  }

  return {
    monitoredGroupIds: normalizedGroupIds,
    monitoredSet: new Set(normalizedGroupIds),
    exactJidToGroup,
    localToGroups,
  };
}

function resolveStatisticsUserGroupOwnership(user = {}, ownershipContext) {
  const primaryGroupId = normalizeGroupId(user?.primaryGroupId);
  if (primaryGroupId) {
    return { groupId: primaryGroupId, source: 'primary', ambiguous: false };
  }

  const candidates = buildMentionCandidates(user);
  for (const jid of candidates) {
    const groupId = ownershipContext.exactJidToGroup.get(jid);
    if (groupId) {
      return { groupId, source: 'exact', ambiguous: false };
    }
  }

  const matchingGroups = new Set();
  for (const jid of candidates) {
    const groups = ownershipContext.localToGroups.get(jidLocalPart(jid));
    for (const groupId of groups || []) {
      matchingGroups.add(groupId);
    }
  }

  if (matchingGroups.size === 1) {
    return {
      groupId: matchingGroups.values().next().value,
      source: 'local',
      ambiguous: false,
    };
  }

  return {
    groupId: null,
    source: matchingGroups.size > 1 ? 'ambiguous' : 'unresolved',
    ambiguous: matchingGroups.size > 1,
  };
}

export function resolveStatisticsUserGroup(user = {}, ownershipContext) {
  const context = ownershipContext || buildStatisticsGroupOwnershipContext();
  return resolveStatisticsUserGroupOwnership(user, context).groupId;
}

function isUserRepresentedInGroup(user = {}, groupMemberIndex) {
  const candidates = buildMentionCandidates(user);
  if (candidates.some(jid => groupMemberIndex.exactJids.has(jid))) {
    return true;
  }
  return candidates.some(jid => groupMemberIndex.localToJids.has(jidLocalPart(jid)));
}

function buildReminderRecipients(users = [], { groupMembers = [] } = {}) {
  const groupMemberIndex = buildGroupMemberIdentityIndex(groupMembers);
  const recipients = [];

  for (const user of users) {
    // 统计提醒只看用户卡片最终状态：是否已读、欠几天、是否冻结。
    if (!isStatisticsParticipant(user) || user?.frozen) {
      continue;
    }

    const days = getReminderDays(user);
    if (days < 1 || days > REMINDER_DAY_BUCKET_COUNT) {
      continue;
    }

    const mentionJid = resolveGroupMentionJid(user, groupMemberIndex);
    const fallbackJid = normalizeJid(user?.whatsapp_contact_id) || normalizeJid(user?.whatsapp_lid);
    const canMention = Boolean(mentionJid);
    const identity = resolveReminderIdentity(user, mentionJid || fallbackJid);

    recipients.push({
      userId: user?.id ?? null,
      name: identity.displayName,
      days,
      canMention,
      mentionJid: mentionJid,
      textLabel: canMention ? mentionLabel(mentionJid, identity.displayName) : `@${identity.displayName}`,
      displayLabel: `@${identity.displayName}`,
    });
  }

  return recipients.sort((a, b) => {
    if (a.days !== b.days) {
      return a.days - b.days;
    }
    return String(a.name).localeCompare(String(b.name), 'zh-CN');
  });
}

function bucketReminderRecipients(recipients = []) {
  const buckets = new Map();
  for (let i = 1; i <= REMINDER_DAY_BUCKET_COUNT; i++) {
    buckets.set(i, []);
  }

  for (const recipient of recipients) {
    if (!recipient || !buckets.has(recipient.days)) {
      continue;
    }
    buckets.get(recipient.days).push(recipient);
  }

  return buckets;
}

function renderStatisticsText(buckets, { useDisplayName = false } = {}) {
  const lines = [];
  let hasReminder = false;

  for (let days = 1; days <= REMINDER_DAY_BUCKET_COUNT; days++) {
    const recipients = buckets.get(days) || [];
    if (!recipients.length) continue;

    hasReminder = true;
    const mentions = recipients
      .map(recipient => useDisplayName ? recipient.displayLabel : recipient.textLabel)
      .join(' ');

    const label = days === 1 ? '今日未读' : `${days}日未读`;
    lines.push(mentions);
    lines.push(label);
    lines.push('');
  }

  if (!hasReminder) {
    return '归荣耀于神，在人不能，在神凡事都能！';
  }

  return lines.join('\n').trim();
}

export function buildStatistics(users = [], options = {}) {
  const reminderUsers = buildReminderRecipients(users, options);
  const buckets = bucketReminderRecipients(reminderUsers);
  const mentionableUsers = [];
  const textOnlyUsers = [];
  const text = renderStatisticsText(buckets);
  const displayText = renderStatisticsText(buckets, { useDisplayName: true });

  for (const user of reminderUsers) {
    if (user.canMention) {
      mentionableUsers.push(user);
    } else {
      textOnlyUsers.push(user);
    }
  }

  const summary = {
    totalUsers: users.length,
    devotionalUsers: 0,
    frozenUsers: 0,
    readUsers: 0,
    unreadUsers: 0,
    remindableUsers: reminderUsers.length,
    mentionableUsers: mentionableUsers.length,
    textOnlyUsers: textOnlyUsers.length,
  };

  for (const user of users) {
    if (user?.frozen) {
      summary.frozenUsers += 1;
    }

    if (!isStatisticsParticipant(user)) {
      continue;
    }

    summary.devotionalUsers += 1;
    if (user?.frozen) {
      continue;
    }

    if (isUserCardRead(user)) {
      summary.readUsers += 1;
    } else {
      summary.unreadUsers += 1;
    }
  }

  const breakdown = Array.from({ length: REMINDER_DAY_BUCKET_COUNT }, (_, idx) => {
    const days = idx + 1;
    const group = buckets.get(days) || [];
    const names = [];
    const labels = [];
    let mentionableCount = 0;

    for (const user of group) {
      names.push(user.name);
      labels.push(user.textLabel);
      if (user.canMention) {
        mentionableCount += 1;
      }
    }

    return {
      days,
      count: group.length,
      names,
      labels,
      mentionableCount,
      textOnlyCount: group.length - mentionableCount,
    };
  });

  return {
    text,
    displayText,
    summary,
    breakdown,
    reminderUsers,
    mentionableUsers,
    textOnlyUsers,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * 按群组成员名单过滤用户：
 * - 若 user.primaryGroupId 存在，仅当与 groupId 一致才纳入
 * - 否则先按 monitoredGroupIds 顺序和全群快照确定唯一归属
 * - 全群快照没有归属证据时，才回退当前群成员名单
 *
 * 抽出以便 routes/statistics.js#/statistics-preview 与
 * api/whatsapp-enhanced.js#generateAndSendStatistic 共用同一份用户过滤逻辑，
 * 避免预览人数与实际发送 mention 不一致。
 */
export function filterUsersByGroupMembership({
  users = [],
  groupId,
  groupMembers = [],
  monitoredGroupIds = [],
  groupSnapshots = [],
  ownershipContext,
} = {}) {
  const normalizedGroupId = normalizeGroupId(groupId);
  if (!normalizedGroupId) return [];

  const context = ownershipContext || buildStatisticsGroupOwnershipContext({
    monitoredGroupIds,
    groupSnapshots,
  });
  const memberIndex = buildGroupMemberIdentityIndex(groupMembers);
  return users.filter(user => {
    const ownership = resolveStatisticsUserGroupOwnership(user, context);
    if (ownership.groupId) return ownership.groupId === normalizedGroupId;
    if (ownership.ambiguous) return false;
    return isUserRepresentedInGroup(user, memberIndex);
  });
}

export default {
  buildStatistics,
  buildStatisticsGroupOwnershipContext,
  filterUsersByGroupMembership,
  resolveStatisticsUserGroup,
};
