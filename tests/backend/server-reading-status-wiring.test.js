import fs from 'node:fs/promises';
import path from 'node:path';

const SERVER_PATH = path.join(process.cwd(), 'server.js');

describe('server reading-status reconciliation wiring', () => {
  let source;

  beforeAll(async () => {
    source = await fs.readFile(SERVER_PATH, 'utf8');
  });

  test('启动对账通过 local-db 命名导出执行历史状态清理', () => {
    expect(source).toMatch(
      /import\s*\{[\s\S]*cleanupOldReadingStatus[\s\S]*\}\s*from '\.\/backend\/local-db\.js';/,
    );

    const start = source.indexOf("runCritical('readingStatusReconciliation'");
    const end = source.indexOf("runCritical('contactUserImport'", start);
    const block = source.slice(start, end);

    expect(block).toContain('await cleanupOldReadingStatus({');
    expect(block).not.toContain('dbModule.cleanupOldReadingStatus');
  });
});
