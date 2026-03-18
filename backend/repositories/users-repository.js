// 用户数据仓库：用户 CRUD 与每日状态重置
import {
  readData, writeData, normalizePhoneValue,
} from './_shared.js';

async function getUsers() {
  const data = await readData();
  return data.users || [];
}

async function addUser(userData) {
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
}

async function updateUser(userId, updates) {
  const data = await readData();
  const userIndex = data.users.findIndex(u => String(u.id) === String(userId));
  if (userIndex === -1) return null;
  data.users[userIndex] = { ...data.users[userIndex], ...updates };
  await writeData(data.users, data.config);
  return data.users[userIndex];
}

async function deleteUser(userId) {
  const data = await readData();
  data.users = data.users.filter(u => String(u.id) !== String(userId));
  await writeData(data.users, data.config);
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
    const userPhone = normalizePhoneValue(u?.whatsapp_phone || u?.whatsapp_contact_id || '');
    return userPhone === normalizedPhone;
  }) || null;
}

async function getConfig() {
  const data = await readData();
  return data.config || { resetHour: 4, timezone: 'Asia/Shanghai', maxUnreadDays: 7, lastReset: null };
}

async function updateLastResetTime() {
  const data = await readData();
  if (!data.config) data.config = {};
  data.config.lastReset = new Date().toISOString();
  await writeData(data.users, data.config);
}

async function resetDailyStatus() {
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
}

export {
  getUsers,
  addUser,
  updateUser,
  deleteUser,
  getUserById,
  getUserByPhone,
  getConfig,
  updateLastResetTime,
  resetDailyStatus,
};
