// 测试中文消息发送
import fetch from 'node-fetch';

const testMessage = async () => {
  try {
    const response = await fetch('http://localhost:3001/api/whatsapp/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify({
        to: '6588989678@s.whatsapp.net',
        message: '测试中文消息：你好世界！🎉'
      })
    });

    const result = await response.json();
    console.log('发送结果:', JSON.stringify(result, null, 2));
  } catch (error) {
    console.error('发送失败:', error.message);
  }
};

testMessage();
