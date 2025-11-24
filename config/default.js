export default {
  timezone: 'Asia/Shanghai',
  cron: {
    sendReadingPlan: '1 4 * * *',
    resetUserState: '5 4 * * *',
    fetchUpcomingData: '15 0 * * *',
    authBackup: '0 2 * * *'
  },
  whatsapp: {
    broadcastDelayMs: 2000,
    connectionWindows: [
      { connectAt: '50 3 * * *', disconnectAt: '10 4 * * *' },
      { connectAt: '50 9 * * *', disconnectAt: '20 10 * * *' },
      { connectAt: '20 22 * * *', disconnectAt: '10 23 * * *' }
    ],
    groups: [
      { env: 'WHATSAPP_GROUP_1' },
      { env: 'WHATSAPP_GROUP_2' },
      { env: 'WHATSAPP_GROUP_3' }
    ],
    autoInit: false
  },
  security: {
    adminSecret: { env: 'ADMIN_SECRET', required: true },
    appPassword: { env: 'APP_PASSWORD', default: 'admin123' }
  },
  features: {
    messageScheduler: true,
    autoCheckin: true
  }
};