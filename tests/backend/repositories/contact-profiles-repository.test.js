import fs from 'node:fs/promises';
import path from 'node:path';

process.env.AWCAIO_RUNTIME_DB = path.join(process.cwd(), 'tests', 'data', 'contact-profiles-runtime.db');
process.env.DATA_DIR = path.join(process.cwd(), 'tests', 'data');

let repository;
let runtimeDbModule;

const contacts = [
  { id: 'lin-hong', displayName: '林宏' },
  { id: 'lin-fang', displayName: '林芳' },
  { id: 'lin-aojie', displayName: '林傲杰' },
];

async function loadRuntimeDbModule() {
  if (!runtimeDbModule) {
    runtimeDbModule = await import('../../../backend/runtime-db.js');
  }
  return runtimeDbModule;
}

async function loadRepository() {
  if (!repository) {
    repository = await import('../../../backend/repositories/contact-profiles-repository.js');
  }
  return repository;
}

async function resetStore() {
  const repo = await loadRepository();
  const runtimeDb = await loadRuntimeDbModule();
  await runtimeDb.closeRuntimeDb();
  await fs.rm(process.env.AWCAIO_RUNTIME_DB, { force: true });
  await fs.rm(`${process.env.AWCAIO_RUNTIME_DB}-wal`, { force: true });
  await fs.rm(`${process.env.AWCAIO_RUNTIME_DB}-shm`, { force: true });
  await fs.rm(repo.CONTACT_PROFILES_FILE, { force: true });
  await fs.rm(repo.CONTACT_PHOTOS_DIR, { recursive: true, force: true });
}

beforeEach(async () => {
  await resetStore();
});

afterAll(async () => {
  await resetStore();
});

