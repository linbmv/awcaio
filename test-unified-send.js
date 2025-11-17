/* eslint-disable no-undef */
// 简化的统一发送测试脚本
import dotenv from 'dotenv';
dotenv.config();

const TEST_GROUP_ID = process.env.WHATSAPP_GROUP_1 || '120363402186536633@g.us';
const SERVER_PORT = process.env.PORT || 3001;

console.log('🧪 测试统一发送功能\n');
console.log(`目标群组: ${TEST_GROUP_ID}`);
console.log(`服务器端口: ${SERVER_PORT}\n`);

async function testAPI(name, url, body) {
  try {
    const response = await fetch(`http://localhost:${SERVER_PORT}${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    const result = await response.json();

    if (response.ok) {
      console.log(`✅ ${name}: 成功`);
      return true;
    } else {
      console.log(`❌ ${name}: 失败 - ${result.error || result.message}`);
      return false;
    }
  } catch (error) {
    console.log(`❌ ${name}: 失败 - ${error.message}`);
    return false;
  }
}

async function runTests() {
  console.log('开始测试...\n');

  const results = [];

  // 测试1: 统计发送
  console.log('测试1: 统计发送到群组');
  results.push(await testAPI(
    '统计发送',
    '/api/statistics-to-channel',
    {
      groupId: TEST_GROUP_ID,
      customStats: '🧪 测试1: 统计发送\n这是通过统一发送工具发送的消息'
    }
  ));

  await new Promise(resolve => setTimeout(resolve, 2000));

  // 测试2: 即时消息
  console.log('\n测试2: 即时消息发送');
  results.push(await testAPI(
    '即时消息',
    '/api/instant-message/send-instant-message',
    {
      content: '🧪 测试2: 即时消息\n这是通过统一发送工具发送的消息',
      recipients: [TEST_GROUP_ID]
    }
  ));

  await new Promise(resolve => setTimeout(resolve, 2000));

  // 测试3: WhatsApp API
  console.log('\n测试3: WhatsApp API 发送');
  results.push(await testAPI(
    'WhatsApp API',
    '/api/whatsapp/send',
    {
      to: TEST_GROUP_ID,
      message: '🧪 测试3: WhatsApp API\n这是通过统一发送工具发送的消息'
    }
  ));

  // 输出结果
  console.log('\n' + '='.repeat(50));
  console.log('测试结果汇总:');
  console.log('='.repeat(50));

  const successCount = results.filter(r => r).length;
  const totalCount = results.length;

  console.log(`总计: ${successCount}/${totalCount} 测试通过`);

  if (successCount === totalCount) {
    console.log('\n🎉 所有测试通过！所有发送方式已统一。');
  } else {
    console.log(`\n⚠️  有 ${totalCount - successCount} 个测试失败。`);
  }

  process.exit(successCount === totalCount ? 0 : 1);
}

runTests().catch(error => {
  console.error('❌ 测试失败:', error);
  process.exit(1);
});
