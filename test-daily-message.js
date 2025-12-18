import DailyMessageService from './backend/services/MessageScheduler.js';

const mockWhatsAppService = {
  sendMessage: async (groupId, message) => {
    console.log(`\n[模拟发送消息]`);
    console.log(`群组ID: ${groupId}`);
    console.log(`消息内容:\n${message}`);
    console.log(`-`.repeat(60));
    return { success: true, messageId: `msg_${Date.now()}` };
  },
  isConnected: () => true
};

async function testDailyMessageService() {
  console.log('='.repeat(80));
  console.log('开始测试每日消息发送服务');
  console.log('='.repeat(80) + '\n');

  try {
    const service = new DailyMessageService();

    console.log('1. 初始化服务...');
    await service.initialize(mockWhatsAppService);

    console.log('\n2. 执行测试发送...');
    await service.testSendNow();

    console.log('\n3. 查看统计信息:');
    const stats = service.getStats();
    console.log(JSON.stringify(stats, null, 2));

    console.log('\n' + '='.repeat(80));
    console.log('测试完成！');
    console.log('='.repeat(80));

  } catch (error) {
    console.error('\n测试失败:', error);
    console.error(error.stack);
    process.exit(1);
  }
}

testDailyMessageService();