describe('contact-profiles-repository', () => {
  it('创建并更新联系人详情字段到 SQLite', async () => {
    const repo = await loadRepository();
    const profile = await repo.upsertProfile('lin-hong', {
      gender: 'male',
      homeAddress: '新加坡示例地址',
      email: 'linhong@example.com',
      baptized: true,
      baptizedLocation: '新加坡聚会所',
      faithCategory: 'believer',
      churchMinistry: '服事协调',
      churchStatus: 'in_church',
      attendanceStartDate: '2024-01-15',
    });

    expect(profile).toEqual(expect.objectContaining({
      contactId: 'lin-hong',
      gender: 'male',
      homeAddress: '新加坡示例地址',
      email: 'linhong@example.com',
      baptized: true,
      baptizedLocation: '新加坡聚会所',
      faithCategory: 'believer',
      churchMinistry: '服事协调',
      churchStatus: 'in_church',
      attendanceStartDate: '2024-01-15',
    }));

    const { getRuntimeDb } = await loadRuntimeDbModule();
    const runtimeDb = await getRuntimeDb();
    const row = runtimeDb.prepare('SELECT email, baptized, faith_category, baptized_location, attendance_start_date FROM contact_profiles WHERE contact_id = ?').get('lin-hong');
    expect(row).toEqual({
      email: 'linhong@example.com',
      baptized: 1,
      faith_category: 'believer',
      baptized_location: '新加坡聚会所',
      attendance_start_date: '2024-01-15',
    });

    const saved = await repo.getProfile('lin-hong');
    expect(saved.email).toBe('linhong@example.com');
  });

  it('遗留 brother/sister 自动映射为 believer', async () => {
    const repo = await loadRepository();
    const profile = await repo.upsertProfile('lin-hong', { faithCategory: 'brother' });
    expect(profile.faithCategory).toBe('believer');
    const profile2 = await repo.upsertProfile('lin-fang', { faithCategory: 'sister' });
    expect(profile2.faithCategory).toBe('believer');
  });

  it('拒绝无效邮箱和枚举值', async () => {
    const repo = await loadRepository();
    await expect(repo.upsertProfile('lin-hong', { email: 'bad-email' })).rejects.toThrow('email 格式不正确');
    await expect(repo.upsertProfile('lin-hong', { gender: 'other' })).rejects.toThrow('gender 不是有效值');
  });

  it('推导配偶与父子产生的母子关系', async () => {
    const repo = await loadRepository();
    await repo.upsertProfile('lin-hong', { gender: 'male' });
    await repo.upsertProfile('lin-fang', { gender: 'female' });
    await repo.upsertProfile('lin-aojie', { gender: 'male' });

    await repo.addRelationship('lin-hong', { type: 'spouse', relatedContactId: 'lin-fang' }, contacts);
    await repo.addRelationship('lin-hong', { type: 'parent', relatedContactId: 'lin-aojie' }, contacts);

    const { getRuntimeDb } = await loadRuntimeDbModule();
    const runtimeDb = await getRuntimeDb();
    const count = runtimeDb.prepare('SELECT COUNT(*) as count FROM contact_relationships').get();
    expect(count.count).toBe(2);

    const linFang = await repo.getContactProfileBundle('lin-fang', contacts);
    expect(linFang.relationships).toEqual(expect.arrayContaining([
      expect.objectContaining({
        relatedContactId: 'lin-aojie',
        label: '儿子',
        derived: true,
        source: 'spouse_of_parent',
      })
    ]));

    const linAojie = await repo.getContactProfileBundle('lin-aojie', contacts);
    expect(linAojie.relationships).toEqual(expect.arrayContaining([
      expect.objectContaining({
        relatedContactId: 'lin-fang',
        label: '母亲',
        derived: true,
        source: 'spouse_of_parent',
      })
    ]));
  });

  it('禁止重复关系、自关联和父子循环', async () => {
    const repo = await loadRepository();
    await repo.addRelationship('lin-hong', { type: 'parent', relatedContactId: 'lin-fang' }, contacts);
    await expect(repo.addRelationship('lin-hong', { type: 'parent', relatedContactId: 'lin-fang' }, contacts)).rejects.toThrow('关系已存在');
    await expect(repo.addRelationship('lin-hong', { type: 'spouse', relatedContactId: 'lin-hong' }, contacts)).rejects.toThrow('不能关联联系人自身');
    await repo.addRelationship('lin-fang', { type: 'parent', relatedContactId: 'lin-aojie' }, contacts);
    await expect(repo.addRelationship('lin-aojie', { type: 'parent', relatedContactId: 'lin-hong' }, contacts)).rejects.toThrow('父母子女关系不能形成循环');
  });

  it('保存、读取和删除联系人照片，元数据写入 SQLite', async () => {
    const repo = await loadRepository();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const metadata = await repo.saveContactPhoto('lin-hong', png, 'image/png');
    expect(metadata).toEqual(expect.objectContaining({
      fileName: 'lin-hong.png',
      mimeType: 'image/png',
      size: png.length,
    }));

    const { getRuntimeDb } = await loadRuntimeDbModule();
    const runtimeDb = await getRuntimeDb();
    const row = runtimeDb.prepare('SELECT photo_file_name, photo_mime_type, photo_size FROM contact_profiles WHERE contact_id = ?').get('lin-hong');
    expect(row).toEqual({ photo_file_name: 'lin-hong.png', photo_mime_type: 'image/png', photo_size: png.length });

    const photo = await repo.getContactPhoto('lin-hong');
    expect(photo.mimeType).toBe('image/png');
    expect(photo.buffer.equals(png)).toBe(true);

    await repo.deleteContactPhoto('lin-hong');
    expect(await repo.getContactPhoto('lin-hong')).toBeNull();
  });

  it('拒绝内容与格式不匹配的照片', async () => {
    const repo = await loadRepository();
    const fake = Buffer.from('not-a-png');
    await expect(repo.saveContactPhoto('lin-hong', fake, 'image/png')).rejects.toThrow('照片内容与格式不匹配');
  });

  it('保持空存储结构稳定', async () => {
    const repo = await loadRepository();
    await repo.writeProfiles({ profiles: {}, relationships: [] });
    const data = await repo.readProfiles();
    expect(data).toEqual({ schemaVersion: 1, profiles: {}, relationships: [] });
    expect(path.basename(repo.CONTACT_PROFILES_FILE)).toBe('contact-profiles.json');
  });

  it('从旧 JSON 迁入 SQLite 且重复读取不重复插入关系', async () => {
    const repo = await loadRepository();
    const runtimeDbModule = await loadRuntimeDbModule();
    await runtimeDbModule.closeRuntimeDb();
    await fs.rm(process.env.AWCAIO_RUNTIME_DB, { force: true });
    await fs.mkdir(path.dirname(repo.CONTACT_PROFILES_FILE), { recursive: true });
    await fs.writeFile(repo.CONTACT_PROFILES_FILE, JSON.stringify({
      schemaVersion: 1,
      profiles: {
        'lin-hong': {
          contactId: 'lin-hong',
          gender: 'male',
          homeAddress: '',
          email: 'linhong@example.com',
          baptized: true,
          faithCategory: 'brother',
          churchMinistry: '',
          churchStatus: 'in_church',
          photo: { fileName: null, mimeType: null, size: 0, updatedAt: null },
          createdAt: '2026-05-13T00:00:00.000Z',
          updatedAt: '2026-05-13T00:00:00.000Z'
        }
      },
      relationships: [
        {
          id: 'rel-json',
          type: 'spouse',
          contactIdA: 'lin-hong',
          contactIdB: 'lin-fang',
          createdAt: '2026-05-13T00:00:00.000Z',
          updatedAt: '2026-05-13T00:00:00.000Z'
        }
      ]
    }), 'utf8');

    const first = await repo.readProfiles();
    const second = await repo.readProfiles();
    expect(first.profiles['lin-hong'].email).toBe('linhong@example.com');
    expect(second.relationships.filter(item => item.id === 'rel-json')).toHaveLength(1);

    const { getRuntimeDb } = await loadRuntimeDbModule();
    const runtimeDb = await getRuntimeDb();
    const migrated = runtimeDb.prepare('SELECT COUNT(*) as count FROM contact_relationships WHERE id = ?').get('rel-json');
    expect(migrated.count).toBe(1);
  });
});

