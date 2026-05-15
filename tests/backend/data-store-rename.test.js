import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const fsMock = {
  mkdir: jest.fn(),
  writeFile: jest.fn(),
  rename: jest.fn(),
  rm: jest.fn(),
  readFile: jest.fn(),
};

jest.unstable_mockModule('fs/promises', () => ({ default: fsMock }));

const { writeJSON } = await import('../../backend/data-store.js');

function fsError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

beforeEach(() => {
  jest.clearAllMocks();
  fsMock.mkdir.mockResolvedValue();
  fsMock.writeFile.mockResolvedValue();
  fsMock.rm.mockResolvedValue();
});

describe('data-store rename behavior', () => {
  test('retries transient Windows rename errors without deleting target file', async () => {
    fsMock.rename
      .mockRejectedValueOnce(fsError('EPERM'))
      .mockResolvedValueOnce();

    await writeJSON('data/settings.json', { ok: true }, { useCache: false });

    expect(fsMock.rename).toHaveBeenCalledTimes(2);
    expect(fsMock.rm).not.toHaveBeenCalled();
  });

  test('preserves target file and only cleans temp file when rename keeps failing', async () => {
    fsMock.rename.mockRejectedValue(fsError('EPERM'));

    await expect(writeJSON('data/settings.json', { ok: true }, { useCache: false }))
      .rejects.toThrow('EPERM');

    expect(fsMock.rm).toHaveBeenCalledTimes(1);
    expect(fsMock.rm.mock.calls[0][0]).toContain('.settings.json.');
  });
});
