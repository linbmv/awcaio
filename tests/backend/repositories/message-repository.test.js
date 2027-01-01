import { jest } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function loadRepository(dataDir) {
  process.env.DATA_DIR = dataDir;
  process.env.AWCAIO_RUNTIME_DB = path.join(dataDir, 'runtime.db');
  const suffix = `${Date.now()}-${Math.random()}`;
  const repository = await import(`../../../backend/repositories/message-repository.js?test=${suffix}`);
  const runtime = await import('../../../backend/runtime-db.js');
  return { repository, runtime };
}

function testMessage(id, timestamp = Date.parse('2026-05-14T01:00:00.000Z')) {
  return {
    id,
    chatId: 'group@g.us',
    from: { id: 'user@s.whatsapp.net', name: 'User' },
    message: `message ${id}`,
    timestamp,
    mentionedUsers: [],
    raw: { id },
  };
}

describe('message-repository runtime DB primary storage', () => {
  let dataDir;
  let repository;
  let runtime;
  let warnSpy;

  beforeAll(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-messages-'));
    ({ repository, runtime } = await loadRepository(dataDir));
  });

  beforeEach(async () => {
    await runtime.closeRuntimeDb();
    await fs.rm(dataDir, { recursive: true, force: true });
    await fs.mkdir(dataDir, { recursive: true });
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    await runtime.closeRuntimeDb();
    warnSpy.mockRestore();
  });

  afterAll(async () => {
    delete process.env.AWCAIO_RUNTIME_DB;
    process.env.DATA_DIR = './tests/data';
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('读取以 runtime DB 为准，不回读 JSON 兼容副本', async () => {
    await repository.saveWhatsAppMessages([testMessage('runtime-1')]);
    await fs.writeFile(path.join(dataDir, 'whatsapp-messages.json'), JSON.stringify([
      testMessage('json-only'),
    ]));

    const messages = await repository.getWhatsAppMessages({ chatId: 'group@g.us', fromTimestamp: 0 });

    expect(messages.map(message => message.id)).toEqual(['runtime-1']);
  });

  it('无原消息 id 时首次持久化生成稳定唯一内部标识，DB 与 JSON 同 id', async () => {
    const first = await repository.saveWhatsAppMessage({
      chatId: 'group@g.us', from: { id: 'user@s.whatsapp.net', name: 'User' },
      message: 'synthetic no id one', timestamp: Date.parse('2026-05-14T01:00:00.000Z'),
    });
    const second = await repository.saveWhatsAppMessage({
      chatId: 'group@g.us', from: { id: 'user@s.whatsapp.net', name: 'User' },
      message: 'synthetic no id two', timestamp: Date.parse('2026-05-14T01:00:00.000Z'),
    });
    expect(first.messageId).toMatch(/^internal:/u);
    expect(second.messageId).toMatch(/^internal:/u);
    expect(first.messageId).not.toBe(second.messageId);
    const messages = await repository.getWhatsAppMessages({ chatId: 'group@g.us', fromTimestamp: 0 });
    expect(messages.map(message => message.id).sort())
      .toEqual([first.messageId, second.messageId].sort());
    const json = JSON.parse(await fs.readFile(path.join(dataDir, 'whatsapp-messages.json'), 'utf8'));
    expect(json.map(message => message.id).sort())
      .toEqual([first.messageId, second.messageId].sort());
  });

  it('JSON 兼容副本写入失败不影响 runtime DB 主写入', async () => {
    // 先在 JSON 源不存在时完成严格的一次性迁移；随后制造的目录只用于验证
    // 在线兼容镜像写失败，不能被误当作损坏的启动迁移源。
    await runtime.getRuntimeDb();
    await fs.mkdir(path.join(dataDir, 'whatsapp-messages.json'));

    const result = await repository.saveWhatsAppMessages([testMessage('runtime-only')]);
    const messages = await repository.getWhatsAppMessages({ chatId: 'group@g.us', fromTimestamp: 0 });

    expect(result).toEqual(expect.objectContaining({ success: true, saved: 1, jsonSaved: 0 }));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('JSON 兼容写入失败'), expect.any(String));
    expect(messages.map(message => message.id)).toEqual(['runtime-only']);
  });

  it('runtime DB 初始化会创建全局时间索引', async () => {
    const db = await runtime.getRuntimeDb();
    const row = db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'index' AND name = 'idx_whatsapp_messages_ts'
    `).get();

    expect(row.name).toBe('idx_whatsapp_messages_ts');
  });

  it('历史 API 查询只读 SQLite，并返回精确总数与最新消息倒序', async () => {
    await repository.saveWhatsAppMessages([
      testMessage('older', 1000),
      testMessage('newer', 3000),
      { ...testMessage('other-group', 4000), chatId: 'other@g.us' },
    ]);

    const history = await repository.getWhatsAppMessageHistory({
      chatId: 'group@g.us',
      limit: 1,
    });

    expect(history.total).toBe(2);
    expect(history.messages.map(message => message.id)).toEqual(['newer']);
  });

  // 固定「现在」为 2026-12-31 12:00+08（业务日 2026-12-31，04:05 切分）：
  // 保留 7 个业务日 => 起点 2026-12-25T04:05+08，6 天前业务日保留、7 天前删除。
  const FIXED_NOW = Date.parse('2026-12-31T12:00:00+08:00');
  const RETENTION_START = Date.parse('2026-12-25T04:05:00+08:00');

  async function readJsonMessageIds() {
    const raw = JSON.parse(await fs.readFile(path.join(dataDir, 'whatsapp-messages.json'), 'utf-8'));
    return raw.map(message => message.id).sort();
  }

  it('cleanupOldMessages 保留 7 个业务日：6 天前业务日消息保留、7 天前删除（DB 与 JSON 一致）', async () => {
    await repository.saveWhatsAppMessages([
      testMessage('kept-boundary', RETENTION_START),
      testMessage('kept-recent', FIXED_NOW - 1000),
      testMessage('deleted-just-before', RETENTION_START - 1),
      testMessage('deleted-seven-days-ago', Date.parse('2026-12-24T12:00:00+08:00')),
    ]);

    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    let result;
    try {
      result = await repository.cleanupOldMessages();
    } finally {
      nowSpy.mockRestore();
      logSpy.mockRestore();
    }

    expect(result).toEqual({ success: true, deletedCount: 2 });
    const messages = await repository.getWhatsAppMessages({ chatId: 'group@g.us', fromTimestamp: 0 });
    expect(messages.map(message => message.id)).toEqual(['kept-boundary', 'kept-recent']);
    expect(await readJsonMessageIds()).toEqual(['kept-boundary', 'kept-recent']);
  });

  it('cleanupMessagesBeforeTimestamp 传近期阈值不删保留期内消息（DB 与 JSON 一致）', async () => {
    await repository.saveWhatsAppMessages([
      testMessage('kept-boundary', RETENTION_START),
      testMessage('kept-recent', FIXED_NOW - 1000),
      testMessage('deleted-before-retention', RETENTION_START - 1),
      { ...testMessage('other-chat-old', RETENTION_START - 1000), chatId: 'other@g.us' },
    ]);

    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    let result;
    try {
      // 统计会话以「上次报告时间」类近期阈值调用，不得越过保留下限
      result = await repository.cleanupMessagesBeforeTimestamp('group@g.us', FIXED_NOW);
    } finally {
      nowSpy.mockRestore();
    }

    expect(result).toEqual({ success: true, deletedCount: 1 });
    const messages = await repository.getWhatsAppMessages({ chatId: 'group@g.us', fromTimestamp: 0 });
    expect(messages.map(message => message.id)).toEqual(['kept-boundary', 'kept-recent']);
    expect(await readJsonMessageIds()).toEqual(['kept-boundary', 'kept-recent', 'other-chat-old']);
  });

  it('cleanupMessagesBeforeTimestamp 无效/null 阈值不删任何消息（DB 与 JSON 一致）', async () => {
    await repository.saveWhatsAppMessages([
      testMessage('old-before-retention', RETENTION_START - 1000),
      testMessage('kept-boundary', RETENTION_START),
      testMessage('kept-recent', FIXED_NOW - 1000),
      { ...testMessage('other-chat-old', RETENTION_START - 1000), chatId: 'other@g.us' },
    ]);

    // 非数字字符串若原样绑入 DELETE ... WHERE ts < ?，SQLite 类型序
    // （INTEGER < TEXT）会删光该群；无效阈值必须直接不删。
    for (const invalidThreshold of ['not-a-timestamp', null, undefined, Number.NaN, {}]) {
      const result = await repository.cleanupMessagesBeforeTimestamp('group@g.us', invalidThreshold);
      expect(result).toEqual({ success: true, deletedCount: 0 });
    }

    const messages = await repository.getWhatsAppMessages({ chatId: 'group@g.us', fromTimestamp: 0 });
    expect(messages.map(message => message.id)).toEqual([
      'old-before-retention', 'kept-boundary', 'kept-recent',
    ]);
    expect(await readJsonMessageIds()).toEqual([
      'kept-boundary', 'kept-recent', 'old-before-retention', 'other-chat-old',
    ]);
  });

  it('cleanupMessagesBeforeTimestamp 阈值早于保留起点时只删阈值前、不删到保留起点（DB 与 JSON 一致）', async () => {
    const earlyThreshold = RETENTION_START - 500;
    await repository.saveWhatsAppMessages([
      testMessage('deleted-before-threshold', earlyThreshold - 1),
      testMessage('kept-between-threshold-and-retention', RETENTION_START - 1),
      testMessage('kept-boundary', RETENTION_START),
      testMessage('kept-recent', FIXED_NOW - 1000),
      { ...testMessage('other-chat-before-threshold', earlyThreshold - 1), chatId: 'other@g.us' },
    ]);

    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    let result;
    try {
      result = await repository.cleanupMessagesBeforeTimestamp('group@g.us', earlyThreshold);
    } finally {
      nowSpy.mockRestore();
    }

    expect(result).toEqual({ success: true, deletedCount: 1 });
    const messages = await repository.getWhatsAppMessages({ chatId: 'group@g.us', fromTimestamp: 0 });
    expect(messages.map(message => message.id)).toEqual([
      'kept-between-threshold-and-retention', 'kept-boundary', 'kept-recent',
    ]);
    expect(await readJsonMessageIds()).toEqual([
      'kept-between-threshold-and-retention', 'kept-boundary', 'kept-recent',
      'other-chat-before-threshold',
    ]);
  });
});
