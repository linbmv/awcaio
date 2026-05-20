#!/usr/bin/env node
/**
 * 清洗历史脏数据：将被误写为电话号码的 WhatsApp LID 本地段移除，
 * 并合并同人重复联系人（ct_user_*（仅 LID 来源）与 ct_sheet_*（表格真号码））。
 *
 * 触发场景：早期 `createOrPromoteDevotionalUser` / `markUserAsDevotional` 路径
 * 在对方 sender 是 `<15位数字>@lid` 时，把 LID 本地段当成手机号塞进了
 * `user.whatsapp_phone` 和 `contact.phones[0].number`，导致名册卡片显示一串
 * 形似电话的随机数字。写入侧已修复（_shared.js: isLidLocalNumber），本脚本
 * 用于清理存量数据。
 *
 * 关键：必须通过 backend 的 db.writeContacts() 提交，它会原子地同步
 * data/contacts.json 与 data/runtime.db（SQLite 镜像）。仅改 JSON 文件
 * 会让 API 仍读到 SQLite 中的旧数据。
 *
 * 安全策略：
 * - 默认 dry-run，仅打印改动；加 --apply 才真正落盘。
 * - 落盘前自动让 db.writeContacts 触发的备份机制接管，本脚本不再额外备份。
 * - 合并联系人仅在「显示名严格相等或一者是另一者后缀（如 "爱钦" ⊂ "李爱钦"）」
 *   且目标 sheet 联系人有有效手机号时执行；否则只清洗不合并。
 */

import { db, stopLocalDbTasks } from '../backend/local-db.js';

const APPLY = process.argv.includes('--apply');

function lidLocalDigits(jid) {
  const s = String(jid || '').trim();
  if (!s.endsWith('@lid')) return null;
  const local = s.split('@')[0].split(':')[0].replace(/\D/g, '');
  return local || null;
}

function isLidPhantomPhone(phoneValue, lidJids = []) {
  const valueDigits = String(phoneValue || '').replace(/\D/g, '');
  if (!valueDigits) return false;
  return lidJids.some(jid => lidLocalDigits(jid) === valueDigits);
}

async function cleanupUsers() {
  const users = await db.getUsers();
  const targets = [];
  for (const user of users) {
    const lidJids = [user.whatsapp_lid, user.whatsapp_contact_id].filter(j => String(j || '').endsWith('@lid'));
    if (lidJids.length === 0) continue;
    if (!isLidPhantomPhone(user.whatsapp_phone, lidJids)) continue;
    targets.push({ id: user.id, name: user.name, removedPhone: user.whatsapp_phone });
  }
  console.log(`[用户] 清洗 LID 幻影电话 ${targets.length} 条`);
  for (const t of targets) console.log('  ·', t);
  if (APPLY && targets.length > 0) {
    for (const t of targets) {
      await db.updateUser(t.id, { whatsapp_phone: null });
    }
    console.log(`  → 已通过 db.updateUser 清除 ${targets.length} 条 whatsapp_phone`);
  }
}

function cleanupContactsInPlace(contactsData) {
  const contacts = contactsData.contacts || [];
  const changes = [];
  for (const contact of contacts) {
    const lidJids = (contact.whatsappJids || [])
      .map(item => item?.jid)
      .filter(j => String(j || '').endsWith('@lid'));
    if (lidJids.length === 0) continue;
    const before = contact.phones || [];
    const nextPhones = before.filter(p => !isLidPhantomPhone(p?.number, lidJids));
    if (nextPhones.length !== before.length) {
      changes.push({
        id: contact.id,
        name: contact.displayName,
        removed: before.filter(p => isLidPhantomPhone(p?.number, lidJids)).map(p => p.number),
      });
      contact.phones = nextPhones;
    }
  }
  return changes;
}

function mergeDuplicateContactsInPlace(contactsData) {
  const contacts = contactsData.contacts || [];
  const merges = [];
  const toRemove = new Set();
  for (const c of contacts) {
    if (toRemove.has(c.id)) continue;
    if (!String(c.id || '').startsWith('ct_user_')) continue;
    const jids = c.whatsappJids || [];
    if (jids.length === 0) continue;
    const onlyLid = jids.every(j => String(j?.jid || '').endsWith('@lid'));
    if (!onlyLid) continue;
    const lidLocals = jids.map(j => lidLocalDigits(j.jid)).filter(Boolean);
    const hasRealPhone = (c.phones || []).some(p => {
      const digits = String(p?.number || '').replace(/\D/g, '');
      return /^\d{7,15}$/.test(digits) && !lidLocals.includes(digits);
    });
    if (hasRealPhone) continue;
    const cname = String(c.displayName || '').trim();
    if (!cname) continue;
    const candidates = contacts.filter(other => {
      if (other === c || toRemove.has(other.id)) return false;
      if (!String(other.id || '').startsWith('ct_sheet_')) return false;
      const oname = String(other.displayName || '').trim();
      if (!oname) return false;
      const nameMatch = oname === cname || oname.endsWith(cname) || cname.endsWith(oname);
      if (!nameMatch) return false;
      return (other.phones || []).some(p => /^\d{7,15}$/.test(String(p?.number || '').replace(/\D/g, '')));
    });
    if (candidates.length !== 1) continue;
    const target = candidates[0];
    target.whatsappJids = [
      ...(target.whatsappJids || []),
      ...(c.whatsappJids || []).filter(j => !(target.whatsappJids || []).some(t => t.jid === j.jid)),
    ];
    target.linkedUserIds = Array.from(new Set([...(target.linkedUserIds || []), ...(c.linkedUserIds || [])]));
    target.updatedAt = new Date().toISOString();
    toRemove.add(c.id);
    merges.push({
      removed: { id: c.id, name: c.displayName },
      mergedInto: { id: target.id, name: target.displayName },
    });
  }
  contactsData.contacts = contacts.filter(c => !toRemove.has(c.id));
  return merges;
}

async function cleanupContacts() {
  const contactsData = await db.readContacts();
  const phoneChanges = cleanupContactsInPlace(contactsData);
  console.log(`\n[联系人] 移除 LID 幻影电话 ${phoneChanges.length} 条`);
  for (const ch of phoneChanges) console.log('  ·', ch);
  const merges = mergeDuplicateContactsInPlace(contactsData);
  console.log(`\n[联系人] 合并重复同人 ${merges.length} 对`);
  for (const m of merges) console.log('  ·', m);
  const touched = phoneChanges.length > 0 || merges.length > 0;
  if (APPLY && touched) {
    await db.writeContacts(contactsData);
    console.log('  → 已通过 db.writeContacts 原子写入 contacts.json + runtime.db (SQLite)');
  }
}

async function main() {
  console.log(`模式：${APPLY ? '应用改动 (--apply)' : 'dry-run（不写入，加 --apply 落盘）'}`);
  console.log('---');
  try {
    await cleanupUsers();
    await cleanupContacts();
    console.log('\n---');
    if (!APPLY) {
      console.log('未落盘。确认无误后重新运行：node scripts/cleanup-lid-phantom-phones.js --apply');
    }
  } finally {
    if (typeof stopLocalDbTasks === 'function') stopLocalDbTasks();
  }
}

main().catch(err => {
  console.error('迁移失败：', err);
  if (typeof stopLocalDbTasks === 'function') stopLocalDbTasks();
  process.exit(1);
});
