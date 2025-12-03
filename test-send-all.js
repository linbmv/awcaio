/* eslint-disable no-undef */
// 测试所有发送功能的脚本
import dotenv from 'dotenv';
dotenv.config();

import { sendText } from './api/_lib/message-sender.js';
import enhancedWhatsAppService from './api/whatsapp-enhanced.js';
import MessageScheduler from './backend/scheduler.js';
import dbModule from './backend/data-store.js';

const TEST_GROUP_ID = process.env.WHATSAPP_STATS_GROUP_ID || process.env.VITE_WHATSAPP_STATS_GROUP_ID || process.env.WHATSAPP_GROUP_1 || '120363402186536633@g.us';

async function testUnifiedSender() {
  console.log('\n=== 测试1: 统一发送工具 ===');
  try {
    const result = await sendText(TEST_GROUP_ID, '🧪 测试统一发送工具\n这是通过 message-sender.js 发送的测试消息');
    console.log('✅ 统一发送工具测试成功:', result);
    return true;
  } catch (error) {
    console.error('❌ 统一发送工具测试失败:', error.message);
    return false;
  }
}

async function testStatisticsToChannel() {
  console.log('\n=== 测试2: 统计发送到群组 ===');
  try {
    const response = await fetch('http://localhost:3002/api/statistics-to-channel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        groupId: TEST_GROUP_ID,
        customStats: '🧪 测试统计发送\n这是通过 /api/statistics-to-channel 发送的测试消息'
      })
    });
    const result = await response.json();
    console.log('✅ 统计发送测试成功:', result);
    return true;
  } catch (error) {
    console.error('❌ 统计发送测试失败:', error.message);
    return false;
  }
}

async function testInstantMessage() {
  console.log('\n=== 测试3: 即时消息发送 ===');
  try {
    const response = await fetch('http://localhost:3002/api/instant-message/send-instant-message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: '🧪 测试即时消息\n这是通过 /api/instant-message/send-instant-message 发送的测试消息',
        recipients: [TEST_GROUP_ID]
      })
    });
    const result = await response.json();
    console.log('✅ 即时消息测试成功:', result);
    return true;
  } catch (error) {
    console.error('❌ 即时消息测试失败:', error.message);
    return false;
  }
}

async function testWhatsAppApiSend() {
  console.log('\n=== 测试4: WhatsApp API 发送 ===');
  try {
    const response = await fetch('http://localhost:3002/api/whatsapp/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: TEST_GROUP_ID,
        message: '🧪 测试 WhatsApp API\n这是通过 /api/whatsapp/send 发送的测试消息'
      })
    });
    const result = await response.json();
    console.log('✅ WhatsApp API 测试成功:', result);
    return true;
  } catch (error) {
    console.error('❌ WhatsApp API 测试失败:', error.message);
    return false;
  }
}

async function testScheduledMessage() {
  console.log('\n=== 测试5: 定时消息调度器 ===');
  try {
    // 连接 WhatsApp 服务
    if (!enhancedWhatsAppService.isConnected()) {
      console.log('正在连接 WhatsApp 服务...');
      await enhancedWhatsAppService.connect();
    }

    // 初始化调度器
    const scheduler = MessageScheduler.getInstance();
    scheduler.setDependencies(enhancedWhatsAppService, dbModule);

    // 创建测试消息配置
    const testMessage = {
      id: 'test-scheduled',
      name: '测试定时消息',
      template: '🧪 测试定时消息\n这是通过 MessageScheduler 发送的测试消息',
      recipients: [TEST_GROUP_ID],
      variables: {}
    };

    // 手动触发发送
    await scheduler.executeJob(testMessage);
    console.log('✅ 定时消息调度器测试成功');
    return true;
  } catch (error) {
    console.error('❌ 定时消息调度器测试失败:', error.message);
    return false;
  }
}

async function testEnhancedServiceDirect() {
  console.log('\n=== 测试6: 增强服务直接发送 ===');
  try {
    if (!enhancedWhatsAppService.isConnected()) {
      console.log('正在连接 WhatsApp 服务...');
      await enhancedWhatsAppService.connect();
    }

    const result = await enhancedWhatsAppService.sendMessage(
      TEST_GROUP_ID,
      '🧪 测试增强服务直接发送\n这是直接通过 enhancedWhatsAppService.sendMessage 发送的测试消息',
      3,
      60000
    );
    console.log('✅ 增强服务直接发送测试成功:', result);
    return true;
  } catch (error) {
    console.error('❌ 增强服务直接发送测试失败:', error.message);
    return false;
  }
}

async function runAllTests() {
  console.log('🚀 开始测试所有发送功能...\n');
  console.log(`测试目标群组: ${TEST_GROUP_ID}\n`);

  if (!TEST_GROUP_ID) {
    console.error('❌ 错误: 未设置测试群组 ID (WHATSAPP_STATS_GROUP_ID)');
    process.exit(1);
  }

  const results = {
    '统一发送工具': false,
    '统计发送到群组': false,
    '即时消息发送': false,
    'WhatsApp API 发送': false,
    '定时消息调度器': false,
    '增强服务直接发送': false
  };

  // 先测试增强服务直接发送（确保连接正常）
  results['增强服务直接发送'] = await testEnhancedServiceDirect();
  await new Promise(resolve => setTimeout(resolve, 2000));

  // 测试统一发送工具
  results['统一发送工具'] = await testUnifiedSender();
  await new Promise(resolve => setTimeout(resolve, 2000));

  // 测试定时消息调度器
  results['定时消息调度器'] = await testScheduledMessage();
  await new Promise(resolve => setTimeout(resolve, 2000));

  // 测试 API 端点（需要服务器运行）
  results['统计发送到群组'] = await testStatisticsToChannel();
  await new Promise(resolve => setTimeout(resolve, 2000));

  results['即时消息发送'] = await testInstantMessage();
  await new Promise(resolve => setTimeout(resolve, 2000));

  results['WhatsApp API 发送'] = await testWhatsAppApiSend();

  // 输出测试结果
  console.log('\n\n📊 测试结果汇总:');
  console.log('='.repeat(50));
  let successCount = 0;
  let totalCount = 0;

  for (const [name, success] of Object.entries(results)) {
    totalCount++;
    if (success) successCount++;
    console.log(`${success ? '✅' : '❌'} ${name}: ${success ? '成功' : '失败'}`);
  }

  console.log('='.repeat(50));
  console.log(`总计: ${successCount}/${totalCount} 测试通过`);

  if (successCount === totalCount) {
    console.log('\n🎉 所有测试通过！所有发送方式已统一并正常工作。');
  } else {
    console.log(`\n⚠️  有 ${totalCount - successCount} 个测试失败，请检查日志。`);
  }

  // 断开连接
  if (enhancedWhatsAppService.isConnected()) {
    await enhancedWhatsAppService.disconnect();
  }

  process.exit(successCount === totalCount ? 0 : 1);
}

// 运行测试
runAllTests().catch(error => {
  console.error('❌ 测试运行失败:', error);
  process.exit(1);
});
