import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import fs from 'fs/promises';
import path from 'path';
import {
  clearCache,
  readJSONStrict,
  writeJSON
} from '../../backend/data-store.js';

let tempDir;

beforeEach(async () => {
  const parent = path.join(process.cwd(), 'tests', 'data');
  await fs.mkdir(parent, { recursive: true });
  tempDir = await fs.mkdtemp(path.join(parent, 'data-store-'));
});

afterEach(async () => {
  clearCache();
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
});

describe('data-store write queue', () => {
  test('continues accepting writes after a failed queued write', async () => {
    const filePath = path.join(tempDir, 'queue.json');
    const circular = {};
    circular.self = circular;

    await expect(writeJSON(filePath, circular, { useCache: false }))
      .rejects.toThrow(/circular/i);

    await writeJSON(filePath, { ok: true }, { useCache: false });

    await expect(readJSONStrict(filePath, { useCache: false }))
      .resolves.toEqual({ ok: true });
  });
});
