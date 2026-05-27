import { jest } from '@jest/globals';
import fs from 'node:fs/promises';
import request from 'supertest';
import express from 'express';
import cors from 'cors';

import { buildContactsRouter } from '../../../backend/routes/contacts.js';
import { buildContactProfilesRouter } from '../../../backend/routes/contact-profiles.js';
import { buildDirectoryRouter } from '../../../backend/routes/directory.js';
import { signTokens } from '../../../backend/auth/jwt.js';
import { CONTACT_PROFILES_FILE, CONTACT_PHOTOS_DIR, readProfiles } from '../../../backend/repositories/contact-profiles-repository.js';
import { getRuntimeDb } from '../../../backend/runtime-db.js';
import { MAX_CONTACT_IMPORT_ROWS } from '../../../backend/services/contacts/contact-spreadsheet.js';
import { buildZip, readZipEntries } from '../../../backend/utils/simple-zip.js';
import { readFirstSheetRows, writeWorkbookRows } from '../../../backend/utils/simple-xlsx.js';

function createToken(role = 'assistant') {
  const { accessToken } = signTokens({ role, method: 'test', issuedAt: Date.now() });
  return accessToken;
}

function parseBinaryResponse(res, callback) {
  const chunks = [];
  res.on('data', chunk => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

function createApp(dbOverrides = {}, routerOverrides = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  const db = {
    getContacts: jest.fn(async () => ({ contacts: [], total: 0 })),
    getContactTags: jest.fn(async () => []),
    getUsers: jest.fn(async () => []),
    getUserById: jest.fn(async () => null),
    getContactById: jest.fn(async (id) => ({ id, displayName: `联系人${id}` })),
    readContacts: jest.fn(async () => ({ contacts: [] })),
    getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [] })),
    listGroupMemberSnapshots: jest.fn(async () => []),
    findContactByPhone: jest.fn(async () => null),
    ...dbOverrides
  };

  app.use('/api/contacts', buildContactProfilesRouter({ db }));
  app.use('/api/contacts', buildContactsRouter({
    db,
    getWhatsAppContacts: jest.fn(async () => []),
    getPushNameCache: jest.fn(async () => new Map()),
    ...routerOverrides
  }));
  app.use('/api/directory', buildDirectoryRouter({ db }));

  app.use((error, req, res, _next) => {
    res.status(error?.statusCode || 500).json({
      error: error?.message || '内部错误',
      code: error?.code
    });
  });

  return { app, db };
}

async function resetContactProfileStore() {
  await fs.rm(CONTACT_PROFILES_FILE, { force: true });
  await fs.rm(CONTACT_PHOTOS_DIR, { recursive: true, force: true });
  const runtimeDb = await getRuntimeDb();
  runtimeDb?.exec?.(`
    DELETE FROM contact_relationships;
    DELETE FROM contact_profiles;
    DELETE FROM __migrations WHERE id = 'json->sqlite:contact-profiles:v1';
  `);
}

describe('GET /api/contacts', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('列表 linkedUserIds 仅返回 DB 持久值，不通过手机号反推', async () => {
    const { app } = createApp({
      getContacts: jest.fn(async () => ({
        contacts: [
          {
            id: 'c-grace',
            displayName: 'Grace',
            pushName: 'Grace',
            phones: [{ number: '6593904568', label: '手机', isPrimary: true }],
            whatsappJids: [],
            linkedUserIds: []
          }
        ],
        total: 1
      })),
      getUsers: jest.fn(async () => [
        {
          id: 'u-grace',
          name: 'Grace',
          whatsapp_contact_id: '6593904568@s.whatsapp.net',
          whatsapp_phone: '6593904568',
          primaryGroupId: null
        }
      ])
    });

    const res = await request(app)
      .get('/api/contacts')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    // 关键契约：解绑后即便 user 仍持有同一手机号/JID，列表也不再"反推"把它复活。
    expect(res.body.contacts[0]).toEqual(expect.objectContaining({
      id: 'c-grace',
      linkedUserIds: []
    }));
  });

  it('联系人列表群组筛选按 WhatsApp 群下传，不按读经统计群组过滤', async () => {
    const { app, db } = createApp({
      getContacts: jest.fn(async () => ({
        contacts: [
          { id: 'c-assigned', displayName: '张彦泽', linkedUserIds: ['u-assigned'], whatsappJids: [] },
        ],
        total: 1,
      })),
      getUsers: jest.fn(async () => [
        { id: 'u-assigned', name: '张彦泽', primaryGroupId: 'meaningless@g.us' },
      ]),
    });

    const res = await request(app)
      .get('/api/contacts?groupId=__ungrouped__')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body.contacts.map(contact => contact.id)).toEqual(['c-assigned']);
    expect(db.getContacts).toHaveBeenCalledWith(expect.objectContaining({
      groupId: '__ungrouped__',
      page: 1,
      pageSize: 50,
    }));
  });

  it('异常分页参数会被限制到安全范围', async () => {
    const { app, db } = createApp();

    const res = await request(app)
      .get('/api/contacts?page=-7&pageSize=9999')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(db.getContacts).toHaveBeenCalledWith(expect.objectContaining({
      page: 1,
      pageSize: 200,
    }));
  });

  it('联系人所在群按 WhatsApp 群快照装配，和读经统计归属分开', async () => {
    const { app } = createApp({
      getContacts: jest.fn(async () => ({
        contacts: [
          {
            id: 'c-1',
            displayName: '张三',
            whatsappJids: [{ jid: '8613800000000:17@s.whatsapp.net' }],
            linkedUserIds: ['u-1']
          }
        ],
        total: 1
      })),
      getUsers: jest.fn(async () => [
        {
          id: 'u-1',
          name: '张三',
          whatsapp_contact_id: '8613800000000@s.whatsapp.net',
          primaryGroupId: 'other@g.us'
        }
      ]),
      listGroupMemberSnapshots: jest.fn(async () => [
        {
          groupId: 'read@g.us',
          groupName: '读经',
          members: [{ jid: '8613800000000@s.whatsapp.net' }]
        }
      ])
    });

    const res = await request(app)
      .get('/api/contacts')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body.contacts[0].groups).toEqual([
      { id: 'read@g.us', name: '读经' }
    ]);
    expect(res.body.contacts[0].linkedUserIds).toEqual(['u-1']);
  });
});

