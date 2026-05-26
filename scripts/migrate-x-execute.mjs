#!/usr/bin/env node
// 方案 X 执行脚本 — 把 local-data.json#users 合并入 contacts，并把全部 JSON 引用切换为 contact.id。
//
// 默认 dry-run：模拟所有动作，输出 data/migration-X-execute-{timestamp}.json 报告，不写盘。
// --apply：真正写盘（执行前会自动 snapshot 一次到 data/backups/migration-X-apply-{timestamp}/）。
//
// 不依赖 backend repository——直接读 SQLite + JSON。

import fs from 'node:fs/promises'
import path from 'node:path'
import { getRuntimeDb, closeRuntimeDb } from '../backend/runtime-db.js'

const PROJECT_ROOT = process.cwd()
const DATA_DIR = path.join(PROJECT_ROOT, 'data')
const APPLY = process.argv.includes('--apply')
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const REPORT_PATH = path.join(DATA_DIR, `migration-X-execute-${TS}${APPLY ? '-applied' : ''}.json`)
const SNAPSHOT_DIR = path.join(DATA_DIR, 'backups', `migration-X-apply-${TS}`)

// 6 个 JSON 文件包含 userId 字段引用（来自 scan 结果）
const JSON_FILES_WITH_USERID = [
  'checkin-records.json',
  'reading-state-events.json',
  'reading-state-audit-log.json',
  'auto-checkin-audit-2026-05-23.json',
  'auto-checkin-audit-2026-05-24.json',
  'auto-checkin-audit-2026-05-25.json',
]

function log(...args) { console.log(...args) }
function warn(...args) { console.warn('⚠ ', ...args) }

async function readJson(rel) {
  const full = path.join(PROJECT_ROOT, rel)
  return JSON.parse(await fs.readFile(full, 'utf8'))
}

async function writeJsonAtomic(rel, value) {
  const full = path.join(PROJECT_ROOT, rel)
  const tmp = full + '.migrate-tmp'
  await fs.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  await fs.rename(tmp, full)
}

