// 双模第二轮真实 runtime DB 测试：审计确定化 id 去重（C-P1-2）、
// claim 所有权 guard 与状态提交同事务交错（C-P0-3）。
// 全部合成数据，临时 DATA_DIR/runtime.db。
import fs from 'fs/promises';
import path from 'path';
import { jest } from '@jest/globals';

const tempDir = path.join(process.cwd(), 'tests', 'data-dual-r2-runtime');
process.env.DATA_DIR = tempDir;
process.env.AWCAIO_RUNTIME_DB = path.join(tempDir, 'runtime.db');
jest.setTimeout(20000);

const { db, stopLocalDbTasks } = await import('../../../backend/local-db.js');
const { getRuntimeDb } = await import('../../../backend/runtime-db.js');

const GROUP = '100000000000000001@g.us';

beforeAll(async () => {
  await fs.mkdir(tempDir, { recursive: true });
});
beforeEach(async () => {
  await fs.mkdir(tempDir, { recursive: true });
  const files = await fs.readdir(tempDir);
  await Promise.all(files.map(file => fs.rm(path.join(tempDir, file), { force: true, recursive: true })));
});
afterAll(async () => {
  stopLocalDbTasks();
  await new Promise(resolve => setTimeout(resolve, 200));
  await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function seedUser() {
  return db.addUser({
    name: '合成用户',
    isRead: false,
    unreadDays: 6,
    frozen: false,
    whatsapp_contact_id: '10000000001@s.whatsapp.net',
    isDevotionalUser: true,
    primaryGroupId: GROUP,
  });
}

test('C-P1-2 deterministic audit id dedupes in real repository, one row', async () => {
  const user = await seedUser();
  const entry = {
    id: 'audit:disposition:synthetic-deterministic-1',
    userId: user.id,
    operatorId: 'synthetic-chief',
    operatorType: 'muse',
    action: 'message_disposition_correction',
    previousState: { isRead: false, unreadDays: 6, frozen: false },
    nextState: { isRead: false, unreadDays: 1, frozen: false },
    details: { dispositionId: 'synthetic-1' },
  };
  const [first, second] = await Promise.all([
    db.appendReadingStateAuditEntry(entry),
    db.appendReadingStateAuditEntry(entry),
  ]);
  expect(first.id).toBe(entry.id);
  expect(second.id).toBe(entry.id);
  const third = await db.appendReadingStateAuditEntry(entry);
  expect(third.id).toBe(entry.id);
  const runtime = await getRuntimeDb();
  const count = runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
  ).get(entry.id).count;
  expect(count).toBe(1);
  // 同 id 属其他用户：冲突照抛，不冒领。
  const other = await db.addUser({
    name: '合成用户二', isRead: false, unreadDays: 3, frozen: false,
    whatsapp_contact_id: '10000000011@s.whatsapp.net',
    isDevotionalUser: true, primaryGroupId: GROUP,
  });
  await expect(db.appendReadingStateAuditEntry({ ...entry, userId: other.id }))
    .rejects.toMatchObject({ code: 'READING_STATE_AUDIT_ID_CONFLICT' });
});

test('C-P0-3 guard runs inside state transaction: takeover nonce change rejects stale executor', async () => {
  const user = await seedUser();
  // 模拟 A 过 guard 后暂停、B 接管改 nonce、A 恢复：guard 在
  // applyReadingStateMutation 的 BEGIN IMMEDIATE 事务内同步执行，
  // nonce 已变时抛错整体回滚，用户状态与事件零落盘。
  let ledgerNonce = 'nonce-b';
  await expect(db.applyReadingStateMutation(user.id, current => {
    if (ledgerNonce !== 'nonce-a') {
      const error = new Error('claim ownership lost');
      error.code = 'MUSE_DISPOSITION_IN_PROGRESS';
      throw error;
    }
    return { ...current, unreadDays: 1 };
  }, {
    buildEvent: () => ({
      id: 'event:synthetic-stale-a', userId: user.id,
      action: 'set_unread_days', operatorId: 'synthetic-chief',
      state: { isRead: false, unreadDays: 1, frozen: false },
      payload: {},
    }),
    buildAudit: () => ({
      id: 'audit:synthetic-stale-a', userId: user.id,
      operatorId: 'synthetic-chief', operatorType: 'muse',
      action: 'message_disposition_correction',
      previousState: { isRead: false, unreadDays: 6, frozen: false },
      nextState: { isRead: false, unreadDays: 1, frozen: false },
      details: {},
    }),
  })).rejects.toMatchObject({ code: 'MUSE_DISPOSITION_IN_PROGRESS' });
  expect((await db.getUserById(user.id)).unreadDays).toBe(6);
  const runtime = await getRuntimeDb();
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_events WHERE id = ?',
  ).get('event:synthetic-stale-a').count).toBe(0);
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
  ).get('audit:synthetic-stale-a').count).toBe(0);

  // nonce 匹配时同一事务提交用户+事件+审计。
  ledgerNonce = 'nonce-a';
  const applied = await db.applyReadingStateMutation(user.id, current => {
    if (ledgerNonce !== 'nonce-a') throw new Error('claim ownership lost');
    return { ...current, unreadDays: 1 };
  }, {
    buildEvent: () => ({
      id: 'event:synthetic-a', userId: user.id,
      action: 'set_unread_days', operatorId: 'synthetic-chief',
      state: { isRead: false, unreadDays: 1, frozen: false },
      payload: {},
    }),
    buildAudit: () => ({
      id: 'audit:synthetic-a', userId: user.id,
      operatorId: 'synthetic-chief', operatorType: 'muse',
      action: 'message_disposition_correction',
      previousState: { isRead: false, unreadDays: 6, frozen: false },
      nextState: { isRead: false, unreadDays: 1, frozen: false },
      details: {},
    }),
  });
  expect(applied.user.unreadDays).toBe(1);
  expect((await db.getUserById(user.id)).unreadDays).toBe(1);
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_events WHERE id = ?',
  ).get('event:synthetic-a').count).toBe(1);
});

test('P0-3 real ledger guard + route lock interleave: B takeover rejected while A holds, A expired resume rejected', async () => {
  const fsSync = await import('fs');
  const {
    acquireDispositionExecutionLock, createDispositionClaimGuard,
  } = await import('../../../backend/routes/muse.js');
  const { executeReadingStateCommand } = await import(
    '../../../backend/domain/checkin/reading-state-command-service.js'
  );
  const { createHash } = await import('crypto');
  const user = await seedUser();
  const DATE = '2027-01-01';
  const eventId = 'msg:bbbbbbbbbbbbbbbb';
  const key = `${DATE}|${GROUP}|${eventId}|u:${user.id}`;
  const partition = path.join(
    tempDir,
    `muse-message-dispositions.${createHash('sha256').update(GROUP).digest('hex').slice(0, 16)}.json`,
  );
  const writeLedger = (nonce, version) => fsSync.writeFileSync(partition, JSON.stringify({
    version: 2, groupId: GROUP, legacyMigrationComplete: true,
    entries: {
      [key]: {
        dispositionId: 'disp-real-1', eventId, groupId: GROUP, date: DATE,
        userId: user.id, status: 'applying', executionStage: 'state_executing',
        claimNonce: nonce, executionVersion: version,
        claimedAt: `${DATE}T15:00:00.000Z`, handledAt: null, history: [],
      },
    },
  }));
  writeLedger('nonce-a', 1);
  // A 持执行锁执行中：B 接管申请超时被拒，不得并发。
  const releaseA = await acquireDispositionExecutionLock(GROUP);
  expect(releaseA).toBeTruthy();
  const bAttempt = await acquireDispositionExecutionLock(GROUP, { timeoutMs: 30 });
  expect(bAttempt).toBeNull();
  releaseA();
  // A 过期、B 接管改 nonce/version 后，A 恢复提交被 guard 拒绝，
  // 真实 DB 状态/事件/审计零落盘。
  writeLedger('nonce-b', 2);
  const guardA = createDispositionClaimGuard({
    groupId: GROUP, key, claimNonce: 'nonce-a', executionVersion: 1,
    structuredFormula: { previousUnreadDays: 6 }, action: 'set_unread_days',
  });
  await expect(executeReadingStateCommand({
    db, userId: user.id, action: 'set_unread_days', payload: { unreadDays: 1 },
    source: 'muse_message_disposition', businessDate: DATE,
    operator: { operatorId: 'synthetic-a', operatorRole: 'muse' },
    guard: guardA, executionId: 'disp-real-1',
  })).rejects.toMatchObject({ code: 'MUSE_DISPOSITION_OWNERSHIP_LOST' });
  expect((await db.getUserById(user.id)).unreadDays).toBe(6);
  const runtime = await getRuntimeDb();
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_events WHERE id = ?',
  ).get('disp-state:disp-real-1').count).toBe(0);
  // B 以新 nonce 执行成功恰一次，确定化事件+审计同事务落盘。
  const guardB = createDispositionClaimGuard({
    groupId: GROUP, key, claimNonce: 'nonce-b', executionVersion: 2,
    structuredFormula: { previousUnreadDays: 6 }, action: 'set_unread_days',
  });
  const applied = await executeReadingStateCommand({
    db, userId: user.id, action: 'set_unread_days', payload: { unreadDays: 1 },
    source: 'muse_message_disposition', businessDate: DATE,
    operator: { operatorId: 'synthetic-b', operatorRole: 'muse' },
    guard: guardB, executionId: 'disp-real-1',
  });
  expect(applied.success).toBe(true);
  expect((await db.getUserById(user.id)).unreadDays).toBe(1);
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_events WHERE id = ?',
  ).get('disp-state:disp-real-1').count).toBe(1);
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
  ).get('disp-state-audit:disp-real-1').count).toBe(1);
  // 同 executionId 重放撞确定化事件主键，整事务回滚不二次改状态。
  await expect(executeReadingStateCommand({
    db, userId: user.id, action: 'set_unread_days', payload: { unreadDays: 0 },
    source: 'muse_message_disposition', businessDate: DATE,
    operator: { operatorId: 'synthetic-b', operatorRole: 'muse' },
    guard: createDispositionClaimGuard({
      groupId: GROUP, key, claimNonce: 'nonce-b', executionVersion: 2,
      structuredFormula: { previousUnreadDays: 1 }, action: 'set_unread_days',
    }),
    executionId: 'disp-real-1',
  })).rejects.toThrow(/UNIQUE constraint failed/i);
  expect((await db.getUserById(user.id)).unreadDays).toBe(1);
});

