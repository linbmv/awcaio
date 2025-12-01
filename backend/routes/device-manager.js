// backend/routes/device-manager.js - 设备会话管理
import crypto from 'crypto';
import { readJSON, writeJSON } from '../data-store.js';

const DEVICES_FILE = 'data/devices.json';

// 生成设备指纹（增强版）
function generateDeviceId(req) {
  const ua = req.headers['user-agent'] || '';
  const ip = req.ip || req.connection.remoteAddress;
  const acceptLang = req.headers['accept-language'] || '';
  const acceptEnc = req.headers['accept-encoding'] || '';
  const fingerprint = `${ua}-${ip}-${acceptLang}-${acceptEnc}`;
  return crypto.createHash('sha256').update(fingerprint).digest('hex').substring(0, 16);
}

// 获取设备信息
function getDeviceInfo(req) {
  const ua = req.headers['user-agent'] || '';
  let deviceType = '未知设备';
  let browser = '未知浏览器';

  if (ua.includes('Mobile')) deviceType = '手机';
  else if (ua.includes('Tablet')) deviceType = '平板';
  else deviceType = '电脑';

  if (ua.includes('Chrome')) browser = 'Chrome';
  else if (ua.includes('Firefox')) browser = 'Firefox';
  else if (ua.includes('Safari')) browser = 'Safari';
  else if (ua.includes('Edge')) browser = 'Edge';

  return { deviceType, browser, userAgent: ua };
}

// 登录时注册设备
export async function registerDevice(req, role) {
  try {
    const deviceId = generateDeviceId(req);
    const deviceInfo = getDeviceInfo(req);

    let data = { devices: [] };
    try {
      data = await readJSON(DEVICES_FILE);
      if (!data || typeof data !== 'object') {
        data = { devices: [] };
      }
    } catch {}

    const devices = data?.devices || [];
    let device = devices.find(d => d.id === deviceId);

    if (!device) {
      // 新设备
      device = {
        id: deviceId,
        name: `${deviceInfo.deviceType} - ${deviceInfo.browser}`,
        ...deviceInfo,
        ip: req.ip,
        role: role, // 保存登录时的角色
        trusted: false, // 默认不信任
        createdAt: new Date().toISOString(),
        lastSeen: new Date().toISOString()
      };
      devices.push(device);
    } else {
      // 更新最后访问时间和角色
      device.lastSeen = new Date().toISOString();
      device.ip = req.ip;
      device.role = role;
    }

    await writeJSON(DEVICES_FILE, { devices });

    // 如果设备已被信任，返回长期 Token（90天过期）
    if (device.trusted) {
      const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
      const longTermToken = `dev_${crypto.randomBytes(32).toString('hex')}`;
      device.token = longTermToken;
      device.tokenExpiresAt = expiresAt;
      await writeJSON(DEVICES_FILE, { devices });
      return { deviceId, trusted: true, longTermToken, expiresAt };
    }

    return { deviceId, trusted: false };
  } catch (error) {
    console.error('注册设备失败:', error);
    return { deviceId: null, trusted: false };
  }
}

// 验证设备 Token
export async function verifyDeviceToken(token) {
  try {
    const data = await readJSON(DEVICES_FILE);
    const devices = data.devices || [];
    const device = devices.find(d => d.token === token && d.trusted);

    if (!device) return null;

    // 检查 Token 是否过期（必须有有效的过期时间）
    if (!device.tokenExpiresAt) return null;
    const expiresDate = new Date(device.tokenExpiresAt);
    if (Number.isNaN(expiresDate.getTime()) || expiresDate < new Date()) {
      return null;
    }

    // 检查角色是否存在（拒绝缺失角色的设备）
    if (!device.role) {
      return null;
    }

    // 更新最后访问时间
    device.lastSeen = new Date().toISOString();
    await writeJSON(DEVICES_FILE, { devices });

    return {
      deviceId: device.id,
      name: device.name,
      role: device.role
    };
  } catch {
    return null;
  }
}

// 列出所有设备
export async function listDevices(req, res) {
  try {
    const data = await readJSON(DEVICES_FILE);
    const devices = (data.devices || []).map(d => ({
      id: d.id,
      name: d.name,
      deviceType: d.deviceType,
      browser: d.browser,
      ip: d.ip,
      trusted: d.trusted,
      createdAt: d.createdAt,
      lastSeen: d.lastSeen,
      hasToken: !!d.token
    }));

    res.json({ devices });
  } catch {
    res.json({ devices: [] });
  }
}

// 信任设备
export async function trustDevice(req, res) {
  try {
    const { id } = req.params;

    const data = await readJSON(DEVICES_FILE);
    const devices = data.devices || [];
    const device = devices.find(d => d.id === id);

    if (!device) {
      return res.status(404).json({ error: '设备不存在' });
    }

    device.trusted = true;
    // 生成长期 Token（90天过期）
    device.token = `dev_${crypto.randomBytes(32).toString('hex')}`;
    device.tokenExpiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
    device.trustedAt = new Date().toISOString();

    await writeJSON(DEVICES_FILE, { devices });

    res.json({
      success: true,
      message: '设备已信任',
      token: device.token
    });
  } catch (error) {
    console.error('信任设备失败:', error);
    res.status(500).json({ error: '操作失败' });
  }
}

// 撤销设备信任
export async function revokeDevice(req, res) {
  try {
    const { id } = req.params;

    const data = await readJSON(DEVICES_FILE);
    const devices = data.devices || [];
    const device = devices.find(d => d.id === id);

    if (!device) {
      return res.status(404).json({ error: '设备不存在' });
    }

    device.trusted = false;
    delete device.token;
    delete device.trustedAt;

    await writeJSON(DEVICES_FILE, { devices });

    res.json({
      success: true,
      message: '设备信任已撤销'
    });
  } catch (error) {
    console.error('撤销设备失败:', error);
    res.status(500).json({ error: '操作失败' });
  }
}

// 删除设备
export async function deleteDevice(req, res) {
  try {
    const { id } = req.params;

    const data = await readJSON(DEVICES_FILE);
    const devices = (data.devices || []).filter(d => d.id !== id);

    await writeJSON(DEVICES_FILE, { devices });

    res.json({
      success: true,
      message: '设备已删除'
    });
  } catch (error) {
    console.error('删除设备失败:', error);
    res.status(500).json({ error: '操作失败' });
  }
}

// 重命名设备
export async function renameDevice(req, res) {
  try {
    const { id } = req.params;
    const { name } = req.body;

    if (!name) {
      return res.status(400).json({ error: '请提供设备名称' });
    }

    const data = await readJSON(DEVICES_FILE);
    const devices = data.devices || [];
    const device = devices.find(d => d.id === id);

    if (!device) {
      return res.status(404).json({ error: '设备不存在' });
    }

    device.name = name;
    await writeJSON(DEVICES_FILE, { devices });

    res.json({
      success: true,
      message: '设备已重命名'
    });
  } catch (error) {
    console.error('重命名设备失败:', error);
    res.status(500).json({ error: '操作失败' });
  }
}
