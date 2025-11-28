// 测试自动打卡递减逻辑
import { db } from './backend/data-store.js';

async function testDecrementLogic() {
  console.log('🧪 开始测试自动打卡递减逻辑...\n');

  try {
    // 创建测试用户：6天未读
    const user = await db.addUser({
      name: '测试用户',
      isRead: false,
      unreadDays: 6
    });
    console.log(`✅ 创建用户: ${user.name}, 未读天数: ${user.unreadDays}`);

    // 第一次代报告（应该变成5天）
    const date1 = new Date().toISOString();
    await db.updateUserReadingStatus(user.id, date1, { is_read: true });
    let updated = await db.getUserById(user.id);
    console.log(`📝 第1天报告: 未读天数 ${updated.unreadDays}, 状态: ${updated.isRead ? '已读' : '未读'}`);

    // 第二次代报告（应该变成4天）
    const date2 = new Date(Date.now() + 86400000).toISOString();
    await db.updateUserReadingStatus(user.id, date2, { is_read: true });
    updated = await db.getUserById(user.id);
    console.log(`📝 第2天报告: 未读天数 ${updated.unreadDays}, 状态: ${updated.isRead ? '已读' : '未读'}`);

    // 第三次代报告（应该变成3天）
    const date3 = new Date(Date.now() + 172800000).toISOString();
    await db.updateUserReadingStatus(user.id, date3, { is_read: true });
    updated = await db.getUserById(user.id);
    console.log(`📝 第3天报告: 未读天数 ${updated.unreadDays}, 状态: ${updated.isRead ? '已读' : '未读'}`);

    // 验证结果
    console.log('\n🎯 验证结果:');
    if (updated.unreadDays === 3 && !updated.isRead) {
      console.log('✅ 测试通过！6天 - 3天 = 3天，状态仍为未读（红色，角标显示"3"）');
    } else {
      console.log('❌ 测试失败！预期未读3天且未读状态，实际未读' + updated.unreadDays + '天，状态' + (updated.isRead ? '已读' : '未读'));
    }

    // 继续报告直到完成
    console.log('\n🔄 继续报告直到完成...');
    for (let i = 0; i < 3; i++) {
      const date = new Date(Date.now() + (i + 3) * 86400000).toISOString();
      await db.updateUserReadingStatus(user.id, date, { is_read: true });
      updated = await db.getUserById(user.id);
      console.log(`📝 第${i + 4}天报告: 未读天数 ${updated.unreadDays}, 状态: ${updated.isRead ? '已读' : '未读'}`);
    }

    if (updated.unreadDays === 0 && updated.isRead) {
      console.log('✅ 最终测试通过！6天全部报告完成，状态变为已读（绿色）');
    } else {
      console.log('❌ 最终测试失败！');
    }

  } catch (error) {
    console.error('❌ 测试出错:', error);
  }
}

testDecrementLogic();