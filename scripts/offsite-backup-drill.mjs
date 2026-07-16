import { performBackup } from '../backend/backup-manager.js'

if (process.env.BACKUP_OFFSITE_ENABLED !== 'true') {
  console.error('BACKUP_OFFSITE_ENABLED 未启用')
  process.exit(1)
}

const result = await performBackup()
if (!result.success || !result.offsite?.drill?.success) {
  console.error('异地加密备份或恢复演练失败:', result.error || result.offsite)
  process.exit(1)
}

console.log(JSON.stringify({
  success: true,
  bundleName: result.offsite.bundleName,
  fileCount: result.offsite.fileCount,
  drill: result.offsite.drill,
}, null, 2))
