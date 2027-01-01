// /backend/local-db.js - 门面模块：统一导出所有领域仓库方法
// 实际实现已拆分到 backend/repositories/ 目录下各领域仓库

import * as usersRepo from './repositories/users-repository.js';
import * as checkinRepo from './repositories/checkin-repository.js';
import * as readingPlanRepo from './repositories/reading-plan-repository.js';
import * as messageRepo from './repositories/message-repository.js';
import * as contactsRepo from './repositories/contacts-repository.js';
import * as groupRepo from './repositories/group-repository.js';
import * as readingStateEventRepo from './repositories/reading-state-event-repository.js';
import * as readingStateAuditRepo from './repositories/reading-state-audit-repository.js';
import { closeRuntimeDb } from './runtime-db.js';

// db 对象：保持与原始导出完全一致的公共 API
const db = {
  // ===== 用户管理 =====
  getUsers: usersRepo.getUsers,
  modifyUser: usersRepo.modifyUser,
  addUser: usersRepo.addUser,
  updateUser: usersRepo.updateUser,
  deleteUser: usersRepo.deleteUser,
  getUserById: usersRepo.getUserById,
  getUserByPhone: usersRepo.getUserByPhone,
  getConfig: usersRepo.getConfig,
  modifyUserOnceDaily: usersRepo.modifyUserOnceDaily,
  applyReadingStateMutation: usersRepo.applyReadingStateMutation,

  // ===== 灵修书籍 =====
  getActiveDevotionalBookKey: readingPlanRepo.getActiveDevotionalBookKey,
  getDevotionalFootnoteSettings: readingPlanRepo.getDevotionalFootnoteSettings,
  saveDevotionalFootnoteSettings: readingPlanRepo.saveDevotionalFootnoteSettings,
  listDevotionalBooks: readingPlanRepo.listDevotionalBooks,
  getDevotionalBook: readingPlanRepo.getDevotionalBook,
  setActiveDevotionalBook: readingPlanRepo.setActiveDevotionalBook,
  deleteDevotionalBook: readingPlanRepo.deleteDevotionalBook,
  saveDevotionalBook: readingPlanRepo.saveDevotionalBook,
  saveDevotionalCalendar: readingPlanRepo.saveDevotionalCalendar,
  transformDevotionalCalendar: readingPlanRepo.transformDevotionalCalendar,
  renderDevotionalDeliveryPreview: readingPlanRepo.renderDevotionalDeliveryPreview,

  // ===== 读经计划 / 圣徒日历 =====
  getBibleReadingPlan: readingPlanRepo.getBibleReadingPlan,
  getSaintCalendar: readingPlanRepo.getSaintCalendar,
  getDevotionalCalendarByBook: readingPlanRepo.getDevotionalCalendarByBook,
  saveBibleReadingPlans: readingPlanRepo.saveBibleReadingPlans,
  saveSaintCalendar: readingPlanRepo.saveSaintCalendar,
  updateUserReadingStatus: readingPlanRepo.updateUserReadingStatus,
  getUserReadingStatus: readingPlanRepo.getUserReadingStatus,

  // _writeToFile / _readFromFile 已内联到 reading-plan-repository 的 updateUserReadingStatus / getUserReadingStatus

  // ===== WhatsApp 消息 =====
  saveWhatsAppMessage: messageRepo.saveWhatsAppMessage,
  saveWhatsAppMessages: messageRepo.saveWhatsAppMessages,
  getWhatsAppMessages: messageRepo.getWhatsAppMessages,
  getWhatsAppMessageHistory: messageRepo.getWhatsAppMessageHistory,
  cleanupOldMessages: messageRepo.cleanupOldMessages,
  cleanupMessagesBeforeTimestamp: messageRepo.cleanupMessagesBeforeTimestamp,

  // ===== 打卡记录 =====
  saveCheckinRecord: checkinRepo.saveCheckinRecord,
  getCheckinRecords: checkinRepo.getCheckinRecords,
  deleteCheckinRecord: checkinRepo.deleteCheckinRecord,
  deduplicateCheckins: checkinRepo.deduplicateCheckins,
  getRecentCheckins: checkinRepo.getRecentCheckins,
  getCheckinRecordById: checkinRepo.getCheckinRecordById,
  clearCheckinRecordLocks: checkinRepo.clearCheckinRecordLocks,
  updateCheckinRecordLockById: checkinRepo.updateCheckinRecordLockById,
  updateCheckinRecordLock: checkinRepo.updateCheckinRecordLock,

  // 未命中语料管理（内部使用自动打卡配置方法）
  appendNoKeywordInbox(items = []) {
    return checkinRepo.appendNoKeywordInbox(items);
  },
  closePendingReviewInbox(options = {}) {
    return checkinRepo.closePendingReviewInbox(options);
  },
  listNoKeywordInbox(filters = {}) {
    return checkinRepo.listNoKeywordInbox(filters, checkinRepo.getAutoCheckinConfig);
  },
  markNoKeywordInboxProcessed(ids = []) {
    return checkinRepo.markNoKeywordInboxProcessed(ids);
  },
  dismissNoKeywordInbox(ids = []) {
    return checkinRepo.dismissNoKeywordInbox(ids);
  },

  // 自动打卡配置
  saveAutoCheckinConfig: checkinRepo.saveAutoCheckinConfig,
  getAutoCheckinConfig: checkinRepo.getAutoCheckinConfig,

  // 批量处理状态
  getBatchProcessState: checkinRepo.getBatchProcessState,
  updateBatchProcessState: checkinRepo.updateBatchProcessState,

  // ===== 正式状态裁定事件 =====
  listReadingStateEvents: readingStateEventRepo.listReadingStateEvents,
  appendReadingStateEvent: readingStateEventRepo.appendReadingStateEvent,
  listReadingStateAuditEntries: readingStateAuditRepo.listReadingStateAuditEntries,
  appendReadingStateAuditEntry: readingStateAuditRepo.appendReadingStateAuditEntry,
  pruneExpiredDispositionCredentials: readingStateAuditRepo.pruneExpiredDispositionCredentials,

  // ===== 联系人 =====
  readContacts: contactsRepo.readContacts,
  writeContacts: contactsRepo.writeContacts,
  getContacts(filters = {}) {
    return contactsRepo.getContacts(filters, groupRepo.listGroupMemberSnapshots);
  },
  getContactById: contactsRepo.getContactById,
  addContact: contactsRepo.addContact,
  ensureContactFromWhatsAppSender: contactsRepo.ensureContactFromWhatsAppSender,
  importContactsFromUsers(users = []) {
    return contactsRepo.importContactsFromUsers(users);
  },
  updateContact: contactsRepo.updateContact,
  deleteContact: contactsRepo.deleteContact,
  findContactByJid: contactsRepo.findContactByJid,
  findContactByPhone: contactsRepo.findContactByPhone,
  getUserByWhatsappContactId(jid) {
    return contactsRepo.getUserByWhatsappContactId(jid, usersRepo.getUsers);
  },
  createOrPromoteDevotionalUser(params) {
    return contactsRepo.createOrPromoteDevotionalUser(params, {
      getUserByWhatsappContactIdFn: (jid) => contactsRepo.getUserByWhatsappContactId(jid, usersRepo.getUsers),
      getUserByPhoneFn: usersRepo.getUserByPhone,
      updateUserFn: usersRepo.updateUser,
      addUserFn: usersRepo.addUser,
    });
  },
  markUserAsDevotional(userId, options) {
    return contactsRepo.markUserAsDevotional(userId, options, {
      getUserByIdFn: usersRepo.getUserById,
      updateUserFn: usersRepo.updateUser,
    });
  },
  upsertUserJid: contactsRepo.upsertUserJid,
  listUserJids: contactsRepo.listUserJids,
  getContactTags: contactsRepo.getContactTags,
  updateContactTags: contactsRepo.updateContactTags,
  setContactsSyncTime: contactsRepo.setContactsSyncTime,

  // ===== 群组成员 =====
  saveGroupMemberSnapshot: groupRepo.saveGroupMemberSnapshot,
  getGroupMemberSnapshot: groupRepo.getGroupMemberSnapshot,
  listGroupMemberSnapshots: groupRepo.listGroupMemberSnapshots,
};