describe('GET /api/contacts/linkable-users', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('按 monitoredGroups 原顺序返回群组选项，并在缺少快照时回退 groupId', async () => {
    const { app } = createApp({
      getUsers: jest.fn(async () => [
        { id: 'u-1', name: '张三', whatsapp_contact_id: 'alice@s.whatsapp.net', primaryGroupId: 'g3@g.us' },
        { id: 'u-2', name: '李四', whatsapp_contact_id: null, primaryGroupId: null }
      ]),
      readContacts: jest.fn(async () => ({
        contacts: [
          {
            id: 'c-1',
            displayName: '张三联系人',
            pushName: '张三',
            linkedUserIds: ['u-1']
          }
        ]
      })),
      getAutoCheckinConfig: jest.fn(async () => ({
        monitoredGroups: ['g3@g.us', 'g1@g.us']
      })),
      listGroupMemberSnapshots: jest.fn(async () => [
        {
          groupId: 'g1@g.us',
          groupName: '晨读一群',
          members: []
        },
        {
          groupId: 'g2@g.us',
          groupName: '无关群组',
          members: []
        }
      ])
    });

    const res = await request(app)
      .get('/api/contacts/linkable-users')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      users: [
        {
          id: 'u-1',
          name: '张三',
          linkedJid: 'alice@s.whatsapp.net',
          linkedContactName: '张三联系人',
          primaryGroupId: 'g3@g.us'
        },
        {
          id: 'u-2',
          name: '李四',
          linkedJid: null,
          linkedContactName: null,
          primaryGroupId: null
        }
      ],
      monitoredGroups: [
        { groupId: 'g3@g.us', groupName: 'g3@g.us' },
        { groupId: 'g1@g.us', groupName: '晨读一群' }
      ],
      whatsappGroups: [
        { groupId: 'g1@g.us', groupName: '晨读一群' },
        { groupId: 'g2@g.us', groupName: '无关群组' },
        { groupId: 'g3@g.us', groupName: 'g3@g.us' }
      ]
    });
  });

  it('linkable-users 的 linkedContactName 仅来自 DB 显式持久值，未显式绑定时为 null', async () => {
    const { app } = createApp({
      getUsers: jest.fn(async () => [
        {
          id: 'u-grace',
          name: 'Grace',
          whatsapp_contact_id: '6593904568@s.whatsapp.net',
          whatsapp_phone: '6593904568',
          primaryGroupId: null
        }
      ]),
      readContacts: jest.fn(async () => ({
        contacts: [
          {
            id: 'c-grace',
            displayName: 'Grace',
            phones: [{ number: '6593904568', label: '手机', isPrimary: true }],
            whatsappJids: [],
            linkedUserIds: []
          }
        ]
      }))
    });

    const res = await request(app)
      .get('/api/contacts/linkable-users')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    // 旧行为：手机号一致就把 linkedContactName 填上"Grace"；新契约：DB 没显式 link 就保持 null。
    expect(res.body.users).toEqual([
      expect.objectContaining({
        id: 'u-grace',
        linkedJid: '6593904568@s.whatsapp.net',
        linkedContactName: null,
        primaryGroupId: null
      })
    ]);
  });

  it('linkable-users 在 DB 中已显式持久 linkedUserIds 时，linkedContactName 取自该联系人', async () => {
    const { app } = createApp({
      getUsers: jest.fn(async () => [
        { id: 'u-grace', name: 'Grace', primaryGroupId: null }
      ]),
      readContacts: jest.fn(async () => ({
        contacts: [
          {
            id: 'c-grace',
            displayName: 'Grace',
            phones: [],
            whatsappJids: [],
            linkedUserIds: ['u-grace']
          }
        ]
      }))
    });

    const res = await request(app)
      .get('/api/contacts/linkable-users')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body.users).toEqual([
      expect.objectContaining({
        id: 'u-grace',
        linkedContactName: 'Grace'
      })
    ]);
  });
});

describe('GET /api/contacts/binding-audit', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('返回用户身份字段完整性审计结果', async () => {
    const { app } = createApp({
      getUsers: jest.fn(async () => [
        {
          id: 'u-1',
          name: '完整用户',
          whatsapp_contact_id: '8613800000000@s.whatsapp.net',
          whatsapp_lid: '8613800000000@lid',
          whatsapp_phone: '8613800000000'
        },
        {
          id: 'u-2',
          name: '缺少LID',
          whatsapp_contact_id: '8613900000000@s.whatsapp.net',
          whatsapp_phone: '8613900000000'
        }
      ])
    });

    const res = await request(app)
      .get('/api/contacts/binding-audit')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.complete).toBe(1);
    expect(res.body.incomplete).toBe(1);
    expect(res.body.incompleteItems).toEqual([
      expect.objectContaining({
        userId: 'u-2',
        name: '缺少LID',
        missing: ['whatsapp_lid'],
        hasJid: true,
        hasLid: false,
        hasPhone: true,
      })
    ]);
  });
});

describe('GET /api/contacts/ambiguous-duplicates', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('返回未关联普通联系人到正式读经联系人的疑似重复候选', async () => {
    const { app } = createApp({
      readContacts: jest.fn(async () => ({
        contacts: [
          {
            id: 'ct-user-grace',
            displayName: 'Grace',
            isReadingUser: true,
            linkedUserIds: ['u-grace'],
            phones: [{ number: '268100633157867', label: '手机', isPrimary: true }],
            whatsappJids: [{ jid: '268100633157867@lid' }],
          },
          {
            id: 'ct-sheet-grace',
            displayName: 'Ling, Grace',
            isReadingUser: false,
            linkedUserIds: [],
            phones: [{ number: '96687495', label: '手机', isPrimary: true }],
            whatsappJids: [],
          },
          {
            id: 'ct-other',
            displayName: '完全不同',
            isReadingUser: false,
            linkedUserIds: [],
            phones: [{ number: '11111111', label: '手机', isPrimary: true }],
            whatsappJids: [],
          }
        ]
      }))
    });

    const res = await request(app)
      .get('/api/contacts/ambiguous-duplicates')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({
        sourceId: 'ct-sheet-grace',
        sourceName: 'Ling, Grace',
        identityLabel: '手机号：96687495',
        defaultTargetId: 'ct-user-grace',
        status: '待合并',
        targetContacts: [
          expect.objectContaining({
            id: 'ct-user-grace',
            name: 'Grace',
            linkedUserIds: ['u-grace'],
            reason: '姓名相近',
          })
        ],
      })
    ]);
  });
});

