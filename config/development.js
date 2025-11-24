export default {
  whatsapp: {
    autoInit: true,
    groups: [{ env: 'DEV_WHATSAPP_GROUP', fallback: '120363402186536633@g.us' }]
  },
  features: {
    messageScheduler: false, // 开发环境关闭定时任务
    autoCheckin: false
  }
};