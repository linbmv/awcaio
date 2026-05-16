// backend/routes/device-manager.js - 设备会话管理
import crypto from 'crypto';
import { readJSON, updateJSON } from '../data-store.js';

const DEVICES_FILE = 'data/devices.json';
const LONG_TERM_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const TOKEN_PREFIX = 'dev_';
const TOKEN_RANDOM_BYTES = 32;

function generatePlaintextToken() {
  return `${TOKEN_PREFIX}${crypto.randomBytes(TOKEN_RANDOM_BYTES).toString('hex')}`;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

// 用恒定时间比较 hex 字符串，避免时序侧信道泄露 hash 内容
function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isExpired(iso) {
  if (!iso) return true;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) || date <= new Date();
}

function buildExpiry() {
  return new Date(Date.now() + LONG_TERM_TOKEN_TTL_MS).toISOString();
}

function generateDeviceId(req) {
  const ua = req.headers['user-agent'] || '';
  const ip = req.ip || req.connection?.remoteAddress || '';
  const acceptLang = req.headers['accept-language'] || '';
  const acceptEnc = req.headers['accept-encoding'] || '';
  const fingerprint = `${ua}-${ip}-${acceptLang}-${acceptEnc}`;
  return crypto.createHash('sha256').update(fingerprint).digest('hex').substring(0, 16);
}

function getDeviceInfo(req) {
  const ua = req.headers['user-agent'] || '';
  let deviceType = '未知设备';
  let browser = '未知浏览器';

  if (ua.includes('Mobile')) deviceType = '手机';
  else if (ua.includes('Tablet')) deviceType = '平板';
  else deviceType = '电脑';

  if (ua.includes('Edge')) browser = 'Edge';
  else if (ua.includes('Chrome')) browser = 'Chrome';
  else if (ua.includes('Firefox')) browser = 'Firefox';
  else if (ua.includes('Safari')) browser = 'Safari';

  return { deviceType, browser, userAgent: ua };
}

function readDevices(current) {
  const data = current && typeof current === 'object' ? current : { devices: [] };
  const devices = Array.isArray(data.devices) ? data.devices.slice() : [];
  return { data, devices };
}

// 登录时注册设备；如设备已被信任且 token 未过期，签发并返回新长期 Token（明文仅此一次返回）
export async function registerDevice(req, role) {
  try {
    const deviceId = generateDeviceId(req);
    const deviceInfo = getDeviceInfo(req);
    const ip = req.ip;
    let result = { deviceId, trusted: false };

    await updateJSON(DEVICES_FILE, (current) => {
      const { devices } = readDevices(current);
      const now = new Date().toISOString();
      const idx = devices.findIndex(d => d.id === deviceId);

      let device = idx === -1
        ? {
            id: deviceId,
            name: `${deviceInfo.deviceType} - ${deviceInfo.browser}`,
            ...deviceInfo,
            ip,
            role,
            trusted: false,
            createdAt: now,
            lastSeen: now
          }
        : { ...devices[idx], lastSeen: now, ip, role };

      // 历史明文 token 字段一律清除，杜绝降级路径
      delete device.token;

      if (device.trusted && !isExpired(device.tokenExpiresAt)) {
        const plaintext = generatePlaintextToken();
        device.tokenHash = hashToken(plaintext);
        device.tokenExpiresAt = buildExpiry();
        result = {
          deviceId,
          trusted: true,
          longTermToken: plaintext,
          expiresAt: device.tokenExpiresAt
        };
      }

      if (idx === -1) devices.push(device);
      else devices[idx] = device;
      return { devices };
    }, { defaultValue: { devices: [] } });

    return result;
  } catch (error) {
    console.error('注册设备失败:', error);
    return { deviceId: null, trusted: false };
  }
}