describe('POST /api/contacts/sync', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  function createSyncApp({ waContacts = [], snapshots = [] } = {}) {
    const addContact = jest.fn(async contact => ({ id: `c-${contact.displayName}`, ...contact }));
    const updateContact = jest.fn(async (_id, updates) => updates);
    const setContactsSyncTime = jest.fn(async () => undefined);
    const findContactByJid = jest.fn(async () => null);
    const findContactByPhone = jest.fn(async () => null);

    const result = createApp({
      addContact,
      updateContact,
      setContactsSyncTime,
      findContactByJid,
      findContactByPhone,
      listGroupMemberSnapshots: jest.fn(async () => snapshots)
    }, {
      getWhatsAppContacts: jest.fn(async () => waContacts),
      getPushNameCache: jest.fn(async () => new Map())
    });

    return { ...result, addContact, updateContact, setContactsSyncTime };
  }

  it('按指定群组快照同步联系人，并返回所选群组摘要', async () => {
    const { app, addContact } = createSyncApp({
      waContacts: [
        { jid: '111@s.whatsapp.net', name: 'Alice' },
        { jid: '222@s.whatsapp.net', name: 'Bob' },
        { jid: '333@s.whatsapp.net', name: 'Carol' }
      ],
      snapshots: [
        { groupId: 'g1@g.us', groupName: '晨读一群', members: [{ jid: '111@s.whatsapp.net' }] },
        { groupId: 'g2@g.us', groupName: '晚读二群', members: [{ phone: '222' }] },
        { groupId: 'g3@g.us', groupName: '未选择群', members: [{ jid: '333@s.whatsapp.net' }] }
      ]
    });

    const res = await request(app)
      .post('/api/contacts/sync?mode=groups-only&groupIds=g1%40g.us,g2%40g.us')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      mode: 'groups-only',
      created: 2,
      updated: 0,
      skipped: 0,
      total: 2,
      sourceTotal: 3,
      groupFiltered: 1,
      selectedGroups: [
        { groupId: 'g1@g.us', groupName: '晨读一群', memberCount: 1 },
        { groupId: 'g2@g.us', groupName: '晚读二群', memberCount: 1 }
      ]
    });
    expect(addContact).toHaveBeenCalledTimes(2);
    expect(addContact).toHaveBeenCalledWith(expect.objectContaining({ displayName: 'Alice' }));
    expect(addContact).toHaveBeenCalledWith(expect.objectContaining({ displayName: 'Bob' }));
  });

  it('显式选择的群组缺少快照时返回 404，避免静默漏同步', async () => {
    const { app, addContact, setContactsSyncTime } = createSyncApp({
      waContacts: [{ jid: '111@s.whatsapp.net', name: 'Alice' }],
      snapshots: [{ groupId: 'g1@g.us', groupName: '晨读一群', members: [{ jid: '111@s.whatsapp.net' }] }]
    });

    const res = await request(app)
      .post('/api/contacts/sync?mode=groups-only&groupIds=g1%40g.us,missing%40g.us')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: '所选群组没有可用的成员快照',
      missingGroupIds: ['missing@g.us']
    });
    expect(addContact).not.toHaveBeenCalled();
    expect(setContactsSyncTime).not.toHaveBeenCalled();
  });

  it('所选群组存在但没有成员时返回空同步结果', async () => {
    const { app, addContact } = createSyncApp({
      waContacts: [{ jid: '111@s.whatsapp.net', name: 'Alice' }],
      snapshots: [{ groupId: 'empty@g.us', groupName: '空群', members: [] }]
    });

    const res = await request(app)
      .post('/api/contacts/sync?mode=groups-only&groupIds=empty%40g.us')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      created: 0,
      updated: 0,
      skipped: 0,
      total: 0,
      sourceTotal: 1,
      groupFiltered: 1,
      selectedGroups: [{ groupId: 'empty@g.us', groupName: '空群', memberCount: 0 }]
    });
    expect(addContact).not.toHaveBeenCalled();
  });

  it('未传 groupIds 时保持同步所有群组快照成员的旧行为', async () => {
    const { app, addContact } = createSyncApp({
      waContacts: [
        { jid: '111@s.whatsapp.net', name: 'Alice' },
        { jid: '222@s.whatsapp.net', name: 'Bob' }
      ],
      snapshots: [
        { groupId: 'g1@g.us', groupName: '晨读一群', members: [{ jid: '111@s.whatsapp.net' }] },
        { groupId: 'g2@g.us', groupName: '晚读二群', members: [{ jid: '222@s.whatsapp.net' }] }
      ]
    });

    const res = await request(app)
      .post('/api/contacts/sync?mode=groups-only')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      total: 2,
      sourceTotal: 2,
      groupFiltered: 0,
      selectedGroups: [
        { groupId: 'g1@g.us', groupName: '晨读一群', memberCount: 1 },
        { groupId: 'g2@g.us', groupName: '晚读二群', memberCount: 1 }
      ]
    });
    expect(addContact).toHaveBeenCalledTimes(2);
  });

  it('跳过 @lid 临时身份且无姓名/无手机号的占位联系人，避免数字 ID 涌入主档', async () => {
    const { app, addContact } = createSyncApp({
      waContacts: [
        { jid: '62753800769786@lid' },
        { jid: '68861260988490@lid', name: '' },
        { jid: '93965747523617@lid', name: '小张' },
        { jid: '8613900000001@s.whatsapp.net' }
      ]
    });

    const res = await request(app)
      .post('/api/contacts/sync')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      created: 2,
      updated: 0,
      skipped: 2,
      total: 4,
      sourceTotal: 4,
    });
    const createdNames = addContact.mock.calls.map(call => call[0].displayName);
    expect(createdNames).toEqual(expect.arrayContaining(['小张', '8613900000001']));
    expect(createdNames).not.toEqual(expect.arrayContaining(['62753800769786', '68861260988490']));
  });

  it('按手机号回退匹配已有联系人并合并新 JID，避免重复创建', async () => {
    const existingContact = {
      id: 'c-1',
      displayName: 'Ng Seow Luan',
      pushName: 'Ng Seow Luan',
      phones: [{ number: '23051156627588', label: '手机', isPrimary: true }],
      whatsappJids: [{ jid: 'legacy@lid', source: 'sync', addedAt: '2026-03-16T00:00:00.000Z' }],
      linkedUserIds: []
    };

    const findContactByJid = jest.fn(async () => null);
    const findContactByPhone = jest.fn(async (phone) => phone === '23051156627588' ? existingContact : null);
    const updateContact = jest.fn(async (_id, updates) => ({ ...existingContact, ...updates }));
    const addContact = jest.fn(async () => {
      throw new Error('不应创建重复联系人');
    });
    const setContactsSyncTime = jest.fn(async () => undefined);
    const getWhatsAppContacts = jest.fn(async () => [
      { jid: '23051156627588@s.whatsapp.net', name: 'Ng Seow Luan' }
    ]);

    const { app } = createApp({
      findContactByJid,
      findContactByPhone,
      updateContact,
      addContact,
      setContactsSyncTime
    }, {
      getWhatsAppContacts,
      getPushNameCache: jest.fn(async () => new Map())
    });

    const res = await request(app)
      .post('/api/contacts/sync')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(findContactByJid).toHaveBeenCalledWith('23051156627588@s.whatsapp.net');
    expect(findContactByPhone).toHaveBeenCalledWith('23051156627588');
    expect(updateContact).toHaveBeenCalledWith('c-1', expect.objectContaining({
      whatsappJids: expect.arrayContaining([
        expect.objectContaining({ jid: 'legacy@lid' }),
        expect.objectContaining({ jid: '23051156627588@s.whatsapp.net' })
      ])
    }));
    expect(addContact).not.toHaveBeenCalled();
    expect(res.body).toMatchObject({ success: true, created: 0, updated: 1, skipped: 0, total: 1 });
  });
});

describe('POST /api/contacts/import-users', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('从读经用户幂等初始化联系人并合并已有联系人', async () => {
    let contacts = [
      {
        id: 'c-existing',
        displayName: '已有联系人',
        phones: [],
        whatsappJids: [{ jid: 'alice@lid', source: 'sync' }],
        linkedUserIds: [],
        tags: [],
        source: 'whatsapp_sync'
      }
    ];
    const users = [
      { id: 'u-alice', name: 'Alice', whatsapp_contact_id: 'alice@lid', whatsapp_phone: '6590000001' },
      { id: 'u-bob', name: 'Bob', whatsapp_contact_id: 'bob@lid', whatsapp_phone: '6590000002' }
    ];
    const db = {
      getContacts: jest.fn(async () => ({ contacts, total: contacts.length })),
      getContactTags: jest.fn(async () => []),
      getUsers: jest.fn(async () => users),
      getUserById: jest.fn(async () => null),
      getContactById: jest.fn(async (id) => contacts.find(item => item.id === id) || null),
      readContacts: jest.fn(async () => ({ contacts, tags: [] })),
      writeContacts: jest.fn(async (data) => { contacts = data.contacts; }),
      getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [] })),
      listGroupMemberSnapshots: jest.fn(async () => []),
      findContactByPhone: jest.fn(async () => null),
    };
    db.importContactsFromUsers = jest.fn(async (inputUsers) => {
      const now = new Date().toISOString();
      let created = 0;
      let updated = 0;
      for (const user of inputUsers) {
        const existing = contacts.find(contact => (contact.whatsappJids || []).some(jid => jid.jid === user.whatsapp_contact_id));
        if (existing) {
          existing.linkedUserIds = [...new Set([...(existing.linkedUserIds || []), user.id])];
          existing.phones = [{ number: user.whatsapp_phone, label: '手机', isPrimary: true }];
          existing.updatedAt = now;
          updated++;
          continue;
        }
        contacts.push({
          id: `ct_user_${user.id}`,
          displayName: user.name,
          phones: [{ number: user.whatsapp_phone, label: '手机', isPrimary: true }],
          whatsappJids: [{ jid: user.whatsapp_contact_id, source: 'user_import', addedAt: now }],
          linkedUserIds: [user.id],
          archiveStatus: 'active',
          directoryVisibility: 'full',
          directoryGroupIds: [],
          tags: [],
          source: 'user_import',
          createdAt: now,
          updatedAt: now,
        });
        created++;
      }
      return { created, updated, skipped: 0, total: inputUsers.length };
    });

    const app = express();
    app.use(cors());
    app.use(express.json());
    app.use('/api/contacts', buildContactsRouter({
      db,
      getWhatsAppContacts: jest.fn(async () => []),
      getPushNameCache: jest.fn(async () => new Map())
    }));
    app.use((error, req, res, _next) => res.status(error?.statusCode || 500).json({ error: error?.message }));

    const res = await request(app)
      .post('/api/contacts/import-users')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ success: true, created: 1, updated: 1, total: 2 }));
    expect(contacts).toHaveLength(2);
    expect(contacts.find(item => item.id === 'c-existing')).toEqual(expect.objectContaining({ linkedUserIds: ['u-alice'] }));
    expect(contacts.find(item => item.id === 'ct_user_u-bob')).toEqual(expect.objectContaining({
      displayName: 'Bob',
      directoryVisibility: 'full'
    }));
  });
});

