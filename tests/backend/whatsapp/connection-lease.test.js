import { jest } from '@jest/globals';
import EventEmitter from 'node:events';

function makeService() {
  const ev = new EventEmitter();
  const service = {
    sock: { ev, end: jest.fn(async () => {}) },
    connect: jest.fn(async () => service),
    isConnected: jest.fn(() => true),
    getQRCode: jest.fn(() => null),
    getConnectionStatus: jest.fn(() => ({ phase: 'ready_for_send' })),
  };
  return service;
}

async function loadModule(service) {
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
  return import(`../../../backend/services/whatsapp/connection-enhanced.js?lease=${Date.now()}-${Math.random()}`);
}

describe('M10 lease lifecycle', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.resetModules();
  });

  it('default TTL safety net auto-releases lease after 5min when caller forgets', async () => {
    jest.useFakeTimers();
    const service = makeService();
    const module = await loadModule(service);

    await module.ensureConnected(false, { reason: 'forgetful-caller' });
    expect(module.getConnectionStatus().activeLeaseCount).toBe(1);

    jest.advanceTimersByTime(5 * 60 * 1000 + 1);

    expect(module.getConnectionStatus().activeLeaseCount).toBe(0);
  });

  it('explicit ttlMs overrides default TTL', async () => {
    jest.useFakeTimers();
    const service = makeService();
    const module = await loadModule(service);

    await module.ensureConnected(false, { reason: 'short-lease', ttlMs: 1000 });
    expect(module.getConnectionStatus().activeLeaseCount).toBe(1);

    jest.advanceTimersByTime(1001);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(0);
  });

  it('explicit releaseConnection clears lease before TTL fires', async () => {
    jest.useFakeTimers();
    const service = makeService();
    const module = await loadModule(service);

    await module.ensureConnected(false, { reason: 'manual-release' });
    expect(module.getConnectionStatus().activeLeaseCount).toBe(1);

    const released = module.releaseConnection('manual-release');
    expect(released).toBe(true);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(0);

    jest.advanceTimersByTime(10 * 60 * 1000);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(0);
  });

  it('ensureConnectedWithLease returns unique handles that release only their own lease', async () => {
    jest.useFakeTimers();
    const service = makeService();
    const module = await loadModule(service);

    const first = await module.ensureConnectedWithLease(false, { reason: 'same-reason', ttlMs: 60_000 });
    const second = await module.ensureConnectedWithLease(false, { reason: 'same-reason', ttlMs: 60_000 });

    expect(first.service).toBe(service);
    expect(second.service).toBe(service);
    expect(first.leaseId).not.toBe(second.leaseId);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(2);

    expect(first.release()).toBe(true);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(1);
    expect(first.release()).toBe(false);

    expect(second.release()).toBe(true);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(0);
  });

  it('legacy reason release removes only one same-reason lease per call', async () => {
    jest.useFakeTimers();
    const service = makeService();
    const module = await loadModule(service);

    await Promise.all([
      module.ensureConnected(false, { reason: 'legacy-shared', ttlMs: 60_000 }),
      module.ensureConnected(false, { reason: 'legacy-shared', ttlMs: 60_000 }),
    ]);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(2);

    expect(module.releaseConnection('legacy-shared')).toBe(true);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(1);

    expect(module.releaseConnection('legacy-shared')).toBe(true);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(0);
  });

  it('concurrent acquire/release keeps active count consistent', async () => {
    jest.useFakeTimers();
    const service = makeService();
    const module = await loadModule(service);

    await Promise.all([
      module.ensureConnected(false, { reason: 'lease-a', ttlMs: 60_000 }),
      module.ensureConnected(false, { reason: 'lease-b', ttlMs: 60_000 }),
      module.ensureConnected(false, { reason: 'lease-c', ttlMs: 60_000 }),
    ]);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(3);

    module.releaseConnection('lease-b');
    expect(module.getConnectionStatus().activeLeaseCount).toBe(2);

    jest.advanceTimersByTime(60_001);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(0);
  });

  it('ttlMs: 0 disables TTL entirely (lease persists until explicit release)', async () => {
    jest.useFakeTimers();
    const service = makeService();
    const module = await loadModule(service);

    await module.ensureConnected(false, { reason: 'long-running', ttlMs: 0 });
    jest.advanceTimersByTime(60 * 60 * 1000);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(1);

    module.releaseConnection('long-running');
    expect(module.getConnectionStatus().activeLeaseCount).toBe(0);
  });

  it('disconnect clears every lease TTL timer instead of leaving stale callbacks alive', async () => {
    jest.useFakeTimers();
    const service = makeService();
    const module = await loadModule(service);
    const timerCountBeforeLeases = jest.getTimerCount();

    await module.ensureConnected(false, { reason: 'disconnect-timer-a', ttlMs: 30_000 });
    await module.ensureConnected(false, { reason: 'disconnect-timer-b', ttlMs: 60_000 });
    expect(module.getConnectionStatus().activeLeaseCount).toBe(2);
    expect(jest.getTimerCount()).toBeGreaterThanOrEqual(timerCountBeforeLeases + 2);

    await module.disconnect();

    expect(module.getConnectionStatus().activeLeaseCount).toBe(0);
    expect(jest.getTimerCount()).toBe(timerCountBeforeLeases);
    jest.advanceTimersByTime(120_000);
    expect(module.getConnectionStatus().activeLeaseCount).toBe(0);
  });
});