test('N-P1-3 audit id conflict full-field compare; disp- audit exempt from 5000 prune', async () => {
  const user = await seedUser();
  const entry = {
    id: 'disp-audit:synthetic-conflict-1', userId: user.id,
    action: 'message_disposition_corrected', source: 'muse_message_disposition',
    businessDate: '2027-01-01', eventId: 'msg:cccccccccccccccc',
    previousState: { isRead: false, unreadDays: 6, frozen: false },
    nextState: { isRead: false, unreadDays: 1, frozen: false },
    reason: '合成', operatorId: 'synthetic-chief', operatorRole: 'muse',
  };
  await db.appendReadingStateAuditEntry(entry);
  const again = await db.appendReadingStateAuditEntry({ ...entry });
  expect(again.id).toBe(entry.id);
  await expect(db.appendReadingStateAuditEntry({
    ...entry, nextState: { isRead: true, unreadDays: 0, frozen: false },
  })).rejects.toMatchObject({ code: 'READING_STATE_AUDIT_ID_CONFLICT' });
  await expect(db.appendReadingStateAuditEntry({
    ...entry, action: 'message_disposition_registered',
  })).rejects.toMatchObject({ code: 'READING_STATE_AUDIT_ID_CONFLICT' });
  // 5000 条裁剪不删 disp- 凭证。
  const runtime = await getRuntimeDb();
  const insert = runtime.prepare(`
    INSERT INTO reading_state_audit(id, user_id, action, timestamp, created_at)
    VALUES (?, ?, 'bulk', ?, ?)
  `);
  runtime.exec('BEGIN IMMEDIATE');
  try {
    for (let i = 0; i < 5010; i += 1) {
      insert.run(`bulk-${i}`, String(user.id), 1700000000000 + i, new Date(1700000000000 + i).toISOString());
    }
    runtime.exec('COMMIT');
  } catch (error) {
    runtime.exec('ROLLBACK');
    throw error;
  }
  await db.appendReadingStateAuditEntry({
    id: 'bulk-trigger', userId: user.id, action: 'bulk',
    timestamp: 1800000000000,
  });
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
  ).get(entry.id).count).toBe(1);
  expect(runtime.prepare(
    "SELECT COUNT(*) AS count FROM reading_state_audit WHERE id NOT LIKE 'disp-%'",
  ).get().count).toBeLessThanOrEqual(5000);
});

test('R4 claim interleave: takeover attempt after guard pass cannot land before COMMIT', async () => {
  const fsSync = await import('fs');
  const {
    acquireDispositionExecutionLock, createDispositionClaimGuard,
  } = await import('../../../backend/routes/muse.js');
  const { executeReadingStateCommand } = await import(
    '../../../backend/domain/checkin/reading-state-command-service.js'
  );
  const { createHash } = await import('crypto');
  const user = await seedUser();
  const DATE = '2027-01-01';
  const eventId = 'msg:dddddddddddddddd';
  const key = `${DATE}|${GROUP}|${eventId}|u:${user.id}`;
  const partition = path.join(
    tempDir,
    `muse-message-dispositions.${createHash('sha256').update(GROUP).digest('hex').slice(0, 16)}.json`,
  );
  fsSync.writeFileSync(partition, JSON.stringify({
    version: 2, groupId: GROUP, legacyMigrationComplete: true,
    entries: {
      [key]: {
        dispositionId: 'disp-r4-1', eventId, groupId: GROUP, date: DATE,
        userId: user.id, status: 'applying', executionStage: 'state_executing',
        claimNonce: 'nonce-a', executionVersion: 1,
        claimedAt: `${DATE}T15:00:00.000Z`, handledAt: null, history: [],
      },
    },
  }));
  // A 持执行锁（POST 全程同锁）；guard 在 BEGIN IMMEDIATE 事务内
  // 同步执行。guard 通过后立即发起 B 接管尝试：B 拿不到锁，
  // 接管写不可能落在 guard 与 COMMIT 之间；顺序须为
  // guard -> A 提交完成 -> B 获锁。
  const order = [];
  const releaseA = await acquireDispositionExecutionLock(GROUP);
  expect(releaseA).toBeTruthy();
  let bLockPromise = null;
  const realGuard = createDispositionClaimGuard({
    groupId: GROUP, key, claimNonce: 'nonce-a', executionVersion: 1,
    structuredFormula: { previousUnreadDays: 6 }, action: 'set_unread_days',
  });
  const guardWithTakeoverAttempt = freshUser => {
    realGuard(freshUser);
    order.push('guard-passed');
    bLockPromise = acquireDispositionExecutionLock(GROUP, { timeoutMs: 5000 })
      .then(release => { order.push('b-acquired'); return release; });
    // 事务同步执行期间 B 不可能已获锁、账本 nonce 未变。
    const ledger = JSON.parse(fsSync.readFileSync(partition, 'utf8'));
    expect(ledger.entries[key].claimNonce).toBe('nonce-a');
    expect(order).toEqual(['guard-passed']);
  };
  const applied = await executeReadingStateCommand({
    db, userId: user.id, action: 'set_unread_days', payload: { unreadDays: 1 },
    source: 'muse_message_disposition', businessDate: DATE,
    operator: { operatorId: 'synthetic-a', operatorRole: 'muse' },
    guard: guardWithTakeoverAttempt, executionId: 'disp-r4-1',
  });
  expect(applied.success).toBe(true);
  order.push('a-committed');
  expect(order).toEqual(['guard-passed', 'a-committed']);
  releaseA();
  const releaseB = await bLockPromise;
  expect(releaseB).toBeTruthy();
  expect(order).toEqual(['guard-passed', 'a-committed', 'b-acquired']);
  releaseB();
  expect((await db.getUserById(user.id)).unreadDays).toBe(1);
  const runtime = await getRuntimeDb();
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_events WHERE id = ?',
  ).get('disp-state:disp-r4-1').count).toBe(1);
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
  ).get('disp-state-audit:disp-r4-1').count).toBe(1);
});