describe('contacts-repository user import', () => {
  it('从读经用户创建并合并联系人，重复运行不重复创建', async () => {
    const contactsRepo = await import('../../../backend/repositories/contacts-repository.js');
    await contactsRepo.writeContacts({
      contacts: [
        {
          id: 'c-existing',
          displayName: '已有联系人',
          phones: [],
          whatsappJids: [{ jid: 'alice@lid', source: 'sync' }],
          linkedUserIds: [],
          tags: [],
          source: 'whatsapp_sync',
        }
      ],
      tags: [],
      lastSyncAt: null,
    });

    const users = [
      { id: 'u-alice', name: 'Alice', whatsapp_contact_id: 'alice@lid', whatsapp_phone: '6590000001' },
      { id: 'u-bob', name: 'Bob', whatsapp_contact_id: 'bob@lid', whatsapp_phone: '6590000002' }
    ];

    const first = await contactsRepo.importContactsFromUsers(users);
    const second = await contactsRepo.importContactsFromUsers(users);
    const data = await contactsRepo.readContacts();

    expect(first).toEqual(expect.objectContaining({ created: 1, updated: 1, total: 2 }));
    expect(second.created).toBe(0);
    expect(data.contacts).toHaveLength(2);
    expect(data.contacts.find(item => item.id === 'c-existing')).toEqual(expect.objectContaining({
      linkedUserIds: ['u-alice'],
      phones: [expect.objectContaining({ number: '6590000001' })],
    }));
    expect(data.contacts.find(item => item.id === 'ct_user_u-bob')).toEqual(expect.objectContaining({
      displayName: 'Bob',
      directoryVisibility: 'full',
      archiveStatus: 'active',
      linkedUserIds: ['u-bob'],
    }));
  });
});
