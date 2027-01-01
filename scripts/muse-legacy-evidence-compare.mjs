// 第7项脱敏比对证据（第十轮，第十一轮字段映射修正）：
// 把生产处置账本副本与真实 GET /api/muse/message-events
// ?date=YYYY-MM-DD 的原始 JSON（本地文件，不入仓）逐条
// 比对，只输出脱敏结论：eventId 是否一致、当前 detector
// 分类、成员是否含登记 userId、未解析数、handled 及
// handled 是否归属于该旧登记，及全局 balanced /
// identityUncertainBlocking。绝不输出 eventId、userId、
// 群ID、姓名、snippet 或说明原文。
// 字段映射（第十一轮）：本仓路由事件带 memberUserIds /
// unresolvedMemberCount / unresolvedMemberRefs /
// identityUncertainBlocking，summary 带
// identityUncertainBlocking；生产旧版事件只有 userId /
// reportedUserId 与 disposition，无上述字段。映射优先
// 本仓字段，缺失时回退旧版字段并以 *FieldPresent /
// *Source 标明来源，false/null 可区分字段缺失与真实
// 不含/未解析，不把回退推导冒充服务端原字段。
// handled 归属（第十二轮第7项，第十四轮收紧排他）：
// handledByLegacyRegisterOnly 只认唯一匹配——同事件
// 同成员登记恰好一条、其 dispositionId 与账本旧登记
// 逐字相同、不带 boundMessageVersion、且该登记自身
// handled=true，并排除同成员带版本登记、重复登记与
// dispositionId 不符；otherHandledDispositionCount 统计
// 同事件全部成员（跨成员也计）的其他 handled 处置，
// 须为 0；事件整体 handled 亦须为 true。只输出布尔
// 与计数，绝不输出 dispositionId 原文。
// 用法：
//   DATA_DIR=/path/to/prod-data-copy \
//   node scripts/muse-legacy-evidence-compare.mjs \
//     --date=2026-12-31 --get=/path/to/message-events.json
// 执行人/快照/脚本提交/服务端提交以 EVIDENCE_EXECUTOR、
// SNAPSHOT_AT、SCRIPT_COMMIT、SERVER_COMMIT 环境变量
// 注入随输出记录；GET 范围（日期/事件数/覆盖完整性/
// 窗口）自 GET 原文提取，群ID不输出。
import fs from 'node:fs';
import path from 'node:path';

const arg = name => process.argv.find(item => item.startsWith(`--${name}=`))
  ?.slice(name.length + 3) || null;
const date = arg('date');
const getFile = arg('get');
if (!date || !getFile) {
  console.error('usage: --date=YYYY-MM-DD --get=/path/to/message-events.json');
  process.exit(2);
}
const dataDir = path.resolve(process.env.DATA_DIR || 'data');
const get = JSON.parse(fs.readFileSync(getFile, 'utf8'));
const events = Array.isArray(get.events) ? get.events : [];
const eventById = new Map(events.map(event => [String(event.eventId), event]));

function memberIdsOf(event) {
  if (Array.isArray(event?.memberUserIds)) {
    return {
      ids: event.memberUserIds.map(String),
      present: true, source: 'memberUserIds',
    };
  }
  const fallback = [event?.userId, event?.reportedUserId]
    .filter(value => value != null && String(value).trim())
    .map(String);
  return {
    ids: [...new Set(fallback)],
    present: false,
    source: fallback.length ? 'userId+reportedUserId' : null,
  };
}
function unresolvedOf(event) {
  if (Number.isFinite(event?.unresolvedMemberCount)) {
    return {
      count: event.unresolvedMemberCount,
      present: true, source: 'unresolvedMemberCount',
    };
  }
  if (Array.isArray(event?.unresolvedMemberRefs)) {
    return {
      count: event.unresolvedMemberRefs.length,
      present: false, source: 'unresolvedMemberRefs.length',
    };
  }
  if (event?.memberIdentityUncertain === false) {
    return { count: 0, present: false, source: 'memberIdentityUncertain=false' };
  }
  return { count: null, present: false, source: null };
}
function dispositionsOf(event) {
  const list = Array.isArray(event?.dispositions)
    ? [...event.dispositions] : [];
  // 真实 GET 同时带 disposition 单数与 dispositions
  // 数组（单数是数组中一条的引用）：单数未被数组以
  // dispositionId 代表时才补入，避免把同一条登记误计
  // 为重复；数组内同 dispositionId 重复出现仍如实
  // 计数，归属判据据此判重复登记为 false。
  if (event?.disposition
    && !list.some(item => item?.dispositionId != null
      && event.disposition.dispositionId != null
      && String(item.dispositionId)
        === String(event.disposition.dispositionId))) {
    list.push(event.disposition);
  }
  return list;
}
function legacyRegisterAttribution(event, entry) {
  const sameMember = dispositionsOf(event).filter(item => item
    && String(item.eventId) === String(entry.eventId)
    && entry.userId != null
    && String(item.userId) === String(entry.userId));
  const registrations = sameMember
    .filter(item => item.registerOnly === true);
  // 匹配登记自身须 handled=true 才算归属（第十四轮）：
  // 事件整体 handled 不能替代目标登记自身的生效状态。
  const matches = registrations.filter(item =>
    entry.dispositionId != null
    && item.dispositionId != null
    && String(item.dispositionId) === String(entry.dispositionId)
    && !item.boundMessageVersion
    && item.handled === true);
  const boundVersionRegistrations = registrations
    .filter(item => item.boundMessageVersion);
  // 同事件全部成员的其他 handled 处置（第十四轮）：
  // 不先按 userId 缩小集合，跨成员生效处置同样破坏
  // 排他归属；仅排除目标登记自身（同成员+同
  // dispositionId+registerOnly+无版本），同 dispositionId
  // 的跨成员条目不冒充目标登记被排除。
  const otherHandledDispositionCount = dispositionsOf(event)
    .filter(item => item
      && item.handled === true
      && !(entry.dispositionId != null
        && item.dispositionId != null
        && String(item.dispositionId) === String(entry.dispositionId)
        && entry.userId != null
        && String(item.userId) === String(entry.userId)
        && item.registerOnly === true
        && !item.boundMessageVersion)).length;
  return {
    only: event?.handled === true
      && matches.length === 1
      && registrations.length === 1
      && boundVersionRegistrations.length === 0
      && otherHandledDispositionCount === 0,
    otherHandledDispositionCount,
  };
}

