// api/_lib/whatsapp-helper.js - WhatsApp发送辅助函数
// 用于在服务器内部调用whatsapp-sender功能

const whatsappSenderModule = require('../whatsapp-sender.js');

// 创建一个简单的包装函数，用于内部调用whatsapp发送功能
async function sendWhatsAppMessage(to, message) {
  // 模拟API请求对象
  const req = {
    method: 'POST',
    body: { to, message }
  };

  // 创建一个简单的响应对象
  let responseSent = false;
  let responseData = null;
  let responseStatus = 200;

  const res = {
    setHeader: () => {},
    status: (status) => {
      responseStatus = status;
      return {
        json: (data) => {
          responseData = data;
          responseSent = true;
        }
      };
    }
  };

  try {
    // 调用whatsapp-sender模块
    await whatsappSenderModule(req, res);

    if (responseSent) {
      if (responseStatus >= 200 && responseStatus < 300) {
        return responseData;
      } else {
        throw new Error(responseData?.error || `HTTP Error: ${responseStatus}`);
      }
    } else {
      throw new Error('No response received from WhatsApp sender');
    }
  } catch (error) {
    console.error('发送WhatsApp消息失败:', error);
    throw error;
  }
}

module.exports = { sendWhatsAppMessage };