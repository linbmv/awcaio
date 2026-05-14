#!/usr/bin/env node

try {
  const { DatabaseSync } = await import('node:sqlite')
  if (typeof DatabaseSync !== 'function') {
    throw new Error('node:sqlite does not expose DatabaseSync')
  }

  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE runtime_sqlite_probe(id INTEGER PRIMARY KEY);')
    db.prepare('INSERT INTO runtime_sqlite_probe(id) VALUES (?)').run(1)
    const row = db.prepare('SELECT id FROM runtime_sqlite_probe').get()
    if (row?.id !== 1) {
      throw new Error('SQLite probe returned unexpected result')
    }
  } finally {
    db.close()
  }

  console.log(`runtime sqlite ok: node ${process.version}`)
} catch (error) {
  console.error('runtime sqlite check failed:', error?.message || error)
  process.exit(1)
}
