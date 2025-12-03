export default {
  whatsapp: {
    autoInit: process.env.WHATSAPP_BAILEYS_AUTO_INIT === 'true',
    broadcastDelayMs: 3000
  },
  security: {
    adminSecret: { env: 'ADMIN_SECRET', required: true },
    appPassword: { env: 'APP_PASSWORD', required: true }
  }
};