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
 * 安全策略：
 * - 默认 dry-run，仅打印改动；加 --apply 才真正落盘。
 * - 落盘前对原文件做 .bak.<时间戳> 备份。
 * - 合并联系人时只在「显示名严格相等或一者是另一者后缀（如 "爱钦" ⊂ "李爱钦"）」
 *   且目标 sheet 联系人有有效手机号时执行；否则只清洗不合并。
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const USERS_FILE = path.join(DATA_DIR, 'local-data.json');
const CONTACTS_FILE = path.join(DATA_DIR, 'contacts.json');

const APPLY = process.argv.includes('--apply');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function backupAndWrite(file, value) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const bak = `${file}.bak.${stamp}`;
  fs.copyFileSync(file, bak);
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
  return bak;
}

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

function cleanupUsers(userData) {
  const users = userData.users || [];
  const cleaned = [];
  let touched = 0;
  for (let i = 0; i < users.length; i += 1) {
    const user = users[i];
    const lidJids = [user.whatsapp_lid, user.whatsapp_contact_id].filter(j => String(j || '').endsWith('@lid'));
    if (lidJids.length === 0) continue;
    if (!isLidPhantomPhone(user.whatsapp_phone, lidJids)) continue;
    const next = { ...user };
    delete next.whatsapp_phone;
    users[i] = next;
    cleaned.push({ id: user.id, name: user.name, removedPhone: user.whatsapp_phone });
    touched += 1;
  }
  return { users, touched, cleaned };
}

function cleanupContacts(contactsData) {
  const contacts = contactsData.contacts || [];
  const changes = [];
  for (const contact of contacts) {
    const lidJids = (contact.whatsappJids || [])
      .map(item => item?.jid)
      .filter(j => String(j || '').endsWith('@lid'));
    if (lidJids.length === 0) continue;
    const nextPhones = (contact.phones || []).filter(p => !isLidPhantomPhone(p?.number, lidJids));
    if (nextPhones.length !== (contact.phones || []).length) {
      changes.push({
        id: contact.id,
        name: contact.displayName,
        removed: (contact.phones || []).filter(p => isLidPhantomPhone(p?.number, lidJids)).map(p => p.number),
      });
      contact.phones = nextPhones;
    }
  }
  return { contacts, changes };
}

function mergeDuplicateContacts(contactsData) {
  const contacts = contactsData.contacts || [];
  const merges = [];
  const byName = new Map();
  for (const c of contacts) {
    const name = String(c.displayName || '').trim();
    if (!name) continue;
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(c);
  }
  const toRemove = new Set();
  for (const c of contacts) {
    if (toRemove.has(c.id)) continue;
    if (!c.id?.startsWith('ct_user_')) continue;
    const onlyLidJids = (c.whatsappJids || []).every(j => String(j?.jid || '').endsWith('@lid'));
    if (!onlyLidJids || (c.whatsappJids || []).length === 0) continue;
    const hasRealPhone = (c.phones || []).some(p => /^\d{7,15}$/.test(String(p?.number || '').replace(/\D/g, '')) && !isLidPhantomPhone(p?.number, c.whatsappJids.map(j => j.jid)));
    if (hasRealPhone) continue;
    const candidates = [];
    const cname = String(c.displayName || '').trim();
    for (const other of contacts) {
      if (other === c || toRemove.has(other.id)) continue;
      if (!other.id?.startsWith('ct_sheet_')) continue;
      const oname = String(other.displayName || '').trim();
      if (!oname || !cname) continue;
      const nameMatch = oname === cname || oname.endsWith(cname) || cname.endsWith(oname);
      if (!nameMatch) continue;
      const otherHasRealPhone = (other.phones || []).some(p => /^\d{7,15}$/.test(String(p?.number || '').replace(/\D/g, '')));
      if (!otherHasRealPhone) continue;
      candidates.push(other);
    }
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
  return { merges };
}

function main() {
  console.log(`模式：${APPLY ? '应用改动 (--apply)' : 'dry-run（不写入，加 --apply 落盘）'}`);
  console.log('---');

  const userData = readJson(USERS_FILE);
  const { touched: usersTouched, cleaned: userChanges } = cleanupUsers(userData);
  console.log(`[用户] 清洗记录 ${userChanges.length} 条`);
  for (const ch of userChanges) console.log('  ·', ch);

  const contactsData = readJson(CONTACTS_FILE);
  const { changes: phoneChanges } = cleanupContacts(contactsData);
  console.log(`\n[联系人] 移除 LID 幻影电话 ${phoneChanges.length} 条`);
  for (const ch of phoneChanges) console.log('  ·', ch);

  const { merges } = mergeDuplicateContacts(contactsData);
  console.log(`\n[联系人] 合并重复同人 ${merges.length} 对`);
  for (const m of merges) console.log('  ·', m);

  console.log('\n---');
  if (!APPLY) {
    console.log('未落盘。确认无误后重新运行：node scripts/cleanup-lid-phantom-phones.js --apply');
    return;
  }
  if (usersTouched > 0) {
    const bak = backupAndWrite(USERS_FILE, userData);
    console.log(`已写入 ${USERS_FILE}（备份：${path.basename(bak)}）`);
  } else {
    console.log('用户数据无改动，跳过写入。');
  }
  if (phoneChanges.length > 0 || merges.length > 0) {
    const bak = backupAndWrite(CONTACTS_FILE, contactsData);
    console.log(`已写入 ${CONTACTS_FILE}（备份：${path.basename(bak)}）`);
  } else {
    console.log('联系人数据无改动，跳过写入。');
  }
}

main();
