import { jest } from '@jest/globals';
import EventEmitter from 'node:events';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitFor(predicate, attempts = 20) {
  for (let index = 0; index < attempts; index += 1) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

describe('connection-enhanced ensureConnected concurrency', () => {
  it('concurrent ensureConnected calls wait for the same connect promise', async () => {
    const connectGate = deferred();
    const ev = new EventEmitter();
    let connected = false;
    const connectMock = jest.fn(async () => {
      await connectGate.promise;
      connected = true;
      return service;
    });
    const service = {
      sock: { ev, end: jest.fn(async () => {}) },
      connect: connectMock,
      isConnected: jest.fn(() => connected),
      getQRCode: jest.fn(() => null),
      getConnectionStatus: jest.fn(() => ({ phase: connected ? 'ready_for_send' : 'connecting' })),
    };

    jest.unstable_mockModule('../../../api/whatsapp-enhanced.js', () => ({ default: service }));
    jest.unstable_mockModule('../../../backend/observability/logger/index.js', () => ({
      default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    }));
    jest.unstable_mockModule('../../../backend/observability/metrics/counter.js', () => ({
      incrementCounter: jest.fn(),
    }));
    jest.unstable_mockModule('../../../backend/observability/alerts/notifier.js', () => ({
      sendAlert: jest.fn(async () => {}),
    }));

    const module = await import(`../../../backend/services/whatsapp/connection-enhanced.js?test=${Date.now()}`);
    const first = module.ensureConnected(false, { reason: 'concurrent-test', ttlMs: 1000 });
    await Promise.resolve();
    const second = module.ensureConnected(false, { reason: 'concurrent-test', ttlMs: 1000 });
    await waitFor(() => connectMock.mock.calls.length > 0);

    expect(connectMock).toHaveBeenCalledTimes(1);
    connectGate.resolve();
    await expect(Promise.all([first, second])).resolves.toEqual([service, service]);
    expect(connectMock).toHaveBeenCalledTimes(1);
    module.releaseConnection('concurrent-test');
    expect(module.getConnectionStatus().activeLeaseCount).toBe(1);
    module.releaseConnection('concurrent-test');
    expect(module.getConnectionStatus().activeLeaseCount).toBe(0);
    await module.disconnect();
  });
});

describe('connection-enhanced 放弃后恢复探测（P1-3）', () => {
  const OLD_ENV = { ...process.env };

  afterEach(() => {
    jest.useRealTimers();
    jest.resetModules();
    process.env = { ...OLD_ENV };
  });

  it('重试彻底放弃后启动恢复探测，探测到未连接则自愈重连', async () => {
    // 压缩预算：重试上限设为 1、恢复探测周期 50ms、退避基数极小。
    // 说明：模块内部退避使用 timers/promises 的 sleep，jest 假时钟无法拦截，
    // 故此测试采用真实时钟 + 极小时间参数，避免与假时钟机制冲突。
    process.env.WHATSAPP_DISCONNECT_MAX_RETRIES = '1';
    process.env.WHATSAPP_RECOVERY_PROBE_MS = '50';
    process.env.WHATSAPP_RETRY_BASE_MS = '1';
    process.env.WHATSAPP_MAX_BACKOFF_MS = '5';

    // 清空上一个 describe 注册的模块与 mock 缓存，确保本测试的 sendAlert mock 生效
    jest.resetModules();

    const ev = new EventEmitter();
    let connected = true;
    // connect：前若干次失败（模拟持续断线），随后成功（模拟外部恢复）
    let failConnects = true;
    const connectMock = jest.fn(async () => {
      if (failConnects) throw new Error('模拟连接失败');
      connected = true;
      return service;
    });
    const service = {
      sock: { ev, end: jest.fn(async () => {}) },
      connect: connectMock,
      isConnected: jest.fn(() => connected),
      getQRCode: jest.fn(() => null),
      getConnectionStatus: jest.fn(() => ({ phase: connected ? 'ready_for_send' : 'connecting' })),
    };

    const sendAlert = jest.fn(async () => {});
    jest.unstable_mockModule('../../../api/whatsapp-enhanced.js', () => ({ default: service }));
    jest.unstable_mockModule('../../../backend/observability/logger/index.js', () => ({
      default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    }));
    jest.unstable_mockModule('../../../backend/observability/metrics/counter.js', () => ({
      incrementCounter: jest.fn(),
    }));
    jest.unstable_mockModule('../../../backend/observability/alerts/notifier.js', () => ({
      sendAlert,
    }));

    const module = await import(`../../../backend/services/whatsapp/connection-enhanced.js?probe=${Date.now()}`);
    // 触发首次连接以建立 serviceInstance 并挂载监听
    await module.getService();

    // 模拟断线：connect 会失败 -> 后台重试 1 次后放弃
    connected = false;
    ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: new Error('断线') } });

    // 等待退避 + 重试放弃流程完成（以 severity 'error' 告警为标志）
    await waitFor(
      () => sendAlert.mock.calls.some(([a]) => a.severity === 'error'),
      400,
    );
    expect(sendAlert.mock.calls.some(([a]) => a.severity === 'error')).toBe(true);
    const connectCallsAfterGiveUp = connectMock.mock.calls.length;

    // 外部恢复：允许 connect 成功
    failConnects = false;

    // 等待恢复探测周期触发自愈重连
    await waitFor(() => module.getConnectionStatus().connected, 400);

    expect(connectMock.mock.calls.length).toBeGreaterThan(connectCallsAfterGiveUp);
    expect(module.getConnectionStatus().connected).toBe(true);

    await module.disconnect();
  });
});

