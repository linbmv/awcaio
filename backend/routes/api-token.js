// backend/routes/api-token.js - API Token 管理
import crypto from 'crypto';
import { readJSON, writeJSON } from '../data-store.js';

const TOKENS_FILE = 'data/api-tokens.json';

// 生成永久 API Token
export async function generateApiToken(req, res) {
  try {
    const { name, permissions = ['read', 'write'], role = 'assistant' } = req.body;

    if (!name) {
      return res.status(400).json({ error: '请提供 token 名称' });
    }

    // 验证角色有效性
    const validRoles = ['admin', 'assistant'];
    if (!validRoles.includes(role)) {
      return res.status(400).json({ error: '无效的角色，仅支持: admin, assistant' });
    }

    // 生成随机 token
    const token = `awc_${crypto.randomBytes(32).toString('hex')}`;

    // 读取现有 tokens
    let tokens = [];
    try {
      const data = await readJSON(TOKENS_FILE);
      tokens = data.tokens || [];
    } catch {
      tokens = [];
    }

    // 添加新 token（1年过期）
    const expiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    const newToken = {
      id: crypto.randomUUID(),
      name,
      token,
      permissions,
      role, // 保存角色
      expiresAt, // 1年过期时间
      createdAt: new Date().toISOString(),
      lastUsed: null
    };

    tokens.push(newToken);

    // 保存
    await writeJSON(TOKENS_FILE, { tokens });

    res.json({
      success: true,
      token: newToken.token,
      id: newToken.id,
      name: newToken.name,
      message: '请妥善保存此 token，它不会再次显示'
    });
  } catch (error) {
    console.error('生成 API Token 失败:', error);
    res.status(500).json({ error: '生成失败' });
  }
}

// 验证 API Token
export async function verifyApiToken(token) {
  try {
    const data = await readJSON(TOKENS_FILE);
    const tokens = data.tokens || [];

    const found = tokens.find(t => t.token === token);
    if (!found) return null;

    // 检查是否过期（必须有有效的过期时间）
    if (!found.expiresAt) return null;
    const expiresDate = new Date(found.expiresAt);
    if (Number.isNaN(expiresDate.getTime()) || expiresDate < new Date()) {
      return null;
    }

    // 检查角色是否存在（拒绝缺失角色）
    if (!found.role) return null;

    // 更新最后使用时间
    found.lastUsed = new Date().toISOString();
    await writeJSON(TOKENS_FILE, { tokens });

    return {
      id: found.id,
      name: found.name,
      permissions: found.permissions,
      role: found.role
    };
  } catch {
    return null;
  }
}

// 列出所有 tokens（不显示完整 token）
export async function listApiTokens(req, res) {
  try {
    const data = await readJSON(TOKENS_FILE);
    const tokens = (data.tokens || []).map(t => ({
      id: t.id,
      name: t.name,
      permissions: t.permissions,
      createdAt: t.createdAt,
      lastUsed: t.lastUsed,
      tokenPreview: t.token.substring(0, 15) + '...'
    }));

    res.json({ tokens });
  } catch {
    res.json({ tokens: [] });
  }
}

// 删除 token
export async function deleteApiToken(req, res) {
  try {
    const { id } = req.params;

    const data = await readJSON(TOKENS_FILE);
    const tokens = (data.tokens || []).filter(t => t.id !== id);

    await writeJSON(TOKENS_FILE, { tokens });

    res.json({ success: true, message: 'Token 已删除' });
  } catch (error) {
    console.error('删除 API Token 失败:', error);
    res.status(500).json({ error: '删除失败' });
  }
}
