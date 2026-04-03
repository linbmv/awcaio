// SQLite 运行时数据库（热数据）
// 使用 Node 20+ 内置 node:sqlite，优先承载消息热路径

import path from 'node:path'
import configDefault from '../config/default.js'

let db = null
let runtimeDbUnavailableReason = null
let runtimeDbWarned = false

function warnRuntimeDbUnavailable(reason) {
  if (runtimeDbWarned) return
  runtimeDbWarned = true
  console.warn(`runtimeDb 不可用，已回退到 JSON 热数据路径: ${reason}`)
}

function resolveDbPath() {
  return path.isAbsolute(configDefault.paths?.runtimeDb)
    ? configDefault.paths.runtimeDb
    : path.join(process.cwd(), configDefault.paths?.runtimeDb || 'data/runtime.db')
}

export async function getRuntimeDb() {
  if (db) return db
  if (runtimeDbUnavailableReason) return null

  let DatabaseSync
  try {
    ({ DatabaseSync } = await import('node:sqlite'))
  } catch (error) {
    runtimeDbUnavailableReason = error?.code || error?.message || 'node:sqlite unavailable'
    warnRuntimeDbUnavailable(runtimeDbUnavailableReason)
    return null
  }

  try {
    const dbPath = resolveDbPath()
    db = new DatabaseSync(dbPath)
  } catch (error) {
    runtimeDbUnavailableReason = error?.message || 'open_failed'
    warnRuntimeDbUnavailable(runtimeDbUnavailableReason)
    return null
  }

  db.exec('PRAGMA journal_mode = WAL;')
  db.exec('PRAGMA synchronous = NORMAL;')
  db.exec('PRAGMA busy_timeout = 5000;')

  db.exec(`
    CREATE TABLE IF NOT EXISTS whatsapp_messages (
      id TEXT PRIMARY KEY,
      chat_id TEXT,
      from_json TEXT,
      message TEXT,
      ts INTEGER,
      mentioned_users_json TEXT,
      raw_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_chat_ts ON whatsapp_messages(chat_id, ts);

    CREATE TABLE IF NOT EXISTS contacts (
      id TEXT PRIMARY KEY,
      display_name TEXT,
      push_name TEXT,
      phones_json TEXT,
      whatsapp_jids_json TEXT,
      tags_json TEXT,
      note TEXT,
      linked_user_ids_json TEXT,
      source TEXT,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS group_snapshots (
      group_id TEXT PRIMARY KEY,
      group_name TEXT,
      synced_at TEXT,
      member_count INTEGER,
      members_json TEXT
    );

    CREATE TABLE IF NOT EXISTS __migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT
    );
  `)

  await migrateMessagesFromJsonIfNeeded(db)
  return db
}

async function migrateMessagesFromJsonIfNeeded(runtimeDb) {
  const applied = runtimeDb.prepare('SELECT 1 as ok FROM __migrations WHERE id = ?').get('json->sqlite:messages:v1')
  if (applied?.ok) return

  try {
    const fs = await import('node:fs/promises')
    const messagesPath = path.join(process.cwd(), 'data', 'whatsapp-messages.json')
    const raw = JSON.parse(await fs.readFile(messagesPath, 'utf8'))
    const list = Array.isArray(raw) ? raw : []
    const insert = runtimeDb.prepare(`
      INSERT OR REPLACE INTO whatsapp_messages(id, chat_id, from_json, message, ts, mentioned_users_json, raw_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    for (const item of list.slice(-5000)) {
      insert.run(
        String(item.id),
        String(item.chatId || ''),
        JSON.stringify(item.from || {}),
        String(item.message || ''),
        Number(item.timestamp) || Date.now(),
        JSON.stringify(item.mentionedUsers || []),
        JSON.stringify(item.raw || null),
      )
    }
  } catch {
    // 忽略首次迁移失败，保持 JSON 路径可用
  }

  runtimeDb.prepare('INSERT OR REPLACE INTO __migrations(id, applied_at) VALUES (?, ?)')
    .run('json->sqlite:messages:v1', new Date().toISOString())
}

export async function closeRuntimeDb() {
  try {
    db?.close?.()
  } catch {
    // ignore
  } finally {
    db = null
  }
}
