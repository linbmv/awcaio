import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, test } from '@jest/globals'

const {
  findBlockedPathMatch,
  findPollutionMatches,
  resolveScanTargets,
  shouldScanFile,
  scanFiles,
} = await import('../../../scripts/precommit-pollution-scan.js')

const tempDirs = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

function git(cwd, args) {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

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

  test('findBlockedPathMatch 能识别敏感运行时路径', () => {
    expect(findBlockedPathMatch('data/contacts.json')?.pattern).toBe('data/contacts.json')
    expect(findBlockedPathMatch('data/runtime.db-wal')?.pattern).toBe('data/runtime.db*')
    expect(findBlockedPathMatch('data/backups/runtime.zip')?.pattern).toBe('data/backups/**')
    expect(findBlockedPathMatch('data/api-tokens.json')?.pattern).toBe('**/api-tokens.json')
    expect(findBlockedPathMatch('custom-runtime/api-tokens.json')?.pattern).toBe('**/api-tokens.json')
    expect(findBlockedPathMatch('Asiawide Contact List - 2025.xlsx')?.pattern).toBe('*.xlsx')
    expect(findBlockedPathMatch('static-data/devotional-books.json')).toBeNull()
  })

  test('scanFiles 在无污染时返回空数组', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pollution-scan-clean-'))
    tempDirs.push(dir)
    const filePath = path.join(dir, 'clean.js')
    await fs.writeFile(filePath, 'export const value = 1\n', 'utf8')

    const results = await scanFiles({ files: [filePath], cwd: dir })
    expect(results).toEqual([])
  })

  test('scanFiles 阻止任意 DATA_DIR 下的 API Token 存储进入提交', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pollution-scan-api-token-'))
    tempDirs.push(dir)
    const runtimeDir = path.join(dir, 'custom-runtime')
    await fs.mkdir(runtimeDir, { recursive: true })
    const filePath = path.join(runtimeDir, 'api-tokens.json')
    await fs.writeFile(filePath, '{"tokens":[]}\n', 'utf8')

    const results = await scanFiles({ files: ['custom-runtime/api-tokens.json'], cwd: dir })

    expect(results).toEqual([expect.objectContaining({
      filePath,
      matches: [expect.objectContaining({
        pattern: '**/api-tokens.json',
        type: 'blocked_path',
      })],
    })])
  })

  test('scanFiles 阻止运行时数据文件进入提交', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pollution-scan-runtime-'))
    tempDirs.push(dir)
    const dataDir = path.join(dir, 'data')
    await fs.mkdir(dataDir, { recursive: true })
    const filePath = path.join(dataDir, 'contacts.json')
    await fs.writeFile(filePath, '{}\n', 'utf8')

    const results = await scanFiles({ files: ['data/contacts.json'], cwd: dir })
    expect(results).toHaveLength(1)
    expect(results[0]).toEqual(expect.objectContaining({
      filePath,
      matches: [expect.objectContaining({
        pattern: 'data/contacts.json',
        type: 'blocked_path',
      })],
    }))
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

  test('scanFiles changedRefs 只扫描 git 变更文件并阻断敏感路径', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pollution-scan-git-'))
    tempDirs.push(dir)
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test User'])

    await fs.writeFile(path.join(dir, 'clean.js'), 'export const value = 1\n', 'utf8')
    git(dir, ['add', 'clean.js'])
    git(dir, ['commit', '-m', 'initial'])
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()

    await fs.mkdir(path.join(dir, 'data'), { recursive: true })
    await fs.writeFile(path.join(dir, 'data', 'contacts.json'), '{}\n', 'utf8')
    git(dir, ['add', 'data/contacts.json'])
    git(dir, ['commit', '-m', 'add sensitive runtime data'])

    const targets = await resolveScanTargets({ cwd: dir, changedRefs: [base, 'HEAD'] })
    expect(targets.map(item => path.relative(dir, item).replace(/\\/g, '/'))).toEqual([
      'data/contacts.json',
    ])

    const results = await scanFiles({ cwd: dir, changedRefs: [base, 'HEAD'] })
    expect(results).toHaveLength(1)
    expect(results[0].matches[0]).toEqual(expect.objectContaining({
      pattern: 'data/contacts.json',
      type: 'blocked_path',
    }))
  })
})
