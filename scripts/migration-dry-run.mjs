import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-migration-dry-run-'))
process.env.DATA_DIR = tempDir
process.env.ABREAD_DATA_DIR = tempDir
process.env.AWCAIO_RUNTIME_DB = path.join(tempDir, 'runtime.db')

try {
  const runtime = await import(`../backend/runtime-db.js?dry-run=${Date.now()}`)
  for (let attempt = 1; attempt <= 2; attempt++) {
    const db = await runtime.getRuntimeDb()
    const result = db.prepare('PRAGMA quick_check').get()
    if (!result || Object.values(result)[0] !== 'ok') throw new Error(`migration dry-run quick_check failed on attempt ${attempt}`)
    await runtime.closeRuntimeDb()
  }
  console.log('migration dry-run passed: two idempotent starts and SQLite quick_check')
} finally {
  await fs.rm(tempDir, { recursive: true, force: true })
}
