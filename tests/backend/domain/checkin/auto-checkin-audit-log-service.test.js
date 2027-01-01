import { jest } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// DATA_DIR 在模块加载时由 _shared 捕获，须先设临时目录再动态导入服务。
let dataDir;
let service;
let policy;
const originalDataDir = process.env.DATA_DIR;

beforeAll(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-audit-'));
  process.env.DATA_DIR = dataDir;
  service = await import('../../../../backend/domain/checkin/auto-checkin-audit-log-service.js');
  policy = await import('../../../../backend/retention-policy.js');
});

beforeEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.mkdir(dataDir, { recursive: true });
});

afterAll(async () => {
  if (originalDataDir === undefined) {
    delete process.env.DATA_DIR;
  } else {
    process.env.DATA_DIR = originalDataDir;
  }
  await fs.rm(dataDir, { recursive: true, force: true });
});

function auditFileName(dayKey) {
  return `auto-checkin-audit-${dayKey}.json`;
}

async function writeAuditDay(dayKey, entries = []) {
  await fs.writeFile(path.join(dataDir, auditFileName(dayKey)), JSON.stringify(entries));
}

describe('auto-checkin audit retention (7 days, 8 UTC date files)', () => {
  it('保留策略常量：审计 7 天、UTC 日期文件 8 个、流水 7 个业务日', () => {
    expect(policy.AUDIT_RETENTION_DAYS).toBe(7);
    expect(policy.AUDIT_RETENTION_UTC_FILE_DAYS).toBe(8);
    expect(policy.MESSAGE_RETENTION_BUSINESS_DAYS).toBe(7);
  });

  it('listRetainedDayKeys 返回今 + 前 7 共 8 个 UTC 日期', () => {
    const now = Date.parse('2026-12-31T15:00:00Z');
    expect(service.listRetainedDayKeys(now)).toEqual([
      '2026-12-31', '2026-12-30', '2026-12-29', '2026-12-28',
      '2026-12-27', '2026-12-26', '2026-12-25', '2026-12-24',
    ]);
  });

  it('cleanupOldAuditFiles 保留 8 个 UTC 日期文件、更老删除、不动无关文件', async () => {
    const dayKeys = [
      '2026-12-31', '2026-12-30', '2026-12-29', '2026-12-28', '2026-12-27',
      '2026-12-26', '2026-12-25', '2026-12-24', '2026-12-23', '2026-12-20',
    ];
    for (const dayKey of dayKeys) await writeAuditDay(dayKey);
    await fs.writeFile(path.join(dataDir, 'unrelated.json'), '[]');

    await service.cleanupOldAuditFiles(Date.parse('2026-12-31T15:00:00Z'));

    const remaining = (await fs.readdir(dataDir)).sort();
    expect(remaining).toEqual([
      ...dayKeys.slice(0, 8).map(auditFileName),
      'unrelated.json',
    ].sort());
  });

  it('listAutoCheckinAuditLogs 无 date 时返回 8 个 UTC 日期文件的内容', async () => {
    // 用与清理测试不同的日期段，避免 data-store 读缓存跨测试串扰
    const dayKeys = [
      '2026-11-30', '2026-11-29', '2026-11-28', '2026-11-27', '2026-11-26',
      '2026-11-25', '2026-11-24', '2026-11-23', '2026-11-22',
    ];
    for (const dayKey of dayKeys) {
      await writeAuditDay(dayKey, [{ id: `entry-${dayKey}`, createdAt: `${dayKey}T12:00:00.000Z` }]);
    }

    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-30T15:00:00Z'));
    let entries;
    try {
      entries = await service.listAutoCheckinAuditLogs({});
    } finally {
      nowSpy.mockRestore();
    }

    expect(entries.map(entry => entry.id)).toEqual(dayKeys.slice(0, 8).map(dayKey => `entry-${dayKey}`));
  });
});
