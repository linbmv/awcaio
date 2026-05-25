#!/usr/bin/env node
// 方案 X 迁移预演（Dry-run）
//
// 目的：在不写盘的前提下，按身份键把 local-data.json#users 映射到 runtime.db / contacts.json#contacts，
// 输出 user.id → contact.id 映射表 + 冲突/数据质量报告，落到 data/migration-X-preview-{timestamp}.json。
//
// 不修改任何数据。

import fs from 'node:fs/promises'
import path from 'node:path'
import { getRuntimeDb, closeRuntimeDb } from '../backend/runtime-db.js'

const PROJECT_ROOT = process.cwd()
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const OUTPUT_PATH = path.join(PROJECT_ROOT, 'data', `migration-X-preview-${TS}.json`)

function normLid(value) {
  return String(value || '').trim().toLowerCase()
}

function normPhone(value) {
  return String(value || '').replace(/[^0-9]/g, '')
}

function normName(value) {
  return String(value || '').trim().toLowerCase()
}

async function readJson(rel) {
  const buf = await fs.readFile(path.join(PROJECT_ROOT, rel), 'utf8')
  return JSON.parse(buf)
}

async function loadContacts() {
  // 优先以 SQLite 为准；contacts.json 作为兜底
  try {
    const db = await getRuntimeDb()
    const rows = db.prepare('SELECT * FROM contacts').all()
    if (rows.length > 0) {
      return rows.map(row => ({
        id: row.id,
        displayName: row.display_name,
        pushName: row.push_name,
        phones: safeJson(row.phones_json, []),
        whatsappJids: safeJson(row.whatsapp_jids_json, []),
        linkedUserIds: safeJson(row.linked_user_ids_json, []),
        source: row.source,
        _from: 'sqlite'
      }))
    }
  } catch (e) {
    // 落到 JSON
  }
  const json = await readJson('data/contacts.json')
  return (json.contacts || []).map(c => ({ ...c, _from: 'json' }))
}

function safeJson(value, fallback) {
  if (!value) return fallback
  try { return JSON.parse(value) } catch { return fallback }
}

function buildContactIndexes(contacts) {
  const byId = new Map()
  const byLid = new Map() // 按 contact 的 JID/lid 反查
  const byPhone = new Map() // 按 phones[].number 反查
  const byName = new Map() // 按 displayName 反查（小写归一）
  for (const c of contacts) {
    byId.set(String(c.id), c)
    for (const j of c.whatsappJids || []) {
      const k = normLid(j.jid)
      if (k) (byLid.get(k) || byLid.set(k, []).get(k)).push(c)
    }
    for (const p of c.phones || []) {
      const k = normPhone(p.number)
      if (k) (byPhone.get(k) || byPhone.set(k, []).get(k)).push(c)
    }
    const n = normName(c.displayName)
    if (n) (byName.get(n) || byName.set(n, []).get(n)).push(c)
  }
  return { byId, byLid, byPhone, byName }
}

function matchUserToContact(user, idx) {
  // 优先级 1：现有 linkedUserIds 反查（contact 已声明对应到该 user）
  for (const c of idx.byId.values()) {
    if ((c.linkedUserIds || []).map(String).includes(String(user.id))) {
      return { contact: c, by: 'linkedUserIds', confidence: 'high' }
    }
  }
  // 优先级 2：user.whatsapp_contact_id 精确匹配 contact.whatsappJids
  const userLid = normLid(user.whatsapp_contact_id)
  if (userLid && idx.byLid.has(userLid)) {
    const candidates = idx.byLid.get(userLid)
    return { contact: candidates[0], by: 'whatsapp_contact_id', confidence: 'high', candidateCount: candidates.length }
  }
  // 优先级 3：user.whatsapp_phone 匹配 contact.phones
  const userPhone = normPhone(user.whatsapp_phone || user.phone)
  if (userPhone && idx.byPhone.has(userPhone)) {
    const candidates = idx.byPhone.get(userPhone)
    return { contact: candidates[0], by: 'whatsapp_phone', confidence: 'medium', candidateCount: candidates.length }
  }
  // 优先级 4：姓名精确匹配（低置信度）
  const userName = normName(user.name)
  if (userName && idx.byName.has(userName)) {
    const candidates = idx.byName.get(userName)
    return {
      contact: candidates[0],
      by: 'name',
      confidence: candidates.length === 1 ? 'low' : 'ambiguous',
      candidateCount: candidates.length,
      ambiguousIds: candidates.length > 1 ? candidates.map(c => c.id) : undefined
    }
  }
  return null
}

