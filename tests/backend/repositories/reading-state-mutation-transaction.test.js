import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const BASE_TIME = Date.parse('2026-05-18T12:00:00.000Z');
const BUSINESS_DATE = '2026-05-18';

function stateOf(user) {
  return {
    isRead: Boolean(user?.isRead),
    unreadDays: Number(user?.unreadDays || 0),
    frozen: Boolean(user?.frozen),
  };
}

function buildEvent(user, id) {
  return {
    id,
    userId: user.id,
    action: 'mark_read',
    state: stateOf(user),
    payload: { state: stateOf(user) },
    source: 'transaction_test',
    timestamp: BASE_TIME,
    businessDate: BUSINESS_DATE,
    final: true,
  };
}

function buildAudit(user, event, id) {
  return {
    id,
    userId: user.id,
    action: 'mark_read',
    source: 'transaction_test',
    timestamp: BASE_TIME,
    businessDate: BUSINESS_DATE,
    eventId: event?.id || null,
    previousState: { isRead: false, unreadDays: 2, frozen: false },
    nextState: stateOf(user),
    reason: 'transaction_test',
  };
}

function insertExistingEvent(runtimeDb, userId, id) {
  runtimeDb.prepare(`
    INSERT INTO reading_state_events(
      id, user_id, action, state_json, payload_json, source, timestamp, created_at,
      business_date, operator_id, operator_role, record_id, final
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    userId,
    'legacy_snapshot',
    JSON.stringify({ isRead: false, unreadDays: 2, frozen: false }),
    JSON.stringify({ state: { isRead: false, unreadDays: 2, frozen: false } }),
    'fixture',
    BASE_TIME - 1_000,
    new Date(BASE_TIME - 1_000).toISOString(),
    BUSINESS_DATE,
    null,
    null,
    null,
    1,
  );
}

function insertExistingAudit(runtimeDb, userId, id) {
  runtimeDb.prepare(`
    INSERT INTO reading_state_audit(
      id, user_id, action, source, timestamp, created_at, business_date,
      event_id, record_id, previous_state_json, next_state_json, reason, operator_id, operator_role
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    userId,
    'fixture',
    'fixture',
    BASE_TIME - 1_000,
    new Date(BASE_TIME - 1_000).toISOString(),
    BUSINESS_DATE,
    null,
    null,
    null,
    null,
    'fixture',
    null,
    null,
  );
}

describe('applyReadingStateMutation SQLite transaction', () => {
  let dataDir;
  let previousDataDir;
  let previousRuntimeDbPath;
  let runtimeDb;
  let closeRuntimeDb;
  let addUser;
  let getUserById;
  let applyReadingStateMutation;

  beforeAll(async () => {
    previousDataDir = process.env.DATA_DIR;
    previousRuntimeDbPath = process.env.AWCAIO_RUNTIME_DB;
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-reading-state-tx-'));
    process.env.DATA_DIR = dataDir;
    process.env.AWCAIO_RUNTIME_DB = path.join(dataDir, 'runtime.db');

    const usersRepository = await import('../../../backend/repositories/users-repository.js');
    ({ addUser, getUserById, applyReadingStateMutation } = usersRepository);
    const runtimeDbModule = await import('../../../backend/runtime-db.js');
    ({ closeRuntimeDb } = runtimeDbModule);
    runtimeDb = await runtimeDbModule.getRuntimeDb();
  });

  beforeEach(() => {
    runtimeDb.exec(`
      DELETE FROM reading_state_audit;
      DELETE FROM reading_state_events;
      DELETE FROM daily_reset_log;
      DELETE FROM contacts;
    `);
  });

  afterAll(async () => {
    await closeRuntimeDb();
    if (previousDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previousDataDir;
    if (previousRuntimeDbPath === undefined) delete process.env.AWCAIO_RUNTIME_DB;
    else process.env.AWCAIO_RUNTIME_DB = previousRuntimeDbPath;
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  async function createUnreadUser(name) {
    return addUser({ name, isRead: false, unreadDays: 2, frozen: false });
  }

  const markRead = () => ({ isRead: true, unreadDays: 0, frozen: false });

  test('成功时用户状态、事件和审计在同一事务内全部落库', async () => {
    const user = await createUnreadUser('transaction-success');

    const result = await applyReadingStateMutation(user.id, markRead, {
      buildEvent: nextUser => buildEvent(nextUser, 'event-success'),
      buildAudit: (nextUser, event) => buildAudit(nextUser, event, 'audit-success'),
    });

    expect(result).toEqual(expect.objectContaining({
      found: true,
      changed: true,
      event: expect.objectContaining({ id: 'event-success' }),
      audit: expect.objectContaining({ id: 'audit-success', eventId: 'event-success' }),
    }));
    expect(await getUserById(user.id)).toEqual(expect.objectContaining(markRead()));
    expect(runtimeDb.prepare('SELECT COUNT(*) AS count FROM reading_state_events').get().count).toBe(1);
    expect(runtimeDb.prepare('SELECT COUNT(*) AS count FROM reading_state_audit').get().count).toBe(1);
    expect(runtimeDb.prepare('SELECT event_id FROM reading_state_audit WHERE id = ?').get('audit-success'))
      .toEqual({ event_id: 'event-success' });
  });

  test('事件插入失败时用户状态回滚，且不新增事件或审计', async () => {
    const user = await createUnreadUser('transaction-event-failure');
    insertExistingEvent(runtimeDb, user.id, 'event-duplicate');

    await expect(applyReadingStateMutation(user.id, markRead, {
      buildEvent: nextUser => buildEvent(nextUser, 'event-duplicate'),
      buildAudit: (nextUser, event) => buildAudit(nextUser, event, 'audit-must-not-exist'),
    })).rejects.toThrow();

    expect(await getUserById(user.id)).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 2,
      frozen: false,
    }));
    expect(runtimeDb.prepare('SELECT id, final FROM reading_state_events').all())
      .toEqual([{ id: 'event-duplicate', final: 1 }]);
    expect(runtimeDb.prepare('SELECT COUNT(*) AS count FROM reading_state_audit').get().count).toBe(0);
  });

  test('审计插入失败时用户状态与先写入的事件一并回滚', async () => {
    const user = await createUnreadUser('transaction-audit-failure');
    insertExistingAudit(runtimeDb, user.id, 'audit-duplicate');

    await expect(applyReadingStateMutation(user.id, markRead, {
      buildEvent: nextUser => buildEvent(nextUser, 'event-must-rollback'),
      buildAudit: (nextUser, event) => buildAudit(nextUser, event, 'audit-duplicate'),
    })).rejects.toThrow();

    expect(await getUserById(user.id)).toEqual(expect.objectContaining({
      isRead: false,
      unreadDays: 2,
      frozen: false,
    }));
    expect(runtimeDb.prepare('SELECT COUNT(*) AS count FROM reading_state_events').get().count).toBe(0);
    expect(runtimeDb.prepare('SELECT id FROM reading_state_audit').all())
      .toEqual([{ id: 'audit-duplicate' }]);
  });
});