test('R4 credential assertion: missing deterministic event/audit rolls back whole transaction', async () => {
  const user = await seedUser();
  await expect(db.applyReadingStateMutation(user.id, current => ({
    ...current, unreadDays: 1,
  }), {
    buildEvent: () => ({
      id: 'event:not-deterministic', userId: user.id,
      action: 'set_unread_days', state: { isRead: false, unreadDays: 1, frozen: false },
      payload: {},
    }),
    buildAudit: () => ({
      id: 'disp-state-audit:disp-r4-2', userId: user.id,
      action: 'set_unread_days',
      previousState: { isRead: false, unreadDays: 6, frozen: false },
      nextState: { isRead: false, unreadDays: 1, frozen: false },
    }),
    expectedCredentialIds: {
      eventId: 'disp-state:disp-r4-2',
      auditId: 'disp-state-audit:disp-r4-2',
    },
  })).rejects.toMatchObject({ code: 'READING_STATE_CREDENTIAL_MISSING' });
  expect((await db.getUserById(user.id)).unreadDays).toBe(6);
  const runtime = await getRuntimeDb();
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_events WHERE id = ?',
  ).get('event:not-deterministic').count).toBe(0);
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
  ).get('disp-state-audit:disp-r4-2').count).toBe(0);
});

test('R5 all disposition actions wire deterministic credentials in real repository', async () => {
  const fsSync = await import('fs');
  const { createDispositionClaimGuard } = await import('../../../backend/routes/muse.js');
  const { executeReadingStateCommand } = await import(
    '../../../backend/domain/checkin/reading-state-command-service.js'
  );
  const { createHash } = await import('crypto');
  const user = await seedUser();
  const DATE = '2027-01-01';
  const partition = path.join(
    tempDir,
    `muse-message-dispositions.${createHash('sha256').update(GROUP).digest('hex').slice(0, 16)}.json`,
  );
  const actions = [
    { action: 'set_unread_days', payload: { unreadDays: 1 }, formula: { previousUnreadDays: 6 } },
    { action: 'mark_read', payload: {}, formula: { previousUnreadDays: 1 } },
    { action: 'freeze_user', payload: {}, formula: null },
    { action: 'unfreeze_user', payload: {}, formula: null },
  ];
  // mark_read 后 unread=0；freeze/unfreeze 独立语义。
  for (const [index, spec] of actions.entries()) {
    const dispositionId = `disp-r5-action-${index}`;
    const eventId = `msg:${String(index).repeat(16)}`;
    const key = `${DATE}|${GROUP}|${eventId}|u:${user.id}`;
    fsSync.writeFileSync(partition, JSON.stringify({
      version: 2, groupId: GROUP, legacyMigrationComplete: true,
      entries: {
        [key]: {
          dispositionId, eventId, groupId: GROUP, date: DATE,
          userId: user.id, status: 'applying', executionStage: 'state_executing',
          claimNonce: `nonce-${index}`, executionVersion: 1,
          claimedAt: `${DATE}T15:00:00.000Z`, handledAt: null, history: [],
        },
      },
    }));
    const guard = createDispositionClaimGuard({
      groupId: GROUP, key, claimNonce: `nonce-${index}`, executionVersion: 1,
      structuredFormula: spec.formula, action: spec.action,
    });
    const applied = await executeReadingStateCommand({
      db, userId: user.id, action: spec.action, payload: spec.payload,
      source: 'muse_message_disposition', businessDate: DATE,
      operator: { operatorId: 'synthetic', operatorRole: 'muse' },
      guard, executionId: dispositionId,
    });
    expect(applied.success).toBe(true);
    const runtime = await getRuntimeDb();
    expect(runtime.prepare(
      'SELECT COUNT(*) AS count FROM reading_state_events WHERE id = ?',
    ).get(`disp-state:${dispositionId}`).count).toBe(1);
    expect(runtime.prepare(
      'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
    ).get(`disp-state-audit:${dispositionId}`).count).toBe(1);
  }
});

test('R5 guard provably inside transaction: nested BEGIN IMMEDIATE rejected in guard', async () => {
  const user = await seedUser();
  const runtime = await getRuntimeDb();
  let nestedError = null;
  const applied = await db.applyReadingStateMutation(user.id, current => {
    try {
      runtime.exec('BEGIN IMMEDIATE');
    } catch (error) {
      nestedError = error;
    }
    return { ...current, unreadDays: 2 };
  }, {
    buildEvent: () => ({
      id: 'disp-state:disp-r5-guard', userId: user.id,
      action: 'set_unread_days', state: { isRead: false, unreadDays: 2, frozen: false },
      payload: {},
    }),
    buildAudit: () => ({
      id: 'disp-state-audit:disp-r5-guard', userId: user.id,
      action: 'set_unread_days',
      previousState: { isRead: false, unreadDays: 6, frozen: false },
      nextState: { isRead: false, unreadDays: 2, frozen: false },
    }),
    expectedCredentialIds: {
      eventId: 'disp-state:disp-r5-guard',
      auditId: 'disp-state-audit:disp-r5-guard',
    },
  });
  // 非恒真断言：guard/transform 执行时事务已开启，嵌套 BEGIN 被拒。
  expect(nestedError).toBeTruthy();
  expect(String(nestedError.message)).toMatch(/transaction/i);
  expect(applied.changed).toBe(true);
  expect((await db.getUserById(user.id)).unreadDays).toBe(2);
});

test('R5 disposition credentials pruned after 365d retention, fresh kept', async () => {
  const user = await seedUser();
  const now = Date.parse('2027-01-01T00:00:00.000Z');
  const old = now - 400 * 86400000;
  await db.appendReadingStateAuditEntry({
    id: 'disp-state-audit:old-1', userId: user.id, action: 'set_unread_days',
    timestamp: old,
  });
  await db.appendReadingStateAuditEntry({
    id: 'disp-state-audit:fresh-1', userId: user.id, action: 'set_unread_days',
    timestamp: now,
  });
  const runtime = await getRuntimeDb();
  runtime.prepare(`
    INSERT INTO reading_state_events(id, user_id, action, state_json, payload_json, source, timestamp, created_at)
    VALUES ('disp-state:old-1', ?, 'set_unread_days', '{}', '{}', 'muse_message_disposition', ?, ?)
  `).run(String(user.id), old, new Date(old).toISOString());
  const result = await db.pruneExpiredDispositionCredentials({ now });
  expect(result.auditRemoved).toBe(1);
  expect(result.eventRemoved).toBe(1);
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
  ).get('disp-state-audit:fresh-1').count).toBe(1);
});

