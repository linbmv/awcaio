// 双模复核第十二轮整改合成测试：open 2 项 P0 代码侧
// 区分性证据。C-P0-7 fetch 历史路径复用 mapper 提取
// 契约（密文/包装文本/stub/协议编辑入库形态与 gate
// 阻塞/放行，普通媒体不误挡，存量无 raw 占位行
// fail-closed）；第7项 compare handled 归属绑定
// dispositionId 唯一匹配反例。grep/盘点/生产 compare
// 由非施工方独立执行，不在此冒充。全部合成数据。
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { requireAdminAuth } from '../../../backend/middleware/auth.js';
import { generateApiToken } from '../../../backend/routes/api-token.js';
import { buildMuseRouter } from '../../../backend/routes/muse.js';
import {
  createHistoryCacheMethods,
} from '../../../api/whatsapp-enhanced/history-cache.js';
import { signAccessToken } from '../../../backend/auth/jwt.js';

const G1 = '100000000000000001@g.us';
const G2 = '100000000000000002@g.us';
const DATE = '2027-01-01';
const SENDER = '10000000001@s.whatsapp.net';
let dir, app, db, chiefToken, currentNow;
let messagesByGroup, inboxByGroup, auditByGroup, users, recordsByGroup;
let previousVersionSecret;

const admin = () => `Bearer ${signAccessToken({ role: 'admin', name: 'synthetic-admin' })}`;
const auth = token => ({ Authorization: `Bearer ${token}` });
const at = time => Date.parse(`${DATE}T${time}+08:00`);
const partitionFile = groupId => path.join(
  dir,
  `muse-message-dispositions.${createHash('sha256').update(groupId).digest('hex').slice(0, 16)}.json`,
);

