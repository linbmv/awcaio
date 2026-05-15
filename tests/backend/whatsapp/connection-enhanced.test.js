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
    await new Promise(resolve => setTimeout(resolve, 0));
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
    await module.disconnect();
  });
});