test('R6 C-P0-3 production guard inside tx; lock excludes cleanup; credential prune respects ledger protection', async () => {
  const fsSync = await import('fs');
  const {
    acquireDispositionExecutionLock, createDispositionClaimGuard,
    pruneDispositionLedgers,
  } = await import('../../../backend/routes/muse.js');
  const { executeReadingStateCommand } = await import(
    '../../../backend/domain/checkin/reading-state-command-service.js'
  );
  const { createHash } = await import('crypto');
  const user = await seedUser();
  const DATE = '2027-01-01';
  const eventId = 'msg:cccccccccccccccc';
  const key = `${DATE}|${GROUP}|${eventId}|u:${user.id}`;
  const partition = path.join(
    tempDir,
    `muse-message-dispositions.${createHash('sha256').update(GROUP).digest('hex').slice(0, 16)}.json`,
  );
  const old = new Date(Date.parse(`${DATE}T00:00:00.000Z`) - 400 * 86400000)
    .toISOString();
  fsSync.writeFileSync(partition, JSON.stringify({
    version: 2, groupId: GROUP, legacyMigrationComplete: true,
    entries: {
      [key]: {
        dispositionId: 'disp-r6-1', eventId, groupId: GROUP, date: DATE,
        userId: user.id, status: 'applying', executionStage: 'state_executing',
        claimNonce: 'nonce-r6', executionVersion: 1,
        claimedAt: `${DATE}T15:00:00.000Z`, handledAt: null, history: [],
      },
      [`2025-01-01|${GROUP}|msg:dddddddddddddddd|u:${user.id}`]: {
        dispositionId: 'expired-r6', eventId: 'msg:dddddddddddddddd',
        groupId: GROUP, date: '2025-01-01', userId: user.id,
        status: 'handled', dispositionType: 'dismissed',
        handledAt: old, claimedAt: old, stateApplied: false,
        history: [], attempts: [],
      },
    },
  }));
  const runtime = await getRuntimeDb();
  // 生产 guard 本体在事务内执行：guard 内嵌套 BEGIN 被拒证明
  // guard->COMMIT 同事务，期间同群锁由 A 持有 B 不可接管。
  const releaseA = await acquireDispositionExecutionLock(GROUP);
  expect(releaseA).toBeTruthy();
  expect(await acquireDispositionExecutionLock(GROUP, { timeoutMs: 30 }))
    .toBeNull();
  // 清理同锁互斥：A 持锁时清理跳过分区，过期条目保留。
  const skipped = await pruneDispositionLedgers({
    now: new Date(`${DATE}T23:35:00+08:00`),
  });
  expect(skipped.failed).toBeGreaterThanOrEqual(1);
  expect(JSON.parse(fsSync.readFileSync(partition, 'utf8'))
    .entries[`2025-01-01|${GROUP}|msg:dddddddddddddddd|u:${user.id}`])
    .toBeTruthy();
  let nestedError = null;
  const realGuard = createDispositionClaimGuard({
    groupId: GROUP, key, claimNonce: 'nonce-r6', executionVersion: 1,
    structuredFormula: { previousUnreadDays: 6 }, action: 'set_unread_days',
  });
  const guard = freshUser => {
    try {
      runtime.exec('BEGIN IMMEDIATE');
    } catch (error) {
      nestedError = error;
    }
    return realGuard(freshUser);
  };
  const applied = await executeReadingStateCommand({
    db, userId: user.id, action: 'set_unread_days', payload: { unreadDays: 1 },
    source: 'muse_message_disposition', businessDate: DATE,
    operator: { operatorId: 'synthetic-r6', operatorRole: 'muse' },
    guard, executionId: 'disp-r6-1',
  });
  expect(applied.success).toBe(true);
  expect(nestedError).toBeTruthy();
  expect(String(nestedError.message)).toMatch(/transaction/i);
  expect((await db.getUserById(user.id)).unreadDays).toBe(1);
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_events WHERE id = ?',
  ).get('disp-state:disp-r6-1').count).toBe(1);
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
  ).get('disp-state-audit:disp-r6-1').count).toBe(1);
  releaseA();
  // 释放后清理可执行，过期条目移除、执行中条目保留。
  const pruned = await pruneDispositionLedgers({
    now: new Date(`${DATE}T23:35:00+08:00`),
  });
  expect(pruned.removed).toBeGreaterThanOrEqual(1);
  const after = JSON.parse(fsSync.readFileSync(partition, 'utf8'));
  expect(after.entries[key]).toBeTruthy();
  expect(after.entries[`2025-01-01|${GROUP}|msg:dddddddddddddddd|u:${user.id}`])
    .toBeUndefined();
  // 凭证清理保护：受保护旧凭证保留，未保护旧凭证删除。
  const now = Date.parse('2027-06-01T00:00:00.000Z');
  const oldTs = now - 400 * 86400000;
  for (const id of ['protected-1', 'unprotected-1']) {
    await db.appendReadingStateAuditEntry({
      id: `disp-state-audit:${id}`, userId: user.id,
      action: 'set_unread_days', timestamp: oldTs,
    });
    runtime.prepare(`
      INSERT INTO reading_state_events(id, user_id, action, state_json, payload_json, source, timestamp, created_at)
      VALUES (?, ?, 'set_unread_days', '{}', '{}', 'muse_message_disposition', ?, ?)
    `).run(`disp-state:${id}`, String(user.id), oldTs, new Date(oldTs).toISOString());
  }
  const credResult = await db.pruneExpiredDispositionCredentials({
    now, protectedDispositionIds: ['protected-1'],
  });
  expect(credResult.auditRemoved).toBe(1);
  expect(credResult.eventRemoved).toBe(1);
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
  ).get('disp-state-audit:protected-1').count).toBe(1);
  expect(runtime.prepare(
    'SELECT COUNT(*) AS count FROM reading_state_events WHERE id = ?',
  ).get('disp-state:protected-1').count).toBe(1);
  // audit_pending 补审计真实仓储：同 id 同内容重试一行，
  // 内容冲突照抛（第17项真实持久化断言）。
  const auditEntry = {
    id: 'disp-audit:disp-r6-1', userId: user.id,
    action: 'message_disposition_corrected',
    source: 'muse_message_disposition', businessDate: DATE,
    eventId, previousState: { unreadDays: 6 }, nextState: { unreadDays: 1 },
    reason: '未读6−5=1 合成 dispositionId=disp-r6-1',
    operatorId: 'synthetic-r6', operatorRole: 'muse',
  };
  await db.appendReadingStateAuditEntry(auditEntry);
  await db.appendReadingStateAuditEntry(auditEntry);
  const rows = await db.listReadingStateAuditEntries({ id: auditEntry.id });
  expect(rows).toHaveLength(1);
  expect(rows[0].previousState.unreadDays).toBe(6);
  expect(rows[0].nextState.unreadDays).toBe(1);
  expect(rows[0].eventId).toBe(eventId);
  await expect(db.appendReadingStateAuditEntry({
    ...auditEntry, nextState: { unreadDays: 2 },
  })).rejects.toMatchObject({ code: 'READING_STATE_AUDIT_ID_CONFLICT' });
});

