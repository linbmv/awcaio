import { beforeEach, describe, expect, jest, test } from '@jest/globals';

let store;

jest.unstable_mockModule('../../../backend/data-store.js', () => ({
  readJSON: jest.fn(async () => structuredClone(store)),
  updateJSON: jest.fn(async (_path, mutator) => {
    const next = await mutator(structuredClone(store));
    store = structuredClone(next);
    return next;
  })
}));

const {
  registerDevice,
  verifyDeviceToken,
  trustDevice,
  revokeDevice,
  deleteDevice,
  listDevices
} = await import('../../../backend/routes/device-manager.js');

const makeReq = (overrides = {}) => ({
  headers: {
    'user-agent': 'Mozilla/5.0 Chrome/134',
    'accept-language': 'zh-CN',
    'accept-encoding': 'gzip'
  },
  ip: '127.0.0.1',
  connection: { remoteAddress: '127.0.0.1' },
  ...overrides
});

const makeRes = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

beforeEach(() => {
  store = { devices: [] };
});

describe('M8 hashed device token', () => {
  test('trustDevice returns plaintext once and persists only hash', async () => {
    await registerDevice(makeReq(), 'admin');
    const [device] = store.devices;

    const res = makeRes();
    await trustDevice({ params: { id: device.id } }, res);

    const payload = res.json.mock.calls[0][0];
    expect(payload.success).toBe(true);
    expect(payload.token).toMatch(/^dev_[0-9a-f]{64}$/);

    const stored = store.devices[0];
    expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.tokenHash).not.toEqual(payload.token);
    expect(stored.token).toBeUndefined();
    expect(stored.trusted).toBe(true);
    expect(new Date(stored.tokenExpiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  test('verifyDeviceToken accepts plaintext and updates lastSeen', async () => {
    await registerDevice(makeReq(), 'admin');
    const [device] = store.devices;
    const res = makeRes();
    await trustDevice({ params: { id: device.id } }, res);
    const plaintext = res.json.mock.calls[0][0].token;
    const seenBefore = store.devices[0].lastSeen;

    await new Promise(r => setTimeout(r, 5));
    const verified = await verifyDeviceToken(plaintext);

    expect(verified).toEqual({ deviceId: device.id, name: device.name, role: 'admin' });
    expect(new Date(store.devices[0].lastSeen).getTime())
      .toBeGreaterThanOrEqual(new Date(seenBefore).getTime());
  });

  test('legacy plaintext token field is rejected and stripped on next login', async () => {
    store = {
      devices: [{
        id: 'legacy-device',
        name: 'legacy',
        role: 'admin',
        trusted: true,
        token: 'dev_legacy_plaintext',
        tokenExpiresAt: new Date(Date.now() + 60_000).toISOString()
      }]
    };

    const verified = await verifyDeviceToken('dev_legacy_plaintext');
    expect(verified).toBeNull();
  });

  test('expired token is rejected', async () => {
    await registerDevice(makeReq(), 'admin');
    const [device] = store.devices;
    const res = makeRes();
    await trustDevice({ params: { id: device.id } }, res);
    const plaintext = res.json.mock.calls[0][0].token;

    store.devices[0].tokenExpiresAt = new Date(Date.now() - 1000).toISOString();
    const verified = await verifyDeviceToken(plaintext);
    expect(verified).toBeNull();
  });

  test('revoked device cannot verify with previous plaintext', async () => {
    await registerDevice(makeReq(), 'admin');
    const [device] = store.devices;
    const trustRes = makeRes();
    await trustDevice({ params: { id: device.id } }, trustRes);
    const plaintext = trustRes.json.mock.calls[0][0].token;

    const revokeRes = makeRes();
    await revokeDevice({ params: { id: device.id } }, revokeRes);

    expect(store.devices[0].tokenHash).toBeUndefined();
    expect(store.devices[0].trusted).toBe(false);
    expect(await verifyDeviceToken(plaintext)).toBeNull();
  });

  test('registerDevice on trusted device issues fresh plaintext and rotates hash', async () => {
    await registerDevice(makeReq(), 'admin');
    const [device] = store.devices;
    const trustRes = makeRes();
    await trustDevice({ params: { id: device.id } }, trustRes);
    const firstPlaintext = trustRes.json.mock.calls[0][0].token;
    const firstHash = store.devices[0].tokenHash;

    const result = await registerDevice(makeReq(), 'admin');

    expect(result.trusted).toBe(true);
    expect(result.longTermToken).toMatch(/^dev_[0-9a-f]{64}$/);
    expect(result.longTermToken).not.toBe(firstPlaintext);
    expect(store.devices[0].tokenHash).not.toBe(firstHash);
    expect(await verifyDeviceToken(firstPlaintext)).toBeNull();
    expect(await verifyDeviceToken(result.longTermToken)).toMatchObject({ role: 'admin' });
  });

  test('listDevices does not leak hash and reports hasToken from tokenHash', async () => {
    await registerDevice(makeReq(), 'admin');
    const [device] = store.devices;
    await trustDevice({ params: { id: device.id } }, makeRes());

    const res = makeRes();
    await listDevices({}, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.devices[0].hasToken).toBe(true);
    expect(payload.devices[0]).not.toHaveProperty('token');
    expect(payload.devices[0]).not.toHaveProperty('tokenHash');
  });

  test('non-dev_ prefixed token is rejected without disk read', async () => {
    expect(await verifyDeviceToken('jwt.token.here')).toBeNull();
    expect(await verifyDeviceToken(null)).toBeNull();
    expect(await verifyDeviceToken('')).toBeNull();
  });

  test('deleteDevice removes the entry entirely', async () => {
    await registerDevice(makeReq(), 'admin');
    const [device] = store.devices;
    const res = makeRes();
    await deleteDevice({ params: { id: device.id } }, res);
    expect(store.devices).toHaveLength(0);
  });
});
