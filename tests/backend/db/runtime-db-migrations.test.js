import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { closeRuntimeDb, getRuntimeDb } from '../../../backend/runtime-db.js';

const MESSAGE_V1 = 'json->sqlite:messages:v1';
const MESSAGE_V2 = 'json->sqlite:messages:v2-strict';
const MESSAGE_VERIFIED = 'json->sqlite:messages:v3-verified';
const READING_V1 = 'json->sqlite:reading-state:v1';
const READING_V2 = 'json->sqlite:reading-state:v2-strict';
const READING_VERIFIED = 'json->sqlite:reading-state:v3-verified';

const jestDefaultDataDir = process.env.DATA_DIR;
const jestDefaultRuntimeDb = process.env.AWCAIO_RUNTIME_DB;

let testRoot;
let dataDir;
let dbPath;

function event({
  id,
  userId = 'reader-1',
  businessDate = '2026-07-15',
  timestamp = Date.parse('2026-07-15T01:00:00.000Z'),
  final = true,
} = {}) {
  return {
    id,
    userId,
    action: 'mark_read',
    state: { isRead: true, unreadDays: 0, frozen: false },
    payload: {},
    source: 'migration-test',
    businessDate,
    timestamp,
    final,
  };
}

async function writeJson(fileName, value) {
  await fs.writeFile(path.join(dataDir, fileName), JSON.stringify(value), 'utf8');
}

function withDirectDb(callback) {
  const directDb = new DatabaseSync(dbPath);
  try {
    return callback(directDb);
  } finally {
    directDb.close();
  }
}

function migrationExists(runtimeDb, migrationId) {
  return Boolean(runtimeDb.prepare('SELECT 1 AS ok FROM __migrations WHERE id = ?').get(migrationId)?.ok);
}

function seedLegacyMigrationMarkers(migrationIds) {
  withDirectDb((directDb) => {
    directDb.exec(`
      CREATE TABLE IF NOT EXISTS __migrations (
        id TEXT PRIMARY KEY,
        applied_at TEXT
      )
    `);
    const insert = directDb.prepare('INSERT INTO __migrations(id, applied_at) VALUES (?, ?)');
    for (const migrationId of migrationIds) {
      insert.run(migrationId, '2026-07-01T00:00:00.000Z');
    }
  });
}

async function captureInitializationError() {
  try {
    await getRuntimeDb();
  } catch (error) {
    return error;
  }
  throw new Error('expected runtime DB initialization to fail');
}

beforeEach(async () => {
  await closeRuntimeDb();
  testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-runtime-migration-'));
  dataDir = path.join(testRoot, 'custom-data-dir');
  dbPath = path.join(testRoot, 'sqlite', 'runtime.db');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(path.dirname(dbPath), { recursive: true });
  process.env.DATA_DIR = dataDir;
  process.env.AWCAIO_RUNTIME_DB = dbPath;
});

afterEach(async () => {
  await closeRuntimeDb();
  process.env.DATA_DIR = jestDefaultDataDir;
  process.env.AWCAIO_RUNTIME_DB = jestDefaultRuntimeDb;
  await fs.rm(testRoot, { recursive: true, force: true });
});

