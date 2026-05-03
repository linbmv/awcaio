import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import cors from 'cors';

import { buildContactsRouter } from '../../../backend/routes/contacts.js';
import { signTokens } from '../../../backend/auth/jwt.js';

function createToken(role = 'assistant') {
  const { accessToken } = signTokens({ role, method: 'test', issuedAt: Date.now() });
  return accessToken;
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
    readContacts: jest.fn(async () => ({ contacts: [] })),
    getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [] })),
    listGroupMemberSnapshots: jest.fn(async () => []),
    findContactByPhone: jest.fn(async () => null),
    ...dbOverrides
  };

  app.use('/api/contacts', buildContactsRouter({
    db,
    getWhatsAppContacts: jest.fn(async () => []),
    getPushNameCache: jest.fn(async () => new Map()),
    ...routerOverrides
  }));

  app.use((error, req, res, next) => {
    res.status(error?.statusCode || 500).json({
      error: error?.message || '内部错误',
      code: error?.code
    });
  });

  return { app, db };
}

describe('GET /api/contacts', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
  });

  it('按手机号推断自动添加读经用户，允许前端编辑统计群组', async () => {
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
    expect(res.body.contacts[0]).toEqual(expect.objectContaining({
      id: 'c-grace',
      linkedUserIds: ['u-grace']
    }));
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
      ]
    });
  });

  it('linkable-users 按手机号标记自动用户的联系人名称', async () => {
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
    expect(res.body.users).toEqual([
      expect.objectContaining({
        id: 'u-grace',
        linkedJid: '6593904568@s.whatsapp.net',
        linkedContactName: 'Grace',
        primaryGroupId: null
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

describe('POST /api/contacts/sync', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
    process.env.ADMIN_SECRET = 'Admin@Secret456!';
    process.env.APP_PASSWORD = 'Admin@Pass123!';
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
      whatsapp_contact_id: null,
      whatsapp_phone: null
    });
    expect(res.body.replacedUserIds).toEqual(['101']);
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
      whatsapp_phone: null
    });
  });
});
