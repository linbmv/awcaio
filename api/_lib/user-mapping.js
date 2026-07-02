// 用户映射工具：统一处理 JID/手机号/用户关联映射

export function isLidFormat(value) {
  if (!value) return false;
  return String(value).trim().endsWith('@lid');
}

export function normalizePhoneForMapping(input) {
  if (!input) return null;
  const digits = String(input).replace(/\D/g, '');
  return digits || null;
}

export function normalizeJid(input) {
  if (!input) return null;
  const value = String(input).trim();
  if (!value) return null;

  if (value.includes('@')) {
    const [localPartRaw, domainRaw] = value.split('@');
    const localPart = String(localPartRaw || '').trim();
    const domain = String(domainRaw || '').trim().toLowerCase();

    if (domain === 's.whatsapp.net' || domain === 'c.us' || domain === 'lid') {
      const baseLocalPart = localPart.split(':')[0];
      return `${baseLocalPart}@${domain}`;
    }

    return `${localPart}@${domain}`;
  }

  const digits = normalizePhoneForMapping(value);
  return digits ? `${digits}@s.whatsapp.net` : null;
}

function lidAliasFromPhoneJid(input) {
  const normalized = normalizeJid(input);
  if (!normalized || normalized.endsWith('@lid')) return null;
  if (!/@(?:s\.whatsapp\.net|c\.us)$/.test(normalized)) return null;
  const localPart = normalized.split('@')[0].split(':')[0];
  return localPart ? `${localPart}@lid` : null;
}

export function formatPhoneNumber(input) {
  const normalized = normalizeJid(input);
  return normalized || input;
}

export function buildUserLookupMap(users = []) {
  const lookup = new Map();

  for (const user of users) {
    if (!user) continue;

    // 辅助函数：添加用户到 JID 映射（支持多个用户绑定同一个 JID）
    const addUserToJid = (jid) => {
      if (!jid) return;
      const existing = lookup.get(jid);
      if (!existing) {
        lookup.set(jid, [user]);
      } else if (Array.isArray(existing)) {
        if (!existing.some(u => u.id === user.id)) {
          existing.push(user);
        }
      } else {
        // 兼容旧代码：如果现有值不是数组，转换为数组
        if (existing.id !== user.id) {
          lookup.set(jid, [existing, user]);
        }
      }
    };

    if (user.whatsapp_contact_id) {
      const normalizedContactJid = normalizeJid(user.whatsapp_contact_id) || user.whatsapp_contact_id;
      addUserToJid(normalizedContactJid);
      addUserToJid(user.whatsapp_contact_id);
      const lidAlias = lidAliasFromPhoneJid(normalizedContactJid);
      if (lidAlias) addUserToJid(lidAlias);
    }

    if (user.whatsapp_lid) {
      const normalizedLid = normalizeJid(user.whatsapp_lid) || user.whatsapp_lid;
      addUserToJid(normalizedLid);
      addUserToJid(user.whatsapp_lid);
    }

    const phone = normalizePhoneForMapping(user.whatsapp_phone || user.phone);
    if (phone) {
      const phoneJid = `${phone}@s.whatsapp.net`;
      addUserToJid(phoneJid);
      const lidAlias = lidAliasFromPhoneJid(phoneJid);
      if (lidAlias) addUserToJid(lidAlias);
    }
  }

  return lookup;
}

export class UserMappingManager {
  constructor() {
    this.userMapping = new Map();
    this.usernameToJidMap = new Map();
    this.jidToUserIdMap = new Map();
  }

