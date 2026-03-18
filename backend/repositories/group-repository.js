// 群组成员仓库：群组成员快照的保存、查询、列表
import {
  readJSON, writeJSON,
  normalizeJid,
  GROUP_MEMBERS_FILE,
  normalizePhoneValue,
} from './_shared.js';

function normalizeGroupMember(member = {}) {
  if (!member || typeof member !== 'object') return null;

  const rawJid = normalizeJid(member.jid || member.id || member.whatsappId);
  if (!rawJid) return null;

  const nowIso = new Date().toISOString();
  const displayName = String(
    member.displayName
    || member.name
    || member.notify
    || member.pushName
    || rawJid.split('@')[0]
  ).trim();

  return {
    jid: rawJid,
    displayName: displayName || rawJid.split('@')[0],
    notify: member.notify ? String(member.notify) : null,
    pushName: member.pushName ? String(member.pushName) : (member.pushname ? String(member.pushname) : null),
    phone: normalizePhoneValue(member.phone || rawJid.split('@')[0]) || null,
    isAdmin: Boolean(member.isAdmin || member.admin === 'admin' || member.admin === 'superadmin'),
    isSuperAdmin: Boolean(member.isSuperAdmin || member.admin === 'superadmin'),
    firstSeenAt: member.firstSeenAt || nowIso,
    lastSeenAt: member.lastSeenAt || nowIso,
    source: member.source ? String(member.source) : 'sync',
  };
}

function normalizeGroupMemberSnapshot(snapshot = {}) {
  const groupId = String(snapshot.groupId || snapshot.id || '').trim();
  if (!groupId) return null;

  const groupName = String(snapshot.groupName || snapshot.name || '').trim();
  const members = Array.isArray(snapshot.members)
    ? snapshot.members.map(member => normalizeGroupMember(member)).filter(Boolean)
    : [];
  const memberMap = new Map();
  for (const member of members) {
    memberMap.set(member.jid, member);
  }

  return {
    groupId,
    groupName: groupName || groupId,
    syncedAt: snapshot.syncedAt || new Date().toISOString(),
    memberCount: memberMap.size,
    members: Array.from(memberMap.values()).sort((a, b) => String(a.displayName || a.jid).localeCompare(String(b.displayName || b.jid), 'zh-CN')),
  };
}

function buildDefaultGroupMembershipStore() {
  return { groups: {} };
}

async function readGroupMembershipStore() {
  const data = await readJSON(GROUP_MEMBERS_FILE, { defaultValue: buildDefaultGroupMembershipStore() });
  if (!data || typeof data !== 'object' || typeof data.groups !== 'object' || data.groups === null) {
    return buildDefaultGroupMembershipStore();
  }
  return data;
}

async function writeGroupMembershipStore(data) {
  await writeJSON(GROUP_MEMBERS_FILE, data);
}

async function saveGroupMemberSnapshot(snapshot) {
  const normalized = normalizeGroupMemberSnapshot(snapshot);
  if (!normalized) {
    throw new Error('缺少有效的 groupId');
  }

  const store = await readGroupMembershipStore();
  store.groups[normalized.groupId] = normalized;
  await writeGroupMembershipStore(store);
  return normalized;
}

async function getGroupMemberSnapshot(groupId) {
  const normalizedGroupId = String(groupId || '').trim();
  if (!normalizedGroupId) return null;

  const store = await readGroupMembershipStore();
  const snapshot = store.groups?.[normalizedGroupId] || null;
  return snapshot ? normalizeGroupMemberSnapshot(snapshot) : null;
}

async function listGroupMemberSnapshots() {
  const store = await readGroupMembershipStore();
  return Object.values(store.groups || {})
    .map(snapshot => normalizeGroupMemberSnapshot(snapshot))
    .filter(Boolean)
    .sort((a, b) => String(a.groupName || a.groupId).localeCompare(String(b.groupName || b.groupId), 'zh-CN'));
}

export {
  saveGroupMemberSnapshot,
  getGroupMemberSnapshot,
  listGroupMemberSnapshots,
};
