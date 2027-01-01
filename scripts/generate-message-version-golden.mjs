// messageVersion 跨时代 golden 向量独立生成（第七轮 N-P0-3）：
// 分别 git worktree 检出 era1/era2/era3 历史提交，在该提交的
// 实际 buildMuseRouter 上以同一合成 fixture 调
// GET /api/muse/message-events，取其返回的 messageVersion。
// 向量来源是历史实现本身，非当前实现手算；重跑本脚本应得到
// 与 tests/fixtures/message-version-golden.json 逐字一致的结果。
// 用法：node scripts/generate-message-version-golden.mjs [--write]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv.includes('--write') && process.argv.includes('--check')) {
  console.error('golden FAILED: --write and --check are mutually exclusive');
  process.exit(2);
}
const ERAS = [
  ['era1_127bd49', '127bd49'],
  ['era2_b91a548', 'b91a548'],
  ['era3_d90088f', 'd90088f'],
];
const G1 = '100000000000000001@g.us';
const DATE = '2027-01-01';
const SECRET = 'synthetic-golden-secret-0123456789abcdef';

const FIXTURES = {
  base: {
    message: { id: 'msg-syn-1', fromId: '10000000001@s.whatsapp.net', fromName: 'Synthetic Sender', text: '合成补读汇报', timestamp: '2027-01-01T17:00:00+08:00' },
    audit: { reason: 'invalid_date', userId: 'u1', resultDate: '2027-27-31', resultUserId: 'u1' },
    users: ['u1', 'u1b'],
  },
  self: {
    message: { id: 'msg-syn-1', fromId: '10000000099@s.whatsapp.net', fromName: 'Synthetic Sender', text: '我补读5天', timestamp: '2027-01-01T17:00:00+08:00' },
    audit: { reason: 'invalid_date', userId: null, resultDate: '2027-27-31', resultUserId: null },
    users: ['u1', 'u1b'],
  },
  rawedit: {
    message: { id: 'msg-syn-1', fromId: '10000000001@s.whatsapp.net', fromName: 'Synthetic Sender', text: '合成补读汇报', timestamp: '2027-01-01T17:00:00+08:00', rawEdited: true },
    audit: { reason: 'invalid_date', userId: 'u1', resultDate: '2027-27-31', resultUserId: 'u1' },
    users: ['u1', 'u1b'],
  },
  // 非空入账记录：recordTuples/记录计数进入版本输入。
  records: {
    message: { id: 'msg-syn-1', fromId: '10000000001@s.whatsapp.net', fromName: 'Synthetic Sender', text: '合成补读汇报', timestamp: '2027-01-01T17:00:00+08:00' },
    audit: { reason: 'invalid_date', userId: 'u1', resultDate: '2027-27-31', resultUserId: 'u1' },
    records: [
      { id: 'rec-syn-1', messageId: 'msg-syn-1', chatId: G1, userId: 'u1', days: 5, date: DATE, locked: false, needsAdminReview: false },
      { id: 'rec-syn-2', messageId: 'msg-syn-1', chatId: G1, userId: 'u1b', days: 3, date: DATE, locked: true, needsAdminReview: true },
    ],
    users: ['u1', 'u1b'],
  },
  // 部分成员变化：审计结果含第二名成员。
  members: {
    message: { id: 'msg-syn-1', fromId: '10000000001@s.whatsapp.net', fromName: 'Synthetic Sender', text: '合成补读汇报', timestamp: '2027-01-01T17:00:00+08:00' },
    audit: { reason: 'invalid_date', userId: 'u1', resultDate: '2027-27-31', resultUserId: 'u1', extraResultUserId: 'u1b' },
    users: ['u1', 'u1b'],
  },
};

