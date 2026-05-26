import { normalizeJid } from '../../../api/_lib/user-mapping.js';
import { getReminderDays, isUserCardRead } from '../checkin/checkin-state-engine.js';

// 统计聚合服务：后端统一统计口径，供 API 和发送流程复用

const REMINDER_DAY_BUCKET_COUNT = 7;

function isDevotionalUser(user) {
  return Boolean(user) && user.isDevotionalUser !== false;
}

function isStatisticsParticipant(user) {
  return isDevotionalUser(user) && user.statisticsExcluded !== true;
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

function buildGroupMemberJidSet(groupMembers = []) {
  const jids = new Set();

  for (const member of groupMembers) {
    const normalizedJid = normalizeJid(member?.jid || member?.id || member?.whatsappId);
    if (normalizedJid) {
      jids.add(normalizedJid);
    }
  }

  return jids;
}

function buildReminderRecipients(users = [], { groupMembers = [] } = {}) {
  const groupMemberJids = buildGroupMemberJidSet(groupMembers);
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

    const normalizedJid = normalizeJid(user?.whatsapp_contact_id);
    const canMention = Boolean(normalizedJid && groupMemberJids.has(normalizedJid));
    const { displayName, jidLocalPart } = resolveReminderIdentity(user, normalizedJid);

    recipients.push({
      userId: user?.id ?? null,
      name: displayName,
      days,
      canMention,
      mentionJid: canMention ? normalizedJid : null,
      textLabel: canMention ? `@${jidLocalPart}` : `@${displayName}`,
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
      .map(recipient => useDisplayName ? `@${recipient.name}` : recipient.textLabel)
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
    statisticsExcludedUsers: 0,
    remindableUsers: reminderUsers.length,
    mentionableUsers: mentionableUsers.length,
    textOnlyUsers: textOnlyUsers.length,
  };

  for (const user of users) {
    if (user?.frozen) {
      summary.frozenUsers += 1;
    }

    if (isDevotionalUser(user) && user?.statisticsExcluded === true) {
      summary.statisticsExcludedUsers += 1;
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
 * - 否则按 whatsapp_contact_id 是否落在群成员 JID 集合内纳入
 *
 * 抽出以便 routes/statistics.js#/statistics-preview 与
 * api/whatsapp-enhanced.js#generateAndSendStatistic 共用同一份用户过滤逻辑，
 * 避免预览人数与实际发送 mention 不一致。
 */
export function filterUsersByGroupMembership({ users = [], groupId, groupMembers = [], normalizeJid }) {
  if (!groupId || typeof normalizeJid !== 'function') return [];
  const memberJids = new Set();
  for (const member of groupMembers) {
    const jid = normalizeJid(member?.jid || member?.id || member?.whatsappId);
    if (jid) memberJids.add(jid);
  }
  return users.filter(user => {
    if (user?.primaryGroupId) return user.primaryGroupId === groupId;
    const jid = normalizeJid(user?.whatsapp_contact_id);
    return Boolean(jid) && memberJids.has(jid);
  });
}

export default {
  buildStatistics,
  filterUsersByGroupMembership,
};