describe('DELETE /api/contacts/:id 删除守卫', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('已关联读经用户的联系人禁止直接删除，返回 409', async () => {
    const deleteContact = jest.fn(async () => ({ success: true }));
    const { app } = createApp({
      getContactById: jest.fn(async () => ({
        id: 'c-linked',
        displayName: '李霞',
        linkedUserIds: ['u-li']
      })),
      deleteContact
    });

    const res = await request(app)
      .delete('/api/contacts/c-linked')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CONTACT_HAS_LINKED_USERS');
    expect(res.body.linkedUserIds).toEqual(['u-li']);
    expect(deleteContact).not.toHaveBeenCalled();
  });

  it('未关联用户的联系人可以正常删除', async () => {
    const deleteContact = jest.fn(async () => ({ success: true }));
    const { app } = createApp({
      getContactById: jest.fn(async () => ({
        id: 'c-free',
        displayName: '游客',
        linkedUserIds: []
      })),
      deleteContact
    });

    const res = await request(app)
      .delete('/api/contacts/c-free')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(deleteContact).toHaveBeenCalledWith('c-free');
  });
});

describe('POST /api/contacts/:id/link-user', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('统一按字符串处理 userId，并将旧绑定替换为新绑定', async () => {
    const getContactById = jest.fn(async () => ({
      id: 'c-1',
      displayName: '联系人甲',
      pushName: '联系人甲',
      whatsappJids: [{ jid: '8613800000000@s.whatsapp.net' }],
      linkedUserIds: [101]
    }));
    const getUserById = jest.fn(async (userId) => ({
      id: String(userId),
      name: `用户${userId}`,
      whatsapp_contact_id: userId === '101' ? '8613800000000@s.whatsapp.net' : null
    }));
    const updateContact = jest.fn(async (_id, updates) => ({ id: 'c-1', ...updates }));
    const updateUser = jest.fn(async () => ({}));

    const { app } = createApp({
      getContactById,
      getUserById,
      updateContact,
      updateUser
    });

    const res = await request(app)
      .post('/api/contacts/c-1/link-user')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ userId: '202' });

    expect(res.status).toBe(200);
    expect(updateContact).toHaveBeenCalledWith('c-1', { linkedUserIds: ['202'] });
    expect(updateUser).toHaveBeenCalledWith('202', expect.objectContaining({
      whatsapp_contact_id: '8613800000000@s.whatsapp.net',
      name: '联系人甲'
    }));
    expect(updateUser).toHaveBeenCalledWith('101', {
      whatsapp_contact_id: null
    });
    expect(res.body.replacedUserIds).toEqual(['101']);
  });

  it('关联读经用户时，联系人若只在一个受监控 WhatsApp 群内则自动设置统计归属群', async () => {
    const getContactById = jest.fn(async () => ({
      id: 'c-1',
      displayName: '联系人甲',
      pushName: '联系人甲',
      whatsappJids: [{ jid: '8613800000000:17@s.whatsapp.net' }],
      linkedUserIds: []
    }));
    const getUserById = jest.fn(async () => ({
      id: 'u-1',
      name: '读经用户甲',
      whatsapp_contact_id: null,
      primaryGroupId: null
    }));
    const updateContact = jest.fn(async (_id, updates) => ({ id: 'c-1', ...updates }));
    const updateUser = jest.fn(async () => ({}));

    const { app } = createApp({
      getContactById,
      getUserById,
      updateContact,
      updateUser,
      getAutoCheckinConfig: jest.fn(async () => ({
        monitoredGroups: ['read@g.us', 'other@g.us']
      })),
      listGroupMemberSnapshots: jest.fn(async () => [
        {
          groupId: 'read@g.us',
          groupName: '读经',
          members: [{ jid: '8613800000000@s.whatsapp.net' }]
        },
        {
          groupId: 'other@g.us',
          groupName: '其他',
          members: []
        }
      ])
    });

    const res = await request(app)
      .post('/api/contacts/c-1/link-user')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ userId: 'u-1' });

    expect(res.status).toBe(200);
    expect(updateUser).toHaveBeenCalledWith('u-1', expect.objectContaining({
      whatsapp_contact_id: '8613800000000@s.whatsapp.net',
      name: '联系人甲',
      primaryGroupId: 'read@g.us'
    }));
  });

  it('关联读经用户时，多群联系人可按报告来源 WhatsApp 群设置统计归属', async () => {
    const getContactById = jest.fn(async () => ({
      id: 'c-1',
      displayName: '联系人甲',
      whatsappJids: [{ jid: '8613800000000@s.whatsapp.net' }],
      linkedUserIds: []
    }));
    const getUserById = jest.fn(async () => ({
      id: 'u-1',
      name: '读经用户甲',
      primaryGroupId: null
    }));
    const updateUser = jest.fn(async () => ({}));

    const { app } = createApp({
      getContactById,
      getUserById,
      updateContact: jest.fn(async (_id, updates) => ({ id: 'c-1', ...updates })),
      updateUser,
      getAutoCheckinConfig: jest.fn(async () => ({
        monitoredGroups: ['morning@g.us', 'evening@g.us']
      })),
      listGroupMemberSnapshots: jest.fn(async () => [
        { groupId: 'morning@g.us', groupName: '早晨群', members: [{ jid: '8613800000000@s.whatsapp.net' }] },
        { groupId: 'evening@g.us', groupName: '晚上群', members: [{ jid: '8613800000000@s.whatsapp.net' }] }
      ])
    });

    const res = await request(app)
      .post('/api/contacts/c-1/link-user')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ userId: 'u-1', defaultGroupId: 'evening@g.us' });

    expect(res.status).toBe(200);
    expect(updateUser).toHaveBeenCalledWith('u-1', expect.objectContaining({
      primaryGroupId: 'evening@g.us'
    }));
  });

  it('关联 LID 联系人时写入 whatsapp_lid，不覆盖已有手机号 JID', async () => {
    const getContactById = jest.fn(async () => ({
      id: 'c-lid',
      displayName: 'LID 联系人',
      whatsappJids: [{ jid: '1234567890@lid' }],
      linkedUserIds: []
    }));
    const getUserById = jest.fn(async () => ({
      id: 'u-1',
      name: '读经用户甲',
      whatsapp_contact_id: '8613800000000@s.whatsapp.net',
      primaryGroupId: null
    }));
    const updateUser = jest.fn(async () => ({}));

    const { app } = createApp({
      getContactById,
      getUserById,
      updateContact: jest.fn(async (_id, updates) => ({ id: 'c-lid', ...updates })),
      updateUser,
    });

    const res = await request(app)
      .post('/api/contacts/c-lid/link-user')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ userId: 'u-1' });

    expect(res.status).toBe(200);
    expect(updateUser).toHaveBeenCalledWith('u-1', expect.objectContaining({
      name: 'LID 联系人',
      whatsapp_lid: '1234567890@lid',
    }));
    expect(updateUser.mock.calls[0][1]).not.toHaveProperty('whatsapp_contact_id');
  });

  it('关联同时包含手机号 JID 和 LID 的联系人时两个身份都写入用户', async () => {
    const getContactById = jest.fn(async () => ({
      id: 'c-both',
      displayName: '完整联系人',
      phones: [{ number: '8613800000000', isPrimary: true }],
      whatsappJids: [
        { jid: '1234567890@lid' },
        { jid: '8613800000000@s.whatsapp.net' }
      ],
      linkedUserIds: []
    }));
    const getUserById = jest.fn(async () => ({
      id: 'u-1',
      name: '读经用户甲',
      primaryGroupId: null
    }));
    const updateUser = jest.fn(async () => ({}));

    const { app } = createApp({
      getContactById,
      getUserById,
      updateContact: jest.fn(async (_id, updates) => ({ id: 'c-both', ...updates })),
      updateUser,
    });

    const res = await request(app)
      .post('/api/contacts/c-both/link-user')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ userId: 'u-1' });

    expect(res.status).toBe(200);
    expect(updateUser).toHaveBeenCalledWith('u-1', expect.objectContaining({
      whatsapp_contact_id: '8613800000000@s.whatsapp.net',
      whatsapp_lid: '1234567890@lid',
      whatsapp_phone: '8613800000000',
    }));
  });

  it('可先确保 WhatsApp 联系人存在，再通过唯一入口关联读经用户', async () => {
    const contacts = [];
    const users = [{
      id: 'u-1',
      name: '读经用户甲',
      primaryGroupId: null
    }];
    const addContact = jest.fn(async (contact) => {
      const created = { id: `c-${contacts.length + 1}`, ...contact };
      contacts.push(created);
      return created;
    });
    const updateContact = jest.fn(async (contactId, updates) => {
      const index = contacts.findIndex(contact => contact.id === contactId);
      contacts[index] = { ...contacts[index], ...updates };
      return contacts[index];
    });
    const updateUser = jest.fn(async (userId, updates) => {
      const index = users.findIndex(user => user.id === userId);
      users[index] = { ...users[index], ...updates };
      return users[index];
    });

    const { app } = createApp({
      findContactByJid: jest.fn(async jid => contacts.find(contact =>
        (contact.whatsappJids || []).some(item => item.jid === jid)
      ) || null),
      getContactById: jest.fn(async contactId => contacts.find(contact => contact.id === contactId) || null),
      getUserById: jest.fn(async userId => users.find(user => user.id === userId) || null),
      addContact,
      updateContact,
      updateUser,
    });

    const ensureRes = await request(app)
      .post('/api/contacts/ensure-whatsapp-identity')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ whatsappId: '8613900000000@s.whatsapp.net', displayName: '读经用户甲' });

    expect(ensureRes.status).toBe(201);
    expect(ensureRes.body.contact).toEqual(expect.objectContaining({
      id: 'c-1',
      whatsappJids: [expect.objectContaining({ jid: '8613900000000@s.whatsapp.net' })],
    }));

    const linkRes = await request(app)
      .post('/api/contacts/c-1/link-user')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ userId: 'u-1' });

    expect(linkRes.status).toBe(200);
    expect(updateContact).toHaveBeenCalledWith('c-1', { linkedUserIds: ['u-1'] });
    expect(updateUser).toHaveBeenCalledWith('u-1', expect.objectContaining({
      whatsapp_contact_id: '8613900000000@s.whatsapp.net',
      whatsapp_phone: '8613900000000',
    }));
  });

  it('关联成功后会调用注入回调刷新 WhatsApp 内存映射', async () => {
    const onLinkUser = jest.fn(async () => ({ synced: true }));
    const { app } = createApp({
      getContactById: jest.fn(async () => ({
        id: 'c-1',
        displayName: '联系人甲',
        whatsappJids: [{ jid: '8613800000000@s.whatsapp.net' }],
        linkedUserIds: []
      })),
      getUserById: jest.fn(async () => ({ id: 'u-1', name: '用户甲' })),
      updateContact: jest.fn(async (_id, updates) => ({ id: 'c-1', ...updates })),
      updateUser: jest.fn(async (_id, updates) => ({ id: 'u-1', ...updates })),
    }, { onLinkUser });

    const res = await request(app)
      .post('/api/contacts/c-1/link-user')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ userId: 'u-1' });

    expect(res.status).toBe(200);
    expect(onLinkUser).toHaveBeenCalledWith(expect.objectContaining({
      user: expect.objectContaining({ id: 'u-1' }),
      contact: expect.objectContaining({ linkedUserIds: ['u-1'] }),
    }));
    expect(res.body.mappingSync).toEqual({ synced: true });
  });
});

