import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  repairScheduledMessagesConfig,
  repairScheduledMessagesFile,
} from '../../../scripts/repair-scheduled-messages-config.mjs'

function message(overrides = {}) {
  return {
    id: 'message-id',
    enabled: true,
    name: '测试任务',
    weekday: '*',
    time: '08:00',
    timezone: 'Asia/Shanghai',
    broadcastGroup: 'daily',
    template: '测试消息',
    variables: {},
    ...overrides,
  }
}

function config(messages) {
  return {
    broadcastGroups: { daily: ['120363000000000000@g.us'] },
    messages,
  }
}

describe('repair scheduled-messages config', () => {
  test('双目标任务保留共享广播组并删除陈旧 recipients', () => {
    const input = config([
      message({ recipients: ['120363000000000001@g.us'] }),
    ])

    const result = repairScheduledMessagesConfig(input)

    expect(result.normalized).toEqual([
      expect.objectContaining({ index: 0, id: 'message-id' }),
    ])
    expect(result.removed).toEqual([])
    expect(result.config.messages[0]).toMatchObject({ broadcastGroup: 'daily' })
    expect(result.config.messages[0].recipients).toBeUndefined()
    expect(input.messages[0].recipients).toEqual(['120363000000000001@g.us'])
  })

  test('无目标任务从活动列表移除，合法任务保持不变', () => {
    const noDestination = message({ id: 'invalid' })
    delete noDestination.broadcastGroup
    const valid = message({ id: 'valid' })

    const result = repairScheduledMessagesConfig(config([noDestination, valid]))

    expect(result.removed).toEqual([
      expect.objectContaining({ index: 0, id: 'invalid' }),
    ])
    expect(result.config.messages).toEqual([valid])
  })

  test('apply 在严格校验通过后备份并原子写回', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scheduled-message-repair-'))
    const filePath = path.join(tempDir, 'scheduled-messages.json')
    const invalid = message({ id: 'both', recipients: ['120363000000000001@g.us'] })
    await fs.writeFile(filePath, `${JSON.stringify(config([invalid]), null, 2)}\n`, 'utf8')

    try {
      const result = await repairScheduledMessagesFile({
        filePath,
        apply: true,
        now: new Date('2026-07-16T11:30:00.000Z'),
      })

      expect(result.applied).toBe(true)
      expect(result.backupPath).toBe(`${filePath}.bak-20260716-113000`)
      const repaired = JSON.parse(await fs.readFile(filePath, 'utf8'))
      const backup = JSON.parse(await fs.readFile(result.backupPath, 'utf8'))
      expect(repaired.messages[0].recipients).toBeUndefined()
      expect(backup.messages[0].recipients).toEqual(['120363000000000001@g.us'])
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })
})
