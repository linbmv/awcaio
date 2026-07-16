import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import fs from 'fs/promises';
import path from 'path';
import {
  JSON_NO_CHANGE,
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

  test('JSON_NO_CHANGE returns the current value without replacing the file', async () => {
    const filePath = path.join(tempDir, 'no-change.json');
    const initial = { value: 'stable', nested: { count: 1 } };
    await writeJSON(filePath, initial, { useCache: false });
    const before = await fs.stat(filePath, { bigint: true });

    const result = await updateJSON(filePath, (current) => {
      expect(current).toEqual(initial);
      return JSON_NO_CHANGE;
    }, { useCache: false });

    const after = await fs.stat(filePath, { bigint: true });
    expect(result).toEqual(initial);
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeNs).toBe(before.mtimeNs);
    await expect(readJSONStrict(filePath, { useCache: false })).resolves.toEqual(initial);
  });

  test('JSON_NO_CHANGE does not create a missing file from defaultValue', async () => {
    const filePath = path.join(tempDir, 'no-change-missing.json');

    const result = await updateJSON(filePath, (current) => {
      expect(current).toEqual({ tokens: [] });
      return JSON_NO_CHANGE;
    }, {
      defaultValue: { tokens: [] },
      useCache: false,
    });

    expect(result).toEqual({ tokens: [] });
    await expect(fs.access(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('writeJSON and updateJSON apply an explicit restrictive file mode', async () => {
    const filePath = path.join(tempDir, 'mode.json');

    await writeJSON(filePath, { value: 1 }, { useCache: false, mode: 0o600 });
    let stat = await fs.stat(filePath);
    expect(stat.mode & 0o777).toBe(0o600);

    await fs.chmod(filePath, 0o666);
    await updateJSON(filePath, current => ({ value: current.value + 1 }), {
      useCache: false,
      mode: 0o600,
    });

    stat = await fs.stat(filePath);
    expect(stat.mode & 0o777).toBe(0o600);
    await expect(readJSONStrict(filePath, { useCache: false })).resolves.toEqual({ value: 2 });
  });

  test.each([-1, 0o1000, 0.5, '0600'])('rejects invalid mode %p without creating a file', async (mode) => {
    const filePath = path.join(tempDir, `invalid-mode-${String(mode)}.json`);

    await expect(writeJSON(filePath, { value: 1 }, { useCache: false, mode }))
      .rejects.toThrow('JSON file mode must be an integer between 0 and 0o777');
    await expect(fs.access(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