describe('runtime DB migration safety', () => {
  test('Jest 默认 runtime DB 与真实 data/runtime.db 隔离', () => {
    expect(path.resolve(jestDefaultRuntimeDb)).not.toBe(path.resolve('data/runtime.db'));
    expect(path.resolve(jestDefaultRuntimeDb).startsWith(path.resolve(os.tmpdir()))).toBe(true);
  });

  test('损坏的迁移源会关闭候选 DB、不写 verified marker，修复后同进程可重试', async () => {
    await fs.writeFile(path.join(dataDir, 'reading-state-events.json'), '{ invalid json', 'utf8');

    let initializationError;
    try {
      await getRuntimeDb();
    } catch (error) {
      initializationError = error;
    }

    expect(initializationError).toMatchObject({
      code: 'RUNTIME_DB_UNAVAILABLE',
      cause: expect.objectContaining({ code: 'MIGRATION_SOURCE_INVALID' }),
    });
    withDirectDb((directDb) => {
      expect(migrationExists(directDb, READING_VERIFIED)).toBe(false);
      expect(directDb.prepare('SELECT COUNT(*) AS count FROM reading_state_events').get().count).toBe(0);
    });

    await writeJson('reading-state-events.json', [event({ id: 'retry-event' })]);
    const retriedDb = await getRuntimeDb();

    expect(retriedDb.prepare('SELECT 1 AS ok').get().ok).toBe(1);
    expect(retriedDb.prepare('SELECT id FROM reading_state_events WHERE id = ?').get('retry-event')?.id)
      .toBe('retry-event');
    expect(migrationExists(retriedDb, READING_VERIFIED)).toBe(true);
  });

  test('ISO timestamp 保持原始时刻，并据此选择同业务日最新 final', async () => {
    const oldTimestamp = '2026-07-15T01:00:00.000Z';
    const newTimestamp = '2026-07-15T02:00:00.000Z';
    const auditTimestamp = '2026-07-15T03:00:00.000Z';
    await writeJson('reading-state-events.json', [
      event({ id: 'event-old', timestamp: oldTimestamp }),
      event({ id: 'event-new', timestamp: newTimestamp }),
    ]);
    await writeJson('reading-state-audit-log.json', [{
      id: 'audit-iso',
      userId: 'reader-1',
      action: 'mark_read',
      source: 'migration-test',
      timestamp: auditTimestamp,
    }]);

    const runtimeDb = await getRuntimeDb();
    const rows = runtimeDb.prepare(`
      SELECT id, timestamp, final
      FROM reading_state_events
      WHERE id IN ('event-old', 'event-new')
      ORDER BY id
    `).all();
    const byId = Object.fromEntries(rows.map(row => [row.id, row]));

    expect(byId['event-old']).toEqual(expect.objectContaining({
      timestamp: Date.parse(oldTimestamp),
      final: 0,
    }));
    expect(byId['event-new']).toEqual(expect.objectContaining({
      timestamp: Date.parse(newTimestamp),
      final: 1,
    }));
    expect(runtimeDb.prepare('SELECT timestamp FROM reading_state_audit WHERE id = ?').get('audit-iso')?.timestamp)
      .toBe(Date.parse(auditTimestamp));
    expect(migrationExists(runtimeDb, READING_VERIFIED)).toBe(true);
  });

  test('SQLite 与 JSON 的 final 冲突会保留全部历史，并由全局最新事件胜出', async () => {
    const initialDb = await getRuntimeDb();
    expect(migrationExists(initialDb, READING_VERIFIED)).toBe(true);
    await closeRuntimeDb();

    withDirectDb((directDb) => {
      directDb.prepare('DELETE FROM __migrations WHERE id = ?').run(READING_VERIFIED);
      const insert = directDb.prepare(`
        INSERT INTO reading_state_events(
          id, user_id, action, state_json, payload_json, source, timestamp, created_at,
          business_date, final
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insert.run(
        'db-newer', 'reader-db-wins', 'mark_read', '{}', '{}', 'runtime', 200,
        '1970-01-01T00:00:00.200Z', '2026-07-15', 1,
      );
      insert.run(
        'db-older', 'reader-json-wins', 'mark_read', '{}', '{}', 'runtime', 100,
        '1970-01-01T00:00:00.100Z', '2026-07-15', 1,
      );
    });
    await writeJson('reading-state-events.json', [
      event({ id: 'json-older', userId: 'reader-db-wins', timestamp: 100 }),
      event({ id: 'json-newer', userId: 'reader-json-wins', timestamp: 200 }),
    ]);

    const migratedDb = await getRuntimeDb();
    const rows = migratedDb.prepare(`
      SELECT id, final FROM reading_state_events
      WHERE id IN ('db-newer', 'db-older', 'json-older', 'json-newer')
      ORDER BY id
    `).all();
    const finals = Object.fromEntries(rows.map(row => [row.id, row.final]));

    expect(finals).toEqual({
      'db-newer': 1,
      'db-older': 0,
      'json-older': 0,
      'json-newer': 1,
    });
    expect(migrationExists(migratedDb, READING_VERIFIED)).toBe(true);
  });

  test('自定义 DATA_DIR 在已有 v1/v2 marker 时仍执行 v3 verified 补迁', async () => {
    seedLegacyMigrationMarkers([MESSAGE_V1, MESSAGE_V2, READING_V1, READING_V2]);
    await writeJson('whatsapp-messages.json', [{
      id: 'custom-data-message',
      chatId: 'group@g.us',
      from: { id: 'sender@s.whatsapp.net' },
      message: 'from custom DATA_DIR',
      timestamp: 123456,
      mentionedUsers: [],
      raw: null,
    }]);
    await writeJson('reading-state-events.json', [event({ id: 'custom-data-event', timestamp: 234567 })]);
    await writeJson('reading-state-audit-log.json', [{
      id: 'custom-data-audit',
      userId: 'reader-1',
      timestamp: 345678,
    }]);

    const runtimeDb = await getRuntimeDb();

    expect(runtimeDb.prepare('SELECT id FROM whatsapp_messages WHERE id = ?').get('custom-data-message')?.id)
      .toBe('custom-data-message');
    expect(runtimeDb.prepare('SELECT id FROM reading_state_events WHERE id = ?').get('custom-data-event')?.id)
      .toBe('custom-data-event');
    expect(runtimeDb.prepare('SELECT id FROM reading_state_audit WHERE id = ?').get('custom-data-audit')?.id)
      .toBe('custom-data-audit');
    expect(migrationExists(runtimeDb, MESSAGE_VERIFIED)).toBe(true);
    expect(migrationExists(runtimeDb, READING_VERIFIED)).toBe(true);
  });

  test.each([
    {
      name: '缺少必填 id',
      events: [event({ id: '' })],
    },
    {
      name: '重复事件 ID',
      events: [
        event({ id: 'duplicate-event', userId: 'reader-a' }),
        event({ id: 'duplicate-event', userId: 'reader-b' }),
      ],
    },
    {
      name: '非法 timestamp',
      events: [event({ id: 'invalid-time-event', timestamp: 'not-a-timestamp' })],
    },
  ])('$name 会失败且不写 reading verified marker', async ({ events }) => {
    await writeJson('reading-state-events.json', events);

    const initializationError = await captureInitializationError();

    expect(initializationError).toMatchObject({
      code: 'RUNTIME_DB_UNAVAILABLE',
      cause: expect.objectContaining({ code: 'MIGRATION_SOURCE_INVALID' }),
    });
    withDirectDb((directDb) => {
      expect(migrationExists(directDb, READING_VERIFIED)).toBe(false);
      expect(directDb.prepare('SELECT COUNT(*) AS count FROM reading_state_events').get().count).toBe(0);
    });
  });

  test('无旧 marker 时消息同 ID 内容冲突会失败并保留 SQLite 原值', async () => {
    await getRuntimeDb();
    await closeRuntimeDb();
    withDirectDb((directDb) => {
      directDb.prepare('DELETE FROM __migrations WHERE id = ?').run(MESSAGE_VERIFIED);
      directDb.prepare(`
        INSERT INTO whatsapp_messages(
          id, chat_id, from_json, message, ts, mentioned_users_json, raw_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        'message-conflict', 'group@g.us', '{}', 'sqlite-value', 100, '[]', 'null',
      );
    });
    await writeJson('whatsapp-messages.json', [{
      id: 'message-conflict',
      chatId: 'group@g.us',
      from: {},
      message: 'json-value',
      timestamp: 100,
      mentionedUsers: [],
      raw: null,
    }]);

    const initializationError = await captureInitializationError();

    expect(initializationError).toMatchObject({
      code: 'RUNTIME_DB_UNAVAILABLE',
      cause: expect.objectContaining({ code: 'MIGRATION_SOURCE_INVALID' }),
    });
    withDirectDb((directDb) => {
      expect(migrationExists(directDb, MESSAGE_VERIFIED)).toBe(false);
      expect(directDb.prepare('SELECT message FROM whatsapp_messages WHERE id = ?').get('message-conflict')?.message)
        .toBe('sqlite-value');
    });
  });

  test('无旧 marker 时读经事件同 ID 内容冲突会失败并保留 SQLite 原值', async () => {
    await getRuntimeDb();
    await closeRuntimeDb();
    withDirectDb((directDb) => {
      directDb.prepare('DELETE FROM __migrations WHERE id = ?').run(READING_VERIFIED);
      directDb.prepare(`
        INSERT INTO reading_state_events(
          id, user_id, action, state_json, payload_json, source, timestamp, created_at,
          business_date, final
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'reading-conflict', 'reader-conflict', 'mark_read', '{}', '{}', 'runtime', 100,
        '1970-01-01T00:00:00.100Z', '2026-07-15', 1,
      );
    });
    await writeJson('reading-state-events.json', [event({
      id: 'reading-conflict',
      userId: 'reader-conflict',
      timestamp: 200,
    })]);

    const initializationError = await captureInitializationError();

    expect(initializationError).toMatchObject({
      code: 'RUNTIME_DB_UNAVAILABLE',
      cause: expect.objectContaining({ code: 'MIGRATION_SOURCE_INVALID' }),
    });
    withDirectDb((directDb) => {
      expect(migrationExists(directDb, READING_VERIFIED)).toBe(false);
      expect(directDb.prepare(`
        SELECT source, timestamp, final FROM reading_state_events WHERE id = ?
      `).get('reading-conflict')).toEqual({ source: 'runtime', timestamp: 100, final: 1 });
    });
  });

  test('verified marker 插入失败会回滚同事务的事件与审计数据', async () => {
    await getRuntimeDb();
    await closeRuntimeDb();
    withDirectDb((directDb) => {
      directDb.prepare('DELETE FROM __migrations WHERE id = ?').run(READING_VERIFIED);
      directDb.exec(`
        CREATE TRIGGER reject_reading_verified_marker
        BEFORE INSERT ON __migrations
        WHEN NEW.id = '${READING_VERIFIED}'
        BEGIN
          SELECT RAISE(ABORT, 'forced verified marker failure');
        END
      `);
    });
    await writeJson('reading-state-events.json', [event({ id: 'rollback-event' })]);
    await writeJson('reading-state-audit-log.json', [{
      id: 'rollback-audit',
      userId: 'reader-1',
      timestamp: 123456,
    }]);

    const initializationError = await captureInitializationError();

    expect(initializationError).toMatchObject({ code: 'RUNTIME_DB_UNAVAILABLE' });
    expect(initializationError.message).toContain('forced verified marker failure');
    withDirectDb((directDb) => {
      expect(migrationExists(directDb, READING_VERIFIED)).toBe(false);
      expect(directDb.prepare('SELECT id FROM reading_state_events WHERE id = ?').get('rollback-event'))
        .toBeUndefined();
      expect(directDb.prepare('SELECT id FROM reading_state_audit WHERE id = ?').get('rollback-audit'))
        .toBeUndefined();
    });
  });

  test('关闭后重复启动保持行数与 verified marker 不变', async () => {
    await writeJson('whatsapp-messages.json', [{
      id: 'idempotent-message',
      chatId: 'group@g.us',
      from: {},
      message: 'idempotent',
      timestamp: 111111,
      mentionedUsers: [],
      raw: null,
    }]);
    await writeJson('reading-state-events.json', [event({ id: 'idempotent-event', timestamp: 222222 })]);
    await writeJson('reading-state-audit-log.json', [{
      id: 'idempotent-audit',
      userId: 'reader-1',
      timestamp: 333333,
    }]);

    const firstDb = await getRuntimeDb();
    const firstMarkers = firstDb.prepare(`
      SELECT id, applied_at FROM __migrations
      WHERE id IN (?, ?)
      ORDER BY id
    `).all(MESSAGE_VERIFIED, READING_VERIFIED);
    await closeRuntimeDb();

    const secondDb = await getRuntimeDb();
    const secondMarkers = secondDb.prepare(`
      SELECT id, applied_at FROM __migrations
      WHERE id IN (?, ?)
      ORDER BY id
    `).all(MESSAGE_VERIFIED, READING_VERIFIED);

    expect(secondDb).not.toBe(firstDb);
    expect(secondMarkers).toEqual(firstMarkers);
    expect(secondDb.prepare('SELECT COUNT(*) AS count FROM whatsapp_messages').get().count).toBe(1);
    expect(secondDb.prepare('SELECT COUNT(*) AS count FROM reading_state_events').get().count).toBe(1);
    expect(secondDb.prepare('SELECT COUNT(*) AS count FROM reading_state_audit').get().count).toBe(1);
  });

  test('同进程并发 getRuntimeDb 共享同一初始化结果与实例', async () => {
    await writeJson('reading-state-events.json', [event({ id: 'concurrent-init-event' })]);

    const runtimeDbs = await Promise.all(
      Array.from({ length: 20 }, () => getRuntimeDb()),
    );

    expect(runtimeDbs.every(runtimeDb => runtimeDb === runtimeDbs[0])).toBe(true);
    expect(migrationExists(runtimeDbs[0], READING_VERIFIED)).toBe(true);
    expect(runtimeDbs[0].prepare('SELECT COUNT(*) AS count FROM reading_state_events').get().count).toBe(1);
  });

  test('消息 mentionedUsers 非数组会失败且不写 message verified marker', async () => {
    await writeJson('whatsapp-messages.json', [{
      id: 'invalid-mentions',
      chatId: 'group@g.us',
      from: {},
      message: 'invalid mentions',
      timestamp: 123456,
      mentionedUsers: 'reader@s.whatsapp.net',
      raw: null,
    }]);

    const initializationError = await captureInitializationError();

    expect(initializationError).toMatchObject({
      code: 'RUNTIME_DB_UNAVAILABLE',
      cause: expect.objectContaining({ code: 'MIGRATION_SOURCE_INVALID' }),
    });
    withDirectDb((directDb) => {
      expect(migrationExists(directDb, MESSAGE_VERIFIED)).toBe(false);
      expect(directDb.prepare('SELECT COUNT(*) AS count FROM whatsapp_messages').get().count).toBe(0);
    });
  });
});