describe('connection-enhanced 500 Stream Errored 重连分类', () => {
  const OLD_ENV = { ...process.env };

  afterEach(() => {
    jest.useRealTimers();
    jest.resetModules();
    process.env = { ...OLD_ENV };
  });

  async function setupConnectionModule({ connectMock }) {
    jest.resetModules();
    const ev = new EventEmitter();
    let connected = true;
    const service = {
      sock: { ev, end: jest.fn(async () => {}) },
      connect: connectMock ?? jest.fn(async () => {
        connected = true;
        return service;
      }),
      isConnected: jest.fn(() => connected),
      getQRCode: jest.fn(() => null),
      getConnectionStatus: jest.fn(() => ({ phase: connected ? 'ready_for_send' : 'connecting' })),
    };

    const sendAlert = jest.fn(async () => {});
    jest.unstable_mockModule('../../../api/whatsapp-enhanced.js', () => ({ default: service }));
    jest.unstable_mockModule('../../../backend/observability/logger/index.js', () => ({
      default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    }));
    jest.unstable_mockModule('../../../backend/observability/metrics/counter.js', () => ({
      incrementCounter: jest.fn(),
    }));
    jest.unstable_mockModule('../../../backend/observability/alerts/notifier.js', () => ({
      sendAlert,
    }));

    const module = await import(`../../../backend/services/whatsapp/connection-enhanced.js?classification=${Date.now()}-${Math.random()}`);
    await module.getService();

    return {
      module,
      ev,
      service,
      sendAlert,
      setConnected: (next) => { connected = next; },
    };
  }

  it('statusCode 500 且为 Stream Errored (ack) 时自动重连并恢复 connected: true', async () => {
    process.env.WHATSAPP_DISCONNECT_MAX_RETRIES = '1';
    process.env.WHATSAPP_RETRY_BASE_MS = '1';
    process.env.WHATSAPP_MAX_BACKOFF_MS = '5';

    let reconnectToTrue = false;
    const connectMock = jest.fn(async () => {
      reconnectToTrue = true;
      return ctx.service;
    });
    const ctx = await setupConnectionModule({ connectMock });
    ctx.service.isConnected.mockImplementation(() => reconnectToTrue);
    ctx.service.getConnectionStatus.mockImplementation(() => ({
      phase: reconnectToTrue ? 'ready_for_send' : 'connecting',
    }));

    ctx.setConnected(false);
    const ackError = Object.assign(new Error('Stream Errored (ack)'), { output: { statusCode: 500 } });
    ctx.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: ackError } });

    await waitFor(() => ctx.module.getConnectionStatus().connected, 400);

    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(ctx.module.getConnectionStatus().connected).toBe(true);

    await ctx.module.disconnect();
  });

  it('statusCode 500 且为 Stream Errored (conflict) 时不自动重连', async () => {
    process.env.WHATSAPP_DISCONNECT_MAX_RETRIES = '1';
    process.env.WHATSAPP_RETRY_BASE_MS = '1';
    process.env.WHATSAPP_MAX_BACKOFF_MS = '5';

    const connectMock = jest.fn(async () => ({}));
    const ctx = await setupConnectionModule({ connectMock });

    ctx.setConnected(false);
    const conflictError = Object.assign(new Error('Stream Errored (conflict)'), { output: { statusCode: 500 } });
    ctx.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: conflictError } });

    await waitFor(() => ctx.sendAlert.mock.calls.some(([a]) => a.severity === 'critical'), 400);
    await new Promise(resolve => setTimeout(resolve, 25));

    expect(connectMock).not.toHaveBeenCalled();
    expect(ctx.module.getConnectionStatus().connected).toBe(false);
    expect(ctx.sendAlert).toHaveBeenCalledWith(expect.objectContaining({ severity: 'critical' }));

    await ctx.module.disconnect();
  });

  it('statusCode 401 (loggedOut) 时不自动重连', async () => {
    process.env.WHATSAPP_DISCONNECT_MAX_RETRIES = '1';
    process.env.WHATSAPP_RETRY_BASE_MS = '1';
    process.env.WHATSAPP_MAX_BACKOFF_MS = '5';

    const connectMock = jest.fn(async () => ({}));
    const ctx = await setupConnectionModule({ connectMock });

    ctx.setConnected(false);
    const loggedOutError = Object.assign(new Error('Connection Failure (logged out)'), { output: { statusCode: 401 } });
    ctx.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: loggedOutError } });

    await waitFor(() => ctx.sendAlert.mock.calls.some(([a]) => a.severity === 'critical'), 400);
    await new Promise(resolve => setTimeout(resolve, 25));

    expect(connectMock).not.toHaveBeenCalled();
    expect(ctx.module.getConnectionStatus().connected).toBe(false);
    expect(ctx.sendAlert).toHaveBeenCalledWith(expect.objectContaining({ severity: 'critical' }));

    await ctx.module.disconnect();
  });
});
