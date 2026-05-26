// 用户数据仓库：用户 CRUD 与每日状态重置
// 方案 X 迁移后：从 contacts 表读取 is_reading_user=1 的行，映射为 user 对象
import { getRuntimeDb } from '../runtime-db.js';
import {
  normalizeJid, normalizePhoneValue, phoneFromJid,
} from './_shared.js';

function parseJsonArray(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeStoredJid(value) {
  return normalizeJid(value) || String(value || '').trim() || null;
}

function readWhatsappIdentity(row = {}) {
  let contactJid = null;
  let lidJid = null;
  for (const entry of parseJsonArray(row.whatsapp_jids_json)) {
    const jid = normalizeStoredJid(entry?.jid || entry);
    if (!jid) continue;
    if (jid.endsWith('@lid')) lidJid ||= jid;
    else if (/@(?:s\.whatsapp\.net|c\.us)$/.test(jid)) contactJid ||= jid;
  }

  const phones = parseJsonArray(row.phones_json);
  return {
    whatsapp_contact_id: contactJid,
    whatsapp_lid: lidJid,
    whatsapp_phone: phones[0]?.number || null,
  };
}

function applyJidUpdate(currentJidsJson, updates = {}) {
  const otherJids = [];
  let contactJid = null;
  let lidJid = null;

  for (const entry of parseJsonArray(currentJidsJson)) {
    const jid = normalizeStoredJid(entry?.jid || entry);
    if (!jid) continue;
    if (jid.endsWith('@lid')) lidJid ||= jid;
    else if (/@(?:s\.whatsapp\.net|c\.us)$/.test(jid)) contactJid ||= jid;
    else otherJids.push(typeof entry === 'object' ? { ...entry, jid } : { jid });
  }

  if (updates.whatsapp_contact_id !== undefined) {
    const jid = normalizeStoredJid(updates.whatsapp_contact_id);
    if (!jid) contactJid = null;
    else if (jid.endsWith('@lid')) lidJid = jid;
    else contactJid = jid;
  }

  if (updates.whatsapp_lid !== undefined) {
    const jid = normalizeStoredJid(updates.whatsapp_lid);
    lidJid = jid?.endsWith('@lid') ? jid : null;
  }

  return JSON.stringify([
    ...otherJids,
    ...(contactJid ? [{ jid: contactJid, type: 'contact' }] : []),
    ...(lidJid ? [{ jid: lidJid, type: 'lid' }] : []),
  ]);
}

// 从 contacts 表读取 is_reading_user=1 的行，映射为 user 对象
async function getUsers() {
  const db = await getRuntimeDb();
  const rows = db.prepare(`
    SELECT id, display_name, legacy_user_id, primary_group_id, is_read, unread_days, max_unread_days, frozen,
      is_devotional_user, excluded_from_statistics, devotional_evidence, devotional_marked_at, devotional_marked_by, devotional_source,
      reading_user_created_at, checkin_proxy_contact_id, whatsapp_jids_json, phones_json
    FROM contacts
    WHERE is_reading_user = 1
    ORDER BY reading_user_created_at ASC
  `).all();

  return rows.map(row => ({
    id: row.legacy_user_id || row.id, // 优先使用 legacy_user_id（兼容历史引用）
    contactId: row.id, // 新增：关联的 contact.id
    name: row.display_name || '',
    primaryGroupId: row.primary_group_id || null,
    isRead: Boolean(row.is_read),
    unreadDays: row.unread_days || 0,
    maxUnreadDays: row.max_unread_days == null ? null : Number(row.max_unread_days),
    frozen: Boolean(row.frozen),
    isDevotionalUser: true,
    statisticsExcluded: Boolean(row.excluded_from_statistics),
    devotionalEvidence: row.devotional_evidence || null,
    devotionalMarkedAt: row.devotional_marked_at || null,
    devotionalMarkedBy: row.devotional_marked_by || null,
    devotionalSource: row.devotional_source || null,
    createdAt: row.reading_user_created_at || null,
    checkinProxyContactId: row.checkin_proxy_contact_id || null,
    ...readWhatsappIdentity(row),
  }));
}

// 原子变更：在锁内读取最新状态 → 调用 transformFn 计算更新 → 写入 contacts 表
// transformFn(currentUser, currentConfig) 返回更新对象或 null（表示无需变更）
async function modifyUser(userId, transformFn) {
  const db = await getRuntimeDb();
  return new Promise((resolve, reject) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      // 查找 contact（按 legacy_user_id 或 id）
      const row = db.prepare(`
        SELECT id, display_name, legacy_user_id, primary_group_id, is_read, unread_days, max_unread_days, frozen,
          is_devotional_user, excluded_from_statistics, devotional_evidence, devotional_marked_at, devotional_marked_by, devotional_source,
          reading_user_created_at, checkin_proxy_contact_id, whatsapp_jids_json, phones_json
        FROM contacts
        WHERE is_reading_user = 1 AND (legacy_user_id = ? OR id = ?)
      `).get(String(userId), String(userId));

      if (!row) {
        db.exec('ROLLBACK');
        return resolve(null);
      }

      // 映射为 user 对象
      const currentUser = {
        id: row.legacy_user_id || row.id,
        contactId: row.id,
        name: row.display_name || '',
        primaryGroupId: row.primary_group_id || null,
        isRead: Boolean(row.is_read),
        unreadDays: row.unread_days || 0,
        maxUnreadDays: row.max_unread_days == null ? null : Number(row.max_unread_days),
        frozen: Boolean(row.frozen),
        isDevotionalUser: true,
        statisticsExcluded: Boolean(row.excluded_from_statistics),
        devotionalEvidence: row.devotional_evidence || null,
        devotionalMarkedAt: row.devotional_marked_at || null,
        devotionalMarkedBy: row.devotional_marked_by || null,
        devotionalSource: row.devotional_source || null,
        createdAt: row.reading_user_created_at || null,
        checkinProxyContactId: row.checkin_proxy_contact_id || null,
        ...readWhatsappIdentity(row),
      };

      // 调用 transformFn 计算更新
      const config = { resetHour: 4, resetMinute: 5, timezone: 'Asia/Shanghai', maxUnreadDays: 7 }; // 简化：不再从 local-data 读取
      const updates = transformFn(currentUser, config);
      if (!updates || Object.keys(updates).length === 0) {
        db.exec('ROLLBACK');
        return resolve(currentUser);
      }

      // 构建 phones_json 和 whatsapp_jids_json（如果有更新）
      const currentPhonesJson = row.phones_json || '[]';
      const currentJidsJson = row.whatsapp_jids_json || '[]';

      let phonesJson = currentPhonesJson;
      if (updates.whatsapp_phone !== undefined) {
        phonesJson = updates.whatsapp_phone
          ? JSON.stringify([{ number: updates.whatsapp_phone, type: 'mobile' }])
          : JSON.stringify([]);
      }

      let jidsJson = currentJidsJson;
      if (updates.whatsapp_contact_id !== undefined || updates.whatsapp_lid !== undefined) {
        jidsJson = applyJidUpdate(currentJidsJson, updates);
      }

      // 写入 contacts 表
      const stmt = db.prepare(`
        UPDATE contacts
        SET display_name = ?, primary_group_id = ?, is_read = ?, unread_days = ?, max_unread_days = ?, frozen = ?,
          is_devotional_user = ?, excluded_from_statistics = ?, devotional_evidence = ?, devotional_marked_at = ?, devotional_marked_by = ?,
          devotional_source = ?, phones_json = ?, whatsapp_jids_json = ?, updated_at = ?
        WHERE id = ?
      `);
      stmt.run(
        updates.name !== undefined ? updates.name : currentUser.name,
        updates.primaryGroupId !== undefined ? updates.primaryGroupId : currentUser.primaryGroupId,
        updates.isRead !== undefined ? (updates.isRead ? 1 : 0) : (currentUser.isRead ? 1 : 0),
        updates.unreadDays !== undefined ? updates.unreadDays : currentUser.unreadDays,
        updates.maxUnreadDays !== undefined ? updates.maxUnreadDays : currentUser.maxUnreadDays,
        updates.frozen !== undefined ? (updates.frozen ? 1 : 0) : (currentUser.frozen ? 1 : 0),
        updates.isDevotionalUser !== undefined ? (updates.isDevotionalUser ? 1 : 0) : (currentUser.isDevotionalUser ? 1 : 0),
        updates.statisticsExcluded !== undefined ? (updates.statisticsExcluded ? 1 : 0) : (currentUser.statisticsExcluded ? 1 : 0),
        updates.devotionalEvidence !== undefined ? (typeof updates.devotionalEvidence === 'string' ? updates.devotionalEvidence : JSON.stringify(updates.devotionalEvidence)) : currentUser.devotionalEvidence,
        updates.devotionalMarkedAt !== undefined ? updates.devotionalMarkedAt : currentUser.devotionalMarkedAt,
        updates.devotionalMarkedBy !== undefined ? updates.devotionalMarkedBy : currentUser.devotionalMarkedBy,
        updates.devotionalSource !== undefined ? updates.devotionalSource : currentUser.devotionalSource,
        phonesJson,
        jidsJson,
        new Date().toISOString(),
        row.id
      );

      db.exec('COMMIT');
      resolve({ ...currentUser, ...updates });
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch (rollbackError) {
        error.rollbackError = rollbackError;
      }
      reject(error);
    }
  });
}

