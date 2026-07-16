import fs from 'fs/promises';
import path from 'path';
import { DEFAULT_CHECKIN_KEYWORDS } from '../../../backend/domain/checkin/default-keywords.js';

const tempDir = path.join(process.cwd(), 'tests', 'data-local-db');
process.env.DATA_DIR = tempDir;
process.env.AWCAIO_RUNTIME_DB = path.join(tempDir, 'runtime.db');

const { db, stopLocalDbTasks } = await import('../../../backend/local-db.js');
const { getRuntimeDb } = await import('../../../backend/runtime-db.js');

beforeAll(async () => {
  await fs.mkdir(tempDir, { recursive: true });
});

beforeEach(async () => {
  await fs.mkdir(tempDir, { recursive: true });
  const files = await fs.readdir(tempDir);
  const runtimeFiles = new Set(['runtime.db', 'runtime.db-shm', 'runtime.db-wal']);
  await Promise.all(
    files
      .filter(file => !runtimeFiles.has(file))
      .map(file => fs.rm(path.join(tempDir, file), { force: true, recursive: true }))
  );
  const runtimeDb = await getRuntimeDb();
  runtimeDb?.exec?.(`
    DELETE FROM contacts;
    DELETE FROM contact_tags;
    DELETE FROM user_jids;
    DELETE FROM group_snapshots;
  `);
});

afterAll(async () => {
  await stopLocalDbTasks();
  try {
    await fs.rm(tempDir, { recursive: true, force: true });
  } catch (error) {
    if (error?.code !== 'EBUSY') throw error;
  }
});

