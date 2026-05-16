import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import fs from 'fs/promises';
import path from 'path';
import {
  clearCache,
  readJSONStrict,
  updateJSON,
  writeJSON
} from '../../backend/data-store.js';

let tempDir;

beforeEach(async () => {
  const parent = path.join(process.cwd(), 'tests', 'data');
  await fs.mkdir(parent, { recursive: true });
  tempDir = await fs.mkdtemp(path.join(parent, 'data-store-update-'));
});

afterEach(async () => {
  clearCache();
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
});

describe('updateJSON atomic read-modify-write', () => {
  test('serialises concurrent mutators so no write is lost', async () => {
    const filePath = path.join(tempDir, 'counter.json');
    await writeJSON(filePath, { count: 0 }, { useCache: false });

    const tasks = Array.from({ length: 20 }, () =>
      updateJSON(filePath, (current) => ({ count: (current?.count ?? 0) + 1 }), {
        useCache: false,
        defaultValue: { count: 0 }
      })
    );

    await Promise.all(tasks);

    const final = await readJSONStrict(filePath, { useCache: false });
    expect(final.count).toBe(20);
  });

  test('mutator throw leaves file untouched and queue alive', async () => {
    const filePath = path.join(tempDir, 'rollback.json');
    await writeJSON(filePath, { value: 'initial' }, { useCache: false });

    await expect(
      updateJSON(filePath, () => {
        throw new Error('boom');
      }, { useCache: false })
    ).rejects.toThrow('boom');

    await expect(readJSONStrict(filePath, { useCache: false }))
      .resolves.toEqual({ value: 'initial' });

    await updateJSON(filePath, (current) => ({ ...current, value: 'next' }), { useCache: false });
    await expect(readJSONStrict(filePath, { useCache: false }))
      .resolves.toEqual({ value: 'next' });
  });

  test('uses defaultValue when target file is missing', async () => {
    const filePath = path.join(tempDir, 'missing.json');

    const result = await updateJSON(
      filePath,
      (current) => {
        expect(current).toEqual({ items: [] });
        return { items: [...current.items, 'a'] };
      },
      { useCache: false, defaultValue: { items: [] } }
    );

    expect(result).toEqual({ items: ['a'] });
    await expect(readJSONStrict(filePath, { useCache: false }))
      .resolves.toEqual({ items: ['a'] });
  });

  test('mutator sees previous mutators write within the same queue', async () => {
    const filePath = path.join(tempDir, 'sequence.json');
    await writeJSON(filePath, { log: [] }, { useCache: false });

    await Promise.all([
      updateJSON(filePath, (current) => ({ log: [...current.log, 'a'] }), { useCache: false }),
      updateJSON(filePath, (current) => ({ log: [...current.log, 'b'] }), { useCache: false }),
      updateJSON(filePath, (current) => ({ log: [...current.log, 'c'] }), { useCache: false })
    ]);

    const final = await readJSONStrict(filePath, { useCache: false });
    expect(final.log).toEqual(['a', 'b', 'c']);
  });
});
