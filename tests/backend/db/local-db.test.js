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

  test('updates user reading status', async () => {
    const user = await db.addUser({ name: 'User2', isRead: false, unreadDays: 5 });
    const updated = await db.updateUserReadingStatus(user.id, true);
    expect(updated.isRead).toBe(true);
    expect(updated.unreadDays).toBe(0);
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