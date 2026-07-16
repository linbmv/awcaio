// SQLite 运行时数据库（热数据）
// Startup must verify node:sqlite explicitly; runtime DB must not silently fall back.

import path from 'node:path'
import fs from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import configDefault from '../config/default.js'
import { normalizeTimestamp } from './utils/normalize-timestamp.js'

let db = null
let dbInitPromise = null

const MESSAGE_RETENTION_LIMIT = 5000
const MESSAGE_MIGRATION_ID = 'json->sqlite:messages:v3-verified'
const READING_STATE_MIGRATION_ID = 'json->sqlite:reading-state:v3-verified'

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

function resolveDataDir() {
  const configuredPath = process.env.DATA_DIR || configDefault.paths?.dataDir || 'data'
  return path.isAbsolute(configuredPath)
    ? configuredPath
    : path.join(process.cwd(), configuredPath)
}

function migrationSourceError(filePath, message, cause = null) {
  const error = new Error(`migration source invalid (${filePath}): ${message}`)
  error.code = 'MIGRATION_SOURCE_INVALID'
  error.cause = cause
  return error
}

function migrationIntegrityError(message, cause = null) {
  const error = new Error(`runtime database migration integrity check failed: ${message}`)
  error.code = 'MIGRATION_INTEGRITY_FAILED'
  error.cause = cause
  return error
}

function migrationItemError(filePath, collection, index, message) {
  return migrationSourceError(filePath, `${collection} at index ${index} ${message}`)
}

function normalizeMigrationTimestamp(value, fallback, filePath, collection, index) {
  const hasExplicitValue = value !== null && value !== undefined && value !== ''
  const normalizedValue = normalizeTimestamp(value)
  if (hasExplicitValue && normalizedValue == null) {
    throw migrationItemError(filePath, collection, index, 'has an invalid timestamp')
  }
  const timestamp = normalizedValue ?? normalizeTimestamp(fallback)
  if (!Number.isFinite(timestamp)) {
    throw migrationItemError(filePath, collection, index, 'has an invalid timestamp')
  }
  try {
    // SQLite stores milliseconds. Ensuring that Date can represent the value also makes
    // created_at deterministic and prevents a later toISOString() RangeError.
    new Date(timestamp).toISOString()
  } catch {
    throw migrationItemError(filePath, collection, index, 'has an out-of-range timestamp')
  }
  return timestamp
}

function normalizeJsonObject(value, fallback, filePath, collection, index, fieldName) {
  if (value == null) return fallback
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw migrationItemError(filePath, collection, index, `has an invalid ${fieldName}`)
  }
  return value
}

function assertUniqueMigrationId(ids, id, filePath, collection, index) {
  if (ids.has(id)) {
    throw migrationItemError(filePath, collection, index, `duplicates id ${JSON.stringify(id)}`)
  }
  ids.add(id)
}

function normalizeMessagesForMigration(messages) {
  const filePath = path.join(resolveDataDir(), 'whatsapp-messages.json')
  const ids = new Set()
  const normalized = messages.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw migrationItemError(filePath, 'message', index, 'must be an object')
    }
    const id = String(item.id || '').trim()
    if (!id) throw migrationItemError(filePath, 'message', index, 'is missing a valid id')
    assertUniqueMigrationId(ids, id, filePath, 'message', index)

    const from = normalizeJsonObject(item.from, {}, filePath, 'message', index, 'from')
    const mentionedUsers = item.mentionedUsers ?? []
    if (!Array.isArray(mentionedUsers)) {
      throw migrationItemError(filePath, 'message', index, 'has invalid mentionedUsers (expected array)')
    }
    return {
      id,
      chatId: String(item.chatId || ''),
      from,
      message: String(item.message || ''),
      timestamp: normalizeMigrationTimestamp(item.timestamp, null, filePath, 'message', index),
      mentionedUsers,
      raw: item.raw ?? null,
    }
  })

  // The JSON compatibility store has historically been bounded to recent messages.
  // Keep the same explicit retention boundary while validating the entire source first.
  return normalized.slice(-MESSAGE_RETENTION_LIMIT)
}

