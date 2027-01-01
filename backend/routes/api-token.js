// backend/routes/api-token.js - 长期 API Token 管理
// 明文只在创建响应中出现一次；磁盘仅保存 SHA-256 摘要和不可逆的安全预览。

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { JSON_NO_CHANGE, updateJSON } from '../data-store.js';

const STORE_VERSION = 2;
const TOKEN_PREFIX = 'awc_';
const TOKEN_RANDOM_BYTES = 32;
const TOKEN_FILE_MODE = 0o600;
const DEFAULT_TOKEN_TTL_DAYS = 90;
const MAX_TOKEN_TTL_DAYS = 365;
const LAST_USED_WRITE_INTERVAL_MS = 5 * 60 * 1000;
const VALID_ROLES = new Set(['admin', 'assistant', 'muse']); // [MUSE-ROLE] 独立 Muse Token 角色
const VALID_PERMISSIONS = new Set(['read', 'write']);
const TOKEN_PATTERN = /^awc_[a-f0-9]{64}$/u;
const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const PLAINTEXT_TOKEN_FRAGMENT = /awc_[a-f0-9]{64}/u;
const SAFE_PREVIEW_PATTERN = /^awc_…[a-f0-9]{8}$/u;

function resolveTokensFile() {
  const dataDir = process.env.DATA_DIR || 'data';
  return path.resolve(process.cwd(), dataDir, 'api-tokens.json');
}

function resolveLegacyTokensFile() {
  return path.resolve(process.cwd(), 'data', 'api-tokens.json');
}

function resolveMuseTokensFile() {
  return path.resolve(process.cwd(), process.env.DATA_DIR || 'data', 'muse-api-tokens.json');
}

function resolveScopedMuseTokensFile() {
  return path.resolve(process.cwd(), process.env.DATA_DIR || 'data', 'muse-scoped-tokens.json');
}

async function fileExists(filePath) {
  try { await fs.access(filePath); return true; } catch { return false; }
}

function emptyStore() {
  return { version: STORE_VERSION, tokens: [] };
}

