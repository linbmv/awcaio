// 用户数据仓库：用户 CRUD 与每日状态重置
// 所有写操作通过 withDataLock 串行化，防止并发 read-modify-write 丢失更新
import {
  readData, writeData, normalizePhoneValue, phoneFromJid, withDataLock,
} from './_shared.js';

async function getUsers() {
  const data = await readData();
  return data.users || [];
}

// 原子变更：在锁内读取最新状态 → 调用 transformFn 计算更新 → 合并写入
// transformFn(currentUser, currentConfig) 返回更新对象或 null（表示无需变更）
async function modifyUser(userId, transformFn) {
  return withDataLock(async () => {
    const data = await readData();
    const userIndex = data.users.findIndex(u => String(u.id) === String(userId));
    if (userIndex === -1) return null;

    const currentUser = data.users[userIndex];
    const currentConfig = data.config || {};
    const updates = transformFn(currentUser, currentConfig);
    if (!updates || Object.keys(updates).length === 0) return currentUser;

    data.users[userIndex] = { ...currentUser, ...updates };
    await writeData(data.users, currentConfig);
    return data.users[userIndex];
  });
}

async function addUser(userData) {
  return withDataLock(async () => {
    const data = await readData();
    const newUser = {
      id: Date.now(),
      name: '',
      isRead: false,
      unreadDays: 1,
      frozen: false,
      createdAt: new Date().toISOString(),
      ...userData
    };
    data.users.push(newUser);
    await writeData(data.users, data.config);
    return newUser;
  });
}

async function updateUser(userId, updates) {
  return modifyUser(userId, () => updates);
}

async function applyDerivedReadingState(userId, updates) {
  return modifyUser(userId, () => ({
    isRead: Boolean(updates?.isRead),
    unreadDays: Number.isFinite(Number(updates?.unreadDays)) ? Number(updates.unreadDays) : 0,
    frozen: Boolean(updates?.frozen),
  }));
}

async function deleteUser(userId) {
  return withDataLock(async () => {
    const data = await readData();
    const beforeCount = Array.isArray(data.users) ? data.users.length : 0;
    data.users = data.users.filter(u => String(u.id) !== String(userId));
    const deleted = beforeCount !== data.users.length;
    await writeData(data.users, data.config);
    return deleted;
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
  const data = await readData();
  return data.config || {
    resetHour: 4,
    resetMinute: 5,
    timezone: 'Asia/Shanghai',
    maxUnreadDays: 7,
    lastReset: null,
  };
}

async function updateLastResetTime() {
  return withDataLock(async () => {
    const data = await readData();
    if (!data.config) data.config = {};
    data.config.lastReset = new Date().toISOString();
    await writeData(data.users, data.config);
  });
}

async function resetDailyStatus() {
  return withDataLock(async () => {
    const data = await readData();
    data.users.forEach(user => {
      if (!user.frozen) {
        if (!user.isRead) {
          user.unreadDays = (user.unreadDays || 0) + 1;
        }
        user.isRead = false;
      }
    });
    data.config.lastReset = new Date().toISOString();
    await writeData(data.users, data.config);
    return data;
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