function main() {
  return (async () => {
    const local = await readJson('data/local-data.json')
    const users = local.users || []
    const contacts = await loadContacts()
    const idx = buildContactIndexes(contacts)

    const mapping = []
    const conflicts = {
      noMatch: [],           // 找不到对应 contact
      ambiguousName: [],     // 姓名匹配但多于 1 个候选
      lowConfidence: [],     // 仅靠姓名匹配
      multiUserPerContact: [], // 一个 contact 被多个 user 命中
      multiLinkContact: []   // contact.linkedUserIds 长度 > 1
    }

    const contactUserCount = new Map()
    for (const user of users) {
      const m = matchUserToContact(user, idx)
      if (!m) {
        conflicts.noMatch.push({ userId: user.id, name: user.name, lid: user.whatsapp_contact_id })
        mapping.push({ userId: user.id, name: user.name, contactId: null, by: null, confidence: 'none', note: 'NO MATCH — 迁移时需新建 contact' })
        continue
      }
      const row = {
        userId: user.id,
        userName: user.name,
        contactId: m.contact.id,
        contactName: m.contact.displayName,
        by: m.by,
        confidence: m.confidence
      }
      if (m.candidateCount && m.candidateCount > 1) {
        row.candidateCount = m.candidateCount
        if (m.ambiguousIds) row.ambiguousIds = m.ambiguousIds
        conflicts.ambiguousName.push(row)
      }
      if (m.confidence === 'low') conflicts.lowConfidence.push(row)
      mapping.push(row)

      const key = String(m.contact.id)
      contactUserCount.set(key, (contactUserCount.get(key) || 0) + 1)
    }

    for (const [cid, count] of contactUserCount.entries()) {
      if (count > 1) {
        const usersHere = mapping.filter(m => m.contactId === cid).map(m => ({ userId: m.userId, userName: m.userName }))
        conflicts.multiUserPerContact.push({ contactId: cid, users: usersHere })
      }
    }

    for (const c of contacts) {
      if ((c.linkedUserIds || []).length > 1) {
        conflicts.multiLinkContact.push({ contactId: c.id, name: c.displayName, linkedUserIds: c.linkedUserIds })
      }
    }

    // 联系人重复（同 displayName）
    const dupContactNames = []
    for (const [name, list] of idx.byName.entries()) {
      if (list.length > 1) dupContactNames.push({ name, contactIds: list.map(c => c.id) })
    }

    // 数据质量已知项（来自 memory）
    const knownDataIssues = [
      {
        type: 'phone_misrecord',
        contactId: 'ct_user_1763104940844',
        name: '杨起圣',
        action: '从 phones 移除 93534788（应属杨起安）'
      },
      {
        type: 'lid_in_phones',
        contactId: 'ct_user_1763388591714',
        name: '杨起安',
        action: '从 phones 移除 203937982447799（label=WhatsApp ID，应只留在 whatsappJids）'
      }
    ]

    const summary = {
      generatedAt: new Date().toISOString(),
      contactStorage: contacts[0]?._from || 'unknown',
      counts: {
        users: users.length,
        contacts: contacts.length,
        mapped: mapping.filter(m => m.contactId).length,
        unmapped: conflicts.noMatch.length,
        ambiguous: conflicts.ambiguousName.length,
        lowConfidence: conflicts.lowConfidence.length,
        multiUserPerContact: conflicts.multiUserPerContact.length,
        multiLinkContact: conflicts.multiLinkContact.length,
        duplicateContactNames: dupContactNames.length
      },
      conflicts,
      dupContactNames,
      knownDataIssues,
      mapping
    }

    await fs.writeFile(OUTPUT_PATH, JSON.stringify(summary, null, 2), 'utf8')
    console.log('=== 方案 X 迁移预演 ===')
    console.log('输出文件:', path.relative(PROJECT_ROOT, OUTPUT_PATH))
    console.log()
    console.log('users:', users.length, '/ contacts:', contacts.length, '/ 数据源:', summary.contactStorage)
    console.log('成功映射:', summary.counts.mapped, '/', users.length)
    for (const [k, v] of Object.entries(summary.counts)) {
      if (['users', 'contacts', 'mapped'].includes(k)) continue
      console.log('  -', k + ':', v)
    }
    if (conflicts.noMatch.length) {
      console.log('\n[NO MATCH] 找不到 contact 的 user:')
      conflicts.noMatch.forEach(u => console.log('  -', u.userId, u.name, u.lid || '(无 LID)'))
    }
    if (conflicts.multiUserPerContact.length) {
      console.log('\n[多 user 指向同 contact] 需要拆/合裁定:')
      conflicts.multiUserPerContact.forEach(g => {
        console.log('  - contact', g.contactId, '<- ', g.users.map(u => u.userId + '/' + u.userName).join(', '))
      })
    }
    if (conflicts.multiLinkContact.length) {
      console.log('\n[contact.linkedUserIds 多绑] 需要单值收敛:')
      conflicts.multiLinkContact.forEach(c => console.log('  -', c.contactId, c.name, c.linkedUserIds))
    }
    if (dupContactNames.length) {
      console.log('\n[contact 同名重复] 需要合并裁定:')
      dupContactNames.forEach(g => console.log('  -', g.name, g.contactIds))
    }
    if (conflicts.lowConfidence.length) {
      console.log('\n[仅靠姓名匹配] 需要人工复核:')
      conflicts.lowConfidence.forEach(r => console.log('  - user', r.userId, r.userName, '-> contact', r.contactId))
    }
    console.log('\nDry-run 完成。该脚本未写入任何数据。')

    await closeRuntimeDb()
  })()
}

main().catch(err => {
  console.error('Dry-run 失败:', err)
  process.exit(1)
})