describe('DELETE /api/contacts/:id/link-user', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('统一按字符串处理 mixed userId 并成功解绑', async () => {
    const getContactById = jest.fn(async () => ({
      id: 'c-1',
      linkedUserIds: [101, '202']
    }));
    const updateContact = jest.fn(async (_id, updates) => ({ id: 'c-1', ...updates }));
    const updateUser = jest.fn(async () => ({}));

    const { app } = createApp({
      getContactById,
      updateContact,
      updateUser
    });

    const res = await request(app)
      .delete('/api/contacts/c-1/link-user')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ userId: '101' });

    expect(res.status).toBe(200);
    expect(updateContact).toHaveBeenCalledWith('c-1', { linkedUserIds: ['202'] });
    expect(updateUser).toHaveBeenCalledWith('101', {
      whatsapp_contact_id: null,
      whatsapp_lid: null,
      whatsapp_phone: null
    });
  });

  it('解绑成功后会调用注入回调清理 WhatsApp 内存映射', async () => {
    const onUnlinkUser = jest.fn(async () => ({ synced: true }));
    const { app } = createApp({
      getContactById: jest.fn(async () => ({
        id: 'c-1',
        whatsappJids: [{ jid: '8613800000000@s.whatsapp.net' }],
        linkedUserIds: ['u-1']
      })),
      getUserById: jest.fn(async () => ({
        id: 'u-1',
        whatsapp_contact_id: '8613800000000@s.whatsapp.net',
        whatsapp_phone: '8613800000000',
      })),
      updateContact: jest.fn(async (_id, updates) => ({ id: 'c-1', ...updates })),
      updateUser: jest.fn(async (_id, updates) => ({ id: 'u-1', ...updates })),
    }, { onUnlinkUser });

    const res = await request(app)
      .delete('/api/contacts/c-1/link-user')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ userId: 'u-1' });

    expect(res.status).toBe(200);
    expect(onUnlinkUser).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u-1' }));
    expect(res.body.mappingSync).toEqual({ synced: true });
  });
});