// 独立导出的函数
const { upsertUserJid } = contactsRepo;
const { listUserJids } = contactsRepo;
const { cleanupOldReadingStatus } = readingPlanRepo;
const { saveGroupMemberSnapshot, getGroupMemberSnapshot, listGroupMemberSnapshots } = groupRepo;

// 每天清理一次（包裹异常，避免未处理 Promise rejection）
const cleanupInterval = setInterval(() => {
  cleanupOldReadingStatus().catch((error) => {
    console.error('定时清理每日状态文件失败:', error?.message || error);
  });
  // 处置凭证清理不在此裸执行（第六轮 C-P0-2）：须与账本生命
  // 周期绑定（非终态条目引用保护），唯一路径为 muse 路由
  // 清理链（迁移->账本清理->带保护凭证清理）；路由未构建时
  // 凭证保守保留，不双空误判。
}, 24 * 60 * 60 * 1000);

// 避免该定时器阻止一次性脚本进程退出（例如 server-cron）
cleanupInterval.unref?.();

export function stopLocalDbTasks() {
  clearInterval(cleanupInterval);
  return closeRuntimeDb();
}

export { db, upsertUserJid, listUserJids, cleanupOldReadingStatus, saveGroupMemberSnapshot, getGroupMemberSnapshot, listGroupMemberSnapshots, closeRuntimeDb };
export default { db, upsertUserJid, listUserJids, cleanupOldReadingStatus, stopLocalDbTasks, saveGroupMemberSnapshot, getGroupMemberSnapshot, listGroupMemberSnapshots, closeRuntimeDb };
