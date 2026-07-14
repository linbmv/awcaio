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

function columnExists(runtimeDb, tableName, columnName) {
  return runtimeDb.prepare(`PRAGMA table_info(${tableName})`).all()
    .some(column => column.name === columnName)
}

function addColumnIfMissing(runtimeDb, tableName, columnName, definition) {
  if (columnExists(runtimeDb, tableName, columnName)) return
  runtimeDb.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`)
}

function ensureRuntimeColumns(runtimeDb) {
  const contactColumns = [
    ['archive_status', "TEXT DEFAULT 'active'"],
    ['directory_visibility', "TEXT DEFAULT 'full'"],
    ['directory_group_ids_json', "TEXT DEFAULT '[]'"],
    ['directory_sort_name', 'TEXT'],
    ['directory_note', 'TEXT'],
    // 方案 X：读经用户合并入联系人。下列字段承载原 users 表的读经业务数据。
    ['is_reading_user', 'INTEGER DEFAULT 0'],
    ['legacy_user_id', 'TEXT'],
    ['primary_group_id', 'TEXT'],
    ['is_read', 'INTEGER DEFAULT 0'],
    ['unread_days', 'INTEGER DEFAULT 0'],
    ['max_unread_days', 'INTEGER'],
    ['frozen', 'INTEGER DEFAULT 0'],
    ['is_devotional_user', 'INTEGER DEFAULT 0'],
    ['devotional_evidence', 'TEXT'],
    ['devotional_marked_at', 'TEXT'],
    ['devotional_marked_by', 'TEXT'],
    ['devotional_source', 'TEXT'],
    ['reading_user_created_at', 'TEXT'],
    // 代打卡：当 contact.is_reading_user=1 但自身无 WhatsApp 身份时，由另一个 contact 代为打卡。
    // 指向另一个 contacts.id；NULL 表示自己打卡。
    ['checkin_proxy_contact_id', 'TEXT']
  ]
  for (const [columnName, definition] of contactColumns) {
    addColumnIfMissing(runtimeDb, 'contacts', columnName, definition)
  }

  const profileColumns = [
    ['baptized_location', 'TEXT'],
    ['baptized_date', 'TEXT'],
    ['attendance_start_date', 'TEXT'],
    ['birth_date', 'TEXT'],
    ['english_name', 'TEXT'],
    ['decided', 'INTEGER'],
    ['decided_location', 'TEXT'],
    ['decided_date', 'TEXT']
  ]
  for (const [columnName, definition] of profileColumns) {
    addColumnIfMissing(runtimeDb, 'contact_profiles', columnName, definition)
  }

  // 方案 X 反查索引：JSON 数据迁移阶段需要按旧 user.id 找到对应 contact。
  runtimeDb.exec('CREATE INDEX IF NOT EXISTS idx_contacts_legacy_user_id ON contacts(legacy_user_id)')
  runtimeDb.exec('CREATE INDEX IF NOT EXISTS idx_contacts_is_reading_user ON contacts(is_reading_user)')
  runtimeDb.exec('CREATE INDEX IF NOT EXISTS idx_contacts_checkin_proxy ON contacts(checkin_proxy_contact_id)')
}

function migrateFaithCategoryToBelieverIfNeeded(runtimeDb) {
  const migrationId = 'contact_profiles:faith-category-believer:v1'
  const applied = runtimeDb.prepare('SELECT 1 as ok FROM __migrations WHERE id = ?').get(migrationId)
  if (applied?.ok) return

  runtimeDb.prepare(`
    UPDATE contact_profiles
    SET faith_category = 'believer'
    WHERE faith_category IN ('brother', 'sister')
  `).run()
  runtimeDb.prepare('INSERT OR REPLACE INTO __migrations(id, applied_at) VALUES (?, ?)')
    .run(migrationId, new Date().toISOString())
}

function migrateDefaultDirectoryVisibilityIfNeeded(runtimeDb) {
  const migrationId = 'contacts:directory-default-visible:v1'
  const applied = runtimeDb.prepare('SELECT 1 as ok FROM __migrations WHERE id = ?').get(migrationId)
  if (applied?.ok) return

  runtimeDb.prepare(`
    UPDATE contacts
    SET directory_visibility = 'full'
    WHERE COALESCE(directory_visibility, 'hidden') = 'hidden'
      AND COALESCE(archive_status, 'active') = 'active'
  `).run()
  runtimeDb.prepare('INSERT OR REPLACE INTO __migrations(id, applied_at) VALUES (?, ?)')
    .run(migrationId, new Date().toISOString())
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

    CREATE TABLE IF NOT EXISTS user_jids (
      jid TEXT PRIMARY KEY,
      display_name TEXT,
      last_seen_at INTEGER,
      last_message_id TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );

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

    CREATE TABLE IF NOT EXISTS contact_tags (
      id INTEGER PRIMARY KEY,
      tags_json TEXT
    );

    CREATE TABLE IF NOT EXISTS contact_profiles (
      contact_id TEXT PRIMARY KEY,
      gender TEXT,
      home_address TEXT,
      email TEXT,
      baptized INTEGER,
      faith_category TEXT,
      church_ministry TEXT,
      church_status TEXT,
      birth_date TEXT,
      photo_file_name TEXT,
      photo_mime_type TEXT,
      photo_size INTEGER,
      photo_updated_at TEXT,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS contact_relationships (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      contact_id_a TEXT,
      contact_id_b TEXT,
      parent_id TEXT,
      child_id TEXT,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_contact_relationships_spouse_a ON contact_relationships(contact_id_a);
    CREATE INDEX IF NOT EXISTS idx_contact_relationships_spouse_b ON contact_relationships(contact_id_b);
    CREATE INDEX IF NOT EXISTS idx_contact_relationships_parent ON contact_relationships(parent_id);
    CREATE INDEX IF NOT EXISTS idx_contact_relationships_child ON contact_relationships(child_id);

    CREATE TABLE IF NOT EXISTS group_snapshots (
      group_id TEXT PRIMARY KEY,
      group_name TEXT,
      synced_at TEXT,
      member_count INTEGER,
      members_json TEXT
    );

    CREATE TABLE IF NOT EXISTS daily_reset_log (
      user_id TEXT NOT NULL,
      business_date TEXT NOT NULL,
      run_id TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, business_date)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_reset_log_date ON daily_reset_log(business_date);

    CREATE TABLE IF NOT EXISTS __migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT
    );
  `)

  ensureRuntimeColumns(db)
  migrateDefaultDirectoryVisibilityIfNeeded(db)
  migrateFaithCategoryToBelieverIfNeeded(db)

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