describe('POST /api/contacts/:id/merge', () => {
  beforeEach(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
    await resetContactProfileStore();
  });

  afterEach(async () => {
    await resetContactProfileStore();
  });

  it('合并同名联系人时保留读经绑定并迁移详情资料', async () => {
    let contacts = [
      {
        id: 'c-linked',
        displayName: '75600081461475',
        pushName: '林宏',
        phones: [{ number: '75600081461475', label: 'WhatsApp ID', isPrimary: true }],
        whatsappJids: [{ jid: '75600081461475@lid' }],
        linkedUserIds: ['u-lin'],
        archiveStatus: 'active',
        directoryVisibility: 'full',
        directoryGroupIds: [],
      },
      {
        id: 'c-sheet',
        displayName: '林宏',
        phones: [{ number: '96119621', label: '手机', isPrimary: true }],
        whatsappJids: [],
        tags: ['announcement_group'],
        linkedUserIds: [],
        archiveStatus: 'active',
        directoryVisibility: 'full',
        directoryGroupIds: ['Bukit Merah'],
      }
    ];
    const { app } = createApp({
      getContactById: jest.fn(async (id) => contacts.find(item => item.id === id) || null),
      readContacts: jest.fn(async () => ({ contacts })),
      updateContact: jest.fn(async (id, updates) => {
        const index = contacts.findIndex(item => item.id === id);
        contacts[index] = { ...contacts[index], ...updates };
        return contacts[index];
      }),
      deleteContact: jest.fn(async (id) => {
        contacts = contacts.filter(item => item.id !== id);
        return { success: true };
      }),
    });
    const token = createToken('assistant');
    await request(app)
      .put('/api/contacts/c-sheet/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({ englishName: 'Lin Hong', email: 'sgcnlin@gmail.com', homeAddress: '129 Bukit Merah View' });

    const res = await request(app)
      .post('/api/contacts/c-linked/merge')
      .set('Authorization', `Bearer ${token}`)
      .send({ sourceId: 'c-sheet' });

    expect(res.status).toBe(200);
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toEqual(expect.objectContaining({
      id: 'c-linked',
      displayName: '林宏',
      linkedUserIds: ['u-lin'],
      directoryGroupIds: ['Bukit Merah'],
    }));
    expect(contacts[0].phones.map(item => item.number)).toEqual(['75600081461475', '96119621']);

    const profiles = await readProfiles();
    expect(profiles.profiles['c-linked']).toEqual(expect.objectContaining({
      englishName: 'Lin Hong',
      email: 'sgcnlin@gmail.com',
      homeAddress: '129 Bukit Merah View',
    }));
    expect(profiles.profiles['c-sheet']).toBeUndefined();
  });
});

describe('联系人详情 API', () => {
  beforeEach(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
    await resetContactProfileStore();
  });

  afterEach(async () => {
    await resetContactProfileStore();
  });

  it('保存并读取联系人详情', async () => {
    const { app } = createApp({
      getContactById: jest.fn(async (id) => ({ id, displayName: '林宏' })),
      readContacts: jest.fn(async () => ({ contacts: [{ id: 'lin-hong', displayName: '林宏' }] }))
    });

    const saveRes = await request(app)
      .put('/api/contacts/lin-hong/profile')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({
        gender: 'male',
        homeAddress: '新加坡示例地址',
        email: 'linhong@example.com',
        baptized: true,
        baptizedLocation: '新加坡聚会所',
        faithCategory: 'believer',
        churchMinistry: '服事协调',
        churchStatus: 'in_church',
        birthDate: '1980-02-03',
        attendanceStartDate: '2024-01-15'
      });

    expect(saveRes.status).toBe(200);
    expect(saveRes.body.profile).toEqual(expect.objectContaining({
      contactId: 'lin-hong',
      gender: 'male',
      birthDate: '1980-02-03',
      email: 'linhong@example.com',
      churchStatus: 'in_church'
    }));

    const getRes = await request(app)
      .get('/api/contacts/lin-hong/profile')
      .set('Authorization', `Bearer ${createToken('assistant')}`);

    expect(getRes.status).toBe(200);
    expect(getRes.body.profile.email).toBe('linhong@example.com');
  });

  it('新增关系并返回派生母子关系', async () => {
    const contacts = [
      { id: 'lin-hong', displayName: '林宏' },
      { id: 'lin-fang', displayName: '林芳' },
      { id: 'lin-aojie', displayName: '林傲杰' }
    ];
    const { app } = createApp({
      getContactById: jest.fn(async (id) => contacts.find(item => item.id === id) || null),
      readContacts: jest.fn(async () => ({ contacts }))
    });
    const token = createToken('assistant');

    await request(app).put('/api/contacts/lin-hong/profile').set('Authorization', `Bearer ${token}`).send({ gender: 'male' });
    await request(app).put('/api/contacts/lin-fang/profile').set('Authorization', `Bearer ${token}`).send({ gender: 'female' });
    await request(app).put('/api/contacts/lin-aojie/profile').set('Authorization', `Bearer ${token}`).send({ gender: 'male' });

    const spouseRes = await request(app)
      .post('/api/contacts/lin-hong/relationships')
      .set('Authorization', `Bearer ${token}`)
      .send({ type: 'spouse', relatedContactId: 'lin-fang' });
    expect(spouseRes.status).toBe(201);

    const parentRes = await request(app)
      .post('/api/contacts/lin-hong/relationships')
      .set('Authorization', `Bearer ${token}`)
      .send({ type: 'parent', relatedContactId: 'lin-aojie' });
    expect(parentRes.status).toBe(201);

    const linFang = await request(app)
      .get('/api/contacts/lin-fang/profile')
      .set('Authorization', `Bearer ${token}`);
    expect(linFang.body.relationships).toEqual(expect.arrayContaining([
      expect.objectContaining({
        relatedContactId: 'lin-hong',
        label: '配偶',
        derived: false
      }),
      expect.objectContaining({
        relatedContactId: 'lin-aojie',
        label: '儿子',
        derived: true,
        source: 'spouse_of_parent'
      })
    ]));
  });

  it('上传、读取和删除联系人照片', async () => {
    const { app } = createApp({
      getContactById: jest.fn(async (id) => ({ id, displayName: '林宏' })),
      readContacts: jest.fn(async () => ({ contacts: [{ id: 'lin-hong', displayName: '林宏' }] }))
    });
    const token = createToken('assistant');
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

    const uploadRes = await request(app)
      .post('/api/contacts/lin-hong/photo')
      .set('Authorization', `Bearer ${token}`)
      .set('Content-Type', 'image/png')
      .send(png);
    expect(uploadRes.status).toBe(200);
    expect(uploadRes.body.photo).toEqual(expect.objectContaining({ fileName: 'lin-hong.png', mimeType: 'image/png' }));

    const getRes = await request(app)
      .get('/api/contacts/lin-hong/photo')
      .set('Authorization', `Bearer ${token}`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers['content-type']).toContain('image/png');

    const deleteRes = await request(app)
      .delete('/api/contacts/lin-hong/photo')
      .set('Authorization', `Bearer ${token}`);
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body.photo.fileName).toBeNull();
  });
});

