// 极简 WhatsApp 扫码登录服务
import makeWASocket, { useMultiFileAuthState, DisconnectReason } from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';

class SimpleWhatsAppService {
  constructor() {
    this.sock = null;
    this.qrCode = null;
    this.isConnected = false;
  }

  // 唯一核心方法：连接并返回 QR 或状态
  async connect() {
    if (this.isConnected) {
      return { status: 'connected', qr: null };
    }

    const { state, saveCreds } = await useMultiFileAuthState('./whatsapp_auth');

    this.sock = makeWASocket({ auth: state });

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('连接超时')), 60000);

      this.sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        // 收到 QR 码
        if (qr) {
          this.qrCode = qr;
          clearTimeout(timeout);
          resolve({ status: 'qr_ready', qr });
        }

        // 连接成功
        if (connection === 'open') {
          this.isConnected = true;
          this.qrCode = null;
          clearTimeout(timeout);
          resolve({ status: 'connected', qr: null });
        }

        // 连接断开
        if (connection === 'close') {
          this.isConnected = false;
          const shouldReconnect = (lastDisconnect?.error instanceof Boom)
            && lastDisconnect.error.output?.statusCode !== DisconnectReason.loggedOut;

          if (!shouldReconnect) {
            clearTimeout(timeout);
            reject(new Error('需要重新扫码'));
          }
        }
      });

      // 保存认证信息
      this.sock.ev.on('creds.update', saveCreds);
    });
  }

  // 获取当前 QR 码
  getQRCode() {
    return this.qrCode;
  }

  // 发送消息
  async sendMessage(jid, text) {
    if (!this.isConnected) throw new Error('未连接');
    return await this.sock.sendMessage(jid, { text });
  }
}

// 单例
let instance = null;
export function getSimpleWhatsAppService() {
  if (!instance) instance = new SimpleWhatsAppService();
  return instance;
}

export default getSimpleWhatsAppService();