function tokenStoreError(message) {
  const error = new Error(`invalid API token store: ${message}`);
  error.code = 'INVALID_API_TOKEN_STORE';
  return error;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeIsoDate(value, fieldName, { nullable = false } = {}) {
  if (nullable && value == null) return null;
  if (typeof value !== 'string' || Number.isNaN(new Date(value).getTime())) {
    throw tokenStoreError(`${fieldName} must be a valid ISO date`);
  }
  return new Date(value).toISOString();
}

function normalizeStoredPermissions(value, { revoked = false } = {}) {
  if (!Array.isArray(value)) {
    if (revoked) return [];
    throw tokenStoreError('permissions must be an array');
  }
  const permissions = [...new Set(value.map(item => String(item).trim()).filter(Boolean))];
  if (permissions.some(permission => !VALID_PERMISSIONS.has(permission))) {
    if (revoked) return permissions.filter(permission => VALID_PERMISSIONS.has(permission));
    throw tokenStoreError('permissions contains an unsupported scope');
  }
  if (permissions.length === 0 && !revoked) {
    throw tokenStoreError('an active token must have at least one permission');
  }
  return permissions;
}

function sanitizeLegacyToken(record, index, now) {
  const rawId = String(record.id || '').trim();
  const id = rawId && !PLAINTEXT_TOKEN_FRAGMENT.test(rawId)
    ? rawId
    : `legacy-${crypto.randomUUID()}`;
  const rawName = String(record.name || '').trim();
  const name = rawName && !PLAINTEXT_TOKEN_FRAGMENT.test(rawName)
    ? rawName
    : `Legacy token ${index + 1}`;
  const role = VALID_ROLES.has(record.role) ? record.role : null;
  const revokedAt = record.revokedAt
    ? normalizeIsoDate(record.revokedAt, `tokens[${index}].revokedAt`)
    : now;
  return {
    id,
    name,
    tokenPreview: 'legacy token (revoked)',
    permissions: normalizeStoredPermissions(record.permissions, { revoked: true }),
    role,
    expiresAt: record.expiresAt && !Number.isNaN(new Date(record.expiresAt).getTime())
      ? new Date(record.expiresAt).toISOString()
      : null,
    createdAt: record.createdAt && !Number.isNaN(new Date(record.createdAt).getTime())
      ? new Date(record.createdAt).toISOString()
      : now,
    lastUsed: record.lastUsed && !Number.isNaN(new Date(record.lastUsed).getTime())
      ? new Date(record.lastUsed).toISOString()
      : null,
    revokedAt,
    revokedReason: 'legacy_plaintext_token_revoked',
  };
}

function normalizeMuseScope(scope) {
  if (!isPlainObject(scope)) return null;
  const allowedKeys = new Set([
    'allowedGroupIds',
    'allowDiagnostics',
    'allowReadingStateWrite',
    'allowAdminApprovalProxy',
    'allowOnboardingProposal',
    'allowOnboardingReview',
    'allowScheduleWrite',
    'allowDevotionalWrite',
    'allowDailyResend',
    'allowLogsRead',
    'allowWhatsAppReconnect',
  ]);
  if (Object.keys(scope).some(key => !allowedKeys.has(key))) return null;
  const result = {};
  if (scope.allowedGroupIds !== undefined) {
    if (!Array.isArray(scope.allowedGroupIds) || scope.allowedGroupIds.length < 1 || scope.allowedGroupIds.length > 10
      || scope.allowedGroupIds.some(id => typeof id !== 'string' || !/^[^@\s|]+@g\.us$/u.test(id))
      || new Set(scope.allowedGroupIds).size !== scope.allowedGroupIds.length) return null;
    result.allowedGroupIds = [...scope.allowedGroupIds];
  }
  for (const key of allowedKeys) {
    if (key === 'allowedGroupIds') continue;
    if (scope[key] !== undefined && typeof scope[key] !== 'boolean') return null;
    result[key] = scope[key] === true;
  }
  return result;
}

function normalizeVersion2Token(record, index) {
  const context = `tokens[${index}]`;
  const id = String(record.id || '').trim();
  const name = String(record.name || '').trim();
  if (!id) throw tokenStoreError(`${context}.id is required`);
  if (!name) throw tokenStoreError(`${context}.name is required`);
  if (PLAINTEXT_TOKEN_FRAGMENT.test(id) || PLAINTEXT_TOKEN_FRAGMENT.test(name)) {
    throw tokenStoreError(`${context} contains plaintext token material`);
  }

  const scope = record.scope == null ? null : normalizeMuseScope(record.scope);
  if (record.role === 'muse' && record.scope != null && scope === null) throw tokenStoreError(`${context}.scope is invalid`);
  if (record.role !== 'muse' && record.scope != null) throw tokenStoreError(`${context}.scope is only valid for muse tokens`);
  const revokedAt = normalizeIsoDate(record.revokedAt, `${context}.revokedAt`, { nullable: true });
  const revoked = Boolean(revokedAt);
  const tokenHash = record.tokenHash == null ? null : String(record.tokenHash);
  if ((!revoked || tokenHash != null) && !HASH_PATTERN.test(tokenHash || '')) {
    throw tokenStoreError(`${context}.tokenHash must be a SHA-256 hex digest`);
  }
  if (!revoked && !VALID_ROLES.has(record.role)) {
    throw tokenStoreError(`${context}.role is invalid`);
  }

  const tokenPreview = String(record.tokenPreview || '');
  if (!(SAFE_PREVIEW_PATTERN.test(tokenPreview)
    || (revoked && tokenPreview === 'legacy token (revoked)'))) {
    throw tokenStoreError(`${context}.tokenPreview is invalid`);
  }
  const revokedReason = revoked ? String(record.revokedReason || 'revoked') : null;
  if (revokedReason && PLAINTEXT_TOKEN_FRAGMENT.test(revokedReason)) {
    throw tokenStoreError(`${context}.revokedReason contains plaintext token material`);
  }

  return {
    id,
    name,
    ...(tokenHash ? { tokenHash } : {}),
    tokenPreview,
    permissions: normalizeStoredPermissions(record.permissions, { revoked }),
    role: VALID_ROLES.has(record.role) ? record.role : null,
    ...(record.role === 'muse' ? { scope } : {}),
    expiresAt: revoked && record.expiresAt == null
      ? null
      : normalizeIsoDate(record.expiresAt, `${context}.expiresAt`),
    createdAt: normalizeIsoDate(record.createdAt, `${context}.createdAt`),
    lastUsed: normalizeIsoDate(record.lastUsed, `${context}.lastUsed`, { nullable: true }),
    ...(revokedAt ? {
      revokedAt,
      revokedReason,
    } : {}),
  };
}

function normalizeTokenStore(current, now = new Date().toISOString()) {
  if (!isPlainObject(current)) throw tokenStoreError('root must be an object');
  if (!Array.isArray(current.tokens)) throw tokenStoreError('tokens must be an array');

  const ids = new Set();
  const tokens = current.tokens.map((record, index) => {
    if (!isPlainObject(record)) throw tokenStoreError(`tokens[${index}] must be an object`);
    // Any record that ever persisted plaintext is revoked, even if it also has a hash.
    const normalized = Object.hasOwn(record, 'token')
      ? sanitizeLegacyToken(record, index, now)
      : normalizeVersion2Token(record, index);
    if (ids.has(normalized.id)) throw tokenStoreError(`duplicate token id ${normalized.id}`);
    ids.add(normalized.id);
    return normalized;
  });
  const store = { version: STORE_VERSION, tokens };
  // Both values are JSON data. String comparison deliberately treats key-order drift as
  // a one-time canonicalization write and avoids cross-realm prototype differences in tests.
  return { store, changed: JSON.stringify(current) !== JSON.stringify(store) };
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function timingSafeEqualHex(left, right) {
  if (!HASH_PATTERN.test(left || '') || !HASH_PATTERN.test(right || '')) return false;
  const leftBuffer = Buffer.from(left, 'hex');
  const rightBuffer = Buffer.from(right, 'hex');
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function isExpired(expiresAt, nowMs = Date.now()) {
  if (!expiresAt) return true;
  const expiresMs = new Date(expiresAt).getTime();
  return !Number.isFinite(expiresMs) || expiresMs <= nowMs;
}

function resolveTokenTtlDays() {
  const configured = Number(process.env.API_TOKEN_TTL_DAYS);
  if (!Number.isInteger(configured) || configured <= 0) return DEFAULT_TOKEN_TTL_DAYS;
  return Math.min(configured, MAX_TOKEN_TTL_DAYS);
}

function buildExpiry(nowMs = Date.now()) {
  return new Date(nowMs + resolveTokenTtlDays() * 24 * 60 * 60 * 1000).toISOString();
}

function validateCreatePermissions(value) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const permissions = [...new Set(value.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean))];
  if (permissions.length !== value.length || permissions.some(item => !VALID_PERMISSIONS.has(item))) {
    return null;
  }
  return permissions;
}

function setNoStoreHeaders(res) {
  res.set?.('Cache-Control', 'no-store');
  res.set?.('Pragma', 'no-cache');
  res.setHeader?.('Cache-Control', 'no-store');
  res.setHeader?.('Pragma', 'no-cache');
}

async function updateTokenStore(mutator, { filePath = resolveTokensFile(), forceWrite = false } = {}) {
  let result;
  await updateJSON(filePath, (current) => {
    const normalized = normalizeTokenStore(current);
    const mutation = mutator(normalized.store) || {};
    const nextStore = mutation.store || normalized.store;
    result = mutation.result;
    return forceWrite || normalized.changed || mutation.changed
      ? nextStore
      : JSON_NO_CHANGE;
  }, {
    defaultValue: emptyStore(),
    useCache: false,
    mode: TOKEN_FILE_MODE,
  });
  return result;
}

async function sanitizeStoreAtPath(filePath, { create = false } = {}) {
  if (!create) {
    try {
      await fs.access(filePath);
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
  }
  await updateTokenStore(store => ({ store, changed: false }), { filePath, forceWrite: true });
}

// 启动时严格验证并升级存储。旧明文 Token 会被删除并标记吊销；损坏 JSON/结构
// 会向上抛出，由 readiness 阻止服务上线。
export async function initializeApiTokenStore() {
  const activeFile = resolveTokensFile();
  const legacyFile = resolveLegacyTokensFile();
  await sanitizeStoreAtPath(activeFile, { create: true });
  if (legacyFile !== activeFile) {
    await sanitizeStoreAtPath(legacyFile, { create: false });
  }
  if (await fileExists(resolveMuseTokensFile())) {
    await sanitizeStoreAtPath(resolveMuseTokensFile(), { create: false });
  }
  if (await fileExists(resolveScopedMuseTokensFile())) {
    await sanitizeStoreAtPath(resolveScopedMuseTokensFile(), { create: false });
  }
  return { filePath: activeFile, version: STORE_VERSION };
}

// 生成长期 API Token。明文仅通过当前响应返回一次。
export async function generateApiToken(req, res) {
  try {
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const role = body.role ?? 'assistant';
    const scope = body.scope === undefined ? undefined : normalizeMuseScope(body.scope);
    const permissions = validateCreatePermissions(body.permissions ?? ['read', 'write']);

    if (!name || name.length > 100 || PLAINTEXT_TOKEN_FRAGMENT.test(name)) {
      return res.status(400).json({ error: '请提供 1 至 100 个字符的 token 名称' });
    }
    if (!VALID_ROLES.has(role)) {
      return res.status(400).json({ error: '无效的角色，仅支持: admin, assistant, muse' });
    }
    if (!permissions) {
      return res.status(400).json({ error: 'permissions 仅支持非空的 read/write 数组' });
    }
    if (body.scope !== undefined && (role !== 'muse' || !scope)) {
      return res.status(400).json({ error: 'scope 仅允许用于 Muse Token，且必须符合封闭结构' });
    }

    const plaintext = `${TOKEN_PREFIX}${crypto.randomBytes(TOKEN_RANDOM_BYTES).toString('hex')}`;
    const now = new Date().toISOString();
    const newToken = {
      id: crypto.randomUUID(),
      name,
      tokenHash: hashToken(plaintext),
      tokenPreview: `${TOKEN_PREFIX}…${plaintext.slice(-8)}`,
      permissions,
      role,
      ...(role === 'muse' ? { scope: scope ?? null } : {}),
      expiresAt: buildExpiry(),
      createdAt: now,
      lastUsed: null,
    };

    await updateTokenStore(store => ({
      store: { ...store, tokens: [...store.tokens, newToken] },
      changed: true,
    }), { filePath: role === 'muse' ? (scope ? resolveScopedMuseTokensFile() : resolveMuseTokensFile()) : resolveTokensFile() });

    setNoStoreHeaders(res);
    return res.json({
      success: true,
      token: plaintext,
      id: newToken.id,
      name: newToken.name,
      role: newToken.role,
      permissions: newToken.permissions,
      ...(newToken.role === 'muse' ? { scope: newToken.scope ?? null } : {}),
      expiresAt: newToken.expiresAt,
      message: '请妥善保存此 token，它不会再次显示',
    });
  } catch (error) {
    console.error('生成 API Token 失败:', error);
    return res.status(500).json({ error: '生成失败' });
  }
}

// 验证 API Token：摘要恒定时间比较；lastUsed 最多每五分钟写一次。
export async function verifyApiToken(token, filePath = resolveTokensFile()) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  const expectedHash = hashToken(token);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  let matched = null;

  try {
    await updateTokenStore(store => {
      let matchedIndex = -1;
      for (const [index, record] of store.tokens.entries()) {
        if (record.tokenHash && timingSafeEqualHex(record.tokenHash, expectedHash)) {
          matchedIndex = index;
        }
      }
      if (matchedIndex < 0) return { store, changed: false };

      const found = store.tokens[matchedIndex];
      if (found.revokedAt || isExpired(found.expiresAt, nowMs) || !VALID_ROLES.has(found.role)) {
        return { store, changed: false };
      }
      matched = {
        id: found.id,
        name: found.name,
        permissions: [...found.permissions],
        role: found.role,
        scope: found.scope ?? null,
      };

      const lastUsedMs = found.lastUsed ? new Date(found.lastUsed).getTime() : null;
      if (Number.isFinite(lastUsedMs) && nowMs - lastUsedMs < LAST_USED_WRITE_INTERVAL_MS) {
        return { store, changed: false };
      }
      const tokens = store.tokens.slice();
      tokens[matchedIndex] = { ...found, lastUsed: now };
      return { store: { ...store, tokens }, changed: true };
    }, { filePath });
  } catch (error) {
    // 摘要已在串行读改写中确认时，lastUsed 的落盘失败不应把有效认证降为 401。
    if (matched) {
      console.warn('API Token lastUsed 更新失败，认证继续:', error?.message || error);
      return matched;
    }
    throw error;
  }
  if (!matched && filePath === resolveTokensFile()) {
    if (await fileExists(resolveMuseTokensFile())) return verifyApiToken(token, resolveMuseTokensFile());
    if (await fileExists(resolveScopedMuseTokensFile())) return verifyApiToken(token, resolveScopedMuseTokensFile());
  }
  if (!matched && filePath === resolveMuseTokensFile() && await fileExists(resolveScopedMuseTokensFile())) {
    return verifyApiToken(token, resolveScopedMuseTokensFile());
  }
  return matched;
}

function mapTokenMetadata(record) {
  return { id: record.id, name: record.name, tokenPreview: record.tokenPreview, permissions: record.permissions,
    role: record.role, scope: record.scope ?? null, expiresAt: record.expiresAt, createdAt: record.createdAt, lastUsed: record.lastUsed,
    revokedAt: record.revokedAt || null, revokedReason: record.revokedReason || null };
}

// 列出 Token 元数据；响应永远不包含明文或 tokenHash。
export async function listApiTokens(req, res) {
  try {
    const tokens = await updateTokenStore(store => ({
      store,
      changed: false,
      result: store.tokens.map(mapTokenMetadata),
    }));
    const museTokens = await (await fileExists(resolveMuseTokensFile())
      ? updateTokenStore(store => ({ store, changed: false, result: store.tokens.map(mapTokenMetadata) }), { filePath: resolveMuseTokensFile() })
      : Promise.resolve([]));
    const scopedMuseTokens = await (await fileExists(resolveScopedMuseTokensFile())
      ? updateTokenStore(store => ({ store, changed: false, result: store.tokens.map(mapTokenMetadata) }), { filePath: resolveScopedMuseTokensFile() })
      : Promise.resolve([]));
    setNoStoreHeaders(res);
    return res.json({ tokens: [...tokens, ...museTokens, ...scopedMuseTokens] });
  } catch (error) {
    console.error('读取 API Token 失败:', error);
    return res.status(500).json({ error: '读取失败' });
  }
}

export async function deleteApiToken(req, res) {
  try {
    const id = String(req.params?.id || '');
    let found = false;
    await updateTokenStore(store => {
      const tokens = store.tokens.filter(record => record.id !== id);
      found = tokens.length !== store.tokens.length;
      return {
        store: found ? { ...store, tokens } : store,
        changed: found,
      };
    });
    if (!found && await fileExists(resolveMuseTokensFile())) {
      await updateTokenStore(store => {
        const tokens = store.tokens.filter(record => record.id !== id);
        found = tokens.length !== store.tokens.length;
        return { store: found ? { ...store, tokens } : store, changed: found };
      }, { filePath: resolveMuseTokensFile() });
    }
    if (!found && await fileExists(resolveScopedMuseTokensFile())) {
      await updateTokenStore(store => {
        const tokens = store.tokens.filter(record => record.id !== id);
        found = tokens.length !== store.tokens.length;
        return { store: found ? { ...store, tokens } : store, changed: found };
      }, { filePath: resolveScopedMuseTokensFile() });
    }
    if (!found) return res.status(404).json({ error: 'Token 不存在' });
    return res.json({ success: true, message: 'Token 已删除' });
  } catch (error) {
    console.error('删除 API Token 失败:', error);
    return res.status(500).json({ error: '删除失败' });
  }
}