test('R7 C-P0-2/C-P0-3/audit_pending real POST wiring: intent, deterministic credentials, takeover interleave, post-commit exception recovery', async () => {
  const express = (await import('express')).default;
  const request = (await import('supertest')).default;
  const { requireAdminAuth } = await import(
    '../../../backend/middleware/auth.js'
  );
  const { generateApiToken } = await import(
    '../../../backend/routes/api-token.js'
  );
  const { buildMuseRouter } = await import('../../../backend/routes/muse.js');
  const { signAccessToken } = await import('../../../backend/auth/jwt.js');
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'gated';
  const DATE = '2027-01-01';
  const auditLogs = [];
  let mutationHook = null;
  let failDispAuditOnce = false;
  const wrappedDb = {
    ...db,
    applyReadingStateMutation: async (...args) => {
      if (mutationHook) await mutationHook(...args);
      return db.applyReadingStateMutation(...args);
    },
    appendReadingStateAuditEntry: async entry => {
      if (failDispAuditOnce && String(entry.id).startsWith('disp-audit:')) {
        failDispAuditOnce = false;
        throw new Error('synthetic audit down');
      }
      return db.appendReadingStateAuditEntry(entry);
    },
  };
  const app = express();
  app.use(express.json());
  app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
  app.use('/api/muse', buildMuseRouter({
    db: wrappedDb,
    schedulerRegistry: {
      getTask: id => ({
        id, enabled: true, running: false,
        lastRunAt: null, lastSuccessAt: null, lastResult: null,
      }),
    },
    notify: async () => {},
    getConnectionStatus: async () => ({ connected: true, phase: 'ready_for_send' }),
    getDiagnostics: async () => ({
      dayHealth: { totalRecords: 0, consistencyIssues: [] },
    }),
    fetchPreview: async () => ({
      text: 'synthetic',
      snapshot: { groupId: GROUP, memberCount: 1, syncedAt: new Date().toISOString() },
      mentionableUsers: [], summary: {},
    }),
    sendStats: async () => ({ success: true }),
    nowProvider: () => new Date(`${DATE}T23:35:00+08:00`),
    listAuditLogs: async () => auditLogs,
  }));
  const admin = `Bearer ${signAccessToken({ role: 'admin', name: 'synthetic-admin' })}`;
  const tokenRes = await request(app).post('/api/auth/tokens')
    .set('Authorization', admin)
    .send({
      name: 'synthetic-chief', role: 'muse', permissions: ['read', 'write'],
      scope: {
        allowDiagnostics: true, allowReadingStateWrite: true,
        allowAdminApprovalProxy: true,
      },
    });
  expect(tokenRes.status).toBe(200);
  const auth = { Authorization: `Bearer ${tokenRes.body.token}` };
  const runtime = await getRuntimeDb();
  const seedScenario = async (suffix, contact) => {
    const user = await db.addUser({
      name: `合成用户${suffix}`, isRead: false, unreadDays: 6,
      frozen: false, whatsapp_contact_id: contact,
      isDevotionalUser: true, primaryGroupId: GROUP,
    });
    const messageId = `msg-r7-${suffix}`;
    await db.saveWhatsAppMessages([{
      id: messageId, chatId: GROUP,
      from: { id: contact, name: `合成用户${suffix}` },
      message: '合成补读汇报',
      timestamp: Date.parse(`${DATE}T17:00:00+08:00`),
      mentionedUsers: [], raw: { messageType: 'conversation' },
    }]);
    auditLogs.push({
      id: `a-r7-${suffix}`, createdAt: `${DATE}T09:00:00.000Z`,
      phase: 'event_driven', groupId: GROUP, messageId,
      result: 'processed', reason: 'invalid_date', userId: user.id,
      details: {
        saved: 0,
        results: [{
          success: false, saved: false, reason: 'invalid_date',
          date: '2027-27-31', userId: user.id,
        }],
      },
    });
    const eventsRes = await request(app).get('/api/muse/message-events')
      .query({ groupId: GROUP, date: DATE }).set(auth);
    expect(eventsRes.status).toBe(200);
    const event = eventsRes.body.events
      .find(item => item.userId === user.id
        && item.classification === 'unrecorded_invalid_date');
    expect(event).toBeTruthy();
    const body = {
      groupId: GROUP, date: DATE, eventId: event.eventId, userId: user.id,
      action: 'set_unread_days', payload: { unreadDays: 1 },
      correctionDays: 5, formulaText: '未读6−5=1',
      reason: '合成人工核对', approvalBasis: 'designated_handler',
    };
    return { user, event, body };
  };
  const post = body => request(app)
    .post('/api/muse/message-events/dispositions').set(auth).send(body);
  const partitionEntries = async () => {
    const { createHash } = await import('crypto');
    const partition = path.join(
      tempDir,
      `muse-message-dispositions.${createHash('sha256').update(GROUP).digest('hex').slice(0, 16)}.json`,
    );
    return JSON.parse(await fs.readFile(partition, 'utf8')).entries;
  };
  const credentialCounts = dispositionId => ({
    events: runtime.prepare(
      'SELECT COUNT(*) AS count FROM reading_state_events WHERE id = ?',
    ).get(`disp-state:${dispositionId}`).count,
    stateAudits: runtime.prepare(
      'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
    ).get(`disp-state-audit:${dispositionId}`).count,
    dispAudits: runtime.prepare(
      'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
    ).get(`disp-audit:${dispositionId}`).count,
  });

  // ① 真实 POST -> 持久化 intent -> executionId=dispositionId
  // -> 真实确定化凭证；接管交错：A 持锁执行中 B 同参 POST
  // 不得完成，A 完成后 B 幂等零重复执行。
  const first = await seedScenario('a', '10000000021@s.whatsapp.net');
  let releaseMutation;
  let mutationEntered;
  const entered = new Promise(resolve => { mutationEntered = resolve; });
  mutationHook = async () => {
    mutationEntered();
    await new Promise(resolve => { releaseMutation = resolve; });
    mutationHook = null;
  };
  const postA = Promise.resolve(post(first.body));
  await entered;
  // intent 已持久化且 executionId 绑定 dispositionId。
  const duringEntries = await partitionEntries();
  const during = Object.values(duringEntries)
    .find(entry => entry.eventId === first.event.eventId);
  expect(during.executionStage).toBe('state_executing');
  expect(during.executionIntent.credentialAtomic).toBe(true);
  expect(during.executionIntent.executionId).toBe(during.dispositionId);
  expect(during.executionIntent.startedAt).toBeTruthy();
  let bSettled = false;
  const postB = Promise.resolve(post(first.body))
    .then(res => { bSettled = true; return res; });
  await new Promise(resolve => setTimeout(resolve, 150));
  expect(bSettled).toBe(false);
  releaseMutation();
  const [resA, resB] = await Promise.all([postA, postB]);
  expect(resA.status).toBe(201);
  expect(resB.status).toBe(200);
  expect(resB.body.idempotent).toBe(true);
  const dispositionId = resA.body.disposition.dispositionId;
  expect(dispositionId).toBe(during.dispositionId);
  expect((await db.getUserById(first.user.id)).unreadDays).toBe(1);
  expect(credentialCounts(dispositionId))
    .toEqual({ events: 1, stateAudits: 1, dispAudits: 1 });

  // ② 提交后异常：真实事务已 COMMIT 后抛错，路由按落盘
  // intent 核实真实凭证 finalize，不重复执行状态。
  const second = await seedScenario('b', '10000000022@s.whatsapp.net');
  let throwAfterCommit = true;
  wrappedDb.applyReadingStateMutation = async (...args) => {
    const result = await db.applyReadingStateMutation(...args);
    if (throwAfterCommit) {
      throwAfterCommit = false;
      throw new Error('synthetic post-commit failure');
    }
    return result;
  };
  const resSecond = await post(second.body);
  expect([200, 201]).toContain(resSecond.status);
  expect((await db.getUserById(second.user.id)).unreadDays).toBe(1);
  expect(credentialCounts(resSecond.body.disposition.dispositionId))
    .toEqual({ events: 1, stateAudits: 1, dispAudits: 1 });
  wrappedDb.applyReadingStateMutation = (...args) =>
    db.applyReadingStateMutation(...args);

  // ③ audit_pending 真实仓储贯通：处置审计首写失败 503，
  // 同参重试补写进真实仓储读回，状态只执行一次。
  const third = await seedScenario('c', '10000000023@s.whatsapp.net');
  failDispAuditOnce = true;
  const resThird1 = await post(third.body);
  expect(resThird1.status).toBe(503);
  expect((await db.getUserById(third.user.id)).unreadDays).toBe(1);
  const resThird2 = await post(third.body);
  expect(resThird2.status).toBe(200);
  expect((await db.getUserById(third.user.id)).unreadDays).toBe(1);
  const thirdId = resThird2.body.disposition.dispositionId;
  expect(credentialCounts(thirdId))
    .toEqual({ events: 1, stateAudits: 1, dispAudits: 1 });
  const rows = await db.listReadingStateAuditEntries({
    id: `disp-audit:${thirdId}`,
  });
  expect(rows).toHaveLength(1);
  expect(rows[0].userId).toBe(third.user.id);
  expect(rows[0].action).toBe('message_disposition_corrected');
  expect(rows[0].businessDate).toBe(DATE);
  expect(rows[0].eventId).toBe(third.event.eventId);
  expect(rows[0].previousState.unreadDays).toBe(6);
  expect(rows[0].nextState.unreadDays).toBe(1);
  const gateRes = await request(app).get('/api/muse/message-events')
    .query({ groupId: GROUP, date: DATE }).set(auth);
  expect(gateRes.body.summary.gate.balanced).toBe(true);
});