async function addUser(userData) {
  const db = await getRuntimeDb();
  return new Promise((resolve, reject) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const now = new Date().toISOString();
      const contactId = `ct_user_${Date.now()}`;
      const newUser = {
        id: contactId, // 新用户直接用 contact.id 作为 userId
        contactId,
        name: userData.name || '',
        primaryGroupId: userData.primaryGroupId || null,
        isRead: false,
        unreadDays: 1,
        maxUnreadDays: null,
        frozen: false,
        isDevotionalUser: true,
        statisticsExcluded: false,
        devotionalEvidence: null,
        devotionalMarkedAt: null,
        devotionalMarkedBy: null,
        devotionalSource: null,
        createdAt: now,
        checkinProxyContactId: userData.checkinProxyContactId || null,
        ...userData,
      };

      // 构建 phones_json 和 whatsapp_jids_json
      const phonesJson = newUser.whatsapp_phone
        ? JSON.stringify([{ number: newUser.whatsapp_phone, type: 'mobile' }])
        : JSON.stringify([]);
      const jidsJson = applyJidUpdate('[]', newUser);

      // 插入 contacts 表
      const stmt = db.prepare(`
        INSERT INTO contacts (
          id, display_name, push_name, phones_json, whatsapp_jids_json, tags_json, note, linked_user_ids_json,
          archive_status, directory_visibility, directory_group_ids_json, directory_sort_name, directory_note,
          source, created_at, updated_at,
          is_reading_user, legacy_user_id, primary_group_id, is_read, unread_days, max_unread_days, frozen,
          is_devotional_user, excluded_from_statistics, devotional_evidence, devotional_marked_at, devotional_marked_by, devotional_source,
          reading_user_created_at, checkin_proxy_contact_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      stmt.run(
        contactId,
        newUser.name,
        '',
        phonesJson,
        jidsJson,
        JSON.stringify([]),
        '',
        JSON.stringify([]),
        'active',
        'full',
        JSON.stringify([]),
        '',
        '',
        'manual',
        now,
        now,
        1, // is_reading_user
        null, // legacy_user_id
        newUser.primaryGroupId,
        newUser.isRead ? 1 : 0,
        newUser.unreadDays,
        newUser.maxUnreadDays,
        newUser.frozen ? 1 : 0,
        newUser.isDevotionalUser ? 1 : 0,
        newUser.statisticsExcluded ? 1 : 0,
        typeof newUser.devotionalEvidence === 'string' ? newUser.devotionalEvidence : JSON.stringify(newUser.devotionalEvidence),
        newUser.devotionalMarkedAt,
        newUser.devotionalMarkedBy,
        newUser.devotionalSource,
        now, // reading_user_created_at
        newUser.checkinProxyContactId
      );

      db.exec('COMMIT');
      resolve(newUser);
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch (rollbackError) {
        error.rollbackError = rollbackError;
      }
      reject(error);
    }
  });
}

async function updateUser(userId, updates) {
  const normalizedUpdates = { ...(updates || {}) };
  if (
    normalizedUpdates.statisticsExcluded === undefined
    && normalizedUpdates.excludedFromStatistics !== undefined
  ) {
    normalizedUpdates.statisticsExcluded = normalizedUpdates.excludedFromStatistics;
  }
  return modifyUser(userId, () => normalizedUpdates);
}

async function applyDerivedReadingState(userId, updates) {
  return modifyUser(userId, () => ({
    isRead: Boolean(updates?.isRead),
    unreadDays: Number.isFinite(Number(updates?.unreadDays)) ? Number(updates.unreadDays) : 0,
    frozen: Boolean(updates?.frozen),
  }));
}

async function deleteUser(userId) {
  const db = await getRuntimeDb();
  return new Promise((resolve, reject) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const stmt = db.prepare(`
        DELETE FROM contacts
        WHERE is_reading_user = 1 AND (legacy_user_id = ? OR id = ?)
      `);
      const result = stmt.run(String(userId), String(userId));
      db.exec('COMMIT');
      resolve(result.changes > 0);
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch (rollbackError) {
        error.rollbackError = rollbackError;
      }
      reject(error);
    }
  });
}

async function getUserById(userId) {
  const users = await getUsers();
  return users.find(u => String(u.id) === String(userId)) || null;
}

async function getUserByPhone(phone) {
  if (!phone) return null;
  const users = await getUsers();
  const normalizedPhone = normalizePhoneValue(phone);
  if (!normalizedPhone) return null;
  return users.find(u => {
    const userPhone = normalizePhoneValue(u?.whatsapp_phone || phoneFromJid(u?.whatsapp_contact_id) || '');
    return userPhone === normalizedPhone;
  }) || null;
}

async function getConfig() {
  // 简化：config 不再从 local-data.json 读取，使用硬编码默认值
  // 如需持久化 config，后续可迁移到 SQLite 或独立 JSON 文件
  return {
    resetHour: 4,
    resetMinute: 5,
    timezone: 'Asia/Shanghai',
    maxUnreadDays: 7,
    lastReset: null, // TODO: 从 SQLite 或独立文件读取
  };
}

async function updateLastResetTime() {
  // TODO: 将 lastReset 写入 SQLite 或独立文件
  // 当前简化实现：不持久化
  return;
}

async function resetDailyStatus() {
  const db = await getRuntimeDb();
  return new Promise((resolve, reject) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      // 批量更新所有 is_reading_user=1 且 frozen=0 的 contact
      const stmt = db.prepare(`
        UPDATE contacts
        SET is_read = 0,
            unread_days = CASE WHEN is_read = 0 THEN unread_days + 1 ELSE unread_days END,
            updated_at = ?
        WHERE is_reading_user = 1 AND frozen = 0
      `);
      stmt.run(new Date().toISOString());
      db.exec('COMMIT');

      // 返回更新后的用户列表
      const users = db.prepare(`
        SELECT id, display_name, legacy_user_id, primary_group_id, is_read, unread_days, max_unread_days, frozen,
          is_devotional_user, excluded_from_statistics, devotional_evidence, devotional_marked_at, devotional_marked_by, devotional_source,
          reading_user_created_at, checkin_proxy_contact_id
        FROM contacts
        WHERE is_reading_user = 1
      `).all();

      resolve({
        users: users.map(row => ({
          id: row.legacy_user_id || row.id,
          contactId: row.id,
          name: row.display_name || '',
          primaryGroupId: row.primary_group_id || null,
          isRead: Boolean(row.is_read),
          unreadDays: row.unread_days || 0,
          maxUnreadDays: row.max_unread_days == null ? null : Number(row.max_unread_days),
          frozen: Boolean(row.frozen),
          isDevotionalUser: true,
          statisticsExcluded: Boolean(row.excluded_from_statistics),
          devotionalEvidence: row.devotional_evidence || null,
          devotionalMarkedAt: row.devotional_marked_at || null,
          devotionalMarkedBy: row.devotional_marked_by || null,
          devotionalSource: row.devotional_source || null,
          createdAt: row.reading_user_created_at || null,
          checkinProxyContactId: row.checkin_proxy_contact_id || null,
        })),
        config: {
          resetHour: 4,
          resetMinute: 5,
          timezone: 'Asia/Shanghai',
          maxUnreadDays: 7,
          lastReset: new Date().toISOString(),
        },
      });
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch (rollbackError) {
        error.rollbackError = rollbackError;
      }
      reject(error);
    }
  });
}

export {
  getUsers,
  modifyUser,
  addUser,
  updateUser,
  applyDerivedReadingState,
  deleteUser,
  getUserById,
  getUserByPhone,
  getConfig,
  updateLastResetTime,
  resetDailyStatus,
};