async function messageEvents(groupId = G1, date = DATE) {
  const res = await request(app).get('/api/muse/message-events')
    .query({ groupId, date }).set(auth(chiefToken));
  expect(res.status).toBe(200);
  return res.body;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-dual-r12-'));
  process.env.DATA_DIR = dir;
  process.env.MUSE_ROLE_ENABLED = 'true';
  process.env.MUSE_STATS_SEND_MODE = 'gated';
  previousVersionSecret = process.env.MUSE_MESSAGE_VERSION_SECRET;
  process.env.MUSE_MESSAGE_VERSION_SECRET = 'synthetic-r12-secret';
  users = [
    { id: 'u1', name: 'Synthetic User A', primaryGroupId: G1, isRead: false, unreadDays: 6, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: SENDER },
    { id: 'u2', name: 'Synthetic User C', primaryGroupId: G2, isRead: true, unreadDays: 0, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000002@s.whatsapp.net' },
  ];
  messagesByGroup = { [G1]: [], [G2]: [] };
  inboxByGroup = { [G1]: [], [G2]: [] };
  auditByGroup = { [G1]: [], [G2]: [] };
  recordsByGroup = { [G1]: [], [G2]: [] };
  currentNow = new Date(`${DATE}T23:35:00+08:00`);
  db = {
    getUsers: jest.fn(async () => users),
    getUserById: jest.fn(async id => users.find(user => user.id === id) || null),
    getConfig: jest.fn(async () => ({ resetHour: 4, resetMinute: 5, lastReset: DATE })),
    getAutoCheckinConfig: jest.fn(async () => ({ monitoredGroups: [G1, G2] })),
    listGroupMemberSnapshots: jest.fn(async () => [G1, G2].map(groupId => ({ groupId, groupName: 'Synthetic' }))),
    listNoKeywordInbox: jest.fn(async ({ groupId }) => inboxByGroup[groupId] || []),
    getWhatsAppMessages: jest.fn(async ({ chatId }) => messagesByGroup[chatId] || []),
    getCheckinRecords: jest.fn(async ({ chatId, messageId }) => (recordsByGroup[chatId] || [])
      .filter(record => !messageId || record.messageId === messageId)),
    listReadingStateEvents: jest.fn(async () => []),
    listReadingStateAuditEntries: jest.fn(async () => []),
    modifyUser: jest.fn(async (id, transform) => {
      const user = users.find(item => item.id === id);
      const next = transform(user, { resetHour: 4, resetMinute: 5 });
      if (next) Object.assign(user, next);
      return user;
    }),
    updateUser: jest.fn(async (id, updates) => ({ ...(users.find(user => user.id === id) || {}), ...updates })),
    appendReadingStateEvent: jest.fn(async event => ({ id: event.id || 'ev-syn', ...event })),
    appendReadingStateAuditEntry: jest.fn(async audit => ({ id: audit.id || 'au-syn', ...audit })),
    applyReadingStateMutation: jest.fn(async (id, transform, { buildEvent, buildAudit } = {}) => {
      const before = { ...(users.find(item => item.id === id) || {}) };
      const user = await db.modifyUser(id, transform);
      const changed = Boolean(user) && (before.unreadDays !== user.unreadDays
        || before.isRead !== user.isRead || before.frozen !== user.frozen);
      if (!changed) return { found: Boolean(user), changed: false, user, event: null, audit: null };
      const eventPayload = buildEvent ? buildEvent(user) : null;
      const event = eventPayload ? await db.appendReadingStateEvent(eventPayload) : null;
      const auditPayload = buildAudit ? buildAudit(user, event) : null;
      const audit = auditPayload ? await db.appendReadingStateAuditEntry(auditPayload) : null;
      return { found: true, changed: true, user, event, audit };
    }),
  };
  app = express();
  app.use(express.json());
  app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
  app.use('/api/muse', buildMuseRouter({
    db,
    schedulerRegistry: { getTask: jest.fn(id => ({ id, enabled: true, running: false, lastRunAt: null, lastSuccessAt: null, lastResult: null })) },
    notify: jest.fn(async () => {}),
    getConnectionStatus: async () => ({ connected: true, phase: 'ready_for_send', lastError: null, reconnectAttempts: 0 }),
    getDiagnostics: async () => ({ dayHealth: { totalRecords: 0, consistencyIssues: [] } }),
    fetchPreview: async ({ groupId }) => ({
      text: `synthetic stats ${groupId}`,
      snapshot: { groupId, memberCount: 1, syncedAt: currentNow.toISOString() },
      mentionableUsers: [],
      summary: {},
    }),
    sendStats: jest.fn(async () => ({ success: true })),
    nowProvider: () => currentNow,
    detectorOverride: () => null,
    listAuditLogs: jest.fn(async ({ groupId, date }) => (auditByGroup[groupId] || [])
      .filter(entry => (entry._fileDate || DATE) === date)),
  }));
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ error: error.message, code: error.code }));
  const res = await request(app).post('/api/auth/tokens').set('Authorization', admin())
    .send({
      name: 'synthetic-chief', role: 'muse', permissions: ['read', 'write'],
      scope: { allowDiagnostics: true, allowReadingStateWrite: true, allowAdminApprovalProxy: true },
    });
  expect(res.status).toBe(200);
  chiefToken = res.body.token;
});
afterEach(async () => {
  delete process.env.DATA_DIR;
  delete process.env.MUSE_ROLE_ENABLED;
  delete process.env.MUSE_STATS_SEND_MODE;
  if (previousVersionSecret === undefined) {
    delete process.env.MUSE_MESSAGE_VERSION_SECRET;
  } else {
    process.env.MUSE_MESSAGE_VERSION_SECRET = previousVersionSecret;
  }
  await fs.rm(dir, { recursive: true, force: true });
});

const historyMethods = createHistoryCacheMethods({
  path,
  fs,
  normalizeJid: value => value,
  formatPhoneNumber: value => value,
  MAX_PUSH_NAME_CACHE_SIZE: 100,
  trimMapToSize: () => {},
  db: {},
});
const fetchRow = (id, message, extra = {}) => ({
  key: { id, participant: SENDER, remoteJid: G1 },
  pushName: 'Synthetic Sender',
  message,
  messageTimestamp: Math.floor(at('17:00:00') / 1000),
  ...extra,
});
const normalize = raw => historyMethods._normalizeMessages(raw, G1);