function normalizeReadingEventsForMigration(events) {
  const filePath = path.join(resolveDataDir(), 'reading-state-events.json')
  const ids = new Set()
  return events.map((event, index) => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw migrationItemError(filePath, 'reading event', index, 'must be an object')
    }
    const id = String(event.id || '').trim()
    const userId = String(event.userId || '').trim()
    const action = String(event.action || '').trim()
    if (!id) throw migrationItemError(filePath, 'reading event', index, 'is missing a valid id')
    if (!userId) throw migrationItemError(filePath, 'reading event', index, 'is missing a valid userId')
    if (!action) throw migrationItemError(filePath, 'reading event', index, 'is missing a valid action')
    assertUniqueMigrationId(ids, id, filePath, 'reading event', index)

    const timestamp = normalizeMigrationTimestamp(
      event.timestamp,
      event.createdAt,
      filePath,
      'reading event',
      index,
    )
    return {
      id,
      userId,
      action,
      state: normalizeJsonObject(event.state, {}, filePath, 'reading event', index, 'state'),
      payload: normalizeJsonObject(event.payload, {}, filePath, 'reading event', index, 'payload'),
      source: String(event.source || 'manual').trim() || 'manual',
      timestamp,
      createdAt: new Date(timestamp).toISOString(),
      businessDate: String(event.businessDate || '').trim() || null,
      operatorId: event.operatorId == null ? null : String(event.operatorId),
      operatorRole: event.operatorRole == null ? null : String(event.operatorRole),
      recordId: event.recordId == null ? null : String(event.recordId),
      final: event.final !== false,
    }
  })
}

function normalizeReadingAuditForMigration(entries) {
  const filePath = path.join(resolveDataDir(), 'reading-state-audit-log.json')
  const ids = new Set()
  return entries.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw migrationItemError(filePath, 'reading audit entry', index, 'must be an object')
    }
    const id = String(entry.id || '').trim()
    const userId = String(entry.userId || '').trim()
    if (!id) throw migrationItemError(filePath, 'reading audit entry', index, 'is missing a valid id')
    if (!userId) {
      throw migrationItemError(filePath, 'reading audit entry', index, 'is missing a valid userId')
    }
    assertUniqueMigrationId(ids, id, filePath, 'reading audit entry', index)

    const timestamp = normalizeMigrationTimestamp(
      entry.timestamp,
      entry.createdAt,
      filePath,
      'reading audit entry',
      index,
    )
    return {
      id,
      userId,
      action: entry.action == null ? null : String(entry.action),
      source: entry.source == null ? null : String(entry.source),
      timestamp,
      createdAt: new Date(timestamp).toISOString(),
      businessDate: String(entry.businessDate || '').trim() || null,
      eventId: entry.eventId == null ? null : String(entry.eventId),
      recordId: entry.recordId == null ? null : String(entry.recordId),
      previousState: entry.previousState ?? null,
      nextState: entry.nextState ?? null,
      reason: entry.reason == null ? null : String(entry.reason),
      operatorId: entry.operatorId == null ? null : String(entry.operatorId),
      operatorRole: entry.operatorRole == null ? null : String(entry.operatorRole),
    }
  })
}

function parseStoredJson(value, context) {
  try {
    return JSON.parse(value)
  } catch (error) {
    throw migrationIntegrityError(`${context} contains invalid JSON`, error)
  }
}

function messageMatchesRow(message, row) {
  return row.id === message.id
    && row.chat_id === message.chatId
    && Number(row.ts) === message.timestamp
    && row.message === message.message
    && isDeepStrictEqual(parseStoredJson(row.from_json, `message ${message.id}.from_json`), message.from)
    && isDeepStrictEqual(
      parseStoredJson(row.mentioned_users_json, `message ${message.id}.mentioned_users_json`),
      message.mentionedUsers,
    )
    && isDeepStrictEqual(parseStoredJson(row.raw_json, `message ${message.id}.raw_json`), message.raw)
}

function readingEventMatchesRow(event, row) {
  return row.id === event.id
    && row.user_id === event.userId
    && row.action === event.action
    && row.source === event.source
    && Number(row.timestamp) === event.timestamp
    && row.created_at === event.createdAt
    && row.business_date === event.businessDate
    && row.operator_id === event.operatorId
    && row.operator_role === event.operatorRole
    && row.record_id === event.recordId
    && isDeepStrictEqual(parseStoredJson(row.state_json, `reading event ${event.id}.state_json`), event.state)
    && isDeepStrictEqual(parseStoredJson(row.payload_json, `reading event ${event.id}.payload_json`), event.payload)
}

