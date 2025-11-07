// 调试mentions功能
import enhancedWhatsAppService from './api/whatsapp-enhanced.js';

// 等待服务初始化完成
setTimeout(async () => {
  console.log('开始调试mentions功能...');

  // 检查映射是否已加载
  console.log('用户名到JID映射大小:', enhancedWhatsAppService.usernameToJidMap ? enhancedWhatsAppService.usernameToJidMap.size : 'undefined');
  console.log('用户ID到JID映射大小:', enhancedWhatsAppService.userMapping ? enhancedWhatsAppService.userMapping.size : 'undefined');

  if (enhancedWhatsAppService.usernameToJidMap) {
    console.log('当前用户名到JID映射:');
    for (const [username, jid] of enhancedWhatsAppService.usernameToJidMap.entries()) {
      console.log(`  ${username} -> ${jid}`);
    }
  }

  // 测试查找功能
  console.log('\n测试查找功能:');
  const testUsers = ['Bea', 'Jolvin', 'TestUser'];
  for (const username of testUsers) {
    const contact = enhancedWhatsAppService.findContactByUsername(username);
    console.log(`${username}:`, contact);
  }

  // 测试mentions处理逻辑
  console.log('\n测试mentions处理逻辑:');
  const message = '@Bea @Jolvin 今天记得读经哦！';
  const mentionRegex = /@([^\s]+)/g;
  const matches = [...message.matchAll(mentionRegex)];
  console.log('找到的提及匹配:', matches);

  const mentionedJids = [];
  for (const match of matches) {
    const username = match[1];
    console.log(`正在查找用户名: ${username}`);
    const contact = enhancedWhatsAppService.findContactByUsername(username);
    console.log(`查找结果:`, contact);
    if (contact && contact.jid) {
      mentionedJids.push(contact.jid);
      console.log(`找到 ${username} 的JID: ${contact.jid}`);
    } else {
      console.log(`未找到 ${username} 的JID`);
    }
  }

  console.log('最终mentionedJids:', mentionedJids);
}, 3000); // 等待3秒以确保服务初始化完成