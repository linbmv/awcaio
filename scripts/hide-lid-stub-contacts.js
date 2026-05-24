#!/usr/bin/env node
/**
 * 把历史"LID 残留"联系人在公开名册中隐藏（directoryVisibility = 'hidden'）。
 *
 * 适用场景：
 * - 早期 /api/contacts/sync 与 ensureContactFromWhatsAppSender 把 @lid 临时身份
 *   写成 displayName 为"14-15 位纯数字"的占位联系人，导致 /directory 名册
 *   显示一堆无姓名/无电话/无地址的卡片。
 *
 * 判定特征（满足全部才视为残留）：
 * 1. displayName 为 ≥ 10 位纯数字（LID 本地段长度）
 * 2. 没有 label === '手机' 的电话条目（没有真实手机号）
 * 3. directoryVisibility 不是 'hidden'（避免重复处理）
 *
 * 处理方式：把 directoryVisibility 改为 'hidden'。/lh 管理页仍可见，
 * 管理员可继续删除或补全信息后改回 'full'。
 *
 * 使用：
 *   node scripts/hide-lid-stub-contacts.js           # dry-run 仅打印
 *   node scripts/hide-lid-stub-contacts.js --apply   # 真正落盘
 */

import { db, stopLocalDbTasks } from '../backend/local-db.js';

const APPLY = process.argv.includes('--apply');

function isNumericLidName(value) {
  const s = String(value || '').trim();
  return /^\d{10,}$/.test(s);
}

function hasRealPhone(phones = []) {
  if (!Array.isArray(phones)) return false;
  return phones.some(item => {
    const label = String(item?.label || '').toLowerCase();
    if (!item?.number) return false;
    return label.includes('手机') || label === 'mobile' || label === 'cell';
  });
}

async function main() {
  const { contacts = [] } = await db.readContacts();
  const targets = contacts.filter(contact => {
    if (!isNumericLidName(contact.displayName)) return false;
    if (hasRealPhone(contact.phones)) return false;
    if (contact.directoryVisibility === 'hidden') return false;
    return true;
  });

  console.log(`[联系人] 命中 LID 残留 ${targets.length} 条`);
  for (const t of targets) {
    console.log(`  · ${t.id} displayName=${t.displayName} visibility=${t.directoryVisibility || 'full'}`);
  }

  if (!APPLY) {
    console.log('\n[dry-run] 默认未落盘。加 --apply 真正修改。');
    return;
  }

  let updated = 0;
  for (const t of targets) {
    try {
      await db.updateContact(t.id, { directoryVisibility: 'hidden' });
      updated++;
    } catch (error) {
      console.warn(`  ! 更新失败 ${t.id}: ${error.message}`);
    }
  }
  console.log(`\n→ 已通过 db.updateContact 将 ${updated} / ${targets.length} 条联系人改为 directoryVisibility=hidden`);
}

main()
  .catch(error => {
    console.error('脚本执行失败:', error);
    process.exitCode = 1;
  })
  .finally(() => {
    if (typeof stopLocalDbTasks === 'function') stopLocalDbTasks();
  });