test('R8 C-P0-2/C-P0-3/audit_pending distinguishing: post-commit throw proven, snapshot audit, lock timeout no takeover, expired claim takeover once', async () => {
  const express = (await import('express')).default;
  const request = (await import('supertest')).default;
  const { createHash } = await import('crypto');
  const { requireAdminAuth } = await import(
    '../../../backend/middleware/auth.js'
  );
  const { generateApiToken } = await import(
    '../../../backend/routes/api-token.js'
  );
  const { buildMuseRouter, DISPOSITION_CLAIM_STALE_MS } = await import(
    '../../../backend/routes/muse.js'
  );
  const { signAccessToken } = await import('../../../backend/auth/jwt.js');
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'gated';
  const DATE = '2027-01-01';
  const auditLogs = [];
  let mutationCalls = 0;
  let mutationHook = null;
  let failDispAuditOnce = false;
  const wrappedDb = {
    ...db,
    applyReadingStateMutation: async (...args) => {
      mutationCalls += 1;
      if (mutationHook) await mutationHook(...args);
      return db.applyReadingStateMutation(...args);
    },
    appendReadingStateAuditEntry: async entry => {
      if (failDispAuditOnce && String(entry.id).startsWith('disp-audit:')) {
        failDispAuditOnce = false;
        throw new Error('synthetic audit down');
      }
      return db.appendReadingStateAuditEntry(entry);
    },
  };
  let currentNow = new Date(`${DATE}T23:35:00+08:00`);
  const app = express();
  app.use(express.json());
  app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
  app.use('/api/muse', buildMuseRouter({
    db: wrappedDb,
    schedulerRegistry: {
      getTask: id => ({
        id, enabled: true, running: false,
        lastRunAt: null, lastSuccessAt: null, lastResult: null,
      }),
    },
    notify: async () => {},
    getConnectionStatus: async () => ({ connected: true, phase: 'ready_for_send' }),
    getDiagnostics: async () => ({
      dayHealth: { totalRecords: 0, consistencyIssues: [] },
    }),
    fetchPreview: async () => ({
      text: 'synthetic',
      snapshot: { groupId: GROUP, memberCount: 1, syncedAt: new Date().toISOString() },
      mentionableUsers: [], summary: {},
    }),
    sendStats: async () => ({ success: true }),
    nowProvider: () => currentNow,
    dispositionLockTimeoutMs: 250,
    listAuditLogs: async () => auditLogs,
  }));
  const admin = `Bearer ${signAccessToken({ role: 'admin', name: 'synthetic-admin' })}`;
  const tokenRes = await request(app).post('/api/auth/tokens')
    .set('Authorization', admin)
    .send({
      name: 'synthetic-chief', role: 'muse', permissions: ['read', 'write'],
      scope: {
        allowDiagnostics: true, allowReadingStateWrite: true,
        allowAdminApprovalProxy: true,
      },
    });
  expect(tokenRes.status).toBe(200);
  const auth = { Authorization: `Bearer ${tokenRes.body.token}` };
  const runtime = await getRuntimeDb();
  const partitionPath = path.join(
    tempDir,
    `muse-message-dispositions.${createHash('sha256').update(GROUP).digest('hex').slice(0, 16)}.json`,
  );
  const readPartition = async () => JSON.parse(
    await fs.readFile(partitionPath, 'utf8'),
  );
  const seedScenario = async (suffix, contact) => {
    const user = await db.addUser({
      name: `合成用户${suffix}`, isRead: false, unreadDays: 6,
      frozen: false, whatsapp_contact_id: contact,
      isDevotionalUser: true, primaryGroupId: GROUP,
    });
    const messageId = `msg-r8-${suffix}`;
    await db.saveWhatsAppMessages([{
      id: messageId, chatId: GROUP,
      from: { id: contact, name: `合成用户${suffix}` },
      message: '合成补读汇报',
      timestamp: Date.parse(`${DATE}T17:00:00+08:00`),
      mentionedUsers: [], raw: { messageType: 'conversation' },
    }]);
    auditLogs.push({
      id: `a-r8-${suffix}`, createdAt: `${DATE}T09:00:00.000Z`,
      phase: 'event_driven', groupId: GROUP, messageId,
      result: 'processed', reason: 'invalid_date', userId: user.id,
      details: {
        saved: 0,
        results: [{
          success: false, saved: false, reason: 'invalid_date',
          date: '2027-27-31', userId: user.id,
        }],
      },
    });
    const eventsRes = await request(app).get('/api/muse/message-events')
      .query({ groupId: GROUP, date: DATE }).set(auth);
    const event = eventsRes.body.events
      .find(item => item.userId === user.id
        && item.classification === 'unrecorded_invalid_date');
    expect(event).toBeTruthy();
    return {
      user, event,
      body: {
        groupId: GROUP, date: DATE, eventId: event.eventId, userId: user.id,
        action: 'set_unread_days', payload: { unreadDays: 1 },
        correctionDays: 5, formulaText: '未读6−5=1',
        reason: '合成人工核对', approvalBasis: 'designated_handler',
      },
    };
  };
  const post = body => request(app)
    .post('/api/muse/message-events/dispositions').set(auth).send(body);
  const credentialCounts = dispositionId => ({
    events: runtime.prepare(
      'SELECT COUNT(*) AS count FROM reading_state_events WHERE id = ?',
    ).get(`disp-state:${dispositionId}`).count,
    stateAudits: runtime.prepare(
      'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
    ).get(`disp-state-audit:${dispositionId}`).count,
    dispAudits: runtime.prepare(
      'SELECT COUNT(*) AS count FROM reading_state_audit WHERE id = ?',
    ).get(`disp-audit:${dispositionId}`).count,
  });

  // ① C-P0-2 提交后异常：断言注入确已抛出、原 intent 身份
  // 与最终处置一致、状态命令只进入一次、凭证核实 finalize。
  const first = await seedScenario('a', '10000000031@s.whatsapp.net');
  let throwAfterCommit = true;
  let intentIdAtThrow = null;
  const callsBeforeFirst = mutationCalls;
  mutationHook = async (...args) => {
    const result = await db.applyReadingStateMutation(...args);
    mutationHook = null;
    const partition = await readPartition();
    const entry = Object.values(partition.entries)
      .find(item => item.eventId === first.event.eventId);
    intentIdAtThrow = entry.executionIntent.executionId;
    expect(entry.executionStage).toBe('state_executing');
    expect(entry.executionIntent.credentialAtomic).toBe(true);
    if (throwAfterCommit) {
      throwAfterCommit = false;
      throw new Error('synthetic post-commit failure');
    }
    return result;
  };
  // hook 内已执行真实事务并抛错：外层 wrappedDb 不得再执行。
  const origWrapped = wrappedDb.applyReadingStateMutation;
  wrappedDb.applyReadingStateMutation = async (...args) => {
    mutationCalls += 1;
    if (mutationHook) return mutationHook(...args);
    return db.applyReadingStateMutation(...args);
  };
  const resFirst = await post(first.body);
  wrappedDb.applyReadingStateMutation = origWrapped;
  expect(throwAfterCommit).toBe(false);
  expect(intentIdAtThrow).toBeTruthy();
  expect(resFirst.status).toBe(201);
  expect(resFirst.body.disposition.dispositionId).toBe(intentIdAtThrow);
  expect(mutationCalls - callsBeforeFirst).toBe(1);
  expect((await db.getUserById(first.user.id)).unreadDays).toBe(1);
  expect(credentialCounts(intentIdAtThrow))
    .toEqual({ events: 1, stateAudits: 1, dispAudits: 1 });

  // ② audit_pending 原执行快照：503 时分区快照身份/前后态，
  // 篡改快照标记后重试审计带标记，证明取自原执行快照而非
  // 请求算式；状态命令重试零进入。
  const second = await seedScenario('b', '10000000032@s.whatsapp.net');
  failDispAuditOnce = true;
  const resSecond1 = await post(second.body);
  expect(resSecond1.status).toBe(503);
  let partition = await readPartition();
  const pendingKey = Object.keys(partition.entries)
    .find(key => partition.entries[key].eventId === second.event.eventId);
  const pending = partition.entries[pendingKey];
  expect(pending.executionStage).toBe('audit_pending');
  expect(pending.previousState.unreadDays).toBe(6);
  expect(pending.nextState.unreadDays).toBe(1);
  partition.entries[pendingKey] = {
    ...pending,
    previousState: { ...pending.previousState, snapshotMarker: 'orig-exec' },
  };
  await fs.writeFile(partitionPath, JSON.stringify(partition));
  const callsBeforeRetry = mutationCalls;
  const resSecond2 = await post(second.body);
  expect(resSecond2.status).toBe(200);
  expect(resSecond2.body.disposition.dispositionId).toBe(pending.dispositionId);
  expect(mutationCalls).toBe(callsBeforeRetry);
  const auditRows = await db.listReadingStateAuditEntries({
    id: `disp-audit:${pending.dispositionId}`,
  });
  expect(auditRows).toHaveLength(1);
  expect(auditRows[0].previousState.snapshotMarker).toBe('orig-exec');
  expect(auditRows[0].nextState.unreadDays).toBe(1);
  expect(credentialCounts(pending.dispositionId))
    .toEqual({ events: 1, stateAudits: 1, dispAudits: 1 });

  // ③ C-P0-3 锁超时不接管：A 事务前挂起持锁，时钟推进使
  // claim 过期，B 等锁超时 409 且不改 claim/不执行；A 完成
  // 后 B 同参幂等。
  const third = await seedScenario('c', '10000000033@s.whatsapp.net');
  let releaseMutation;
  let mutationEntered;
  const entered = new Promise(resolve => { mutationEntered = resolve; });
  mutationHook = async () => {
    mutationEntered();
    await new Promise(resolve => { releaseMutation = resolve; });
    mutationHook = null;
  };
  const callsBeforeThird = mutationCalls;
  const postA = Promise.resolve(post(third.body));
  await entered;
  partition = await readPartition();
  const aEntry = Object.values(partition.entries)
    .find(item => item.eventId === third.event.eventId);
  currentNow = new Date(currentNow.getTime() + 2 * 60 * 60 * 1000);
  // claim 已过期实证（第九轮 C-P0-3）：推进量远超 TTL 常量，
  // B 的 409 只能是等锁超时（新鲜 claim 拒绝不成立），且
  // 实测等待达到锁超时量级。
  expect(currentNow.getTime() - Date.parse(aEntry.claimedAt))
    .toBeGreaterThan(DISPOSITION_CLAIM_STALE_MS);
  const waitStarted = Date.now();
  const resB = await post(third.body);
  expect(Date.now() - waitStarted).toBeGreaterThanOrEqual(200);
  expect(resB.status).toBe(409);
  expect(resB.body.code).toBe('MUSE_DISPOSITION_IN_PROGRESS');
  partition = await readPartition();
  const duringB = Object.values(partition.entries)
    .find(item => item.eventId === third.event.eventId);
  expect(duringB.claimNonce).toBe(aEntry.claimNonce);
  expect(duringB.dispositionId).toBe(aEntry.dispositionId);
  expect(mutationCalls - callsBeforeThird).toBe(1);
  releaseMutation();
  const resA = await postA;
  expect(resA.status).toBe(201);
  expect(resA.body.disposition.dispositionId).toBe(aEntry.dispositionId);
  const resB2 = await post(third.body);
  expect(resB2.status).toBe(200);
  expect(resB2.body.idempotent).toBe(true);
  expect(mutationCalls - callsBeforeThird).toBe(1);
  expect(credentialCounts(aEntry.dispositionId))
    .toEqual({ events: 1, stateAudits: 1, dispAudits: 1 });
  currentNow = new Date(`${DATE}T23:35:00+08:00`);

  // ④ 过期 claim 接管交错：落盘 state_executing 无凭证且
  // 余额=修正前，核实未执行后接管只执行一次；接管执行中
  // 并发同参等锁超时不改变所有权。
  const fourth = await seedScenario('d', '10000000034@s.whatsapp.net');
  const fingerprint = createHash('sha256').update(JSON.stringify({
    groupId: GROUP, date: DATE, eventId: fourth.event.eventId,
    userId: fourth.user.id, action: 'set_unread_days',
    payload: { unreadDays: 1 }, correctionDays: 5,
    formulaText: '未读6−5=1',
    formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
    reason: '合成人工核对', approvalBasis: 'designated_handler',
    approvalNote: null, registerOnly: false, dispositionType: 'corrected',
    memberConfirmation: false, linkedDispositionId: null,
    unresolvedMemberRef: null,
  })).digest('hex');
  partition = await readPartition();
  const expiredKey = `${DATE}|${GROUP}|${fourth.event.eventId}|u:${fourth.user.id}`;
  partition.entries[expiredKey] = {
    dispositionId: 'disp-expired-r8', eventId: fourth.event.eventId,
    groupId: GROUP, date: DATE, userId: fourth.user.id,
    classification: 'unrecorded_invalid_date',
    dispositionType: 'corrected', status: 'applying',
    executionStage: 'state_executing', stateCommandRequired: true,
    registerOnly: false, action: 'set_unread_days',
    payload: { unreadDays: 1 }, correctionDays: 5,
    formula: { previousUnreadDays: 6, completedDays: 5, nextUnreadDays: 1, kind: 'backfill' },
    formulaText: '未读6−5=1', reason: '合成人工核对',
    approvalBasis: 'designated_handler', approvalNote: null,
    memberConfirmation: false, unresolvedMemberRef: null,
    linkedDispositionId: null, handledBy: 'synthetic-chief',
    handledAt: null, claimedAt: `${DATE}T10:00:00.000Z`,
    claimNonce: 'nonce-expired-r8', claimReleased: false,
    executionVersion: 1, stateApplied: false,
    previousState: null, nextState: null, fingerprint,
    executionIntent: {
      credentialAtomic: true, executionId: 'disp-expired-r8',
      startedAt: `${DATE}T10:00:00.000Z`,
    },
    history: [], attempts: [],
  };
  await fs.writeFile(partitionPath, JSON.stringify(partition));
  let releaseTakeover;
  let takeoverEntered;
  const takeoverPromise = new Promise(resolve => { takeoverEntered = resolve; });
  mutationHook = async () => {
    takeoverEntered();
    await new Promise(resolve => { releaseTakeover = resolve; });
    mutationHook = null;
  };
  const callsBeforeFourth = mutationCalls;
  const postTakeover = Promise.resolve(post(fourth.body));
  await takeoverPromise;
  partition = await readPartition();
  const takeoverEntry = partition.entries[expiredKey];
  expect(takeoverEntry.claimNonce).not.toBe('nonce-expired-r8');
  const resConcurrent = await post(fourth.body);
  expect(resConcurrent.status).toBe(409);
  expect(resConcurrent.body.code).toBe('MUSE_DISPOSITION_IN_PROGRESS');
  partition = await readPartition();
  expect(partition.entries[expiredKey].claimNonce)
    .toBe(takeoverEntry.claimNonce);
  releaseTakeover();
  const resTakeover = await postTakeover;
  expect([200, 201]).toContain(resTakeover.status);
  expect(mutationCalls - callsBeforeFourth).toBe(1);
  expect((await db.getUserById(fourth.user.id)).unreadDays).toBe(1);
  expect(credentialCounts(resTakeover.body.disposition.dispositionId))
    .toEqual({ events: 1, stateAudits: 1, dispAudits: 1 });
});