const rows = [];
const names = fs.readdirSync(dataDir).filter(name =>
  /^muse-message-dispositions(\.[a-f0-9]{16})?\.json$/u.test(name));
for (const name of names) {
  const raw = JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'));
  for (const [key, entry] of Object.entries(raw.entries || {})) {
    if (entry?.date !== date && !key.startsWith(`${date}|`)) continue;
    if (entry?.registerOnly !== true || entry?.boundMessageVersion) continue;
    const event = eventById.get(String(entry.eventId)) || null;
    const members = memberIdsOf(event);
    const unresolved = unresolvedOf(event);
    const attribution = event
      ? legacyRegisterAttribution(event, entry)
      : { only: false, otherHandledDispositionCount: 0 };
    rows.push({
      keySegments: key.split('|').length,
      hasUserId: Boolean(entry.userId),
      stateApplied: entry.stateApplied === true,
      storedClassification: entry.classification || null,
      eventIdMatchesCurrentGet: Boolean(event),
      currentClassification: event?.classification || null,
      memberFieldPresent: members.present,
      memberSource: members.source,
      memberContainsRegisteredUserId: Boolean(event && entry.userId
        && members.ids.includes(String(entry.userId))),
      unresolvedFieldPresent: unresolved.present,
      unresolvedSource: unresolved.source,
      unresolvedMemberCount: unresolved.count,
      handled: event?.handled === true,
      handledByLegacyRegisterOnly: attribution.only,
      otherHandledDispositionCount:
        attribution.otherHandledDispositionCount,
    });
  }
}
rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

const summaryIdentityPresent = Number.isFinite(
  get.summary?.identityUncertainBlocking,
);
const eventIdentityPresent = events.some(event =>
  typeof event?.identityUncertainBlocking === 'boolean');
console.log(JSON.stringify({
  evidence: 'muse-legacy-compare',
  date,
  executor: process.env.EVIDENCE_EXECUTOR || null,
  snapshotAt: process.env.SNAPSHOT_AT || null,
  scriptCommit: process.env.SCRIPT_COMMIT || null,
  serverCommit: process.env.SERVER_COMMIT || null,
  getRange: {
    date: get.date || null,
    eventCount: events.length,
    coverageComplete: get.coverage?.complete ?? null,
    windowStart: get.coverage?.windowStart || null,
    windowEnd: get.coverage?.windowEnd || null,
  },
  generatedAt: new Date().toISOString(),
  node: process.version,
  platform: `${process.platform}/${process.arch}`,
  registerOnlyNoVersionRows: rows.length,
  rows,
  global: {
    balanced: get.summary?.gate?.balanced === true,
    identityUncertainFieldPresent: summaryIdentityPresent
      || eventIdentityPresent,
    identityUncertainSource: summaryIdentityPresent
      ? 'summary.identityUncertainBlocking'
      : (eventIdentityPresent
        ? 'events[].identityUncertainBlocking' : null),
    identityUncertainBlocking: summaryIdentityPresent
      ? get.summary.identityUncertainBlocking
      : (eventIdentityPresent
        ? events.filter(event => event.identityUncertainBlocking).length
        : null),
    unhandledUnrecorded: get.summary?.unhandledUnrecorded ?? null,
    totalReceived: get.summary?.totalReceived ?? null,
  },
}, null, 2));
