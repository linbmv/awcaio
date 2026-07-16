#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const phrase = (...parts) => parts.join('')

export const BLOCKED_PATTERNS = [
  phrase('invalid ', 'maybe?'),
  phrase('use ', 'valid ', 'json'),
  phrase("doesn", "'t ", 'parse'),
  phrase('retry ', 'valid ', 'json'),
  phrase('proper? ', "let's ", 'see'),
]

const BLOCKED_PATH_RULES = [
  { pattern: 'data/contacts.json', test: p => p === 'data/contacts.json' },
  { pattern: 'data/runtime.db*', test: p => /^data\/runtime\.db(?:[-.].*)?$/u.test(p) },
  { pattern: 'data/*.db*', test: p => /^data\/[^/]+\.db(?:[-.].*)?$/u.test(p) },
  { pattern: 'data/backups/**', test: p => p.startsWith('data/backups/') },
  { pattern: 'data/contact-photos/**', test: p => p.startsWith('data/contact-photos/') },
  { pattern: 'data/contact-profiles.json', test: p => p === 'data/contact-profiles.json' },
  { pattern: 'data/group-memberships.json', test: p => p === 'data/group-memberships.json' },
  { pattern: 'data/devices.json', test: p => p === 'data/devices.json' },
  { pattern: '**/api-tokens.json', test: p => /(?:^|\/)api-tokens\.json$/u.test(p) },
  { pattern: 'data/pushname-cache.json', test: p => p === 'data/pushname-cache.json' },
  { pattern: 'data/reading-state-events.json', test: p => p === 'data/reading-state-events.json' },
  { pattern: 'data/auto-checkin-audit-*.json', test: p => /^data\/auto-checkin-audit-.+\.json$/u.test(p) },
  { pattern: 'backup/whatsapp_backups/**', test: p => p.startsWith('backup/whatsapp_backups/') },
  { pattern: 'logs/**', test: p => p.startsWith('logs/') },
  { pattern: 'tests/data-local-db/**', test: p => p.startsWith('tests/data-local-db/') },
  { pattern: '*.xlsx', test: p => p.toLowerCase().endsWith('.xlsx') },
  { pattern: 'auto-checkin-diagnostics-*.json', test: p => /^auto-checkin-diagnostics-.+\.json$/u.test(p) },
]

const ALLOWED_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue',
  '.json', '.md', '.sh', '.yml', '.yaml', '.py',
])

const IGNORED_SEGMENTS = new Set([
  '.git', 'node_modules', 'dist', 'coverage', '.next', '.nuxt', '.turbo',
])

export function shouldScanFile(filePath = '') {
  const normalized = String(filePath || '').replace(/\\/g, '/')
  if (!normalized) return false
  const segments = normalized.split('/')
  if (segments.some(segment => IGNORED_SEGMENTS.has(segment))) return false
  return ALLOWED_EXTENSIONS.has(path.extname(normalized).toLowerCase())
}

function normalizeScanPath(filePath = '', cwd = process.cwd()) {
  const rawPath = String(filePath || '')
  const relativePath = path.isAbsolute(rawPath) ? path.relative(cwd, rawPath) : rawPath
  return relativePath.replace(/\\/g, '/').replace(/^\.\//u, '')
}

export function findBlockedPathMatch(filePath = '', cwd = process.cwd()) {
  const normalized = normalizeScanPath(filePath, cwd)
  return BLOCKED_PATH_RULES.find(rule => rule.test(normalized)) || null
}

function splitGitNameOutput(output = '', cwd = process.cwd()) {
  return String(output || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(file => path.resolve(cwd, file))
}

export function findPollutionMatches(content = '') {
  const lines = String(content || '').split(/\r?\n/)
  const matches = []
  lines.forEach((line, index) => {
    const lower = line.toLowerCase()
    for (const pattern of BLOCKED_PATTERNS) {
      if (lower.includes(pattern.toLowerCase())) {
        matches.push({
          line: index + 1,
          pattern,
          text: line.trim(),
        })
      }
    }
  })
  return matches
}

async function isLikelyBinary(filePath) {
  try {
    const buffer = await fs.readFile(filePath)
    const sample = buffer.subarray(0, 4096)
    return sample.includes(0)
  } catch {
    return false
  }
}

async function scanOneFile(filePath, cwd) {
  const blockedPath = findBlockedPathMatch(filePath, cwd)
  if (blockedPath) {
    return {
      filePath,
      matches: [{
        line: 0,
        pattern: blockedPath.pattern,
        text: 'runtime or sensitive data file must not be committed',
        type: 'blocked_path',
      }],
    }
  }

  if (!shouldScanFile(filePath)) return null
  if (await isLikelyBinary(filePath)) return null

  const content = await fs.readFile(filePath, 'utf8')
  const matches = findPollutionMatches(content)
  if (!matches.length) return null
  return { filePath, matches }
}

async function walk(dirPath, acc = []) {
  const entries = await fs.readdir(dirPath, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      if (IGNORED_SEGMENTS.has(entry.name)) continue
      await walk(fullPath, acc)
      continue
    }
    if (entry.isFile()) acc.push(fullPath)
  }
  return acc
}

export async function resolveScanTargets({
  cwd = process.cwd(),
  staged = false,
  changedRefs = [],
  files = [],
} = {}) {
  if (Array.isArray(files) && files.length > 0) {
    return files.map(file => path.resolve(cwd, file))
  }

  if (staged) {
    const output = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], {
      cwd,
      encoding: 'utf8',
    }).trim()
    return splitGitNameOutput(output, cwd)
  }

  if (Array.isArray(changedRefs) && changedRefs.length > 0) {
    const output = execFileSync('git', [
      'diff',
      '--name-only',
      '--diff-filter=ACMR',
      ...changedRefs,
      '--',
    ], {
      cwd,
      encoding: 'utf8',
    }).trim()
    return splitGitNameOutput(output, cwd)
  }

  return walk(cwd)
}

export async function scanFiles(options = {}) {
  const cwd = options.cwd || process.cwd()
  const targets = await resolveScanTargets(options)
  const results = []
  for (const filePath of targets) {
    const result = await scanOneFile(filePath, cwd)
    if (result) results.push(result)
  }
  return results
}

function printResults(results = [], cwd = process.cwd()) {
  if (!results.length) {
    console.log('✅ 未发现提交污染文本')
    return
  }

  console.error('❌ 检测到疑似提交污染文本：')
  for (const item of results) {
    const relative = path.relative(cwd, item.filePath).replace(/\\/g, '/')
    for (const match of item.matches) {
      console.error(`- ${relative}:${match.line} 命中 [${match.pattern}] ${match.text}`)
    }
  }
}

async function main() {
  const args = process.argv.slice(2)
  const staged = args.includes('--staged')
  const changedIndex = args.indexOf('--changed')
  const changedRefs = changedIndex === -1 ? [] : args.slice(changedIndex + 1, changedIndex + 3)
  const controlArgs = new Set(['--staged', '--changed', ...changedRefs])
  const files = args.filter(arg => !controlArgs.has(arg))
  if (changedIndex !== -1 && changedRefs.length === 0) {
    throw new Error('--changed requires at least one git ref or range')
  }
  const results = await scanFiles({ staged, files, changedRefs, cwd: process.cwd() })
  printResults(results, process.cwd())
  process.exit(results.length > 0 ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('❌ 污染扫描执行失败:', error.message)
    process.exit(2)
  })
}
