import fs from 'fs/promises';
import path from 'path';
import { jest } from '@jest/globals';

// 设置测试数据目录
const tempDir = path.join(process.cwd(), 'tests', 'data');
process.env.DATA_DIR = tempDir;

const { db } = await import('../../../backend/local-db.js');

beforeAll(async () => {
  await fs.mkdir(tempDir, { recursive: true });
});

afterAll(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

describe('Local Database', () => {
  test('adds and fetches users', async () => {
    const user = await db.addUser({ name: 'TestUser', isRead: false, unreadDays: 1 });
    expect(user).toHaveProperty('id');
    expect(user.name).toBe('TestUser');

    const users = await db.getUsers();
    expect(users.some(u => u.id === user.id)).toBe(true);
  });

  test('updates user reading status with decrement logic', async () => {
    const user = await db.addUser({ name: 'User2', isRead: false, unreadDays: 5 });
    const dateKey = new Date().toISOString();
    // 模拟代报告1天读经完成，应该从5天减少到4天
    await db.updateUserReadingStatus(user.id, dateKey, { is_read: true });
    const refreshed = await db.getUsers();
    const target = refreshed.find(entry => entry.id === user.id);
    // 5天 - 1天 = 4天，仍未读完成
    expect(target?.isRead).toBe(false);
    expect(target?.unreadDays).toBe(4);
  });

  test('multiple day reports should decrement correctly', async () => {
    const user = await db.addUser({ name: 'User3', isRead: false, unreadDays: 6 });
    const dateKey1 = new Date().toISOString();
    const dateKey2 = new Date(Date.now() + 86400000).toISOString(); // 第二天
    const dateKey3 = new Date(Date.now() + 172800000).toISOString(); // 第三天

    // 模拟连续3天代报告读经完成
    await db.updateUserReadingStatus(user.id, dateKey1, { is_read: true });
    await db.updateUserReadingStatus(user.id, dateKey2, { is_read: true });
    await db.updateUserReadingStatus(user.id, dateKey3, { is_read: true });

    const refreshed = await db.getUsers();
    const target = refreshed.find(entry => entry.id === user.id);
    // 6天 - 3天 = 3天，仍未读完成，应该显示红色角标"3"
    expect(target?.isRead).toBe(false);
    expect(target?.unreadDays).toBe(3);
  });

  test('unread days reaches zero should mark as read', async () => {
    const user = await db.addUser({ name: 'User4', isRead: false, unreadDays: 2 });
    const dateKey1 = new Date().toISOString();
    const dateKey2 = new Date(Date.now() + 86400000).toISOString();

    // 模拟2天代报告，应该刚好完成
    await db.updateUserReadingStatus(user.id, dateKey1, { is_read: true });
    await db.updateUserReadingStatus(user.id, dateKey2, { is_read: true });

    const refreshed = await db.getUsers();
    const target = refreshed.find(entry => entry.id === user.id);
    // 2天 - 2天 = 0天，应该标记为已读
    expect(target?.isRead).toBe(true);
    expect(target?.unreadDays).toBe(0);
  });

  test('saves and retrieves reading plans', async () => {
    const plans = [
      { id: '2025-01-01', date: '2025-01-01', content: 'Genesis 1-2' }
    ];
    await db.saveBibleReadingPlans(plans);

    const retrieved = await db.getBibleReadingPlan('2025-01-01');
    expect(retrieved).toBeTruthy();
    expect(retrieved.content).toBe('Genesis 1-2');
  });
});