  loadFromUsers(users = []) {
    this.userMapping.clear();
    this.usernameToJidMap.clear();
    this.jidToUserIdMap.clear();

    let count = 0;

    for (const user of users) {
      if (!user?.id) continue;
      if (!user.whatsapp_contact_id && !user.whatsapp_lid && !user.whatsapp_phone && !user.phone) continue;

      const whatsappId = user.whatsapp_contact_id || null;
      const normalizedJid = whatsappId ? (normalizeJid(whatsappId) || whatsappId) : null;
      const lid = user.whatsapp_lid || null;
      const normalizedLid = lid ? (normalizeJid(lid) || lid) : null;
      const phone = normalizePhoneForMapping(user.whatsapp_phone || user.phone);

      this.userMapping.set(user.id, {
        whatsappId: normalizedJid,
        originalWhatsappId: whatsappId,
        lid: normalizedLid,
        phone
      });

      // 辅助函数：添加 userId 到 JID 映射（支持多用户）
      const addUserIdToJid = (jid) => {
        if (!jid) return;
        const existing = this.jidToUserIdMap.get(jid);
        if (!existing) {
          this.jidToUserIdMap.set(jid, [user.id]);
        } else if (Array.isArray(existing)) {
          if (!existing.includes(user.id)) {
            existing.push(user.id);
          }
        } else {
          // 兼容旧数据：转换为数组
          if (existing !== user.id) {
            this.jidToUserIdMap.set(jid, [existing, user.id]);
          }
        }
      };

      if (normalizedJid) {
        addUserIdToJid(normalizedJid);
        const lidAlias = lidAliasFromPhoneJid(normalizedJid);
        if (lidAlias) {
          addUserIdToJid(lidAlias);
        }
      }
      if (normalizedLid) {
        addUserIdToJid(normalizedLid);
      }

      if (user.name && (normalizedJid || normalizedLid)) {
        this.usernameToJidMap.set(user.name, normalizedJid || normalizedLid);
      }

      count += 1;
    }

    return count;
  }

  linkUser(userId, whatsappContactId, { username, phoneOverride } = {}) {
    if (!userId || !whatsappContactId) return false;

    const normalizedJid = normalizeJid(whatsappContactId) || whatsappContactId;
    const isLid = normalizedJid.endsWith('@lid');
    const phone = normalizePhoneForMapping(phoneOverride || (!isLid ? whatsappContactId : null));

    this.userMapping.set(userId, {
      whatsappId: isLid ? null : normalizedJid,
      originalWhatsappId: whatsappContactId,
      lid: isLid ? normalizedJid : null,
      phone
    });

    // 支持多用户绑定同一个 JID
    const addUserIdToJid = (jid) => {
      if (!jid) return;
      const existing = this.jidToUserIdMap.get(jid);
      if (!existing) {
        this.jidToUserIdMap.set(jid, [userId]);
      } else if (Array.isArray(existing)) {
        if (!existing.includes(userId)) {
          existing.push(userId);
        }
      } else {
        if (existing !== userId) {
          this.jidToUserIdMap.set(jid, [existing, userId]);
        }
      }
    };

    addUserIdToJid(normalizedJid);
    const lidAlias = lidAliasFromPhoneJid(normalizedJid);
    if (lidAlias) {
      addUserIdToJid(lidAlias);
    }

    if (username) {
      this.usernameToJidMap.set(username, normalizedJid);
    }

    return true;
  }

  unlinkUser(userId) {
    const mapping = this.userMapping.get(userId);
    if (!mapping) return;

    // 从 JID 映射中移除此用户（支持多用户数组）
    const removeUserIdFromJid = (jid) => {
      if (!jid) return;
      const existing = this.jidToUserIdMap.get(jid);
      if (!existing) return;

      if (Array.isArray(existing)) {
        const filtered = existing.filter(id => id !== userId);
        if (filtered.length === 0) {
          this.jidToUserIdMap.delete(jid);
        } else {
          this.jidToUserIdMap.set(jid, filtered);
        }
      } else if (existing === userId) {
        this.jidToUserIdMap.delete(jid);
      }
    };

    if (mapping.whatsappId) {
      removeUserIdFromJid(mapping.whatsappId);
      const lidAlias = lidAliasFromPhoneJid(mapping.whatsappId);
      if (lidAlias) {
        removeUserIdFromJid(lidAlias);
      }
    }
    if (mapping.lid) {
      removeUserIdFromJid(mapping.lid);
    }

    this.userMapping.delete(userId);

    for (const [name, jid] of this.usernameToJidMap.entries()) {
      if (jid === mapping.whatsappId || jid === mapping.lid) {
        this.usernameToJidMap.delete(name);
      }
    }
  }

  findPhoneJidForContact(contactJid) {
    const normalized = normalizeJid(contactJid) || contactJid;
    const userIds = this.jidToUserIdMap.get(normalized);
    if (!userIds) return null;

    // 支持多用户：取第一个有 phone 的用户
    const ids = Array.isArray(userIds) ? userIds : [userIds];
    for (const userId of ids) {
      const mapping = this.userMapping.get(userId);
      if (mapping?.phone) {
        return `${mapping.phone}@s.whatsapp.net`;
      }
    }

    return null;
  }

  exportMappings() {
    return {
      userMapping: Object.fromEntries(this.userMapping),
      usernameToJidMap: Object.fromEntries(this.usernameToJidMap),
      jidToUserIdMap: Object.fromEntries(this.jidToUserIdMap)
    };
  }
}
