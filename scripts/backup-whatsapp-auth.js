// 备份 WhatsApp 认证文件和重要数据
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function backupWhatsAppData() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('T')[0];
  const backupBaseDir = path.join(__dirname, '..', 'backup', 'whatsapp_backups');
  const backupPath = path.join(backupBaseDir, `backup_${timestamp}`);

  try {
    // 创建备份目录
    await fs.mkdir(backupPath, { recursive: true });

    let backupCount = 0;

    // 1. 备份认证文件
    const authDir = path.join(__dirname, '..', 'whatsapp_auth');
    try {
      await fs.access(authDir);
      const authBackupPath = path.join(backupPath, 'whatsapp_auth');
      await fs.cp(authDir, authBackupPath, { recursive: true });
      console.log(`✅ 认证文件已备份`);
      backupCount++;
    } catch {
      console.log('⚠️  认证目录不存在，跳过');
    }

    // 2. 备份联系人列表
    const contactsPath = path.join(__dirname, '..', 'data', 'whatsapp-contacts.json');
    try {
      await fs.access(contactsPath);
      await fs.copyFile(contactsPath, path.join(backupPath, 'whatsapp-contacts.json'));
      console.log(`✅ 联系人列表已备份`);
      backupCount++;
    } catch {
      console.log('⚠️  联系人列表不存在，跳过');
    }

    // 3. 备份消息记录
    const messagesPath = path.join(__dirname, '..', 'data', 'whatsapp-messages.json');
    try {
      await fs.access(messagesPath);
      await fs.copyFile(messagesPath, path.join(backupPath, 'whatsapp-messages.json'));
      console.log(`✅ 消息记录已备份`);
      backupCount++;
    } catch {
      console.log('⚠️  消息记录不存在，跳过');
    }

    // 4. 备份用户关联数据
    const userMappingPath = path.join(__dirname, '..', 'data', 'user-whatsapp-mapping.json');
    try {
      await fs.access(userMappingPath);
      await fs.copyFile(userMappingPath, path.join(backupPath, 'user-whatsapp-mapping.json'));
      console.log(`✅ 用户关联数据已备份`);
      backupCount++;
    } catch {
      console.log('⚠️  用户关联数据不存在，跳过');
    }

    // 5. 备份定时消息配置
    const scheduledMsgPath = path.join(__dirname, '..', 'data', 'scheduled-messages.json');
    try {
      await fs.access(scheduledMsgPath);
      await fs.copyFile(scheduledMsgPath, path.join(backupPath, 'scheduled-messages.json'));
      console.log(`✅ 定时消息配置已备份`);
      backupCount++;
    } catch {
      console.log('⚠️  定时消息配置不存在，跳过');
    }

    if (backupCount > 0) {
      console.log(`\n📦 备份完成！共备份 ${backupCount} 项数据到: ${backupPath}`);
    } else {
      console.log('⚠️  没有数据需要备份');
      // 删除空备份目录
      await fs.rm(backupPath, { recursive: true });
    }

    // 清理旧备份（保留最近7天）
    await cleanOldBackups(backupBaseDir);
  } catch (error) {
    console.error('❌ 备份失败:', error.message);
  }
}

async function cleanOldBackups(backupDir) {
  try {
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
    console.log('⚠️  清理旧备份时出错:', error.message);
  }
}

backupWhatsAppData();
