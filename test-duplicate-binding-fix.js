// 测试修复：同一个WhatsApp联系人绑定多个读经用户
import checkinDetector from './backend/checkin-detector.js';

async function testDuplicateBinding() {
  console.log('🧪 测试场景：在熙 和 林黎临 绑定到同一个 WhatsApp JID\n');

  // 模拟用户数据
  const users = [
    { id: 1, name: '在熙', whatsapp_contact_id: '1234567890@s.whatsapp.net' },
    { id: 2, name: '林黎临', whatsapp_contact_id: '1234567890@s.whatsapp.net' }
  ];

  // 构建 userMap（新逻辑：一对多）
  const userMap = new Map();
  users.forEach(user => {
    if (user.whatsapp_contact_id) {
      if (!userMap.has(user.whatsapp_contact_id)) {
        userMap.set(user.whatsapp_contact_id, []);
      }
      userMap.get(user.whatsapp_contact_id).push(user);
    }
  });

  console.log('📊 userMap 结构:');
  for (const [jid, userList] of userMap.entries()) {
    console.log(`  ${jid} -> [${userList.map(u => u.name).join(', ')}]`);
  }

  // 模拟消息：自己打卡
  const messageObj = {
    id: 'msg123',
    chatId: '120363123456789@g.us',
    from: { id: '1234567890@s.whatsapp.net', name: 'WhatsApp User' },
    message: '读经完成',
    timestamp: Date.now()
  };

  console.log('\n📩 模拟消息: "读经完成" (发送者: 1234567890@s.whatsapp.net)');

  // 解析用户
  const { users: resolvedUsers, mode } = await checkinDetector.resolveUser(
    messageObj.from.id,
    null, // 自己打卡，无提取的用户名
    userMap,
    null
  );

  console.log(`\n✅ 解析结果:`);
  console.log(`  模式: ${mode}`);
  console.log(`  找到用户数: ${resolvedUsers.length}`);
  resolvedUsers.forEach(user => {
    console.log(`    - ${user.name} (ID: ${user.id})`);
  });

  // 验证结果
  if (resolvedUsers.length === 2) {
    console.log('\n✅ 测试通过！两个用户都被识别到');
  } else {
    console.log(`\n❌ 测试失败！预期找到 2 个用户，实际找到 ${resolvedUsers.length} 个`);
    process.exit(1);
  }

  // 测试代打卡场景
  console.log('\n\n🧪 测试场景2：代打卡 "在熙读经完成"\n');

  const { users: proxyUsers, mode: proxyMode } = await checkinDetector.resolveUser(
    '9876543210@s.whatsapp.net', // 不同的发送者
    '在熙', // 提取的用户名
    userMap,
    null
  );

  console.log(`✅ 解析结果:`);
  console.log(`  模式: ${proxyMode}`);
  console.log(`  找到用户数: ${proxyUsers.length}`);
  proxyUsers.forEach(user => {
    console.log(`    - ${user.name} (ID: ${user.id})`);
  });

  if (proxyUsers.length === 1 && proxyUsers[0].name === '在熙') {
    console.log('\n✅ 代打卡测试通过！');
  } else {
    console.log(`\n❌ 代打卡测试失败！`);
    process.exit(1);
  }

  console.log('\n\n🎉 所有测试通过！');
}

testDuplicateBinding().catch(err => {
  console.error('❌ 测试失败:', err);
  process.exit(1);
});
