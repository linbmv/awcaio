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

    if (user.whatsapp_contact_id) {
      const normalizedContactJid = normalizeJid(user.whatsapp_contact_id) || user.whatsapp_contact_id;
      lookup.set(normalizedContactJid, user);
      lookup.set(user.whatsapp_contact_id, user);
      const lidAlias = lidAliasFromPhoneJid(normalizedContactJid);
      if (lidAlias) lookup.set(lidAlias, user);
    }

    if (user.whatsapp_lid) {
      const normalizedLid = normalizeJid(user.whatsapp_lid) || user.whatsapp_lid;
      lookup.set(normalizedLid, user);
      lookup.set(user.whatsapp_lid, user);
    }

    const phone = normalizePhoneForMapping(user.whatsapp_phone || user.phone);
    if (phone) {
      const phoneJid = `${phone}@s.whatsapp.net`;
      lookup.set(phoneJid, user);
      const lidAlias = lidAliasFromPhoneJid(phoneJid);
      if (lidAlias) lookup.set(lidAlias, user);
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

      if (normalizedJid) {
        this.jidToUserIdMap.set(normalizedJid, user.id);
        const lidAlias = lidAliasFromPhoneJid(normalizedJid);
        if (lidAlias) {
          this.jidToUserIdMap.set(lidAlias, user.id);
        }
      }
      if (normalizedLid) {
        this.jidToUserIdMap.set(normalizedLid, user.id);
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

    this.jidToUserIdMap.set(normalizedJid, userId);
    const lidAlias = lidAliasFromPhoneJid(normalizedJid);
    if (lidAlias) {
      this.jidToUserIdMap.set(lidAlias, userId);
    }

    if (username) {
      this.usernameToJidMap.set(username, normalizedJid);
    }

    return true;
  }

  unlinkUser(userId) {
    const mapping = this.userMapping.get(userId);
    if (!mapping) return;

    if (mapping.whatsappId) {
      this.jidToUserIdMap.delete(mapping.whatsappId);
      const lidAlias = lidAliasFromPhoneJid(mapping.whatsappId);
      if (lidAlias) {
        this.jidToUserIdMap.delete(lidAlias);
      }
    }
    if (mapping.lid) {
      this.jidToUserIdMap.delete(mapping.lid);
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
    const userId = this.jidToUserIdMap.get(normalized);
    if (!userId) return null;

    const mapping = this.userMapping.get(userId);
    if (!mapping?.phone) return null;

    return `${mapping.phone}@s.whatsapp.net`;
  }

  exportMappings() {
    return {
      userMapping: Object.fromEntries(this.userMapping),
      usernameToJidMap: Object.fromEntries(this.usernameToJidMap),
      jidToUserIdMap: Object.fromEntries(this.jidToUserIdMap)
    };
  }
}