// 验证设备 Token：明文 → hash 比对 → 命中后原子更新 lastSeen
export async function verifyDeviceToken(token) {
  if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) return null;
  const expectedHash = hashToken(token);
  let matched = null;

  try {
    await updateJSON(DEVICES_FILE, (current) => {
      const { data, devices } = readDevices(current);
      const idx = devices.findIndex(d =>
        d.trusted && typeof d.tokenHash === 'string' && timingSafeEqualHex(d.tokenHash, expectedHash)
      );
      if (idx === -1) return data;
      const device = devices[idx];
      if (isExpired(device.tokenExpiresAt) || !device.role) return data;

      matched = { deviceId: device.id, name: device.name, role: device.role };
      devices[idx] = { ...device, lastSeen: new Date().toISOString() };
      return { devices };
    }, { defaultValue: { devices: [] } });
    return matched;
  } catch {
    return null;
  }
}

export async function listDevices(req, res) {
  try {
    const data = await readJSON(DEVICES_FILE);
    const devices = (data?.devices || []).map(d => ({
      id: d.id,
      name: d.name,
      deviceType: d.deviceType,
      browser: d.browser,
      ip: d.ip,
      trusted: d.trusted,
      createdAt: d.createdAt,
      lastSeen: d.lastSeen,
      hasToken: Boolean(d.tokenHash)
    }));
    res.json({ devices });
  } catch {
    res.json({ devices: [] });
  }
}

export async function trustDevice(req, res) {
  try {
    const { id } = req.params;
    let plaintext = null;

    await updateJSON(DEVICES_FILE, (current) => {
      const { data, devices } = readDevices(current);
      const idx = devices.findIndex(d => d.id === id);
      if (idx === -1) return data;

      plaintext = generatePlaintextToken();
      const device = {
        ...devices[idx],
        trusted: true,
        tokenHash: hashToken(plaintext),
        tokenExpiresAt: buildExpiry(),
        trustedAt: new Date().toISOString()
      };
      delete device.token;
      devices[idx] = device;
      return { devices };
    }, { defaultValue: { devices: [] } });

    if (!plaintext) {
      return res.status(404).json({ error: '设备不存在' });
    }

    res.json({
      success: true,
      message: '设备已信任',
      token: plaintext
    });
  } catch (error) {
    console.error('信任设备失败:', error);
    res.status(500).json({ error: '操作失败' });
  }
}

export async function revokeDevice(req, res) {
  try {
    const { id } = req.params;
    let found = false;

    await updateJSON(DEVICES_FILE, (current) => {
      const { data, devices } = readDevices(current);
      const idx = devices.findIndex(d => d.id === id);
      if (idx === -1) return data;
      found = true;
      const device = { ...devices[idx], trusted: false };
      delete device.tokenHash;
      delete device.tokenExpiresAt;
      delete device.trustedAt;
      delete device.token;
      devices[idx] = device;
      return { devices };
    }, { defaultValue: { devices: [] } });

    if (!found) {
      return res.status(404).json({ error: '设备不存在' });
    }
    res.json({ success: true, message: '设备信任已撤销' });
  } catch (error) {
    console.error('撤销设备失败:', error);
    res.status(500).json({ error: '操作失败' });
  }
}

export async function deleteDevice(req, res) {
  try {
    const { id } = req.params;

    await updateJSON(DEVICES_FILE, (current) => {
      const { devices } = readDevices(current);
      return { devices: devices.filter(d => d.id !== id) };
    }, { defaultValue: { devices: [] } });

    res.json({ success: true, message: '设备已删除' });
  } catch (error) {
    console.error('删除设备失败:', error);
    res.status(500).json({ error: '操作失败' });
  }
}

export async function renameDevice(req, res) {
  try {
    const { id } = req.params;
    const { name } = req.body || {};
    if (!name) {
      return res.status(400).json({ error: '请提供设备名称' });
    }
    let found = false;

    await updateJSON(DEVICES_FILE, (current) => {
      const { data, devices } = readDevices(current);
      const idx = devices.findIndex(d => d.id === id);
      if (idx === -1) return data;
      found = true;
      devices[idx] = { ...devices[idx], name };
      return { devices };
    }, { defaultValue: { devices: [] } });

    if (!found) {
      return res.status(404).json({ error: '设备不存在' });
    }
    res.json({ success: true, message: '设备已重命名' });
  } catch (error) {
    console.error('重命名设备失败:', error);
    res.status(500).json({ error: '操作失败' });
  }
}
