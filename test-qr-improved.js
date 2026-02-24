// 测试改进后的二维码 API
// 使用方法：node test-qr-improved.js

async function testQRAPI() {
  console.log('🧪 测试改进后的 QR API\n');

  console.log('📡 调用 /api/whatsapp/qr（应该自动触发连接）');
  const startTime = Date.now();

  try {
    const response = await fetch('http://localhost:3001/api/whatsapp/qr');
    const data = await response.json();
    const elapsed = Date.now() - startTime;

    console.log(`⏱️  耗时: ${elapsed}ms`);
    console.log('📦 响应:', JSON.stringify(data, null, 2));

    if (data.hasQR) {
      console.log('\n✅ 成功！一次调用就拿到了二维码');
      console.log(`📏 QR 码长度: ${data.qrCode.length} 字符`);
    } else if (data.connected) {
      console.log('\n✅ 已连接状态，无需扫码');
    } else {
      console.log('\n⚠️  未获取到二维码，可能需要重试');
    }
  } catch (error) {
    console.error('\n❌ 请求失败:', error.message);
    console.log('💡 提示: 确保服务器在 http://localhost:3001 运行');
  }
}

// 对比：旧方式需要轮询
async function testOldWay() {
  console.log('\n\n🔄 对比：旧方式（需要轮询）\n');

  for (let i = 1; i <= 3; i++) {
    console.log(`📡 第 ${i} 次轮询 /api/whatsapp/qr`);
    const response = await fetch('http://localhost:3001/api/whatsapp/qr');
    const data = await response.json();

    if (data.hasQR) {
      console.log(`✅ 第 ${i} 次轮询成功获取 QR`);
      break;
    } else {
      console.log(`⏳ 第 ${i} 次轮询：还没有 QR`);
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}

// 运行测试
testQRAPI();

// 如果想对比旧方式，取消注释下面这行
// setTimeout(testOldWay, 5000);
