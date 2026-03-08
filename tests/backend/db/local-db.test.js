import fs from 'fs/promises';
import path from 'path';

const tempDir = path.join(process.cwd(), 'tests', 'data-local-db');
process.env.DATA_DIR = tempDir;

const { db } = await import('../../../backend/local-db.js');

beforeAll(async () => {
  await fs.mkdir(tempDir, { recursive: true });
});

beforeEach(async () => {
  await fs.mkdir(tempDir, { recursive: true });
  const files = await fs.readdir(tempDir);
  await Promise.all(files.map(file => fs.rm(path.join(tempDir, file), { force: true, recursive: true })));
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

  test('updateUserReadingStatus stores status file without mutating unreadDays', async () => {
    const user = await db.addUser({ name: 'User2', isRead: false, unreadDays: 5 });
    const dateKey = new Date().toISOString();

    await db.updateUserReadingStatus(user.id, dateKey, { is_read: true });

    const refreshed = await db.getUsers();
    const target = refreshed.find(entry => entry.id === user.id);
    expect(target?.isRead).toBe(false);
    expect(target?.unreadDays).toBe(5);

    const status = await db.getUserReadingStatus(user.id, dateKey);
    expect(status).toEqual({ is_read: true });
  });

  test('stores multiple day statuses independently', async () => {
    const user = await db.addUser({ name: 'User3', isRead: false, unreadDays: 6 });
    const dateKey1 = new Date().toISOString();
    const dateKey2 = new Date(Date.now() + 86400000).toISOString();
    const dateKey3 = new Date(Date.now() + 172800000).toISOString();

    await db.updateUserReadingStatus(user.id, dateKey1, { is_read: true });
    await db.updateUserReadingStatus(user.id, dateKey2, { is_read: true });
    await db.updateUserReadingStatus(user.id, dateKey3, { is_read: true });

    const status1 = await db.getUserReadingStatus(user.id, dateKey1);
    const status2 = await db.getUserReadingStatus(user.id, dateKey2);
    const status3 = await db.getUserReadingStatus(user.id, dateKey3);

    expect(status1).toEqual({ is_read: true });
    expect(status2).toEqual({ is_read: true });
    expect(status3).toEqual({ is_read: true });
  });

  test('returns null for missing reading status', async () => {
    const user = await db.addUser({ name: 'User4', isRead: false, unreadDays: 2 });
    const missingDate = new Date(Date.now() + 999 * 86400000).toISOString();

    const status = await db.getUserReadingStatus(user.id, missingDate);
    expect(status).toBeNull();
  });

  test('saves reading plans into DATA_DIR file', async () => {
    const plans = [
      { id: '2099-12-31', date: '2099-12-31', content: 'Genesis 1-2' }
    ];

    const result = await db.saveBibleReadingPlans(plans);
    expect(result).toEqual(expect.objectContaining({ added: 1 }));

    const savedPath = path.join(tempDir, 'reading-plans.json');
    const savedRaw = JSON.parse(await fs.readFile(savedPath, 'utf-8'));
    expect(Array.isArray(savedRaw.data)).toBe(true);
    expect(savedRaw.data.some(item => item.id === '2099-12-31' && item.content === 'Genesis 1-2')).toBe(true);
  });

  test('getCheckinRecordById returns copied record by id', async () => {
    const saveResult = await db.saveCheckinRecord({
      userId: 'u1',
      userName: '用户A',
      whatsappId: '8613800000000@s.whatsapp.net',
      date: '2026-03-08',
      messageId: 'msg-by-id',
      content: '读经完成',
      days: 1,
      chatId: 'group@g.us',
      timestamp: Date.parse('2026-03-08T12:00:00.000Z'),
      autoDetected: true,
      source: 'whatsapp-auto',
      locked: false,
    });

    const record = await db.getCheckinRecordById(saveResult.checkinId);
    expect(record).toEqual(expect.objectContaining({
      id: saveResult.checkinId,
      messageId: 'msg-by-id',
      date: '2026-03-08',
    }));

    record.locked = true;
    const reread = await db.getCheckinRecordById(saveResult.checkinId);
    expect(reread.locked).toBe(false);
  });
});
