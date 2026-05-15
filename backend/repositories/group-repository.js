// 群组成员仓库：群组成员快照的保存、查询、列表
import {
  readJSON, writeJSON,
  normalizeJid,
  GROUP_MEMBERS_FILE,
  normalizePhoneValue,
} from './_shared.js';
import { getRuntimeDb } from '../runtime-db.js';

let groupMembershipWriteQueue = Promise.resolve();

function withGroupMembershipWriteLock(task) {
  const previous = groupMembershipWriteQueue;
  const next = previous.catch(() => undefined).then(task);
  groupMembershipWriteQueue = next.catch(() => undefined);
  return next;
}

function runSqliteTransaction(runtimeDb, task) {
  runtimeDb.exec('BEGIN IMMEDIATE');
  try {
    const result = task();
    runtimeDb.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      runtimeDb.exec('ROLLBACK');
    } catch (rollbackError) {
      error.rollbackError = rollbackError;
    }
    throw error;
  }
}

async function openRuntimeDb() {
  try {
    return await getRuntimeDb();
  } catch {
    return null;
  }
}

function mapRuntimeGroupSnapshot(row = {}) {
  return {
    groupId: row.group_id,
    groupName: row.group_name || row.group_id,
    syncedAt: row.synced_at || new Date().toISOString(),
    memberCount: Number(row.member_count) || 0,
    members: row.members_json ? JSON.parse(row.members_json) : [],
  };
}

async function readGroupSnapshotsFromRuntimeDb() {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) return null;
  const rows = runtimeDb.prepare(`
    SELECT group_id, group_name, synced_at, member_count, members_json
    FROM group_snapshots
    ORDER BY group_name ASC
  `).all();
  return rows.map(mapRuntimeGroupSnapshot);
}

async function writeGroupSnapshotsToRuntimeDb(snapshots = []) {
  const runtimeDb = await openRuntimeDb();
  if (!runtimeDb) return false;
  return runSqliteTransaction(runtimeDb, () => {
    runtimeDb.exec('DELETE FROM group_snapshots');
    const insert = runtimeDb.prepare(`
      INSERT OR REPLACE INTO group_snapshots(group_id, group_name, synced_at, member_count, members_json)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const snapshot of snapshots) {
      insert.run(
        snapshot.groupId,
        snapshot.groupName || snapshot.groupId,
        snapshot.syncedAt || new Date().toISOString(),
        Number(snapshot.memberCount) || (snapshot.members || []).length || 0,
        JSON.stringify(snapshot.members || []),
      );
    }
    return true;
  });
}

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
  const runtimeSnapshots = await readGroupSnapshotsFromRuntimeDb();
  if (Array.isArray(runtimeSnapshots)) {
    return {
      groups: Object.fromEntries(runtimeSnapshots.map(snapshot => [snapshot.groupId, snapshot]))
    };
  }
  const data = await readJSON(GROUP_MEMBERS_FILE, { defaultValue: buildDefaultGroupMembershipStore() });
  if (!data || typeof data !== 'object' || typeof data.groups !== 'object' || data.groups === null) {
    return buildDefaultGroupMembershipStore();
  }
  return data;
}

async function writeGroupMembershipStore(data) {
  await writeGroupSnapshotsToRuntimeDb(Object.values(data.groups || {}));
  await writeJSON(GROUP_MEMBERS_FILE, data);
}

async function saveGroupMemberSnapshot(snapshot) {
  const normalized = normalizeGroupMemberSnapshot(snapshot);
  if (!normalized) {
    throw new Error('缺少有效的 groupId');
  }

  return withGroupMembershipWriteLock(async () => {
    const store = await readGroupMembershipStore();
    store.groups[normalized.groupId] = normalized;
    await writeGroupMembershipStore(store);
    return normalized;
  });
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