test('R9 R8-P1-1 real repository edit order: E1 E2 replay-E1 keeps E2 in SQLite and JSON, original timestamp kept', async () => {
  const ts = Date.parse('2027-01-01T17:00:00+08:00');
  const row = (message, raw) => ({
    id: 'msg-edit-r9', chatId: GROUP,
    from: { id: '10000000001@s.whatsapp.net', name: 'S' },
    message, timestamp: ts, mentionedUsers: [], raw,
  });
  await db.saveWhatsAppMessages([row('补读5天', { messageType: 'conversation' })]);
  const edit = (message, editHash, editTimestamp) => row(message, {
    messageType: 'conversation', edited: true, editHash, editTimestamp,
  });
  await db.saveWhatsAppMessages([edit('补读3天', 'aaaaaaaaaaaaaaaa', ts + 1000)]);
  await db.saveWhatsAppMessages([edit('', 'bbbbbbbbbbbbbbbb', ts + 2000)]);
  // 旧编辑 E1 重放（摘要已见）与更旧时间戳编辑均不覆盖 E2。
  await db.saveWhatsAppMessages([edit('补读3天', 'aaaaaaaaaaaaaaaa', ts + 1000)]);
  await db.saveWhatsAppMessages([edit('补读1天', 'cccccccccccccccc', ts + 500)]);
  const rows = await db.getWhatsAppMessages({
    chatId: GROUP, fromTimestamp: ts - 1000, toTimestamp: ts + 1000,
  });
  const stored = rows.find(item => item.id === 'msg-edit-r9');
  expect(stored.message).toBe('');
  expect(stored.timestamp).toBe(ts);
  expect(stored.raw).toMatchObject({
    edited: true, editHash: 'bbbbbbbbbbbbbbbb',
  });
  expect(stored.raw.editSeenHashes).toContain('aaaaaaaaaaaaaaaa');
  const jsonRows = JSON.parse(await fs.readFile(
    path.join(tempDir, 'whatsapp-messages.json'), 'utf8',
  ));
  const jsonStored = jsonRows.find(item => item.id === 'msg-edit-r9');
  expect(jsonStored.message).toBe('');
  expect(jsonStored.timestamp).toBe(ts);
  expect(jsonStored.raw.editHash).toBe('bbbbbbbbbbbbbbbb');
});