const HARNESS = `
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { requireAdminAuth } from './backend/middleware/auth.js';
import { generateApiToken } from './backend/routes/api-token.js';
import { buildMuseRouter } from './backend/routes/muse.js';
import { signAccessToken } from './backend/auth/jwt.js';
const fixture = JSON.parse(process.argv[2]);
const G1 = '${G1}'; const DATE = '${DATE}';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-era-'));
process.env.DATA_DIR = dir;
process.env.MUSE_ROLE_ENABLED = 'true';
process.env.MUSE_STATS_SEND_MODE = 'gated';
process.env.MUSE_MESSAGE_VERSION_SECRET = '${SECRET}';
process.env.JWT_SECRET = 'synthetic-jwt-secret-for-golden-generation';
process.env.NODE_ENV = 'test';
const users = [
  { id: 'u1', name: 'Synthetic User A', primaryGroupId: G1, isRead: false, unreadDays: 6, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000001@s.whatsapp.net' },
  { id: 'u1b', name: 'Synthetic User B', primaryGroupId: G1, isRead: false, unreadDays: 4, frozen: false, maxUnreadDays: 7, whatsapp_contact_id: '10000000011@s.whatsapp.net' },
];
const message = {
  id: fixture.message.id, chatId: G1,
  from: { id: fixture.message.fromId, name: fixture.message.fromName },
  message: fixture.message.text,
  timestamp: Date.parse(fixture.message.timestamp),
  ...(fixture.message.rawEdited ? { raw: { edited: true } } : {}),
};
const audit = [{
  id: 'a-syn-1', createdAt: DATE + 'T09:00:00.000Z', phase: 'event_driven',
  groupId: G1, messageId: fixture.message.id, result: 'processed',
  reason: fixture.audit.reason, userId: fixture.audit.userId,
  details: { saved: 0, results: [
    { success: false, saved: false, reason: fixture.audit.reason, date: fixture.audit.resultDate, userId: fixture.audit.resultUserId },
    ...(fixture.audit.extraResultUserId ? [{ success: false, saved: false, reason: fixture.audit.reason, date: fixture.audit.resultDate, userId: fixture.audit.extraResultUserId }] : []),
  ] },
}];
const db = {
  getUsers: async () => users,
  getUserById: async id => users.find(u => u.id === id) || null,
  getConfig: async () => ({ resetHour: 4, resetMinute: 5, lastReset: DATE }),
  getAutoCheckinConfig: async () => ({ monitoredGroups: [G1] }),
  listGroupMemberSnapshots: async () => [{ groupId: G1, groupName: 'Synthetic' }],
  listNoKeywordInbox: async () => [],
  getWhatsAppMessages: async () => [message],
  getCheckinRecords: async () => fixture.records || [],
  listReadingStateEvents: async () => [],
  listReadingStateAuditEntries: async () => [],
};
const app = express();
app.use(express.json());
app.post('/api/auth/tokens', requireAdminAuth, generateApiToken);
app.use('/api/muse', buildMuseRouter({
  db,
  schedulerRegistry: { getTask: id => ({ id, enabled: true, running: false, lastRunAt: null, lastSuccessAt: null, lastResult: null }) },
  notify: async () => {},
  getConnectionStatus: async () => ({ connected: true, phase: 'ready_for_send' }),
  getDiagnostics: async () => ({ dayHealth: { totalRecords: 0, consistencyIssues: [] } }),
  fetchPreview: async () => ({ text: 'synthetic', snapshot: { groupId: G1, memberCount: 1, syncedAt: new Date().toISOString() }, mentionableUsers: [], summary: {} }),
  sendStats: async () => ({ success: true }),
  nowProvider: () => new Date(DATE + 'T23:35:00+08:00'),
  listAuditLogs: async () => audit,
}));
const admin = 'Bearer ' + signAccessToken({ role: 'admin', name: 'synthetic-admin' });
const tokenRes = await request(app).post('/api/auth/tokens')
  .set('Authorization', admin)
  .send({ name: 'synthetic-chief', role: 'muse', permissions: ['read', 'write'],
    scope: { allowDiagnostics: true, allowReadingStateWrite: true } });
if (tokenRes.status !== 200) throw new Error('token ' + tokenRes.status);
const res = await request(app).get('/api/muse/message-events')
  .query({ groupId: G1, date: DATE })
  .set('Authorization', 'Bearer ' + tokenRes.body.token);
if (res.status !== 200) throw new Error('message-events ' + res.status + ' ' + JSON.stringify(res.body));
const event = res.body.events[0];
if (!event?.messageVersion) throw new Error('no messageVersion');
console.log(JSON.stringify({ messageVersion: event.messageVersion, classification: event.classification, memberUserIds: event.memberUserIds || null }));
process.exit(0);
`;

