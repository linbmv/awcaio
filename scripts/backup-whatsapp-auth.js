// 备份 WhatsApp 认证文件
const fs = require('fs').promises;
const path = require('path');

async function backupAuth() {
  const authDir = path.join(__dirname, '..', 'whatsapp_auth');
  const backupDir = path.join(__dirname, '..', 'backup', 'whatsapp_auth_backups');
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('T')[0];
  const backupPath = path.join(backupDir, `whatsapp_auth_${timestamp}`);

  try {
    // 创建备份目录
    await fs.mkdir(backupDir, { recursive: true });

    // 检查认证目录是否存在
    try {
      await fs.access(authDir);
    } catch {
      console.log('❌ 认证目录不存在，无需备份');
      return;
    }

    // 复制认证文件
    await fs.cp(authDir, backupPath, { recursive: true });

    console.log(`✅ 认证文件已备份到: ${backupPath}`);

    // 清理旧备份（保留最近7天）
    const backups = await fs.readdir(backupDir);
    const now = Date.now();
    const sevenDays = 7 * 24 * 60 * 60 * 1000;

    for (const backup of backups) {
      const backupFullPath = path.join(backupDir, backup);
      const stats = await fs.stat(backupFullPath);
      if (now - stats.mtimeMs > sevenDays) {
        await fs.rm(backupFullPath, { recursive: true });
        console.log(`🗑️  删除旧备份: ${backup}`);
      }
    }
  } catch (error) {
    console.error('❌ 备份失败:', error.message);
  }
}

backupAuth();
