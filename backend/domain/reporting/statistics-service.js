// 统计聚合服务：后端统一统计口径，供 API 和发送流程复用

function bucketUsers(users = []) {
  const buckets = new Map();
  for (let i = 1; i <= 7; i++) {
    buckets.set(i, []);
  }

  for (const user of users) {
    if (!user || user.frozen || user.isRead) continue;
    const days = Number(user.unreadDays);
    if (!Number.isFinite(days)) continue;
    if (days >= 1 && days <= 7) {
      buckets.get(days).push(user);
    }
  }

  return buckets;
}

function renderStatisticsText(buckets) {
  let output = '';

  for (let days = 1; days <= 7; days++) {
    const users = buckets.get(days) || [];
    if (!users.length) continue;

    const mentions = users
      .map(u => `@${u.name}`)
      .join(' ');

    const label = days === 1 ? '今日未读' : `${days}日未读`;
    output += `${mentions}\n${label}\n\n`;
  }

  return output.trim();
}

export function buildStatistics(users = []) {
  const buckets = bucketUsers(users);
  const text = renderStatisticsText(buckets);

  const summary = {
    totalUsers: users.length,
    frozenUsers: users.filter(u => u?.frozen).length,
    readUsers: users.filter(u => u?.isRead && !u?.frozen).length,
    unreadUsers: users.filter(u => !u?.isRead && !u?.frozen).length
  };

  const breakdown = Array.from({ length: 7 }, (_, idx) => {
    const days = idx + 1;
    const group = buckets.get(days) || [];
    return {
      days,
      count: group.length,
      names: group.map(u => u.name)
    };
  });

  return {
    text,
    summary,
    breakdown,
    generatedAt: new Date().toISOString()
  };
}

export default {
  buildStatistics
};