test('C-P0-7 fetch 路径入库形态：密文/未知包装/协议编辑落标记，包装文本解包，闭集 stub 不落流水，普通媒体空正文带类型', () => {
  const rows = normalize([
    // CIPHERTEXT stub=2 空载荷：非闭集，无法证明无正文。
    fetchRow('m-cipher', {}, { messageStubType: 2 }),
    fetchRow('m-cipher-null', null, { messageStubType: 2 }),
    // ephemeral/viewOnce 包装文本须解包提取，不得压占位。
    fetchRow('m-wrapped', {
      ephemeralMessage: {
        message: { extendedTextMessage: { text: '补读3天' } },
      },
    }),
    fetchRow('m-viewonce', {
      viewOnceMessage: {
        message: { imageMessage: { caption: '补读2天' } },
      },
    }),
    // 闭集无内容 stub（27 GROUP_PARTICIPANT_ADD）空载荷。
    fetchRow('m-stub-closed', {}, { messageStubType: 27 }),
    // 普通媒体无 caption：确无正文，空正文+真实类型。
    fetchRow('m-media', { imageMessage: {} }),
    // 媒体带 caption：正文提取。
    fetchRow('m-caption', { imageMessage: { caption: '合成说明文字' } }),
    // 协议编辑：fetch 无编辑语义，独立 marker id。
    fetchRow('m-edit-event', {
      protocolMessage: {
        type: 3,
        key: { id: 'm-original' },
        editedMessage: { conversation: '补读5天' },
        timestampMs: at('18:00:00'),
      },
    }),
    // 未知包装：无法提取。
    fetchRow('m-unknown', { futureThingMessage: { text: '补读1天' } }),
    // 系统 protocol（撤回）无正文：不落流水（mapper 同口径）。
    fetchRow('m-revoke', {
      protocolMessage: { type: 0, key: { id: 'm-original' } },
    }),
  ]);
  const byId = new Map(rows.map(row => [row.id, row]));
  expect(rows.some(row => row.message === '[媒体消息]')).toBe(false);
  expect(byId.get('m-cipher')).toMatchObject({
    message: '', chatId: G1, timestamp: at('17:00:00'),
    raw: { messageType: 'unrecognizedMessage' },
  });
  expect(byId.get('m-cipher-null')?.raw)
    .toEqual({ messageType: 'unrecognizedMessage' });
  expect(byId.get('m-wrapped')).toMatchObject({
    message: '补读3天',
    raw: { messageType: 'extendedTextMessage' },
  });
  expect(byId.get('m-viewonce')).toMatchObject({
    message: '补读2天',
    raw: { messageType: 'imageMessage' },
  });
  expect(byId.has('m-stub-closed')).toBe(false);
  expect(byId.get('m-media')).toMatchObject({
    message: '',
    raw: { messageType: 'imageMessage' },
  });
  expect(byId.get('m-caption')).toMatchObject({
    message: '合成说明文字',
    raw: { messageType: 'imageMessage' },
  });
  const editMarker = rows.find(row => row.raw?.edited === true);
  expect(editMarker).toBeTruthy();
  expect(editMarker.id).toMatch(/^m-edit-event:unrecognized-fetch-edit:[a-f0-9]{16}$/u);
  expect(editMarker).toMatchObject({
    message: '',
    raw: {
      messageType: 'unrecognizedMessage', edited: true,
      originalMessageId: 'm-original',
    },
  });
  expect(byId.get('m-unknown')).toMatchObject({
    message: '',
    raw: { messageType: 'unrecognizedMessage' },
  });
  expect(byId.has('m-revoke')).toBe(false);
  expect(rows).toHaveLength(8);
});

