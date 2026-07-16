import { mkdirSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.ADMIN_SECRET = 'test-secret';
process.env.APP_PASSWORD = 'test-password';
process.env.DATA_DIR = './tests/data';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';

// 每个测试文件使用独立的临时 runtime DB。不能只依赖 DATA_DIR：runtime-db
// 有自己的 AWCAIO_RUNTIME_DB 配置，缺省时会指向真实 data/runtime.db。
const testPath = expect.getState().testPath || 'unknown-test-suite';
const workerId = process.env.JEST_WORKER_ID || '0';
const suiteId = createHash('sha256').update(testPath).digest('hex').slice(0, 12);
const runtimeDbDir = path.join(
  os.tmpdir(),
  'awcaio-jest-runtime',
  `${process.pid}-${workerId}-${suiteId}`,
);

mkdirSync(runtimeDbDir, { recursive: true });
process.env.AWCAIO_RUNTIME_DB = path.join(runtimeDbDir, 'runtime.db');

afterAll(async () => {
  try {
    const { closeRuntimeDb } = await import('../../backend/runtime-db.js');
    await closeRuntimeDb();
  } catch {
    // 未加载 runtime DB 或初始化失败时，仅需继续清理测试临时目录。
  }
  await fs.rm(runtimeDbDir, { recursive: true, force: true });
});
