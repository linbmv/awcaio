// SQLite 运行时数据库（热数据）
// Startup must verify node:sqlite explicitly; runtime DB must not silently fall back.

import path from 'node:path'
import configDefault from '../config/default.js'

let db = null

function runtimeDbError(message, cause) {
  const error = new Error(`${message}; run check:runtime-sqlite and use the Node 24 runtime baseline`)
  error.code = 'RUNTIME_DB_UNAVAILABLE'
  error.cause = cause
  return error
}

function resolveDbPath() {
  const configuredPath = process.env.AWCAIO_RUNTIME_DB || configDefault.paths?.runtimeDb || 'data/runtime.db'
  return path.isAbsolute(configuredPath)
    ? configuredPath
    : path.join(process.cwd(), configuredPath)
}

export async function getRuntimeDb() {
  if (db) return db

  let DatabaseSync
  try {
    ({ DatabaseSync } = await import('node:sqlite'))
  } catch (error) {
    throw runtimeDbError('runtimeDb initialization failed: node:sqlite cannot be imported', error)
  }

  if (typeof DatabaseSync !== 'function') {
    throw runtimeDbError('runtimeDb initialization failed: node:sqlite does not expose DatabaseSync')
  }

  try {
    const dbPath = resolveDbPath()
    db = new DatabaseSync(dbPath)
  } catch (error) {
    throw runtimeDbError(`runtimeDb initialization failed: cannot open ${resolveDbPath()}`, error)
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
    CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_ts ON whatsapp_messages(ts);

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
