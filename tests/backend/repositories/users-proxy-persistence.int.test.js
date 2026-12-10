import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';

let runtimeDb;
let repository;
let closeRuntimeDb;
let oldEnv;
let testDirectory;
const importFromRepo = relativePath => import(pathToFileURL(path.resolve(process.env.REPO_ROOT || process.cwd(), relativePath)).href);

beforeEach(async () => {
  oldEnv = { dataDir: process.env.DATA_DIR, runtimeDb: process.env.AWCAIO_RUNTIME_DB };
  testDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-user-persistence-'));
  process.env.DATA_DIR = testDirectory;
  process.env.AWCAIO_RUNTIME_DB = path.join(testDirectory, 'runtime.db');
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  runtimeDb = await importFromRepo('backend/runtime-db.js');
  repository = await importFromRepo('backend/repositories/users-repository.js');
  closeRuntimeDb = runtimeDb.closeRuntimeDb;
});

afterEach(async () => {
  await closeRuntimeDb?.();
  if (oldEnv.dataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = oldEnv.dataDir;
  if (oldEnv.runtimeDb === undefined) delete process.env.AWCAIO_RUNTIME_DB;
  else process.env.AWCAIO_RUNTIME_DB = oldEnv.runtimeDb;
  await fs.rm(testDirectory, { recursive: true, force: true });
});

test('checkinProxyContactId 持久化到 SQLite，关闭并重开数据库后仍一致', async () => {
  const created = await repository.addUser({ name: '代理绑定用户' });
  const proxyId = 'contact-proxy-1';
  const updated = await repository.updateUser(created.id, { checkinProxyContactId: proxyId });
  expect(updated.checkinProxyContactId).toBe(proxyId);

  const firstDb = await runtimeDb.getRuntimeDb();
  firstDb.close();
  await closeRuntimeDb();
  const reread = await repository.getUserById(created.id);
  expect(reread.checkinProxyContactId).toBe(proxyId);

  await repository.updateUser(created.id, { checkinProxyContactId: null });
  const secondDb = await runtimeDb.getRuntimeDb();
  secondDb.close();
  await closeRuntimeDb();
  const cleared = await repository.getUserById(created.id);
  expect(cleared.checkinProxyContactId).toBeNull();
});

test('checkinProxyContactId 的同次更新不覆盖其他 SQLite 状态字段', async () => {
  const created = await repository.addUser({ name: '状态保留用户' });
  await repository.updateUser(created.id, { primaryGroupId: 'group-a', checkinProxyContactId: 'proxy-a' });
  const reread = await repository.getUserById(created.id);
  expect(reread).toEqual(expect.objectContaining({ primaryGroupId: 'group-a', checkinProxyContactId: 'proxy-a' }));
});
