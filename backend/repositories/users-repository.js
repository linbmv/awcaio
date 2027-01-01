// 用户数据仓库：用户 CRUD 与每日状态重置
// 方案 X 迁移后：从 contacts 表读取 is_reading_user=1 的行，映射为 user 对象
import { randomUUID } from 'node:crypto';
import { getRuntimeDb } from '../runtime-db.js';
import {
  normalizeJid, normalizePhoneValue, phoneFromJid,
} from './_shared.js';
import { insertReadingStateEventInTx } from './reading-state-event-repository.js';
import { insertReadingStateAuditEntryInTx } from './reading-state-audit-repository.js';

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
      is_devotional_user, devotional_evidence, devotional_marked_at, devotional_marked_by, devotional_source,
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
      const result = applyUserModificationInTx(db, userId, transformFn);
      if (result === null) {
        db.exec('ROLLBACK');
        return resolve(null);
      }
      if (!result.changed) {
        db.exec('ROLLBACK');
        return resolve(result.user);
      }
      db.exec('COMMIT');
      resolve(result.user);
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

// 事务内核心：读取-变换-写回，由调用方负责 BEGIN/COMMIT/ROLLBACK。
// 返回 null 表示用户不存在；否则返回 { user, changed }。
function applyUserModificationInTx(db, userId, transformFn) {
  // 查找 contact（按 legacy_user_id 或 id）
  const row = db.prepare(`
    SELECT id, display_name, legacy_user_id, primary_group_id, is_read, unread_days, max_unread_days, frozen,
      is_devotional_user, devotional_evidence, devotional_marked_at, devotional_marked_by, devotional_source,
      reading_user_created_at, checkin_proxy_contact_id, whatsapp_jids_json, phones_json
    FROM contacts
    WHERE is_reading_user = 1 AND (legacy_user_id = ? OR id = ?)
  `).get(String(userId), String(userId));

  if (!row) return null;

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
    return { user: currentUser, changed: false };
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
      is_devotional_user = ?, devotional_evidence = ?, devotional_marked_at = ?, devotional_marked_by = ?,
      devotional_source = ?, phones_json = ?, whatsapp_jids_json = ?, updated_at = ?, checkin_proxy_contact_id = ?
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
    updates.devotionalEvidence !== undefined ? (typeof updates.devotionalEvidence === 'string' ? updates.devotionalEvidence : JSON.stringify(updates.devotionalEvidence)) : currentUser.devotionalEvidence,
    updates.devotionalMarkedAt !== undefined ? updates.devotionalMarkedAt : currentUser.devotionalMarkedAt,
    updates.devotionalMarkedBy !== undefined ? updates.devotionalMarkedBy : currentUser.devotionalMarkedBy,
    updates.devotionalSource !== undefined ? updates.devotionalSource : currentUser.devotionalSource,
    phonesJson,
    jidsJson,
    new Date().toISOString(),
    updates.checkinProxyContactId !== undefined ? updates.checkinProxyContactId : currentUser.checkinProxyContactId,
    row.id
  );

  return { user: { ...currentUser, ...updates }, changed: true };
}