describe('联系人 Excel 导入导出 API', () => {
  beforeEach(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
    await resetContactProfileStore();
  });

  afterEach(async () => {
    await resetContactProfileStore();
  });

  it('导入 Asiawide 表格格式并按手机号合并联系人与详情', async () => {
    const store = { contacts: [], tags: [] };
    const { app } = createApp({
      readContacts: jest.fn(async () => store),
      writeContacts: jest.fn(async (next) => {
        store.contacts = next.contacts;
        store.tags = next.tags || [];
      }),
      getContactById: jest.fn(async (id) => store.contacts.find(item => item.id === id) || null),
    });
    const workbook = writeWorkbookRows([
      ['', 'Name', '姓名', 'Birth Year', 'Phone Number', 'Announcement Group', 'Chat Group', 'Email', 'District', 'Address'],
      ['A', 'Ang, James', '洪雅各', '1980', '9.6352645E7', 'Y', 'Y', 'james@example.com', 'Simei', 'Blk 1'],
      ['x', 'Old Friend (stopped attending)', '旧友', '', '8.1234567E7', '', '', '', 'NUS', ''],
    ]);

    const res = await request(app)
      .post('/api/contacts/spreadsheet/import')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .send(workbook);

    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ created: 2, updated: 0, total: 2 }));
    expect(store.contacts).toHaveLength(2);
    expect(store.contacts[0]).toEqual(expect.objectContaining({
      displayName: '洪雅各',
      archiveStatus: 'active',
      directoryGroupIds: ['Simei'],
      phones: [{ number: '96352645', label: '手机', isPrimary: true }],
      tags: ['announcement_group', 'chat_group'],
    }));
    expect(store.contacts[1]).toEqual(expect.objectContaining({
      displayName: '旧友',
      archiveStatus: 'archived',
    }));

    const profiles = await readProfiles();
    expect(profiles.profiles[store.contacts[0].id]).toEqual(expect.objectContaining({
      englishName: 'Ang, James',
      email: 'james@example.com',
      homeAddress: 'Blk 1',
    }));
  });

  it('导入时按已有联系人 pushName 合并，并补齐 email、区域和地址', async () => {
    const store = {
      contacts: [{
        id: 'c-linked',
        displayName: '75600081461475',
        pushName: '林宏',
        phones: [{ number: '75600081461475', label: 'WhatsApp ID', isPrimary: true }],
        whatsappJids: [{ jid: '75600081461475@lid' }],
        linkedUserIds: ['u-lin'],
        archiveStatus: 'active',
        directoryVisibility: 'full',
        directoryGroupIds: [],
      }],
      tags: []
    };
    const { app } = createApp({
      readContacts: jest.fn(async () => store),
      writeContacts: jest.fn(async (next) => {
        store.contacts = next.contacts;
        store.tags = next.tags || [];
      }),
      getContactById: jest.fn(async (id) => store.contacts.find(item => item.id === id) || null),
    });
    const workbook = writeWorkbookRows([
      ['', 'Name', '姓名', 'Birth Year', 'Phone Number', 'Announcement Group', 'Chat Group', 'Email', 'District', 'Address'],
      ['', 'Lin Hong', '林宏', '', '96119621', 'Y', 'Y', 'sgcnlin@gmail.com', 'Bukit Merah', '129 Bukit Merah View'],
    ]);

    const res = await request(app)
      .post('/api/contacts/spreadsheet/import')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .send(workbook);

    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ created: 0, updated: 1, total: 1 }));
    expect(store.contacts).toHaveLength(1);
    expect(store.contacts[0]).toEqual(expect.objectContaining({
      id: 'c-linked',
      displayName: '林宏',
      linkedUserIds: ['u-lin'],
      directoryGroupIds: ['Bukit Merah'],
    }));
    expect(store.contacts[0].phones.map(item => item.number)).toEqual(['75600081461475', '96119621']);

    const profiles = await readProfiles();
    expect(profiles.profiles['c-linked']).toEqual(expect.objectContaining({
      englishName: 'Lin Hong',
      email: 'sgcnlin@gmail.com',
      homeAddress: '129 Bukit Merah View',
    }));
  });

  it('导入联系人写入失败时回滚详情资料', async () => {
    const store = { contacts: [], tags: [] };
    const { app } = createApp({
      readContacts: jest.fn(async () => store),
      writeContacts: jest.fn(async () => {
        throw new Error('contacts write failed');
      }),
    });
    const workbook = writeWorkbookRows([
      ['', 'Name', '姓名', 'Phone Number', 'Email'],
      ['', 'Grace Tan', '陈恩', '91234567', 'grace@example.com'],
    ]);

    const res = await request(app)
      .post('/api/contacts/spreadsheet/import')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .send(workbook);

    expect(res.status).toBe(400);
    expect(res.body.message).toContain('contacts write failed');
    const profiles = await readProfiles();
    expect(profiles.profiles).toEqual({});
  });

  it('拒绝超过单次上限的联系人表格', async () => {
    const store = { contacts: [], tags: [] };
    const writeContacts = jest.fn(async (next) => {
      store.contacts = next.contacts;
    });
    const { app } = createApp({
      readContacts: jest.fn(async () => store),
      writeContacts,
    });
    const rows = [
      ['', 'Name', 'Phone Number'],
      ...Array.from({ length: MAX_CONTACT_IMPORT_ROWS + 1 }, (_item, index) => [
        '',
        `Person ${index}`,
        `9${String(index).padStart(7, '0')}`,
      ]),
    ];
    const workbook = writeWorkbookRows(rows);

    const res = await request(app)
      .post('/api/contacts/spreadsheet/import')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .send(workbook);

    expect(res.status).toBe(400);
    expect(res.body.message).toContain(`不能超过 ${MAX_CONTACT_IMPORT_ROWS}`);
    expect(writeContacts).not.toHaveBeenCalled();
  });

  it('导出当前联系人为可再次读取的 XLSX', async () => {
    const contacts = [{
      id: 'c-1',
      displayName: '林弟兄',
      phones: [
        { number: '6590000000', label: '手机', isPrimary: true },
        { number: '6561234567', label: '住宅', isPrimary: false },
      ],
      tags: ['announcement_group'],
      note: '出生年份：1988',
      archiveStatus: 'active',
      directoryGroupIds: ['东区'],
    }];
    const { app } = createApp({
      readContacts: jest.fn(async () => ({ contacts, tags: [] })),
      getContactById: jest.fn(async (id) => contacts.find(item => item.id === id) || null),
    });
    await request(app)
      .put('/api/contacts/c-1/profile')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .send({ englishName: 'Andrew Lin', email: 'andrew@example.com', homeAddress: 'Tampines' });

    const res = await request(app)
      .get('/api/contacts/spreadsheet/export')
      .set('Authorization', `Bearer ${createToken('assistant')}`)
      .buffer(true)
      .parse(parseBinaryResponse);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml.sheet');
    const rows = readFirstSheetRows(res.body);
    expect(rows[0]).toContain('Phone Number');
    expect(rows[1]).toEqual(expect.arrayContaining([
      'Andrew Lin',
      '林弟兄',
      '1988',
      '6590000000',
      '6561234567',
      'andrew@example.com',
      '东区',
      'Tampines',
    ]));
  });
});

describe('simple ZIP 边界保护', () => {
  it('拒绝超过 entry 数上限的 ZIP', () => {
    const zip = buildZip({
      'one.txt': '1',
      'two.txt': '2',
      'three.txt': '3',
    });

    expect(() => readZipEntries(zip, { limits: { maxEntries: 2 } })).toThrow(/entry 数/);
  });

  it('拒绝异常压缩比的 entry', () => {
    const zip = buildZip({ 'bomb.txt': 'a'.repeat(20 * 1024) });

    expect(() => readZipEntries(zip, {
      limits: {
        maxEntries: 4,
        maxCompressedBytes: 1024 * 1024,
        maxEntryBytes: 1024 * 1024,
        maxTotalBytes: 1024 * 1024,
        maxCompressionRatio: 1,
      },
    })).toThrow(/压缩比/);
  });
});