function readingAuditMatchesRow(entry, row) {
  return row.id === entry.id
    && row.user_id === entry.userId
    && row.action === entry.action
    && row.source === entry.source
    && Number(row.timestamp) === entry.timestamp
    && row.created_at === entry.createdAt
    && row.business_date === entry.businessDate
    && row.event_id === entry.eventId
    && row.record_id === entry.recordId
    && row.reason === entry.reason
    && row.operator_id === entry.operatorId
    && row.operator_role === entry.operatorRole
    && isDeepStrictEqual(
      row.previous_state_json == null
        ? null
        : parseStoredJson(row.previous_state_json, `reading audit ${entry.id}.previous_state_json`),
      entry.previousState,
    )
    && isDeepStrictEqual(
      row.next_state_json == null
        ? null
        : parseStoredJson(row.next_state_json, `reading audit ${entry.id}.next_state_json`),
      entry.nextState,
    )
}

function assertQuickCheck(runtimeDb) {
  const rows = runtimeDb.prepare('PRAGMA quick_check').all()
  const issues = rows.flatMap(row => Object.values(row)).filter(value => value !== 'ok')
  if (rows.length === 0 || issues.length > 0) {
    throw migrationIntegrityError(`PRAGMA quick_check: ${issues.join('; ') || 'returned no result'}`)
  }
}

async function readOptionalJsonArray(fileName, { objectKey = null } = {}) {
  const filePath = path.join(resolveDataDir(), fileName)
  let text
  try {
    text = await fs.readFile(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw migrationSourceError(filePath, error?.message || 'read failed', error)
  }

  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw migrationSourceError(filePath, 'invalid JSON', error)
  }

  if (Array.isArray(parsed)) return parsed
  if (objectKey && Array.isArray(parsed?.[objectKey])) return parsed[objectKey]
  throw migrationSourceError(filePath, `expected an array${objectKey ? ` or { ${objectKey}: [] }` : ''}`)
}

function migrationApplied(runtimeDb, migrationId) {
  return Boolean(runtimeDb.prepare('SELECT 1 as ok FROM __migrations WHERE id = ?').get(migrationId)?.ok)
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

  if (!dbInitPromise) {
    dbInitPromise = initializeRuntimeDb().finally(() => {
      dbInitPromise = null
    })
  }
  return dbInitPromise
}

async function initializeRuntimeDb() {
  let candidateDb = null
  const dbPath = resolveDbPath()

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
    await fs.mkdir(path.dirname(dbPath), { recursive: true })
    candidateDb = new DatabaseSync(dbPath)
  } catch (error) {
    throw runtimeDbError(`runtimeDb initialization failed: cannot open ${dbPath}`, error)
  }

  try {
    // busy_timeout must be active before WAL/schema operations, otherwise simultaneous
    // first starts can fail immediately with SQLITE_BUSY.
    candidateDb.exec('PRAGMA busy_timeout = 5000;')
    candidateDb.exec('PRAGMA journal_mode = WAL;')
    candidateDb.exec('PRAGMA synchronous = NORMAL;')

    // Serialize the complete schema upgrade. In particular, this removes the
    // columnExists -> ALTER TABLE race between two first-start processes.
    candidateDb.exec('BEGIN IMMEDIATE')
    try {
      candidateDb.exec(`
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

    CREATE TABLE IF NOT EXISTS reading_state_events (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      action TEXT NOT NULL,
      state_json TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      source TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      business_date TEXT,
      operator_id TEXT,
      operator_role TEXT,
      record_id TEXT,
      final INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_rse_user_ts ON reading_state_events(user_id, timestamp);
    CREATE INDEX IF NOT EXISTS idx_rse_user_date ON reading_state_events(user_id, business_date);
    -- 同一用户同一业务日至多一条 final 事件（数据库层兜底，应用层先置换旧 final 再插入）
    CREATE UNIQUE INDEX IF NOT EXISTS uq_rse_final_per_day
      ON reading_state_events(user_id, business_date)
      WHERE final = 1 AND business_date IS NOT NULL;

    CREATE TABLE IF NOT EXISTS reading_state_audit (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      action TEXT,
      source TEXT,
      timestamp INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      business_date TEXT,
      event_id TEXT,
      record_id TEXT,
      previous_state_json TEXT,
      next_state_json TEXT,
      reason TEXT,
      operator_id TEXT,
      operator_role TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_rsa_user_ts ON reading_state_audit(user_id, timestamp);
    CREATE INDEX IF NOT EXISTS idx_rsa_ts ON reading_state_audit(timestamp);

    CREATE TABLE IF NOT EXISTS __migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT
    );
      `)

      ensureRuntimeColumns(candidateDb)
      migrateDefaultDirectoryVisibilityIfNeeded(candidateDb)
      migrateFaithCategoryToBelieverIfNeeded(candidateDb)
      assertQuickCheck(candidateDb)
      candidateDb.exec('COMMIT')
    } catch (error) {
      try {
        candidateDb.exec('ROLLBACK')
      } catch (rollbackError) {
        error.rollbackError = rollbackError
      }
      throw error
    }

    await migrateMessagesFromJsonIfNeeded(candidateDb)
    await migrateReadingStateFromJsonIfNeeded(candidateDb)
    assertQuickCheck(candidateDb)

    db = candidateDb
    return db
  } catch (error) {
    try {
      candidateDb.close?.()
    } catch (closeError) {
      error.closeError = closeError
    }
    throw runtimeDbError(`runtimeDb initialization failed for ${dbPath}: ${error?.message || error}`, error)
  }
}