async function snapshotIfApply() {
  if (!APPLY) return
  await fs.mkdir(SNAPSHOT_DIR, { recursive: true })
  const files = [
    'local-data.json',
    'contacts.json',
    'runtime.db', 'runtime.db-shm', 'runtime.db-wal',
    ...JSON_FILES_WITH_USERID
  ]
  for (const name of files) {
    const src = path.join(DATA_DIR, name)
    try {
      await fs.copyFile(src, path.join(SNAPSHOT_DIR, name))
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  await fs.writeFile(path.join(SNAPSHOT_DIR, 'BACKUP_INFO.txt'),
    `方案 X 真正写盘前快照\n时间: ${new Date().toISOString()}\n回滚: cp -f ${SNAPSHOT_DIR}/* ${DATA_DIR}/\n`,
    'utf8')
  log('  已快照到', path.relative(PROJECT_ROOT, SNAPSHOT_DIR))
}

// ---------------------------- 主流程 ----------------------------

const report = {
  generatedAt: new Date().toISOString(),
  mode: APPLY ? 'apply' : 'dry-run',
  steps: {},
  warnings: [],
}

async function step1_buildMapping() {
  log('\n[1/9] 构建 user.id → contact.id 映射表…')
  const local = await readJson('data/local-data.json')
  const cd = await readJson('data/contacts.json')
  const users = local.users || []
  const contacts = cd.contacts || []
  const decisions = await readJson('scripts/migrate-x-decisions.json')

  const userDeletions = new Set((decisions.userDeletions || []).map(d => String(d.id)))
  const contactDeletions = new Set((decisions.contactDeletions || []).map(d => d.id))

  const mapping = new Map() // legacyUserId → contactId
  const survivingUsers = []
  const survivingContacts = []
  const noMatch = []

  for (const user of users) {
    if (userDeletions.has(String(user.id))) continue
    survivingUsers.push(user)
    // 优先按 contact.linkedUserIds 反查
    let matched = contacts.find(c => !contactDeletions.has(c.id) && (c.linkedUserIds || []).map(String).includes(String(user.id)))
    if (!matched && user.whatsapp_contact_id) {
      const userLid = String(user.whatsapp_contact_id).toLowerCase()
      matched = contacts.find(c => !contactDeletions.has(c.id) && (c.whatsappJids || []).some(j => String(j.jid || '').toLowerCase() === userLid))
    }
    if (matched) {
      mapping.set(String(user.id), matched.id)
    } else {
      noMatch.push({ userId: user.id, name: user.name })
    }
  }

  for (const c of contacts) {
    if (contactDeletions.has(c.id)) continue
    survivingContacts.push(c)
  }

  // 合并 legacyUserIdAliases：把已删 user 的 id 折叠到现存 contact，让历史归入正确的人
  const aliasEvents = []
  for (const alias of decisions.legacyUserIdAliases || []) {
    const target = survivingContacts.find(c => c.id === alias.aliasContactId)
    if (!target) {
      warn('alias 失败 - 目标 contact 不存在:', alias.aliasContactId)
      report.warnings.push({ step: 'buildMapping', issue: 'alias target missing', alias })
      continue
    }
    mapping.set(String(alias.legacyUserId), alias.aliasContactId)
    aliasEvents.push({ legacyUserId: alias.legacyUserId, legacyName: alias.legacyName, to: alias.aliasContactId, toName: alias.aliasName })
  }

  report.steps.buildMapping = {
    inputUsers: users.length,
    inputContacts: contacts.length,
    deletedUsers: userDeletions.size,
    deletedContacts: contactDeletions.size,
    survivingUsers: survivingUsers.length,
    survivingContacts: survivingContacts.length,
    mappingSize: mapping.size,
    aliasCount: aliasEvents.length,
    aliasEvents,
    noMatch
  }
  if (noMatch.length) {
    warn('未匹配用户:', noMatch.length, '→', noMatch.slice(0, 5))
    report.warnings.push({ step: 'buildMapping', issue: 'unmatched users', list: noMatch })
  }
  log(`  ${mapping.size} 条 user.id → contact.id 映射就位（含 ${aliasEvents.length} 条 alias），删除 ${userDeletions.size} user / ${contactDeletions.size} contact`)

  return { mapping, survivingUsers, survivingContacts, decisions, local, cd }
}

function step2_mergeUserFieldsIntoContacts({ mapping, survivingUsers, survivingContacts, decisions }) {
  log('\n[2/9] 把 user 读经字段下沉到 contact…')
  const userById = new Map(survivingUsers.map(u => [String(u.id), u]))
  const proxyByUserId = new Map((decisions.proxyMappings || []).map(p => [String(p.readerUserId), p]))

  const updates = []
  for (const [legacyUserId, contactId] of mapping.entries()) {
    const u = userById.get(legacyUserId)
    if (!u) continue
    const c = survivingContacts.find(x => x.id === contactId)
    if (!c) continue
    const proxy = proxyByUserId.get(legacyUserId)
    const update = {
      contactId,
      legacyUserId,
      displayNameWillBe: u.name || c.displayName,
      readingFields: {
        isReadingUser: true,
        legacyUserId,
        primaryGroupId: u.primaryGroupId || null,
        isRead: Boolean(u.isRead),
        unreadDays: Number(u.unreadDays) || 0,
        maxUnreadDays: Number.isFinite(Number(u.maxUnreadDays)) ? Number(u.maxUnreadDays) : null,
        frozen: Boolean(u.frozen),
        isDevotionalUser: Boolean(u.isDevotionalUser),
        devotionalEvidence: u.devotionalEvidence || null,
        devotionalMarkedAt: u.devotionalMarkedAt || null,
        devotionalMarkedBy: u.devotionalMarkedBy || null,
        devotionalSource: u.devotionalSource || null,
        readingUserCreatedAt: u.createdAt || null,
        checkinProxyContactId: proxy ? proxy.proxyContactId : null,
      }
    }
    // 实际写入 contact 对象
    Object.assign(c, {
      ...update.readingFields,
      // 必要时刷新 displayName（user 的 name 优先于 contact 现有 displayName 仅当后者为空或为纯数字）
      displayName: c.displayName || u.name || '',
    })
    updates.push(update)
  }
  report.steps.mergeFields = { mergedContacts: updates.length, sample: updates.slice(0, 3) }
  log(`  ${updates.length} contact 接收了读经字段`)
}

function step3_relocateIdentities({ survivingContacts, decisions }) {
  log('\n[3/9] 执行身份转移（在熙↔林黎临 等）…')
  const events = []
  for (const reloc of decisions.identityRelocations || []) {
    const from = survivingContacts.find(c => c.id === reloc.fromContactId)
    const to = survivingContacts.find(c => c.id === reloc.toContactId)
    if (!from || !to) {
      warn('转移失败 - 找不到源或目标:', reloc.fromContactId, '→', reloc.toContactId)
      report.warnings.push({ step: 'relocate', issue: 'missing contact', reloc })
      continue
    }
    // 转移 JID
    for (const jid of reloc.moveWhatsappJids || []) {
      const found = (from.whatsappJids || []).find(j => String(j.jid).toLowerCase() === String(jid).toLowerCase())
      if (found) {
        to.whatsappJids = [...(to.whatsappJids || []), found]
        from.whatsappJids = (from.whatsappJids || []).filter(j => j !== found)
      }
    }
    // 转移 phones（按号码字符串匹配）
    for (const phoneNum of reloc.movePhones || []) {
      const found = (from.phones || []).find(p => String(p.number) === String(phoneNum))
      if (found) {
        to.phones = [...(to.phones || []), found]
        from.phones = (from.phones || []).filter(p => p !== found)
      }
    }
    // 调整 linkedUserIds
    if (reloc.afterFromLinkedUserIds) from.linkedUserIds = [...reloc.afterFromLinkedUserIds]
    if (reloc.afterToLinkedUserIds) to.linkedUserIds = [...reloc.afterToLinkedUserIds]
    events.push({ from: from.id, to: to.id, movedJids: reloc.moveWhatsappJids, movedPhones: reloc.movePhones })
  }
  report.steps.relocateIdentity = { count: events.length, events }
  log(`  完成 ${events.length} 次身份转移`)
}

function step4_setProxyPointers({ survivingContacts, decisions }) {
  log('\n[4/9] 设置代打卡指针…')
  const events = []
  for (const p of decisions.proxyMappings || []) {
    const reader = survivingContacts.find(c => c.id === p.readerContactId)
    if (!reader) {
      warn('代打卡 - 读经用户 contact 不存在:', p.readerContactId)
      continue
    }
    reader.checkinProxyContactId = p.proxyContactId
    events.push({ reader: p.readerContactId, readerName: p.readerName, proxy: p.proxyContactId, proxyName: p.proxyName })
  }
  report.steps.proxyPointers = { count: events.length, events }
  log(`  ${events.length} 条代打卡指针设置`)
}

function step5_cleanupPhones({ survivingContacts, decisions }) {
  log('\n[5/9] 清洗 phones…')
  const events = []
  for (const c of decisions.phoneCleanups || []) {
    const target = survivingContacts.find(x => x.id === c.contactId)
    if (!target) continue
    const before = (target.phones || []).map(p => p.number)
    target.phones = (target.phones || []).filter(p => !c.removePhones.includes(String(p.number)))
    const after = target.phones.map(p => p.number)
    events.push({ contactId: c.contactId, name: c.contactName, before, after, removed: c.removePhones })
  }
  report.steps.cleanupPhones = { count: events.length, events }
  log(`  清洗 ${events.length} contact 的 phones`)
}

async function step6_writeContactsBack({ survivingContacts, cd }) {
  log('\n[6/9] 写回 contacts（SQLite + JSON 双写）…')
  cd.contacts = survivingContacts.map(c => ({
    ...c,
    updatedAt: new Date().toISOString()
  }))
  if (APPLY) {
    await writeJsonAtomic('data/contacts.json', cd)
    // 同步 SQLite：直接 UPDATE 每条 contact 的新字段（不能 DELETE 全表，因为还有别的字段不能丢）
    const db = await getRuntimeDb()
    const cols = [
      'is_reading_user', 'legacy_user_id', 'primary_group_id',
      'is_read', 'unread_days', 'max_unread_days', 'frozen',
      'is_devotional_user', 'devotional_evidence', 'devotional_marked_at',
      'devotional_marked_by', 'devotional_source', 'reading_user_created_at',
      'checkin_proxy_contact_id', 'phones_json', 'whatsapp_jids_json',
      'linked_user_ids_json', 'display_name', 'updated_at'
    ]
    const setClause = cols.map(c => `${c} = ?`).join(', ')
    const upd = db.prepare(`UPDATE contacts SET ${setClause} WHERE id = ?`)
    const del = db.prepare('DELETE FROM contacts WHERE id = ?')
    db.exec('BEGIN')
    try {
      // 删除决策中要删的 contact
      for (const c of (await readJson('scripts/migrate-x-decisions.json')).contactDeletions || []) {
        del.run(c.id)
      }
      // 更新存留的 contact
      for (const c of cd.contacts) {
        upd.run(
          c.isReadingUser ? 1 : 0,
          c.legacyUserId || null,
          c.primaryGroupId || null,
          c.isRead ? 1 : 0,
          c.unreadDays || 0,
          c.maxUnreadDays == null ? null : Number(c.maxUnreadDays),
          c.frozen ? 1 : 0,
          c.isDevotionalUser ? 1 : 0,
          c.devotionalEvidence ? (typeof c.devotionalEvidence === 'string' ? c.devotionalEvidence : JSON.stringify(c.devotionalEvidence)) : null,
          c.devotionalMarkedAt || null,
          c.devotionalMarkedBy || null,
          c.devotionalSource || null,
          c.readingUserCreatedAt || null,
          c.checkinProxyContactId || null,
          JSON.stringify(c.phones || []),
          JSON.stringify(c.whatsappJids || []),
          JSON.stringify(c.linkedUserIds || []),
          c.displayName || '',
          c.updatedAt,
          c.id
        )
      }
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  report.steps.writeContacts = { count: cd.contacts.length, applied: APPLY }
  log(`  ${APPLY ? '写盘完成' : '(dry-run, 不写盘)'}：${cd.contacts.length} contact`)
}

async function step7_rewriteJsonUserIds({ mapping }) {
  log('\n[7/9] 重写 6 个 JSON 文件里的 userId 值…')
  const summary = []
  for (const file of JSON_FILES_WITH_USERID) {
    const rel = path.join('data', file)
    let arr
    try {
      arr = await readJson(rel)
    } catch {
      summary.push({ file, status: 'missing' })
      continue
    }
    if (!Array.isArray(arr)) {
      summary.push({ file, status: 'not-array', skipped: true })
      continue
    }
    let replaced = 0
    let unmapped = 0
    for (const row of arr) {
      if (!row || typeof row !== 'object') continue
      if (row.userId == null) continue
      const old = String(row.userId)
      const next = mapping.get(old)
      if (next) {
        if (next !== old) {
          row.userId = next
          replaced++
        }
      } else {
        unmapped++
      }
    }
    if (APPLY && replaced > 0) await writeJsonAtomic(rel, arr)
    summary.push({ file, replaced, unmapped, total: arr.length, applied: APPLY })
    log(`  ${file.padEnd(45)} 替换 ${replaced} / 未映射 ${unmapped} / 共 ${arr.length}`)
  }
  report.steps.rewriteJson = { files: summary }
}

async function step8_clearUsersInLocalData({ local }) {
  log('\n[8/9] 清空 local-data.json 的 users 数组…')
  const before = (local.users || []).length
  local.users = []
  if (APPLY) await writeJsonAtomic('data/local-data.json', local)
  report.steps.clearUsers = { before, after: 0, applied: APPLY }
  log(`  原 ${before} 条 user → 0 ${APPLY ? '(已写盘)' : '(dry-run)'}`)
}

async function step9_verify({ mapping }) {
  log('\n[9/9] 验证…')
  const issues = []

  // 9.1 检查所有 contact 的 legacyUserId 是否在 mapping 里出现过
  if (APPLY) {
    const db = await getRuntimeDb()
    const rdRows = db.prepare('SELECT id, legacy_user_id FROM contacts WHERE is_reading_user = 1').all()
    const haveLegacy = rdRows.filter(r => r.legacy_user_id)
    log(`  is_reading_user=1 的 contact 数: ${rdRows.length}, 其中带 legacy_user_id: ${haveLegacy.length}`)
    if (haveLegacy.length !== mapping.size) {
      issues.push(`is_reading_user contact 数 ${haveLegacy.length} ≠ mapping 数 ${mapping.size}`)
    }
  }

  // 9.2 抽样验证 checkin-records 已无未映射的 userId（白名单内的不算异常）
  try {
    const decisions = await readJson('scripts/migrate-x-decisions.json')
    const keepOrphan = new Set((decisions.keepOrphanUserIds || []).map(o => String(o.legacyUserId)))
    const checkins = await readJson('data/checkin-records.json')
    const knownIds = new Set([...mapping.values()])
    const stuck = checkins.filter(r => {
      if (!r.userId) return false
      const id = String(r.userId)
      if (knownIds.has(id)) return false
      if (mapping.has(id)) return false
      if (keepOrphan.has(id)) return false
      return true
    }).slice(0, 5)
    if (stuck.length) {
      issues.push(`checkin-records 有 ${stuck.length}+ 条 userId 既不是新 contactId、也不是已知 legacy id、也不在白名单`)
    }
  } catch {}

  report.steps.verify = { issues, ok: issues.length === 0 }
  if (issues.length) {
    issues.forEach(i => warn(i))
    report.warnings.push(...issues.map(i => ({ step: 'verify', issue: i })))
  } else {
    log('  通过')
  }
}

async function main() {
  log('=====================================')
  log('方案 X 迁移执行  mode =', APPLY ? '【APPLY 真正写盘】' : 'dry-run')
  log('=====================================')

  if (APPLY) {
    log('\n[0/9] 自动快照…')
    await snapshotIfApply()
  } else {
    log('\n[0/9] (dry-run 模式跳过快照)')
  }

  const ctx = await step1_buildMapping()
  step2_mergeUserFieldsIntoContacts(ctx)
  step3_relocateIdentities(ctx)
  step4_setProxyPointers(ctx)
  step5_cleanupPhones(ctx)
  await step6_writeContactsBack(ctx)
  await step7_rewriteJsonUserIds(ctx)
  await step8_clearUsersInLocalData(ctx)
  await step9_verify(ctx)

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8')
  log('\n=====================================')
  log('报告:', path.relative(PROJECT_ROOT, REPORT_PATH))
  log('警告数:', report.warnings.length)
  log('=====================================')
  if (!APPLY) log('\n确认无误后，加 --apply 真正写盘。')

  await closeRuntimeDb()
}

main().catch(err => {
  console.error('\n❌ 迁移失败:', err)
  process.exit(1)
})
