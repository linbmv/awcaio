import { describe, expect, test } from 'vitest'

import {
  createSendFingerprint,
  formatSendFeedback,
  getFailedSendRecipients,
  MAX_UNKNOWN_DELIVERY_FINGERPRINTS,
  normalizeSendResult,
  recordUnknownDeliveryFingerprints,
  validateSendContent,
  validateSendRecipients,
} from './send-result'

describe('unknown delivery fingerprint registry', () => {
  test('保留多条未知投递记录并以 FIFO 限制内存', () => {
    const registry = new Set()
    const fingerprints = Array.from(
      { length: MAX_UNKNOWN_DELIVERY_FINGERPRINTS + 1 },
      (_, index) => createSendFingerprint(`消息-${index}`, ['one@g.us']),
    )

    for (const fingerprint of fingerprints) {
      recordUnknownDeliveryFingerprints(registry, fingerprint)
    }

    expect(registry.size).toBe(MAX_UNKNOWN_DELIVERY_FINGERPRINTS)
    expect(registry.has(fingerprints[0])).toBe(false)
    expect(registry.has(fingerprints[1])).toBe(true)
    expect(registry.has(fingerprints.at(-1))).toBe(true)
  })
})

describe('normalizeSendResult', () => {
  test('status 与汇总矛盾时失败关闭', () => {
    const result = normalizeSendResult({
      success: true,
      status: 'success',
      summary: { total: 2, succeeded: 1, failed: 1 },
      results: [
        { recipient: 'one@g.us', success: true },
        { recipient: 'two@lid', success: false },
      ],
    }, { fallbackRecipients: ['one@g.us', 'two@lid'] })

    expect(result).toMatchObject({
      success: false,
      status: 'failed',
      code: 'INVALID_SEND_RESULT',
      deliveryUnknown: true,
      unknownCount: 2,
      summary: { total: 2, succeeded: 0, failed: 2 },
    })
    expect(getFailedSendRecipients(result, ['one@g.us', 'two@lid']))
      .toEqual(['one@g.us', 'two@lid'])
  })

  test('成功结果携带 unknown 元数据时失败关闭', () => {
    const result = normalizeSendResult({
      success: true,
      status: 'success',
      unknownCount: 1,
      summary: { total: 1, succeeded: 1, failed: 0 },
      results: [{
        recipient: 'one@g.us',
        success: true,
        deliveryUnknown: true,
        code: 'DELIVERY_STATUS_UNKNOWN',
      }],
    }, { fallbackRecipients: ['one@g.us'] })

    expect(result).toMatchObject({
      success: false,
      status: 'failed',
      code: 'INVALID_SEND_RESULT',
    })
  })

  test('坏 DTO 只有在逐目标均明确尚未发送时才允许安全重试', () => {
    const result = normalizeSendResult({
      success: true,
      status: 'success',
      summary: { total: 1, succeeded: 0, failed: 1 },
      results: [{
        recipient: 'one@g.us',
        success: false,
        deliveryStatus: 'not_sent',
        retryable: true,
      }],
    }, { fallbackRecipients: ['one@g.us'] })

    expect(result).toMatchObject({
      code: 'INVALID_SEND_RESULT',
      deliveryUnknown: false,
      unknownCount: 0,
      summary: { total: 1, succeeded: 0, failed: 1 },
    })
  })

  test('逐目标结果残缺时不缩小重试集合', () => {
    const result = normalizeSendResult({
      success: false,
      status: 'partial',
      summary: { total: 2, succeeded: 1, failed: 1 },
      results: [{ recipient: 'two@lid', success: false }],
    }, { fallbackRecipients: ['one@g.us', 'two@lid'] })

    expect(result.code).toBe('INVALID_SEND_RESULT')
    expect(getFailedSendRecipients(result, ['one@g.us', 'two@lid']))
      .toEqual(['one@g.us', 'two@lid'])
  })

  test('完整 partial 只保留属于原请求的失败目标', () => {
    const result = normalizeSendResult({
      success: false,
      status: 'partial',
      summary: { total: 2, succeeded: 1, failed: 1 },
      results: [
        { recipient: 'one@g.us', success: true },
        { recipient: 'two@lid', success: false },
      ],
    }, { fallbackRecipients: ['one@g.us', 'two@lid'] })

    expect(result.status).toBe('partial')
    expect(getFailedSendRecipients(result, ['one@g.us', 'two@lid'])).toEqual(['two@lid'])
  })

  test('发送前校验失败的 0/0/0 结果仍保留原请求目标', () => {
    const result = normalizeSendResult({
      success: false,
      status: 'failed',
      summary: { total: 0, succeeded: 0, failed: 0 },
      results: [],
      error: '输入校验失败',
    }, {
      requestFailed: true,
      fallbackRecipients: ['one@g.us', 'two@lid'],
    })

    expect(getFailedSendRecipients(result, ['one@g.us', 'two@lid']))
      .toEqual(['one@g.us', 'two@lid'])
  })

  test('无响应时明确标记为投递结果未知', () => {
    const result = normalizeSendResult(undefined, {
      requestFailed: true,
      deliveryUnknown: true,
      fallbackRecipients: ['one@g.us'],
    })

    expect(result).toMatchObject({
      status: 'failed',
      code: 'DELIVERY_STATUS_UNKNOWN',
      deliveryUnknown: true,
      summary: { total: 1, succeeded: 0, failed: 1 },
    })
  })

  test('服务端 partial 含未确认投递时排除已确认成功目标', () => {
    const result = normalizeSendResult({
      success: false,
      status: 'partial',
      code: 'PARTIAL_DELIVERY',
      deliveryUnknown: true,
      summary: { total: 2, succeeded: 1, failed: 1 },
      results: [
        { recipient: 'one@g.us', success: true },
        {
          recipient: 'two@lid',
          success: false,
          code: 'DELIVERY_NOT_CONFIRMED',
          deliveryStatus: 'unconfirmed',
        },
      ],
    }, { fallbackRecipients: ['one@g.us', 'two@lid'] })

    expect(result).toMatchObject({
      status: 'partial',
      deliveryUnknown: true,
      unknownCount: 1,
      summary: { total: 2, succeeded: 1, failed: 1 },
    })
    expect(getFailedSendRecipients(result, ['one@g.us', 'two@lid']))
      .toEqual(['two@lid'])
    expect(formatSendFeedback(result)).toContain('投递状态未知 1')
    expect(formatSendFeedback(result)).toContain('避免立即重试')
  })

  test('mixed partial 分开展示确认失败与投递未知数量', () => {
    const result = normalizeSendResult({
      success: false,
      status: 'partial',
      deliveryUnknown: true,
      unknownCount: 1,
      summary: { total: 3, succeeded: 1, failed: 2 },
      results: [
        { recipient: 'one@g.us', success: true },
        { recipient: 'two@g.us', success: false, code: 'DELIVERY_FAILED' },
        {
          recipient: 'three@lid',
          success: false,
          code: 'DELIVERY_STATUS_UNKNOWN',
          deliveryStatus: 'unknown',
        },
      ],
    }, { fallbackRecipients: ['one@g.us', 'two@g.us', 'three@lid'] })

    expect(formatSendFeedback(result)).toBe(
      '消息部分完成：已确认成功 1/3，确认失败 1，投递状态未知 1；请先核对接收端，避免立即重试',
    )
    expect(getFailedSendRecipients(result, ['one@g.us', 'two@g.us', 'three@lid']))
      .toEqual(['two@g.us', 'three@lid'])
  })

  test('全失败 mixed 结果也不会把确认失败误称为 unknown', () => {
    const result = normalizeSendResult({
      success: false,
      status: 'failed',
      deliveryUnknown: true,
      unknownCount: 1,
      error: '2/2 个接收者发送失败',
      summary: { total: 2, succeeded: 0, failed: 2 },
      results: [
        { recipient: 'one@g.us', success: false, code: 'DELIVERY_FAILED' },
        {
          recipient: 'two@lid',
          success: false,
          code: 'DELIVERY_STATUS_UNKNOWN',
          deliveryStatus: 'unknown',
        },
      ],
    }, { fallbackRecipients: ['one@g.us', 'two@lid'] })

    expect(formatSendFeedback(result)).toBe(
      '消息投递结果未知：投递状态未知 1/2，确认失败 1；请先核对接收端，避免立即重试',
    )
  })
})

describe('validateSendRecipients', () => {
  test('trim、去重并保留 LID/JID', () => {
    expect(validateSendRecipients([
      ' one@g.us ',
      'one@g.us',
      '226297615757551@lid',
    ])).toEqual({
      valid: true,
      recipients: ['one@g.us', '226297615757551@lid'],
      error: '',
    })
  })

  test('拒绝环境变量和超过 20 个接收者', () => {
    expect(validateSendRecipients(['${WHATSAPP_GROUP_1}'])).toMatchObject({ valid: false })
    expect(validateSendRecipients(
      Array.from({ length: 21 }, (_, index) => `group-${index}@g.us`),
    )).toMatchObject({ valid: false })
  })
})

describe('validateSendContent', () => {
  test('拒绝空白和超过 60000 字符的正文', () => {
    expect(validateSendContent('  \n ')).toMatchObject({ valid: false })
    expect(validateSendContent('x'.repeat(60_001))).toMatchObject({ valid: false })
  })

  test('trim 最终正文后返回给发送层', () => {
    expect(validateSendContent('  正文\n')).toEqual({
      valid: true,
      content: '正文',
      error: '',
    })
  })
})