async function migrateMessagesFromJsonIfNeeded(runtimeDb) {
  // v3 deliberately reruns after v1/v2: both older migrations could publish a marker
  // after lossy timestamp conversion or an ignored INSERT conflict.
  if (migrationApplied(runtimeDb, MESSAGE_MIGRATION_ID)) return

  const sourcePath = path.join(resolveDataDir(), 'whatsapp-messages.json')
  const messages = normalizeMessagesForMigration(
    await readOptionalJsonArray('whatsapp-messages.json', { objectKey: 'messages' }),
  )

  runtimeDb.exec('BEGIN IMMEDIATE')
  try {
    // 跨进程同时启动时，第二个进程会在取得写锁后看到第一个进程的完成标记。
    if (migrationApplied(runtimeDb, MESSAGE_MIGRATION_ID)) {
      runtimeDb.exec('COMMIT')
      return
    }

    const allowLegacyRepair = migrationApplied(runtimeDb, 'json->sqlite:messages:v1')
      || migrationApplied(runtimeDb, 'json->sqlite:messages:v2-strict')
    const select = runtimeDb.prepare(`
      SELECT id, chat_id, from_json, message, ts, mentioned_users_json, raw_json
      FROM whatsapp_messages WHERE id = ?
    `)
    const insert = runtimeDb.prepare(`
      INSERT INTO whatsapp_messages(id, chat_id, from_json, message, ts, mentioned_users_json, raw_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    const update = runtimeDb.prepare(`
      UPDATE whatsapp_messages
      SET chat_id = ?, from_json = ?, message = ?, ts = ?, mentioned_users_json = ?, raw_json = ?
      WHERE id = ?
    `)
    for (const message of messages) {
      const existing = select.get(message.id)
      const values = [
        message.chatId,
        JSON.stringify(message.from),
        message.message,
        message.timestamp,
        JSON.stringify(message.mentionedUsers),
        JSON.stringify(message.raw),
      ]
      if (!existing) {
        insert.run(message.id, ...values)
        continue
      }
      if (messageMatchesRow(message, existing)) continue
      if (!allowLegacyRepair) {
        throw migrationSourceError(sourcePath, `message id ${JSON.stringify(message.id)} conflicts with SQLite`)
      }
      update.run(...values, message.id)
    }

    for (const message of messages) {
      const persisted = select.get(message.id)
      if (!persisted || !messageMatchesRow(message, persisted)) {
        throw migrationIntegrityError(`message ${JSON.stringify(message.id)} was not migrated exactly`)
      }
    }
    assertQuickCheck(runtimeDb)
    runtimeDb.prepare('INSERT INTO __migrations(id, applied_at) VALUES (?, ?)')
      .run(MESSAGE_MIGRATION_ID, new Date().toISOString())
    runtimeDb.exec('COMMIT')
  } catch (error) {
    try {
      runtimeDb.exec('ROLLBACK')
    } catch (rollbackError) {
      error.rollbackError = rollbackError
    }
    throw error
  }
}

// 读经状态事件/审计：JSON → SQLite 一次性迁移。
// 迁移数据与完成标记在同一事务内提交：中断后重启可安全重试，不会重复导入。
// 任何脏数据都会阻止标记完成；同一 (user, business_date) 的 JSON/SQLite final 候选
// 合并后只保留时间最新的一条为 final，其余事件仍完整保留为历史记录。
async function migrateReadingStateFromJsonIfNeeded(runtimeDb) {
  if (migrationApplied(runtimeDb, READING_STATE_MIGRATION_ID)) return

  const sourceEventPath = path.join(resolveDataDir(), 'reading-state-events.json')
  const sourceAuditPath = path.join(resolveDataDir(), 'reading-state-audit-log.json')
  const [rawEvents, rawAuditEntries] = await Promise.all([
    readOptionalJsonArray('reading-state-events.json'),
    readOptionalJsonArray('reading-state-audit-log.json'),
  ])
  const events = normalizeReadingEventsForMigration(rawEvents)
  const auditEntries = normalizeReadingAuditForMigration(rawAuditEntries)

  runtimeDb.exec('BEGIN IMMEDIATE')
  try {
    if (migrationApplied(runtimeDb, READING_STATE_MIGRATION_ID)) {
      runtimeDb.exec('COMMIT')
      return
    }

    const allowLegacyRepair = migrationApplied(runtimeDb, 'json->sqlite:reading-state:v1')
      || migrationApplied(runtimeDb, 'json->sqlite:reading-state:v2-strict')
    const existingEventRows = runtimeDb.prepare('SELECT * FROM reading_state_events').all()
    const existingEventsById = new Map(existingEventRows.map(row => [row.id, row]))
    const mergedEvents = new Map()
    for (const row of existingEventRows) {
      const timestamp = Number(row.timestamp)
      if (!Number.isFinite(timestamp)) {
        throw migrationIntegrityError(`existing reading event ${JSON.stringify(row.id)} has invalid timestamp`)
      }
      mergedEvents.set(row.id, {
        id: row.id,
        userId: row.user_id,
        businessDate: row.business_date,
        timestamp,
        requestedFinal: row.final === 1,
      })
    }

    // Validate every ID conflict before changing final flags. Legacy v1/v2 rows may be
    // repaired from the still-present JSON source; an unexplained conflict fails closed.
    for (const event of events) {
      const existing = existingEventsById.get(event.id)
      if (existing && !readingEventMatchesRow(event, existing) && !allowLegacyRepair) {
        throw migrationSourceError(
          sourceEventPath,
          `reading event id ${JSON.stringify(event.id)} conflicts with SQLite`,
        )
      }
      mergedEvents.set(event.id, {
        id: event.id,
        userId: event.userId,
        businessDate: event.businessDate,
        timestamp: event.timestamp,
        requestedFinal: event.final,
      })
    }

    // Temporarily clear current winners so a newer JSON winner can be inserted without
    // violating the partial unique index. Winners across both stores are restored below.
    runtimeDb.prepare('UPDATE reading_state_events SET final = 0 WHERE final = 1').run()
    const insertEvent = runtimeDb.prepare(`
      INSERT INTO reading_state_events(
        id, user_id, action, state_json, payload_json, source, timestamp, created_at,
        business_date, operator_id, operator_role, record_id, final
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const updateEvent = runtimeDb.prepare(`
      UPDATE reading_state_events
      SET user_id = ?, action = ?, state_json = ?, payload_json = ?, source = ?,
          timestamp = ?, created_at = ?, business_date = ?, operator_id = ?,
          operator_role = ?, record_id = ?, final = 0
      WHERE id = ?
    `)
    for (const event of events) {
      const existing = existingEventsById.get(event.id)
      const values = [
        event.userId,
        event.action,
        JSON.stringify(event.state),
        JSON.stringify(event.payload),
        event.source,
        event.timestamp,
        event.createdAt,
        event.businessDate,
        event.operatorId,
        event.operatorRole,
        event.recordId,
      ]
      if (!existing) {
        insertEvent.run(event.id, ...values, 0)
      } else if (!readingEventMatchesRow(event, existing)) {
        updateEvent.run(...values, event.id)
      }
    }

    const finalWinnerByGroup = new Map()
    const finalIds = new Set()
    for (const event of mergedEvents.values()) {
      if (!event.requestedFinal) continue
      if (!event.businessDate) {
        finalIds.add(event.id)
        continue
      }
      const key = JSON.stringify([event.userId, event.businessDate])
      const current = finalWinnerByGroup.get(key)
      if (!current
        || event.timestamp > current.timestamp
        || (event.timestamp === current.timestamp && event.id > current.id)) {
        finalWinnerByGroup.set(key, event)
      }
    }
    for (const winner of finalWinnerByGroup.values()) finalIds.add(winner.id)

    const markFinal = runtimeDb.prepare('UPDATE reading_state_events SET final = 1 WHERE id = ?')
    for (const id of finalIds) {
      const result = markFinal.run(id)
      if (Number(result.changes) !== 1) {
        throw migrationIntegrityError(`reading final winner ${JSON.stringify(id)} is missing`)
      }
    }

    const selectAudit = runtimeDb.prepare('SELECT * FROM reading_state_audit WHERE id = ?')
    const insertAudit = runtimeDb.prepare(`
      INSERT INTO reading_state_audit(
        id, user_id, action, source, timestamp, created_at, business_date,
        event_id, record_id, previous_state_json, next_state_json, reason, operator_id, operator_role
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const updateAudit = runtimeDb.prepare(`
      UPDATE reading_state_audit
      SET user_id = ?, action = ?, source = ?, timestamp = ?, created_at = ?, business_date = ?,
          event_id = ?, record_id = ?, previous_state_json = ?, next_state_json = ?, reason = ?,
          operator_id = ?, operator_role = ?
      WHERE id = ?
    `)
    for (const entry of auditEntries) {
      const existing = selectAudit.get(entry.id)
      if (existing && !readingAuditMatchesRow(entry, existing) && !allowLegacyRepair) {
        throw migrationSourceError(
          sourceAuditPath,
          `reading audit id ${JSON.stringify(entry.id)} conflicts with SQLite`,
        )
      }
      const values = [
        entry.userId,
        entry.action,
        entry.source,
        entry.timestamp,
        entry.createdAt,
        entry.businessDate,
        entry.eventId,
        entry.recordId,
        entry.previousState == null ? null : JSON.stringify(entry.previousState),
        entry.nextState == null ? null : JSON.stringify(entry.nextState),
        entry.reason,
        entry.operatorId,
        entry.operatorRole,
      ]
      if (!existing) insertAudit.run(entry.id, ...values)
      else if (!readingAuditMatchesRow(entry, existing)) updateAudit.run(...values, entry.id)
    }

    const selectEvent = runtimeDb.prepare('SELECT * FROM reading_state_events WHERE id = ?')
    for (const event of events) {
      const persisted = selectEvent.get(event.id)
      if (!persisted || !readingEventMatchesRow(event, persisted)) {
        throw migrationIntegrityError(`reading event ${JSON.stringify(event.id)} was not migrated exactly`)
      }
      if ((persisted.final === 1) !== finalIds.has(event.id)) {
        throw migrationIntegrityError(`reading event ${JSON.stringify(event.id)} has the wrong final flag`)
      }
    }
    for (const entry of auditEntries) {
      const persisted = selectAudit.get(entry.id)
      if (!persisted || !readingAuditMatchesRow(entry, persisted)) {
        throw migrationIntegrityError(`reading audit ${JSON.stringify(entry.id)} was not migrated exactly`)
      }
    }
    const duplicateFinal = runtimeDb.prepare(`
      SELECT user_id, business_date, COUNT(*) AS count
      FROM reading_state_events
      WHERE final = 1 AND business_date IS NOT NULL
      GROUP BY user_id, business_date
      HAVING COUNT(*) > 1
      LIMIT 1
    `).get()
    if (duplicateFinal) {
      throw migrationIntegrityError(
        `multiple final events for ${duplicateFinal.user_id}/${duplicateFinal.business_date}`,
      )
    }
    assertQuickCheck(runtimeDb)
    runtimeDb.prepare('INSERT INTO __migrations(id, applied_at) VALUES (?, ?)')
      .run(READING_STATE_MIGRATION_ID, new Date().toISOString())
    runtimeDb.exec('COMMIT')
  } catch (error) {
    try {
      runtimeDb.exec('ROLLBACK')
    } catch (rollbackError) {
      error.rollbackError = rollbackError
    }
    throw error
  }
}

export async function closeRuntimeDb() {
  const pendingInit = dbInitPromise
  if (!db && pendingInit) {
    try {
      await pendingInit
    } catch {
      // 初始化失败时 candidateDb 已在 initializeRuntimeDb 内关闭。
    }
  }

  const currentDb = db
  db = null
  try {
    currentDb?.close?.()
  } catch {
    // ignore
  }
}
