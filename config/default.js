export default {
  timezone: 'Asia/Shanghai',

  // 路径配置（消除硬编码）
  paths: {
    dataDir: process.env.DATA_DIR || 'data',
    whatsappAuthDir: process.env.WHATSAPP_AUTH_DIR || 'whatsapp_auth',
    scheduledMessages: 'data/scheduled-messages.json',
    readingReportConfig: 'data/reading-report-config.json',
    whatsappContacts: 'data/whatsapp-contacts.json',
    localData: 'data/local-data.json',
    runtimeDb: process.env.AWCAIO_RUNTIME_DB || 'data/runtime.db'
  },

  // 缓存配置
  cache: {
    ttlMs: parseInt(process.env.LOCAL_DB_CACHE_MS || '5000', 10)
  },

  // 超时配置
  timeouts: {
    axiosMs: parseInt(process.env.AXIOS_TIMEOUT_MS || '65000', 10),
    whatsappConnectMs: 60000,
    whatsappDefaultQueryMs: 60000,
    keepAliveMs: 30000
  },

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
    appPassword: { env: 'APP_PASSWORD', required: true },
    jwtSecret: { env: 'JWT_SECRET', required: true }
  },

  rateLimit: {
    login: {
      windows: [
        { windowMs: 60 * 1000, max: 5 },       // 1 分钟 5 次
        { windowMs: 60 * 60 * 1000, max: 20 }  // 1 小时 20 次
      ]
    }
  },

  features: {
    messageScheduler: true,
    autoCheckin: true
  }
};