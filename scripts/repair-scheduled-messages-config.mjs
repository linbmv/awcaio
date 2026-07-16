#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { validateScheduledMessagesConfig } from '../backend/domain/scheduling/scheduled-message-definition.js'

function hasOwn(object, property) {
  return Object.prototype.hasOwnProperty.call(object, property)
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function timestampForFile(date = new Date()) {
  return date.toISOString().replace(/[-:]/gu, '').replace(/\..+$/u, '').replace('T', '-')
}

export function repairScheduledMessagesConfig(config) {
  if (!isPlainObject(config) || !Array.isArray(config.messages)) {
    throw new TypeError('scheduled-messages 配置必须是包含 messages 数组的普通对象')
  }

  const messages = []
  const normalized = []
  const removed = []

  config.messages.forEach((message, index) => {
    if (!isPlainObject(message)) {
      messages.push(message)
      return
    }

    const hasBroadcastGroup = hasOwn(message, 'broadcastGroup')
      && message.broadcastGroup !== undefined
    const hasRecipients = hasOwn(message, 'recipients')
      && message.recipients !== undefined
    const descriptor = {
      index,
      id: typeof message.id === 'string' ? message.id : null,
      name: typeof message.name === 'string' ? message.name : null,
    }

    if (hasBroadcastGroup && hasRecipients) {
      const repairedMessage = { ...message }
      delete repairedMessage.recipients
      messages.push(repairedMessage)
      normalized.push(descriptor)
      return
    }

    if (!hasBroadcastGroup && !hasRecipients) {
      removed.push(descriptor)
      return
    }

    messages.push(message)
  })

  return {
    config: { ...config, messages },
    normalized,
    removed,
    changed: normalized.length > 0 || removed.length > 0,
  }
}

async function writeJsonAtomically(filePath, value, mode) {
  const tempPath = `${filePath}.repair-${process.pid}-${Date.now()}.tmp`
  const handle = await fs.open(tempPath, 'wx', mode)
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }

  try {
    await fs.rename(tempPath, filePath)
  } catch (error) {
    await fs.rm(tempPath, { force: true })
    throw error
  }
}

export async function repairScheduledMessagesFile({
  filePath,
  apply = false,
  now = new Date(),
} = {}) {
  const resolvedPath = path.resolve(filePath || path.join(
    process.env.ABREAD_DATA_DIR || process.env.DATA_DIR || '/app/data',
    'scheduled-messages.json',
  ))
  const fileStats = await fs.lstat(resolvedPath)
  if (fileStats.isSymbolicLink() || !fileStats.isFile()) {
    throw new Error(`拒绝处理非普通文件或符号链接: ${resolvedPath}`)
  }

  const parsed = JSON.parse(await fs.readFile(resolvedPath, 'utf8'))
  const result = repairScheduledMessagesConfig(parsed)
  validateScheduledMessagesConfig(result.config, { allowEnvPlaceholders: true })

  if (!apply || !result.changed) {
    return { ...result, filePath: resolvedPath, backupPath: null, applied: false }
  }

  const backupPath = `${resolvedPath}.bak-${timestampForFile(now)}`
  await fs.copyFile(resolvedPath, backupPath, fs.constants.COPYFILE_EXCL)
  await fs.chmod(backupPath, fileStats.mode & 0o777)
  await writeJsonAtomically(resolvedPath, result.config, fileStats.mode & 0o777)

  return { ...result, filePath: resolvedPath, backupPath, applied: true }
}

function parseArgs(argv) {
  const options = { apply: false, filePath: undefined }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--apply') {
      options.apply = true
      continue
    }
    if (arg === '--file') {
      options.filePath = argv[index + 1]
      index += 1
      continue
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }
    throw new Error(`未知参数: ${arg}`)
  }
  return options
}

function printChange(label, items) {
  for (const item of items) {
    console.log(`${label}: messages[${item.index}] id=${item.id || '(missing)'} name=${item.name || '(missing)'}`)
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log('用法: npm run repair:scheduled-messages -- [--file <path>] [--apply]')
    console.log('默认只检查；传入 --apply 才会备份并写回修复结果。')
    return
  }

  const result = await repairScheduledMessagesFile(options)
  printChange('规范化双目标任务', result.normalized)
  printChange('移除无目标任务', result.removed)

  if (!result.changed) {
    console.log(`✅ 配置无需修复: ${result.filePath}`)
    return
  }
  if (!result.applied) {
    console.log('ℹ️ 检查完成，尚未写入。确认后增加 --apply。')
    return
  }

  console.log(`✅ 已修复定时消息配置: ${result.filePath}`)
  console.log(`✅ 原配置备份: ${result.backupPath}`)
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null
if (invokedPath === import.meta.url) {
  main().catch((error) => {
    console.error(`❌ 修复失败: ${error?.message || error}`)
    if (Array.isArray(error?.details)) {
      error.details.forEach(detail => console.error(`- ${detail.path}: ${detail.message}`))
    }
    process.exitCode = 1
  })
}