function runEra(commit, fixture) {
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-wt-'));
  try {
    execFileSync('git', ['worktree', 'add', '--detach', worktree, commit], {
      cwd: repoRoot, stdio: 'pipe',
    });
    fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(worktree, 'node_modules'), 'dir');
    fs.writeFileSync(path.join(worktree, 'golden-harness.mjs'), HARNESS);
    const out = execFileSync(process.execPath, ['golden-harness.mjs', JSON.stringify(fixture)], {
      cwd: worktree, encoding: 'utf8', timeout: 60000,
      env: {
        ...process.env, NODE_ENV: 'test',
        JWT_SECRET: 'synthetic-jwt-secret-for-golden-generation',
      },
    });
    return JSON.parse(out.trim().split('\n').at(-1));
  } finally {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', worktree], {
        cwd: repoRoot, stdio: 'pipe',
      });
    } catch { fs.rmSync(worktree, { recursive: true, force: true }); }
    fs.rmSync(worktree, { recursive: true, force: true });
  }
}

// 原始证据头（第十轮 N-P0-3）：stderr 首行记录执行环境，
// 非施工方重跑时整份 stderr + 退出码保存为证据文件。
console.error([
  'golden evidence',
  `executor=${process.env.GOLDEN_EXECUTOR || 'unspecified'}`,
  `node=${process.version}`,
  `platform=${process.platform}/${process.arch}`,
  `head=${execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim()}`,
  `scriptBlob=${execFileSync('git', ['hash-object', 'scripts/generate-message-version-golden.mjs'], { cwd: repoRoot, encoding: 'utf8' }).trim()}`,
  `startedAt=${new Date().toISOString()}`,
].join(' '));
const fixtures = {};
for (const [name, fixture] of Object.entries(FIXTURES)) {
  const vectors = {};
  for (const [eraKey, commit] of ERAS) {
    vectors[eraKey] = runEra(commit, fixture).messageVersion;
    const fullHash = execFileSync('git', ['rev-parse', commit], {
      cwd: repoRoot, encoding: 'utf8',
    }).trim();
    console.error(`${name} ${eraKey} ${fullHash} ${vectors[eraKey]}`);
  }
  fixtures[name] = { ...fixture, vectors };
}
const golden = {
  description: 'messageVersion 跨时代 golden 向量：由 scripts/generate-message-version-golden.mjs 分别检出 era1/era2/era3 历史提交，在其实际 buildMuseRouter 上以同一合成 fixture 调 GET /api/muse/message-events 生成，非当前实现手算。重跑脚本应逐字复现。',
  secret: SECRET,
  groupId: G1,
  date: DATE,
  fixtures,
};
const text = `${JSON.stringify(golden, null, 2)}\n`;
const goldenPath = path.join(repoRoot, 'tests/fixtures/message-version-golden.json');
if (process.argv.includes('--write')) {
  fs.writeFileSync(goldenPath, text);
  console.error('written tests/fixtures/message-version-golden.json');
} else if (process.argv.includes('--check')) {
  // 独立核对模式（第八轮 N-P0-3）：历史提交实跑生成结果与
  // 入仓 golden.json 逐字比对，不一致退出码 1 并指出差异
  // fixture/era；任何人可重跑，不依赖施工方自述。
  const committed = fs.readFileSync(goldenPath, 'utf8');
  if (committed === text) {
    console.error(`golden check OK: historical generation byte-identical (node ${process.version})`);
  } else {
    const committedJson = JSON.parse(committed);
    for (const [name, fixture] of Object.entries(fixtures)) {
      for (const [eraKey, version] of Object.entries(fixture.vectors)) {
        const expected = committedJson.fixtures?.[name]?.vectors?.[eraKey];
        if (expected !== version) {
          console.error(`golden mismatch ${name} ${eraKey}: generated=${version} committed=${expected}`);
        }
      }
    }
    console.error('golden check FAILED');
    process.exit(1);
  }
} else {
  process.stdout.write(text);
}
