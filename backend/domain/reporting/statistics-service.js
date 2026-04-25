import { normalizeJid } from '../../../api/_lib/user-mapping.js';

// 统计聚合服务：后端统一统计口径，供 API 和发送流程复用

const REMINDER_DAY_BUCKET_COUNT = 7;

function isDevotionalUser(user) {
  return Boolean(user) && user.isDevotionalUser !== false;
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

function hasEffectiveReadRecord(user = {}, effectiveReadUserIds = new Set()) {
  return effectiveReadUserIds.has(String(user?.id));
}

function buildReminderRecipients(users = [], { groupMembers = [], effectiveReadUserIds = new Set() } = {}) {
  const groupMemberJids = buildGroupMemberJidSet(groupMembers);
  const recipients = [];

  for (const user of users) {
    // 统计提醒以“当天有效打卡记录”为最终保护线，避免状态缓存滞后误提醒。
    if (!isDevotionalUser(user) || user?.frozen || user?.isRead || hasEffectiveReadRecord(user, effectiveReadUserIds)) {
      continue;
    }

    const days = Number(user?.unreadDays);
    if (!Number.isFinite(days) || days < 1 || days > REMINDER_DAY_BUCKET_COUNT) {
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
    remindableUsers: reminderUsers.length,
    mentionableUsers: mentionableUsers.length,
    textOnlyUsers: textOnlyUsers.length,
  };

  for (const user of users) {
    if (user?.frozen) {
      summary.frozenUsers += 1;
    }

    if (!isDevotionalUser(user)) {
      continue;
    }

    summary.devotionalUsers += 1;
    if (user?.frozen) {
      continue;
    }

    if (user?.isRead || hasEffectiveReadRecord(user, options.effectiveReadUserIds)) {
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

export default {
  buildStatistics,
};