test('R10 R8-P1-1/R10-P1-2 real repository+orchestrator+gate edit chain, replay rejected, A-B-A accepted', async () => {
  const { EventEmitter } = await import('node:events');
  const express = (await import('express')).default;
  const request = (await import('supertest')).default;
  const { CheckinOrchestrator } = await import(
    '../../../backend/domain/checkin/orchestrator.js'
  );
  const { createMessageEventMapperMethods } = await import(
    '../../../api/whatsapp-enhanced/message-event-mapper.js'
  );
  const { BusEvents } = await import('../../../backend/messaging/message-bus.js');
  const {
    resolveOperationalDayWindow, shiftOperationalDate,
    recomputeUserStateFromRecordChange,
  } = await import('../../../backend/domain/checkin/recompute-service.js');
  const { listAutoCheckinAuditLogs } = await import(
    '../../../backend/domain/checkin/auto-checkin-audit-log-service.js'
  );
  const { buildMuseRouter } = await import('../../../backend/routes/muse.js');
  const { requireAdminAuth } = await import('../../../backend/middleware/auth.js');
  const { generateApiToken } = await import('../../../backend/routes/api-token.js');
  const { signAccessToken } = await import('../../../backend/auth/jwt.js');

  const GROUP_R10 = '100000000000000077@g.us';
  const senderId = '10000000077@s.whatsapp.net';
  const user = await db.addUser({
    name: '合成编辑链用户', isRead: false, unreadDays: 6, frozen: false,
    whatsapp_contact_id: senderId, isDevotionalUser: true,
    primaryGroupId: GROUP_R10,
  });
  await db.saveAutoCheckinConfig({
    enabled: true, monitoredGroups: [GROUP_R10], maxUnreadDays: 7,
    resetHour: 4, resetMinute: 5,
  });
  const ts = Date.now() - 60000;
  const businessDate = new Date(ts + 8 * 3600000).toISOString().slice(0, 10);
  const original = {
    id: 'msg-edit-chain-r10', chatId: GROUP_R10,
    from: { id: senderId, name: user.name },
    message: '补读5天', timestamp: ts, mentionedUsers: [],
    raw: { messageType: 'conversation' },
  };
  await db.saveWhatsAppMessages([original]);
  const bus = new EventEmitter();
  const orchestrator = new CheckinOrchestrator({ db, messageBus: bus });
  orchestrator.start();
  await orchestrator.applyAutoCheckin(original, '实时', true);
  let records = await db.getCheckinRecords({ messageId: original.id });
  expect(records).toHaveLength(1);
  expect(records[0].days).toBe(5);
  expect((await db.getUserById(user.id)).unreadDays).toBe(1);

  const methods = createMessageEventMapperMethods({
    refreshConnectionActivity: () => {},
    registry: { get: () => orchestrator },
    messageBus: bus,
    BusEvents,
    resolveOperationalDayWindow,
    shiftOperationalDate,
    recomputeUserStateFromRecordChange,
    MAX_HISTORY_MESSAGES: 100,
    MAX_PUSH_NAME_CACHE_SIZE: 100,
    trimMapToSize: () => {},
    db,
  });
  const ctx = {
    ...methods, messageHistory: [], pushNameCache: new Map(),
    extractMentions: async () => [],
    processGroupMessage: async () => {},
    processAutoCheckin: async () => {},
    isStatisticTrigger: () => false,
    recordIgnoredStatisticTrigger: () => {},
    _savePushNameCache: async () => {},
  };
  const edit = (text, timestampMs) => ({
    key: { id: original.id, remoteJid: GROUP_R10, participant: senderId },
    pushName: user.name,
    update: {
      message: {
        protocolMessage: {
          type: 3, timestampMs,
          editedMessage: { conversation: text },
        },
      },
      messageTimestamp: Math.floor(timestampMs / 1000),
    },
  });
  const waitForDays = async days => {
    for (let i = 0; i < 50; i += 1) {
      records = await db.getCheckinRecords({ messageId: original.id });
      if (records.length === 1 && records[0].days === days) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`records did not reach days=${days}: ${JSON.stringify(records)}`);
  };

  // 编辑落库 -> 编排器撤销旧记录 -> 精确重算。
  await methods.handleMessageUpdate.call(ctx, [edit('补读3天', ts + 1000)]);
  await waitForDays(3);
  expect((await db.getUserById(user.id)).unreadDays).toBe(3);
  let stored = (await db.getWhatsAppMessages({
    chatId: GROUP_R10, fromTimestamp: ts - 1000, toTimestamp: ts + 1000,
  })).find(item => item.id === original.id);
  expect(stored.message).toBe('补读3天');
  expect(stored.timestamp).toBe(ts);
  expect(stored.raw).toMatchObject({ edited: true, editTimestamp: ts + 1000 });
  let editAudits = [];
  for (let i = 0; i < 50 && editAudits.length === 0; i += 1) {
    editAudits = (await listAutoCheckinAuditLogs({ groupId: GROUP_R10 }))
      .filter(entry => entry.phase === 'edit' && entry.messageId === original.id);
    if (editAudits.length === 0) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  expect(editAudits.length).toBeGreaterThanOrEqual(1);
  expect(editAudits[0].details.results[0].line).toBe('补读3天');

  // 同版本重放：仓储拒绝，mapper 跳过编排器，记录不变。
  await methods.handleMessageUpdate.call(ctx, [edit('补读3天', ts + 1000)]);
  await new Promise(resolve => setTimeout(resolve, 300));
  records = await db.getCheckinRecords({ messageId: original.id });
  expect(records).toHaveLength(1);
  expect(records[0].days).toBe(3);
  expect((await db.getUserById(user.id)).unreadDays).toBe(3);

  // 改回旧文本（新版本）：接受并重算回 5 天。
  await methods.handleMessageUpdate.call(ctx, [edit('补读5天', ts + 2000)]);
  await waitForDays(5);
  expect((await db.getUserById(user.id)).unreadDays).toBe(1);
  stored = (await db.getWhatsAppMessages({
    chatId: GROUP_R10, fromTimestamp: ts - 1000, toTimestamp: ts + 1000,
  })).find(item => item.id === original.id);
  expect(stored.message).toBe('补读5天');

  // gate 读回：编辑行合法、已入账、balanced。
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'gated';
  process.env.MUSE_MESSAGE_VERSION_SECRET = 'synthetic-r10-secret-0123456789abcdef';
  process.env.JWT_SECRET = 'synthetic-r10-jwt-secret-0123456789';
  const app = express();
  app.use(express.json());
  app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
  app.use('/api/muse', buildMuseRouter({
    db,
    schedulerRegistry: { getTask: id => ({ id, enabled: true, running: false }) },
    notify: async () => {},
    getConnectionStatus: async () => ({ connected: true, phase: 'ready_for_send' }),
    getDiagnostics: async () => ({ dayHealth: { totalRecords: 0, consistencyIssues: [] } }),
    fetchPreview: async ({ groupId }) => ({
      text: 'synthetic', snapshot: { groupId, memberCount: 1, syncedAt: new Date().toISOString() },
      mentionableUsers: [], summary: {},
    }),
    sendStats: async () => ({ success: true }),
  }));
  const admin = `Bearer ${signAccessToken({ role: 'admin', name: 'synthetic-admin' })}`;
  const tokenRes = await request(app).post('/api/auth/tokens')
    .set('Authorization', admin)
    .send({
      name: 'synthetic-chief', role: 'muse',
      permissions: ['read', 'write'],
      scope: { allowDiagnostics: true, allowReadingStateWrite: true },
    });
  expect(tokenRes.status).toBe(200);
  const gate = await request(app).get('/api/muse/message-events')
    .query({ groupId: GROUP_R10, date: businessDate })
    .set('Authorization', `Bearer ${tokenRes.body.token}`);
  expect(gate.status).toBe(200);
  expect(gate.body.coverage.messagesUnavailable).toBe(false);
  const event = gate.body.events.find(item => item.edited === true
    && item.senderName === user.name);
  expect(event).toBeTruthy();
  expect(['recorded', 'duplicate']).toContain(event.classification);
  expect(event.applied).toBe(true);
  expect(gate.body.summary.unhandledUnrecorded).toBe(0);
  expect(gate.body.summary.gate.balanced).toBe(true);
});

test('R11 R10-P1-2 real repository noversion A-B-A rejection carries contentDiffers and version fields', async () => {
  const ts = Date.now() - 60000;
  const { createHash: hash } = await import('node:crypto');
  const editHash = text => hash('sha256')
    .update(`noversion\nconversation\n${text}`)
    .digest('hex').slice(0, 16);
  const row = (message, raw) => ({
    id: 'msg-edit-noversion-r11', chatId: GROUP,
    from: { id: '10000000001@s.whatsapp.net', name: 'S' },
    message, timestamp: ts, mentionedUsers: [], raw,
  });
  await db.saveWhatsAppMessages([
    row('补读1天', { messageType: 'conversation' }),
  ]);
  const edit = text => row(text, {
    messageType: 'conversation', edited: true,
    editHash: editHash(text), editTimestamp: null,
  });
  const first = await db.saveWhatsAppMessages([edit('补读5天')]);
  expect(first.rejectedEdits).toEqual([]);
  const second = await db.saveWhatsAppMessages([edit('补读3天')]);
  expect(second.rejectedEdits).toEqual([]);
  // 无版本改回旧文本：摘要与已见内容摘要冲突被拒绝，
  // 拒绝条目须带 contentDiffers=true 与双方版本 null，
  // mapper 据此落 gate 证据（r11 int 用例）。
  const back = await db.saveWhatsAppMessages([edit('补读5天')]);
  expect(back.rejectedEdits).toHaveLength(1);
  expect(back.rejectedEdits[0]).toMatchObject({
    id: 'msg-edit-noversion-r11',
    reason: 'stale_or_replayed_edit',
    contentDiffers: true,
    editTimestamp: null,
    existingEditTimestamp: null,
  });
  expect(back.jsonRejectedEdits[0]).toMatchObject({
    contentDiffers: true, editTimestamp: null,
    existingEditTimestamp: null,
  });
  const stored = (await db.getWhatsAppMessages({
    chatId: GROUP, fromTimestamp: ts - 1000, toTimestamp: ts + 1000,
  })).find(item => item.id === 'msg-edit-noversion-r11');
  expect(stored.message).toBe('补读3天');
  // 同内容重放拒绝 contentDiffers=false，不落证据。
  const replay = await db.saveWhatsAppMessages([edit('补读3天')]);
  expect(replay.rejectedEdits[0].contentDiffers).toBe(false);
});
