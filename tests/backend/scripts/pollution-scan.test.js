import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, test } from '@jest/globals'

const { findPollutionMatches, shouldScanFile, scanFiles } = await import('../../../scripts/precommit-pollution-scan.js')

const tempDirs = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

describe('precommit-pollution-scan', () => {
  const invalidMaybe = ['invalid ', 'maybe?'].join('')
  const useValidJson = ['use ', 'valid ', 'json'].join('')
  const doesntParse = ["doesn", "'t ", 'parse'].join('')

  test('shouldScanFile 仅扫描允许的文本文件', () => {
    expect(shouldScanFile('backend/foo.js')).toBe(true)
    expect(shouldScanFile('frontend/App.vue')).toBe(true)
    expect(shouldScanFile('node_modules/pkg/index.js')).toBe(false)
    expect(shouldScanFile('data/runtime.db')).toBe(false)
  })

  test('findPollutionMatches 能找出污染短语与行号', () => {
    const content = `ok\nconst x = 1; ${invalidMaybe}\n// ${useValidJson}\n`
    const matches = findPollutionMatches(content)
    expect(matches).toEqual([
      expect.objectContaining({ line: 2, pattern: invalidMaybe }),
      expect.objectContaining({ line: 3, pattern: useValidJson }),
    ])
  })

  test('scanFiles 在无污染时返回空数组', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pollution-scan-clean-'))
    tempDirs.push(dir)
    const filePath = path.join(dir, 'clean.js')
    await fs.writeFile(filePath, 'export const value = 1\n', 'utf8')

    const results = await scanFiles({ files: [filePath], cwd: dir })
    expect(results).toEqual([])
  })

  test('scanFiles 在有污染时返回文件与命中详情', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pollution-scan-dirty-'))
    tempDirs.push(dir)
    const filePath = path.join(dir, 'dirty.js')
    await fs.writeFile(filePath, `const y = 2; // ${doesntParse}\n`, 'utf8')

    const results = await scanFiles({ files: [filePath], cwd: dir })
    expect(results).toHaveLength(1)
    expect(results[0]).toEqual(expect.objectContaining({
      filePath,
      matches: [expect.objectContaining({ pattern: doesntParse, line: 1 })],
    }))
  })
})
