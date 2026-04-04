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

async function scanOneFile(filePath) {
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

export async function resolveScanTargets({ cwd = process.cwd(), staged = false, files = [] } = {}) {
  if (Array.isArray(files) && files.length > 0) {
    return files.map(file => path.resolve(cwd, file))
  }

  if (staged) {
    const output = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], {
      cwd,
      encoding: 'utf8',
    }).trim()
    if (!output) return []
    return output.split(/\r?\n/).filter(Boolean).map(file => path.resolve(cwd, file))
  }

  return walk(cwd)
}

export async function scanFiles(options = {}) {
  const targets = await resolveScanTargets(options)
  const results = []
  for (const filePath of targets) {
    const result = await scanOneFile(filePath)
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
  const files = args.filter(arg => arg !== '--staged')
  const results = await scanFiles({ staged, files, cwd: process.cwd() })
  printResults(results, process.cwd())
  process.exit(results.length > 0 ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('❌ 污染扫描执行失败:', error.message)
    process.exit(2)
  })
}
