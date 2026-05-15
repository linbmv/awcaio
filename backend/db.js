// 兼容旧 Vercel 分支的数据库入口：当前主实现统一由 local-db 门面提供。
export {
  db,
  upsertUserJid,
  listUserJids,
  cleanupOldReadingStatus,
  saveGroupMemberSnapshot,
  getGroupMemberSnapshot,
  listGroupMemberSnapshots,
} from './local-db.js';

export { default } from './local-db.js';