describe('联系人名册只读 API', () => {
  beforeEach(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
    await resetContactProfileStore();
  });

  afterEach(async () => {
    await resetContactProfileStore();
  });

  it('directory_public 可读联系人详情投影且不能调用联系人写接口', async () => {
    const contacts = [
      {
        id: 'c-public',
        displayName: '公开联系人',
        phones: [
          { number: '6590000000', label: '手机', isPrimary: true },
          { number: '6561234567', label: '住宅电话' }
        ],
        whatsappJids: [{ jid: '222299051569235@g.us' }],
        linkedUserIds: ['u-1'],
        archiveStatus: 'active',
        directoryVisibility: 'public',
        directoryGroupIds: ['小组A'],
        directoryNote: '内部备注'
      },
      {
        id: 'c-full-only',
        displayName: '完整权限联系人',
        archiveStatus: 'active',
        directoryVisibility: 'full',
        directoryGroupIds: ['小组A']
      },
      {
        id: 'c-hidden',
        displayName: '隐藏联系人',
        archiveStatus: 'active',
        directoryVisibility: 'hidden',
        directoryGroupIds: []
      }
    ];
    const { app } = createApp({
      readContacts: jest.fn(async () => ({ contacts })),
      getContactById: jest.fn(async (id) => contacts.find(item => item.id === id) || null),
      updateContact: jest.fn(async () => ({ id: 'c-public' }))
    });
    const assistantToken = createToken('assistant');
    await request(app)
      .put('/api/contacts/c-public/profile')
      .set('Authorization', `Bearer ${assistantToken}`)
      .send({
        faithCategory: 'believer',
        churchStatus: 'in_church',
        homeAddress: '敏感地址',
        englishName: 'Public Contact',
        birthDate: '1980-02-03',
        email: 'public@example.com',
        churchMinistry: '服事'
      });

    const token = createToken('directory_public');
    const res = await request(app)
      .get('/api/directory/contacts')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.access).toBe('public');
    expect(res.body.contacts).toHaveLength(1);
    expect(res.body.contacts[0]).toEqual(expect.objectContaining({
      id: 'c-public',
      displayName: '公开联系人',
      faithCategory: 'believer',
      churchStatus: 'in_church',
      directoryGroupIds: ['小组A'],
    }));
    expect(res.body.contacts[0]).not.toHaveProperty('whatsapp');
    expect(res.body.contacts[0]).not.toHaveProperty('homePhone');
    expect(res.body.contacts[0]).not.toHaveProperty('homeAddress');
    expect(res.body.contacts[0]).not.toHaveProperty('englishName');
    expect(res.body.contacts[0]).not.toHaveProperty('birthDate');
    expect(res.body.contacts[0]).not.toHaveProperty('email');
    expect(res.body.contacts[0]).not.toHaveProperty('churchMinistry');
    expect(res.body.contacts[0]).not.toHaveProperty('relationships');
    expect(res.body.contacts[0]).not.toHaveProperty('phones');
    expect(res.body.contacts[0]).not.toHaveProperty('whatsappJids');
    expect(res.body.contacts[0]).not.toHaveProperty('linkedUserIds');
    expect(res.body.contacts[0]).not.toHaveProperty('directoryNote');

    const detailRes = await request(app)
      .get('/api/directory/contacts/c-public')
      .set('Authorization', `Bearer ${token}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.contact).not.toHaveProperty('email');
    expect(detailRes.body.contact).not.toHaveProperty('homeAddress');
    expect(detailRes.body.contact).not.toHaveProperty('birthDate');
    expect(detailRes.body.contact).not.toHaveProperty('relationships');

    const fullOnlyRes = await request(app)
      .get('/api/directory/contacts/c-full-only')
      .set('Authorization', `Bearer ${token}`);
    expect(fullOnlyRes.status).toBe(404);

    const writeRes = await request(app)
      .put('/api/contacts/c-public')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: '不应成功' });
    expect(writeRes.status).toBe(403);

    const directoryWriteRes = await request(app)
      .put('/api/directory/contacts/c-public')
      .set('Authorization', `Bearer ${token}`)
      .send({ profile: { email: 'public-edit@example.com' } });
    expect(directoryWriteRes.status).toBe(403);

    const relationshipWriteRes = await request(app)
      .post('/api/directory/contacts/c-public/relationships')
      .set('Authorization', `Bearer ${token}`)
      .send({ type: 'spouse', relatedContactId: 'c-hidden' });
    expect(relationshipWriteRes.status).toBe(403);
  });

  it('directory_full 可编辑联系人名册字段但仍只限联系人模块', async () => {
    let contacts = [
      {
        id: 'c-edit',
        displayName: '可编辑联系人',
        phones: [{ number: '222299051569235', label: 'WhatsApp ID', isPrimary: true }],
        archiveStatus: 'active',
        directoryVisibility: 'full',
        directoryGroupIds: []
      },
      {
        id: 'c-spouse',
        displayName: '配偶联系人',
        archiveStatus: 'active',
        directoryVisibility: 'full',
        directoryGroupIds: []
      }
    ];
    const { app } = createApp({
      readContacts: jest.fn(async () => ({ contacts })),
      getContactById: jest.fn(async (id) => contacts.find(item => item.id === id) || null),
      updateContact: jest.fn(async (id, updates) => {
        const index = contacts.findIndex(item => item.id === id);
        contacts[index] = { ...contacts[index], ...updates };
        return contacts[index];
      })
    });
    const token = createToken('directory_full');

    const res = await request(app)
      .put('/api/directory/contacts/c-edit')
      .set('Authorization', `Bearer ${token}`)
      .send({
        whatsapp: '96119621',
        homePhone: '6561234567',
        directoryGroupIds: 'Bukit Merah, 同工',
        profile: {
          englishName: 'Lin Hong',
          birthDate: '1980-02-03',
          email: 'sgcnlin@gmail.com',
          homeAddress: '129 Bukit Merah View',
          faithCategory: 'believer',
          churchStatus: 'in_church'
        }
      });

    expect(res.status).toBe(200);
    expect(res.body.access).toBe('editor');
    expect(res.body.contact).toEqual(expect.objectContaining({
      whatsapp: '96119621',
      homePhone: '6561234567',
      englishName: 'Lin Hong',
      birthDate: '1980-02-03',
      email: 'sgcnlin@gmail.com',
      homeAddress: '129 Bukit Merah View',
      faithCategory: 'believer',
      churchStatus: 'in_church',
      directoryGroupIds: ['Bukit Merah', '同工']
    }));
    expect(contacts[0].phones).toEqual([
      { number: '222299051569235', label: 'WhatsApp ID', isPrimary: true },
      { number: '96119621', label: '手机', isPrimary: true },
      { number: '6561234567', label: '住宅', isPrimary: false }
    ]);

    const relationshipRes = await request(app)
      .post('/api/directory/contacts/c-edit/relationships')
      .set('Authorization', `Bearer ${token}`)
      .send({ type: 'spouse', relatedContactId: 'c-spouse' });
    expect(relationshipRes.status).toBe(201);

    const detailRes = await request(app)
      .get('/api/directory/contacts/c-edit')
      .set('Authorization', `Bearer ${token}`);
    expect(detailRes.body.contact.relationships).toEqual([
      expect.objectContaining({
        relatedContactId: 'c-spouse',
        relatedContactName: '配偶联系人',
        label: '配偶'
      })
    ]);
  });

  it('directory_full 可读完整投影但归档和隐藏联系人不可见', async () => {
    const contacts = [
      {
        id: 'c-full',
        displayName: '完整联系人',
        archiveStatus: 'active',
        directoryVisibility: 'full',
        directoryGroupIds: ['同工']
      },
      {
        id: 'c-archived',
        displayName: '归档联系人',
        archiveStatus: 'archived',
        directoryVisibility: 'full',
        directoryGroupIds: ['同工']
      },
      {
        id: 'c-hidden',
        displayName: '隐藏联系人',
        archiveStatus: 'active',
        directoryVisibility: 'hidden',
        directoryGroupIds: ['同工']
      }
    ];
    const { app } = createApp({
      readContacts: jest.fn(async () => ({ contacts })),
      getContactById: jest.fn(async (id) => contacts.find(item => item.id === id) || null)
    });
    const assistantToken = createToken('assistant');
    await request(app)
      .put('/api/contacts/c-full/profile')
      .set('Authorization', `Bearer ${assistantToken}`)
      .send({ email: 'full@example.com', homeAddress: '完整地址', churchMinistry: '探访' });

    const token = createToken('directory_full');
    const res = await request(app)
      .get('/api/directory/contacts?groupId=%E5%90%8C%E5%B7%A5')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.access).toBe('editor');
    expect(res.body.contacts).toHaveLength(1);
    expect(res.body.contacts[0]).toEqual(expect.objectContaining({
      id: 'c-full',
      email: 'full@example.com',
      homeAddress: '完整地址',
      churchMinistry: '探访'
    }));
    expect(res.body.contacts[0]).not.toHaveProperty('whatsappJids');

    const archivedRes = await request(app)
      .get('/api/directory/contacts/c-archived')
      .set('Authorization', `Bearer ${token}`);
    expect(archivedRes.status).toBe(404);

    const hiddenRes = await request(app)
      .get('/api/directory/contacts/c-hidden')
      .set('Authorization', `Bearer ${token}`);
    expect(hiddenRes.status).toBe(404);
  });
});