async function addUser(userData) {
  const db = await getRuntimeDb();
  return new Promise((resolve, reject) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const now = new Date().toISOString();
      const contactId = `ct_user_${randomUUID()}`;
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
          is_devotional_user, devotional_evidence, devotional_marked_at, devotional_marked_by, devotional_source,
          reading_user_created_at, checkin_proxy_contact_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
  return modifyUser(userId, () => ({ ...(updates || {}) }));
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
  // config 主体使用硬编码默认值；lastReset 由 daily_reset_log 派生，仅供展示，
  // 幂等保证由 modifyUserOnceDaily 的每用户/每业务日日志承担。
  return {
    resetHour: 4,
    resetMinute: 5,
    timezone: 'Asia/Shanghai',
    maxUnreadDays: 7,
    lastReset: await readLastResetDate(),
  };
}

async function readLastResetDate() {
  const db = await getRuntimeDb();
  const row = db.prepare('SELECT MAX(business_date) AS last FROM daily_reset_log').get();
  const value = row?.last;
  return typeof value === 'string' && value ? value : null;
}

// 每日重置的幂等写入：以 daily_reset_log(user_id, business_date) 主键为闸门，
// 日志插入与用户状态更新在同一事务内提交，保证"已累加必有日志、有日志必已累加"。
// 同一业务日重复调用（cron 抖动、重启补跑、部分失败后重跑）对已处理用户直接跳过。
// force=true 时无视日志强制执行（仅供管理员排障）。
// 返回 { skipped, user }：skipped=true 表示该用户本业务日已处理过。
async function modifyUserOnceDaily(userId, businessDate, transformFn, { force = false, runId = null } = {}) {
  if (typeof businessDate !== 'string' || !businessDate) {
    throw new Error('modifyUserOnceDaily 需要有效的 businessDate');
  }
  const db = await getRuntimeDb();
  return new Promise((resolve, reject) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const inserted = db.prepare(`
        INSERT OR IGNORE INTO daily_reset_log(user_id, business_date, run_id, created_at)
        VALUES (?, ?, ?, ?)
      `).run(String(userId), businessDate, runId, new Date().toISOString());

      if (inserted.changes === 0 && !force) {
        db.exec('ROLLBACK');
        return resolve({ skipped: true, user: null });
      }

      const result = applyUserModificationInTx(db, userId, transformFn);
      if (result === null) {
        // 用户不存在：不留日志，避免污染 lastReset 派生值
        db.exec('ROLLBACK');
        return resolve({ skipped: false, user: null });
      }

      // 即使 transformFn 判定无需变更（如冻结用户），也提交日志：
      // 该用户本业务日已评估过，重跑无需再碰。
      db.exec('COMMIT');
      resolve({ skipped: false, user: result.user });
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

// 读经状态变更的统一事务协调器：
// 在单一 BEGIN IMMEDIATE 内读取用户状态 → 运行 transformFn 判定 → 若 changed 则
// 更新用户 + 写事件 + 写审计，全部原子提交；任一步抛错整体回滚。
// transformFn(currentUser, config) 为纯函数，返回更新对象或 null（无变更）。
// buildEvent(nextUser) / buildAudit(nextUser) 在事务内、确认 changed 后调用，
// 返回要写入的事件/审计负载（返回 falsy 表示跳过对应写入）。
// 派生视图（reading-status JSON）、live-sync 等外部副作用必须由调用方在事务提交后处理。
async function applyReadingStateMutation(userId, transformFn, { buildEvent = null, buildAudit = null, config = null, expectedCredentialIds = null } = {}) {
  const db = await getRuntimeDb();
  return new Promise((resolve, reject) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = applyUserModificationInTx(db, userId, transformFn);
      if (result === null) {
        db.exec('ROLLBACK');
        return resolve({ found: false, changed: false, user: null, event: null, audit: null });
      }
      if (!result.changed) {
        // no-change：不写事件/审计，立即回滚释放锁
        db.exec('ROLLBACK');
        return resolve({ found: true, changed: false, user: result.user, event: null, audit: null });
      }

      let event = null;
      if (typeof buildEvent === 'function') {
        const payload = buildEvent(result.user);
        if (payload) {
          event = insertReadingStateEventInTx(db, payload, config || {});
        }
      }
      let audit = null;
      if (typeof buildAudit === 'function') {
        const payload = buildAudit(result.user, event);
        if (payload) {
          audit = insertReadingStateAuditEntryInTx(db, payload);
        }
      }

      // 凭证必达（双模第四轮 C-P0-2）：guard 已在 transformFn
      // 内、BEGIN IMMEDIATE 事务中同步执行（见
      // reading-state-write-service handleAdminCommand），此处
      // COMMIT 前断言确定化事件/审计 id 已落盘，不符抛错整
      // 事务回滚。事件表无删除路径、disp- 审计豁免 5000 裁剪，
      // 凭证保留期覆盖处置账本核实窗口。
      if (expectedCredentialIds) {
        if (event?.id !== expectedCredentialIds.eventId
          || audit?.id !== expectedCredentialIds.auditId) {
          throw Object.assign(
            new Error('disposition credential missing in transaction'),
            { code: 'READING_STATE_CREDENTIAL_MISSING' },
          );
        }
      }

      db.exec('COMMIT');
      resolve({ found: true, changed: true, user: result.user, event, audit });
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
  modifyUserOnceDaily,
  applyReadingStateMutation,
  addUser,
  updateUser,
  deleteUser,
  getUserById,
  getUserByPhone,
  getConfig,
};