test('C-P0-7 fetch 行 gate 结果：密文/包装汇报/协议编辑阻塞，普通媒体与闭集 stub 放行，存量无 raw 占位 fail-closed', async () => {
  const gateFor = async rawMessages => {
    messagesByGroup[G1] = normalize(rawMessages);
    return messageEvents();
  };

  // 密文标记行：unrecorded_report_like 未处置，gate 阻塞。
  let gate = await gateFor([
    fetchRow('m-cipher', {}, { messageStubType: 2 }),
  ]);
  expect(gate.events).toHaveLength(1);
  expect(gate.events[0]).toMatchObject({
    classification: 'unrecorded_report_like', handled: false,
    messageType: 'unrecognizedMessage',
  });
  expect(gate.summary.unhandledUnrecorded).toBe(1);
  expect(gate.summary.gate.balanced).toBe(false);

  // 包装汇报文本解包后进 detector：未入账阻塞，不静默豁免。
  gate = await gateFor([
    fetchRow('m-wrapped', {
      ephemeralMessage: {
        message: { extendedTextMessage: { text: '补读3天' } },
      },
    }),
  ]);
  expect(gate.events[0]).toMatchObject({
    classification: 'unrecorded_report_like', handled: false,
    messageType: 'extendedTextMessage',
  });
  expect(gate.summary.gate.balanced).toBe(false);

  // 协议编辑标记行阻塞待人工核对。
  gate = await gateFor([
    fetchRow('m-edit-event', {
      protocolMessage: {
        type: 3,
        key: { id: 'm-original' },
        editedMessage: { conversation: '补读5天' },
        timestampMs: at('18:00:00'),
      },
    }),
  ]);
  expect(gate.events[0]).toMatchObject({
    classification: 'unrecorded_report_like', handled: false,
  });
  expect(gate.summary.gate.balanced).toBe(false);

  // 普通媒体空正文带类型：non_report，不误挡。
  gate = await gateFor([fetchRow('m-media', { imageMessage: {} })]);
  expect(gate.events[0]).toMatchObject({ classification: 'non_report' });
  expect(gate.coverage.messagesUnavailable).toBe(false);
  expect(gate.summary.gate.balanced).toBe(true);

  // 闭集 stub 不落流水：无事件，gate 放行。
  gate = await gateFor([
    fetchRow('m-stub-closed', {}, { messageStubType: 27 }),
  ]);
  expect(gate.events).toHaveLength(0);
  expect(gate.summary.gate.balanced).toBe(true);

  // 存量无 raw '[媒体消息]' 占位行：结构无效 fail-closed。
  messagesByGroup[G1] = [{
    id: 'm-legacy-placeholder', chatId: G1,
    from: { id: SENDER, name: 'Synthetic Sender' },
    message: '[媒体消息]', timestamp: at('17:00:00'),
  }];
  gate = await messageEvents();
  expect(gate.coverage.messagesUnavailable).toBe(true);
  expect(gate.summary.gate.balanced).toBe(false);

  // 对照：用户真发该字面文本带 raw 文本类型，不误挡。
  messagesByGroup[G1] = [{
    id: 'm-literal', chatId: G1,
    from: { id: SENDER, name: 'Synthetic Sender' },
    message: '[媒体消息]', timestamp: at('17:00:00'),
    raw: { messageType: 'conversation' },
  }];
  gate = await messageEvents();
  expect(gate.coverage.messagesUnavailable).toBe(false);
  expect(gate.events[0]).toMatchObject({ classification: 'non_report' });
  expect(gate.summary.gate.balanced).toBe(true);
});

