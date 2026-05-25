// 阶段 3a：扫描 data/ 下所有 JSON 文件，找出引用 user.id 的字段位置。
// 输出 data/migration-X-references-{timestamp}.json 作为后续迁移脚本的地图。
import fs from 'node:fs/promises'
import path from 'node:path'

const PROJECT_ROOT = process.cwd()
const DATA_DIR = path.join(PROJECT_ROOT, 'data')
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const OUTPUT_PATH = path.join(DATA_DIR, `migration-X-references-${TS}.json`)

// 候选 user.id 字段名（中性命名 + 项目历史命名）
const USER_ID_FIELD_NAMES = new Set([
  'userId', 'user_id', 'uid',
  'reading_user_id', 'readingUserId',
  'targetUserId', 'target_user_id',
  'fromUserId', 'toUserId',
  'memberId', 'member_id'
])

// 已知的非 user.id 用途字段（white-list 排除）
const EXCLUDED_FIELDS = new Set([
  'whatsapp_user_id'  // 这是 WA 内部 id，不是我们的 user.id
])

async function loadKnownUserIds() {
  const local = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'local-data.json'), 'utf8'))
  const ids = new Set((local.users || []).map(u => String(u.id)))
  return ids
}

function* walkFiles(dir) {
  // 异步生成器在这里不好用，用同步 readdirSync 即可
}

async function listJsonFiles(dir) {
  const result = []
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    if (e.name === 'backups' || e.name === 'contact-photos' || e.name === 'auth_info_baileys') continue
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      const sub = await listJsonFiles(full)
      result.push(...sub)
    } else if (e.name.endsWith('.json')) {
      result.push(full)
    }
  }
  return result
}

// 递归遍历 JSON 节点，收集所有"看起来是 user.id"的引用
function scanNode(node, file, fieldPath, knownUserIds, findings, parentField = '') {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) {
    node.forEach((item, idx) => scanNode(item, file, `${fieldPath}[${idx}]`, knownUserIds, findings, parentField))
    return
  }
  if (typeof node !== 'object') {
    // 叶子：判断是不是 user.id（要看 fieldPath 末段）
    const segments = fieldPath.split('.')
    const leaf = segments[segments.length - 1].replace(/\[\d+\]$/, '')
    if (EXCLUDED_FIELDS.has(leaf)) return
    if (USER_ID_FIELD_NAMES.has(leaf) || leaf === 'id' && parentField === 'users') {
      const valueStr = String(node)
      if (knownUserIds.has(valueStr)) {
        findings.push({ file: path.relative(PROJECT_ROOT, file), path: fieldPath, field: leaf, value: valueStr })
      }
    }
    return
  }
  // 对象：扫每个 key
  for (const [key, value] of Object.entries(node)) {
    const nextPath = fieldPath ? `${fieldPath}.${key}` : key
    scanNode(value, file, nextPath, knownUserIds, findings, key)
  }
}

async function main() {
  const knownUserIds = await loadKnownUserIds()
  console.log('已知 user.id 数:', knownUserIds.size)

  const files = await listJsonFiles(DATA_DIR)
  console.log('待扫文件数:', files.length)

  const findings = []
  const fileSummary = []
  const fieldFreq = new Map() // 字段名 → 命中次数

  for (const file of files) {
    let raw
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch { continue }
    if (raw.length === 0) continue
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch (e) {
      fileSummary.push({ file: path.relative(PROJECT_ROOT, file), error: '解析失败', size: raw.length })
      continue
    }
    const before = findings.length
    scanNode(parsed, file, '', knownUserIds, findings)
    const hits = findings.length - before
    if (hits > 0) {
      fileSummary.push({ file: path.relative(PROJECT_ROOT, file), hits, size: raw.length })
      // 频次统计
      for (let i = before; i < findings.length; i++) {
        const f = findings[i].field
        fieldFreq.set(f, (fieldFreq.get(f) || 0) + 1)
      }
    }
  }

  // 按文件聚合：每个文件用到哪些字段
  const byFile = {}
  for (const f of findings) {
    if (!byFile[f.file]) byFile[f.file] = { hits: 0, fields: {} }
    byFile[f.file].hits++
    byFile[f.file].fields[f.field] = (byFile[f.file].fields[f.field] || 0) + 1
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    knownUserIdCount: knownUserIds.size,
    scannedFiles: files.length,
    filesWithHits: Object.keys(byFile).length,
    totalReferences: findings.length,
    fieldFrequency: Object.fromEntries([...fieldFreq.entries()].sort((a, b) => b[1] - a[1])),
    byFile,
    sampleReferences: findings.slice(0, 50) // 留 50 个样本即可，全量太大
  }

  await fs.writeFile(OUTPUT_PATH, JSON.stringify(summary, null, 2), 'utf8')

  console.log('\n=== 扫描结果 ===')
  console.log('输出文件:', path.relative(PROJECT_ROOT, OUTPUT_PATH))
  console.log('总引用数:', findings.length)
  console.log('涉及文件数:', Object.keys(byFile).length)
  console.log('\n字段频次（top）:')
  ;[...fieldFreq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).forEach(([f, n]) => {
    console.log(`  ${f.padEnd(25)} ${n}`)
  })
  console.log('\n按文件分布:')
  const fileEntries = Object.entries(byFile).sort((a, b) => b[1].hits - a[1].hits)
  fileEntries.slice(0, 25).forEach(([file, info]) => {
    const fields = Object.entries(info.fields).map(([k, v]) => `${k}×${v}`).join(', ')
    console.log(`  ${file.padEnd(55)} ${String(info.hits).padStart(5)}  [${fields}]`)
  })
  if (fileEntries.length > 25) console.log(`  ...(还有 ${fileEntries.length - 25} 个文件，详见输出)`)
}

main().catch(err => { console.error(err); process.exit(1) })