describe('Local Database', () => {
  test('adds and fetches users', async () => {
    const user = await db.addUser({ name: 'TestUser', isRead: false, unreadDays: 1 });
    expect(user).toHaveProperty('id');
    expect(user.name).toBe('TestUser');

    const users = await db.getUsers();
    const saved = users.find(u => u.id === user.id);
    expect(saved).toBeTruthy();
    expect(saved.isDevotionalUser).toBe(true);
  });

  test('连续创建用户不会生成重复 ID', async () => {
    const first = await db.addUser({ name: '连续用户一' });
    const second = await db.addUser({ name: '连续用户二' });

    expect(first.id).not.toBe(second.id);
    expect(first.contactId).not.toBe(second.contactId);

    const users = await db.getUsers();
    expect(users.map(user => user.id)).toEqual(expect.arrayContaining([first.id, second.id]));
  });

  test('updateUser persists display name without changing reading identity', async () => {
    const user = await db.addUser({ name: 'OldName', isRead: false, unreadDays: 1 });

    const updated = await db.updateUser(user.id, { name: 'NewName' });

    expect(updated).toEqual(expect.objectContaining({
      id: user.id,
      name: 'NewName',
      isDevotionalUser: true,
    }));

    const users = await db.getUsers();
    expect(users.find(entry => entry.id === user.id)).toEqual(expect.objectContaining({
      name: 'NewName',
      isDevotionalUser: true,
    }));
  });

  test('updateUser persists WhatsApp JID and LID identities together', async () => {
    const user = await db.addUser({
      name: 'IdentityUser',
      isRead: false,
      unreadDays: 1,
      whatsapp_contact_id: '8613800000000@s.whatsapp.net',
      whatsapp_phone: '8613800000000',
    });

    await db.updateUser(user.id, { whatsapp_lid: '99887766554433@lid' });

    const users = await db.getUsers();
    expect(users.find(entry => entry.id === user.id)).toEqual(expect.objectContaining({
      whatsapp_contact_id: '8613800000000@s.whatsapp.net',
      whatsapp_lid: '99887766554433@lid',
      whatsapp_phone: '8613800000000',
    }));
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

  test('saveDevotionalCalendar 会同步写入 saint-calendar 唯一权威源', async () => {
    const result = await db.saveDevotionalCalendar('kuangye', [
      {
        date: '2026-03-11',
        content: '今日圣徒内容正文',
        source: '旷野的筵席',
        bookKey: 'kuangye',
        bookName: '旷野的筵席',
        author: '倪柝声',
        honorific: '弟兄'
      }
    ], {
      name: '旷野的筵席',
      author: '倪柝声',
      emoji: '🌿',
      file: 'kuangye-calendar.json',
      overwrite: true
    });

    expect(result).toEqual(expect.objectContaining({
      bookKey: 'kuangye',
      file: 'kuangye-calendar.json',
      added: 0,
      updated: 1,
      parsed: 1,
      authoritySynced: true,
    }));

    const authorityPath = path.join(tempDir, 'saint-calendar.json');
    const authority = JSON.parse(await fs.readFile(authorityPath, 'utf-8'));
    expect(authority.total_count).toBe(result.total);
    expect(authority.total_count).toBeGreaterThan(300);
    expect(authority.data.find(item => item.date === '2026-03-11')).toEqual(expect.objectContaining({
      id: '3-11',
      date: '2026-03-11',
      source: '旷野的筵席',
      bookKey: 'kuangye',
      bookName: '旷野的筵席',
      author: '倪柝声',
      honorific: '弟兄'
    }));
  });

  test('getSaintCalendar forSend=true 在投影陈旧时从书主数据重建并生成脚标', async () => {
    const authorityPath = path.join(tempDir, 'saint-calendar.json');
    await fs.writeFile(authorityPath, JSON.stringify({
      data: [
        {
          id: '2026-03-11',
          date: '2026-03-11',
          content: '今日圣徒内容正文',
          source: '旷野的筵席',
          bookKey: 'kuangye',
          bookName: '旷野的筵席',
          author: '倪柝声',
          honorific: '弟兄'
        }
      ],
      total_count: 1,
      meta: {
        version: 1,
        bookKey: 'kuangye',
        bookFile: 'kuangye-calendar.json'
      }
    }), 'utf-8');

    const distractingBookPath = path.join(tempDir, 'kuangye-calendar.json');
    await fs.writeFile(distractingBookPath, JSON.stringify({
      data: [
        {
          id: '2026-03-11',
          date: '2026-03-11',
          content: '书籍主数据中的新内容',
          source: '旷野的筵席',
          author: '倪柝声'
        }
      ]
    }), 'utf-8');

    const runtimeBooksPath = path.join(tempDir, 'devotional-books.json');
    await fs.writeFile(runtimeBooksPath, JSON.stringify({
      kuangye: {
        name: '旷野的筵席',
        author: '倪柝声',
        emoji: '🌿',
        file: 'kuangye-calendar.json'
      },
      shengtulili: {
        name: '圣徒日历',
        author: '倪柝声',
        emoji: '🌹',
        file: 'shengtulili-calendar.json'
      }
    }), 'utf-8');

    const first = await db.getSaintCalendar('2026-03-11', { forSend: true });
    expect(first).toBeTruthy();
    expect(first.content).toContain('书籍主数据中的新内容');
    expect(first.content).toContain('以上内容选自');
    expect(first.content).toContain('倪柝声弟兄的《旷野的筵席》');
    expect(first.content).not.toContain('《圣徒日历》');
    expect(first.content).not.toContain('今日圣徒内容正文');
    const footnoteCount = (first.content.match(/以上内容选自/g) || []).length;
    expect(footnoteCount).toBe(1);

    const rebuiltAuthority = JSON.parse(await fs.readFile(authorityPath, 'utf-8'));
    expect(rebuiltAuthority.total_count).toBeGreaterThan(300);
    expect(rebuiltAuthority.meta).toEqual(expect.objectContaining({
      bookKey: 'kuangye',
      bookFile: 'kuangye-calendar.json',
      bookTotal: rebuiltAuthority.total_count,
    }));
  });

  test('getSaintCalendar 未开启 forSend 时返回主书原始内容且不添加脚标', async () => {
    const authorityPath = path.join(tempDir, 'saint-calendar.json');
    await fs.writeFile(authorityPath, JSON.stringify({
      data: [
        {
          id: '2026-03-12',
          date: '2026-03-12',
          content: '仅原始内容',
          source: '旷野的筵席',
          bookKey: 'kuangye',
          bookName: '旷野的筵席',
          author: '倪柝声',
          honorific: '弟兄'
        }
      ],
      total_count: 1,
      meta: {
        version: 1,
        bookKey: 'kuangye',
        bookFile: 'kuangye-calendar.json'
      }
    }), 'utf-8');

    const staticCalendar = JSON.parse(await fs.readFile(
      path.join(process.cwd(), 'static-data', 'kuangye-calendar.json'),
      'utf-8'
    ));
    const expectedEntry = staticCalendar.data.find(item => item.date === '2026-03-12');
    const result = await db.getSaintCalendar('2026-03-12');
    expect(result).toBeTruthy();
    expect(result.content).toBe(expectedEntry.content);
    expect((result.content.match(/以上内容选自/g) || []).length)
      .toBe((expectedEntry.content.match(/以上内容选自/g) || []).length);
    expect(result.content).not.toBe('仅原始内容');
  });

  test('getSaintCalendar 在 saint-calendar 缺当天条目时会从书籍源补齐权威源并返回内容', async () => {
    const authorityPath = path.join(tempDir, 'saint-calendar.json');
    await fs.writeFile(authorityPath, JSON.stringify({ data: [] }), 'utf-8');

    const runtimeBooksPath = path.join(tempDir, 'devotional-books.json');
    await fs.writeFile(runtimeBooksPath, JSON.stringify({
      kuangye: {
        name: '旷野的筵席',
        author: '倪柝声',
        emoji: '🌿',
        file: 'kuangye-calendar.json'
      }
    }), 'utf-8');

    const legacyPath = path.join(tempDir, 'kuangye-calendar.json');
    await fs.writeFile(legacyPath, JSON.stringify({
      data: [
        {
          id: '2026-03-13',
          date: '2026-03-13',
          content: '旧原始书籍文件内容',
          source: '旷野的筵席',
          author: '倪柝声'
        }
      ]
    }), 'utf-8');

    const result = await db.getSaintCalendar('2026-03-13', { forSend: true });
    expect(result).toBeTruthy();
    expect(result.content).toContain('旧原始书籍文件内容');

    const authority = JSON.parse(await fs.readFile(authorityPath, 'utf-8'));
    expect(Array.isArray(authority.data)).toBe(true);
    expect(authority.data.some(item => item.date === '2026-03-13')).toBe(true);
  });

  test('非启用书按书文件预览，未配置 suffix 时仍使用默认脚标模板', async () => {
    const runtimeBooksPath = path.join(tempDir, 'devotional-books.json');
    await fs.writeFile(runtimeBooksPath, JSON.stringify({
      shengtulili: {
        name: '圣徒日历',
        author: '倪柝声',
        emoji: '🌹',
        file: 'shengtulili-calendar.json'
      }
    }), 'utf-8');

    const bookPath = path.join(tempDir, 'shengtulili-calendar.json');
    await fs.writeFile(bookPath, JSON.stringify({
      data: [
        {
          id: '2026-03-13',
          date: '2026-03-13',
          content: '默认模板内容',
          source: '圣徒日历',
          author: '倪柝声'
        }
      ],
      total_count: 1,
      meta: { version: 1, bookKey: 'shengtulili' }
    }), 'utf-8');

    const authorityPath = path.join(tempDir, 'saint-calendar.json');
    await fs.writeFile(authorityPath, JSON.stringify({
      data: [
        {
          id: '2026-03-13',
          date: '2026-03-13',
          content: '默认模板内容',
          source: '圣徒日历',
          author: '倪柝声'
        }
      ]
    }), 'utf-8');

    const result = await db.getSaintCalendar('2026-03-13', { bookKey: 'shengtulili', forSend: true });
    expect(result).toBeTruthy();
    expect(result.content).toContain('以上内容选自倪柝声弟兄/姐妹的《圣徒日历》');
    expect(result.content).toContain('由泛亚基督徒聚会中文读经组按日转载');
    expect(result.content).not.toContain('以上为倪柝声弟兄之信息选辑');
    expect(result.content).not.toContain('天粮书室出版');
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

  test('getAutoCheckinConfig 将旧 23:00 规范化为 03:50', async () => {
    const configPath = path.join(tempDir, 'auto-checkin-config.json');
    await fs.writeFile(configPath, JSON.stringify({
      enabled: true,
      monitoredGroups: ['group@g.us'],
      scheduleTime: '23:00',
      keywords: ['打卡'],
      lastRun: null,
    }), 'utf-8');

    const config = await db.getAutoCheckinConfig();
    expect(config).toEqual(expect.objectContaining({
      enabled: true,
      monitoredGroups: ['group@g.us'],
      scheduleTime: '03:50',
    }));
    expect(config.keywords).toEqual(expect.arrayContaining(DEFAULT_CHECKIN_KEYWORDS));
    expect(config.keywords).toEqual(expect.arrayContaining(['打卡']));
  });

  test('getAutoCheckinConfig 合并 04:05 业务日分界配置', async () => {
    await fs.writeFile(path.join(tempDir, 'local-data.json'), JSON.stringify({
      users: [],
      config: {
        resetHour: 4,
        resetMinute: 5,
        timezone: 'Asia/Shanghai',
        maxUnreadDays: 7,
      },
    }), 'utf-8');

    const configPath = path.join(tempDir, 'auto-checkin-config.json');
    await fs.writeFile(configPath, JSON.stringify({
      enabled: true,
      monitoredGroups: ['group@g.us'],
    }), 'utf-8');

    const config = await db.getAutoCheckinConfig();
    expect(config).toEqual(expect.objectContaining({
      resetHour: 4,
      resetMinute: 5,
      timezone: 'Asia/Shanghai',
      maxUnreadDays: 7,
    }));
  });

  test('getBatchProcessState 兼容升级旧状态文件', async () => {
    const statePath = path.join(tempDir, 'batch-process-state.json');
    await fs.writeFile(statePath, JSON.stringify({
      lastReportMessageId: 'legacy-msg',
      lastReportTimestamp: '2026-03-09T03:40:00.000Z',
    }), 'utf-8');

    const state = await db.getBatchProcessState();
    expect(state).toEqual(expect.objectContaining({
      version: 2,
      groups: {},
      lastReportMessageId: 'legacy-msg',
      lastReportTimestamp: Date.parse('2026-03-09T03:40:00.000Z'),
      legacy: expect.objectContaining({
        lastReportMessageId: 'legacy-msg',
        lastReportTimestamp: Date.parse('2026-03-09T03:40:00.000Z'),
      }),
    }));
  });

  test('updateBatchProcessState 合并写入群组游标并保留旧兼容字段', async () => {
    await db.updateBatchProcessState({
      lastReportMessageId: 'legacy-msg',
      lastReportTimestamp: '2026-03-09T03:45:00.000Z',
    });

    await db.updateBatchProcessState({
      groups: {
        'group@g.us': {
          lastMessageId: 'msg-2',
          lastTimestamp: '2026-03-09T03:50:00.000Z',
          lastBusinessDate: '2026-03-09',
          lastScanAt: '2026-03-09T03:50:30.000Z',
        },
      },
    });

    const state = await db.getBatchProcessState();
    expect(state).toEqual(expect.objectContaining({
      version: 2,
      lastReportMessageId: 'legacy-msg',
      lastReportTimestamp: Date.parse('2026-03-09T03:45:00.000Z'),
      groups: expect.objectContaining({
        'group@g.us': expect.objectContaining({
          lastMessageId: 'msg-2',
          lastTimestamp: Date.parse('2026-03-09T03:50:00.000Z'),
          lastBusinessDate: '2026-03-09',
          lastScanAt: '2026-03-09T03:50:30.000Z',
        }),
      }),
      legacy: expect.objectContaining({
        lastReportMessageId: 'legacy-msg',
        lastReportTimestamp: Date.parse('2026-03-09T03:45:00.000Z'),
      }),
    }));
  });

  test('saveGroupMemberSnapshot 持久化并按 JID 去重群成员快照', async () => {
    const snapshot = await db.saveGroupMemberSnapshot({
      groupId: 'group@g.us',
      groupName: '测试群',
      syncedAt: '2026-03-10T00:00:00.000Z',
      members: [
        {
          jid: '8613900000000@s.whatsapp.net',
          displayName: '李四',
          notify: '李四',
          isAdmin: false,
          isSuperAdmin: false,
          source: 'manual-test',
        },
        {
          jid: '8613900000000@s.whatsapp.net',
          displayName: '李四重复',
          notify: '李四重复',
          isAdmin: true,
          isSuperAdmin: false,
          source: 'manual-test',
        },
      ],
    });

    expect(snapshot).toEqual(expect.objectContaining({
      groupId: 'group@g.us',
      groupName: '测试群',
      memberCount: 1,
    }));
    expect(snapshot.members).toHaveLength(1);
    expect(snapshot.members[0]).toEqual(expect.objectContaining({
      jid: '8613900000000@s.whatsapp.net',
      displayName: '李四重复',
      isAdmin: true,
    }));

    const reread = await db.getGroupMemberSnapshot('group@g.us');
    expect(reread).toEqual(expect.objectContaining({
      groupId: 'group@g.us',
      memberCount: 1,
    }));
  });

  test('writeContacts 不覆盖已有读经用户状态字段', async () => {
    await db.writeContacts({
      contacts: [
        {
          id: 'ct_user_preserve_state',
          displayName: '状态保护用户',
          isReadingUser: true,
          legacyUserId: 'u-preserve-state',
          primaryGroupId: 'group-old@g.us',
          isRead: true,
          unreadDays: 0,
          maxUnreadDays: 7,
          frozen: false,
          isDevotionalUser: true,
          phones: [],
          whatsappJids: [],
        },
      ],
      tags: [],
    });

    await db.modifyUser('u-preserve-state', () => ({
      isRead: true,
      unreadDays: 0,
      frozen: false,
      primaryGroupId: 'group-current@g.us',
    }));

    await db.writeContacts({
      contacts: [
        {
          id: 'ct_user_preserve_state',
          displayName: '状态保护用户新名',
          isReadingUser: true,
          legacyUserId: 'u-preserve-state',
          primaryGroupId: 'group-stale@g.us',
          isRead: false,
          unreadDays: 3,
          maxUnreadDays: 7,
          frozen: true,
          isDevotionalUser: true,
          phones: [{ number: '6590000000', type: 'mobile' }],
          whatsappJids: [{ jid: '6590000000@s.whatsapp.net', source: 'sync' }],
        },
      ],
      tags: [],
    });

    const contactsData = await db.readContacts();
    const contact = contactsData.contacts.find(item => item.id === 'ct_user_preserve_state');
    const user = await db.getUserById('u-preserve-state');

    expect(contact).toEqual(expect.objectContaining({
      displayName: '状态保护用户新名',
      isRead: true,
      unreadDays: 0,
      frozen: false,
      primaryGroupId: 'group-current@g.us',
      phones: [expect.objectContaining({ number: '6590000000' })],
      whatsappJids: [expect.objectContaining({ jid: '6590000000@s.whatsapp.net' })],
    }));
    expect(user).toEqual(expect.objectContaining({
      isRead: true,
      unreadDays: 0,
      frozen: false,
      primaryGroupId: 'group-current@g.us',
    }));
  });

  test('getContacts 支持按 WhatsApp 群筛选未加入群组联系人', async () => {
    await db.writeContacts({
      contacts: [
        {
          id: 'c-grouped',
          displayName: '已入群',
          whatsappJids: [{ jid: '8613900000201@s.whatsapp.net' }],
        },
        {
          id: 'c-ungrouped',
          displayName: '未入群',
          whatsappJids: [{ jid: '8613900000202@s.whatsapp.net' }],
        },
        {
          id: 'c-no-jid',
          displayName: '无 WhatsApp',
          whatsappJids: [],
        },
      ],
      tags: [],
    });
    await db.saveGroupMemberSnapshot({
      groupId: 'group@g.us',
      groupName: '读经群',
      members: [{ jid: '8613900000201@s.whatsapp.net', displayName: '已入群' }],
    });

    const result = await db.getContacts({ groupId: '__ungrouped__', pageSize: 10 });

    expect(result.contacts.map(contact => contact.id).sort()).toEqual(['c-no-jid', 'c-ungrouped']);
  });

  test('createOrPromoteDevotionalUser 为新 JID 建立读经用户', async () => {
    const user = await db.createOrPromoteDevotionalUser({
      jid: '8613900000000@s.whatsapp.net',
      name: '李四',
      phone: '8613900000000',
      source: 'manual',
      markedBy: 'admin',
      evidence: { type: 'test-manual' },
    });

    expect(user).toEqual(expect.objectContaining({
      name: '李四',
      whatsapp_contact_id: '8613900000000@s.whatsapp.net',
      whatsapp_phone: '8613900000000',
      isDevotionalUser: true,
      devotionalSource: 'manual',
      devotionalMarkedBy: 'admin',
      devotionalEvidence: { type: 'test-manual' },
    }));

    const byJid = await db.getUserByWhatsappContactId('8613900000000@s.whatsapp.net');
    expect(byJid).toEqual(expect.objectContaining({ id: user.id }));
  });

  test('ensureContactFromWhatsAppSender 只创建联系人，不创建读经用户', async () => {
    const result = await db.ensureContactFromWhatsAppSender({
      jid: '8613900000111@s.whatsapp.net',
      name: '新群友',
      phone: '8613900000111',
      source: 'checkin_pending_activation',
    });

    expect(result.created).toBe(true);
    expect(result.contact).toEqual(expect.objectContaining({
      displayName: '新群友',
      linkedUserIds: [],
      source: 'checkin_pending_activation',
      directoryVisibility: 'hidden',
    }));

    const contacts = await db.readContacts();
    expect(contacts.contacts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: result.contact.id, displayName: '新群友' })
    ]));
    expect(await db.getUserByWhatsappContactId('8613900000111@s.whatsapp.net')).toBeNull();
  });

  test('markUserAsDevotional 更新现有用户并写入 WhatsApp 标识', async () => {
    const user = await db.addUser({
      name: '王五',
      isRead: false,
      unreadDays: 3,
      frozen: false,
    });

    const updated = await db.markUserAsDevotional(user.id, {
      source: 'manual',
      markedBy: 'admin',
      evidence: { type: 'manual-link' },
      whatsappContactId: '8613700000000@s.whatsapp.net',
      whatsappPhone: '8613700000000',
    });

    expect(updated).toEqual(expect.objectContaining({
      id: user.id,
      isDevotionalUser: true,
      devotionalSource: 'manual',
      devotionalMarkedBy: 'admin',
      devotionalEvidence: { type: 'manual-link' },
      whatsapp_contact_id: '8613700000000@s.whatsapp.net',
      whatsapp_phone: '8613700000000',
    }));
  });
});