test('第7项 compare 归属：绑定 dispositionId 唯一匹配，同成员带版本/重复/dispositionId 不符均为 false 且输出脱敏', async () => {
  const { execFileSync } = await import('node:child_process');
  messagesByGroup[G1] = [{
    id: 'msg-syn-1', chatId: G1,
    from: { id: SENDER, name: 'Synthetic Sender' },
    message: '合成补读汇报', timestamp: at('17:00:00'),
  }];
  auditByGroup[G1] = [{
    id: 'a-syn-1', createdAt: `${DATE}T09:00:00.000Z`,
    phase: 'event_driven', groupId: G1, messageId: 'msg-syn-1',
    result: 'processed', reason: 'invalid_date', userId: 'u1',
    details: {
      saved: 0,
      results: [{
        success: false, saved: false, reason: 'invalid_date',
        date: '2027-27-31', userId: 'u1',
      }],
    },
  }];
  const first = await messageEvents();
  const event = first.events[0];
  const legacyEntry = {
    dispositionId: 'legacy-reg-1', eventId: event.eventId,
    groupId: G1, date: DATE, userId: 'u1',
    classification: 'unrecorded_invalid_date',
    dispositionType: 'registered', status: 'registered',
    registerOnly: true, action: null, payload: {},
    correctionDays: 5, formula: null, formulaText: null,
    approvalBasis: 'admin_approved',
    approvalNote: '批准人：合成管理员；出处：合成批准记录',
    handledBy: 'synthetic-chief',
    handledAt: `${DATE}T15:35:00.000Z`,
    claimedAt: `${DATE}T15:35:00.000Z`, stateApplied: true,
    fingerprint: 'synthetic-fp', history: [], attempts: [],
    previousState: null, nextState: null,
  };
  await fs.writeFile(partitionFile(G1), JSON.stringify({
    version: 2, groupId: G1, legacyMigrationComplete: true,
    entries: { [`${DATE}|${G1}|${event.eventId}`]: legacyEntry },
  }));
  const realGate = await messageEvents();
  expect(realGate.events[0].dispositions).toHaveLength(1);
  const env = {
    ...process.env, DATA_DIR: dir,
    EVIDENCE_EXECUTOR: 'synthetic-executor',
    SNAPSHOT_AT: '2027-01-01T20:00:00+08:00',
    SCRIPT_COMMIT: 'synthetic-script-commit',
    SERVER_COMMIT: 'synthetic-server-commit',
  };
  const runCompare = async getBody => {
    const getFile = path.join(dir, 'message-events-get.json');
    await fs.writeFile(getFile, JSON.stringify(getBody));
    const out = execFileSync(process.execPath, [
      'scripts/muse-legacy-evidence-compare.mjs',
      `--date=${DATE}`, `--get=${getFile}`,
    ], { cwd: process.cwd(), encoding: 'utf8', env });
    // 输出绝不含 eventId/userId/群ID/dispositionId/姓名/原文。
    expect(out).not.toContain(event.eventId);
    expect(out).not.toContain(G1);
    expect(out).not.toContain('legacy-reg-1');
    expect(out).not.toContain('Synthetic Sender');
    expect(out).not.toContain('合成补读汇报');
    expect(out).not.toContain('"u1"');
    return JSON.parse(out);
  };

  // 正例：真实路由 GET，唯一匹配归属成立。
  const base = await runCompare(realGate);
  expect(base.rows).toHaveLength(1);
  expect(base.rows[0]).toMatchObject({
    handled: true,
    handledByLegacyRegisterOnly: true,
    otherHandledDispositionCount: 0,
  });

  const variant = mutate => {
    const body = JSON.parse(JSON.stringify(realGate));
    mutate(body.events[0]);
    return body;
  };
  // 反例一：同成员另有带 boundMessageVersion 登记。
  let compare = await runCompare(variant(item => {
    item.dispositions.push({
      ...item.dispositions[0],
      dispositionId: 'disp-bound-version',
      boundMessageVersion: 'synthetic-bound-version',
    });
  }));
  expect(compare.rows[0].handledByLegacyRegisterOnly).toBe(false);
  expect(compare.rows[0].otherHandledDispositionCount).toBe(1);

  // 反例二：匹配条目本身带 boundMessageVersion。
  compare = await runCompare(variant(item => {
    item.dispositions[0] = {
      ...item.dispositions[0],
      boundMessageVersion: 'synthetic-bound-version',
    };
    item.disposition = item.dispositions[0];
  }));
  expect(compare.rows[0].handledByLegacyRegisterOnly).toBe(false);

  // 反例三：同成员重复登记（不同 dispositionId）。
  compare = await runCompare(variant(item => {
    item.dispositions.push({
      ...item.dispositions[0],
      dispositionId: 'disp-duplicate',
    });
  }));
  expect(compare.rows[0].handledByLegacyRegisterOnly).toBe(false);
  expect(compare.rows[0].otherHandledDispositionCount).toBe(1);

  // 反例四：同 dispositionId 重复出现于数组。
  compare = await runCompare(variant(item => {
    item.dispositions.push({ ...item.dispositions[0] });
  }));
  expect(compare.rows[0].handledByLegacyRegisterOnly).toBe(false);

  // 反例五：dispositionId 不符（数组与单数同改）。
  compare = await runCompare(variant(item => {
    item.dispositions[0] = {
      ...item.dispositions[0],
      dispositionId: 'disp-mismatch',
    };
    item.disposition = item.dispositions[0];
  }));
  expect(compare.rows[0].handledByLegacyRegisterOnly).toBe(false);
  expect(compare.rows[0].otherHandledDispositionCount).toBe(1);
});
