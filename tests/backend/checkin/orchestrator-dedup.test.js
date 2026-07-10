// P1-7：打卡去重幂等窗口测试
// 验证同一 messageId 并发重复投递时 applyAutoCheckin 只执行一次（in-flight 拦截），
// 且失败后仍可重试（不提前 markProcessed）。
import { EventEmitter } from 'node:events';
import { jest } from '@jest/globals';

const { CheckinOrchestrator } = await import('../../../backend/domain/checkin/orchestrator.js');

jest.spyOn(console, 'log').mockImplementation(() => {});
jest.spyOn(console, 'error').mockImplementation(() => {});

function makeMessage(id = 'msg-1') {
  return {
    id,
    chatId: 'group@g.us',
    from: { id: 'sender@lid', name: '测试' },
    message: '读经完成',
    timestamp: Date.now(),
  };
}

describe('CheckinOrchestrator 并发去重', () => {
  test('同一 messageId 并发投递 2 次，applyAutoCheckin 只执行 1 次', async () => {
    const orch = new CheckinOrchestrator({ db: {}, messageBus: new EventEmitter() });
    let calls = 0;
    // 用可控延迟模拟处理耗时，制造并发窗口
    orch.applyAutoCheckin = jest.fn(async () => {
      calls += 1;
      await new Promise(resolve => setTimeout(resolve, 20));
      return { success: true };
    });

    const msg = makeMessage('dup-1');
    await Promise.all([
      orch.processAutoCheckin(msg),
      orch.processAutoCheckin(msg),
    ]);

    expect(calls).toBe(1);
    expect(orch.applyAutoCheckin).toHaveBeenCalledTimes(1);
  });

  test('处理失败后不 markProcessed，可重试', async () => {
    const orch = new CheckinOrchestrator({ db: {}, messageBus: new EventEmitter() });
    let calls = 0;
    orch.applyAutoCheckin = jest.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('首次失败');
      return { success: true };
    });

    const msg = makeMessage('retry-1');
    await expect(orch.processAutoCheckin(msg)).rejects.toThrow('首次失败');
    // in-flight 已释放且未标记去重，重试应再次执行
    await orch.processAutoCheckin(msg);
    expect(calls).toBe(2);
  });

  test('已完成后再次投递被 isDuplicate 拦截', async () => {
    const orch = new CheckinOrchestrator({ db: {}, messageBus: new EventEmitter() });
    let calls = 0;
    orch.applyAutoCheckin = jest.fn(async () => { calls += 1; return { success: true }; });

    const msg = makeMessage('once-1');
    await orch.processAutoCheckin(msg);
    await orch.processAutoCheckin(msg);
    expect(calls).toBe(1);
  });
});
