export function registerConnectionRoutes({
  router,
  enhancedWhatsAppService,
  getConnectionStatus,
  requireAdminAuth,
  logger,
}) {
// 检查WhatsApp连接状态（增强服务）
router.get('/status', async (req, res) => {
  try {
    const state = getConnectionStatus();
    const statusMessageMap = {
      disconnected: 'WhatsApp服务未连接',
      connecting: 'WhatsApp连接中',
      qr_ready: '二维码已就绪，等待扫码',
      ready_for_send: 'WhatsApp服务可用'
    };

    res.json({
      connected: state.connected,
      phase: state.phase,
      hasQR: state.qrReady,
      isConnecting: state.isConnecting,
      message: statusMessageMap[state.phase] || 'WhatsApp状态未知',
      mode: 'enhanced-service'
    });
  } catch (error) {
    res.status(500).json({
      connected: false,
      phase: 'error',
      error: error.message,
      mode: 'enhanced-service'
    });
  }
});

// 获取二维码（只读，不再隐式触发连接）
router.get('/qr', requireAdminAuth, async (req, res) => {
  try {
    const currentState = getConnectionStatus();
    const qrData = enhancedWhatsAppService.getQRCode();

    if (qrData) {
      res.json({
        hasQR: true,
        phase: 'qr_ready',
        connected: false,
        qrCode: qrData,
        message: '二维码已生成，请使用 WhatsApp 扫描'
      });
    } else if (currentState.connected) {
      res.json({
        hasQR: false,
        phase: 'ready_for_send',
        connected: true,
        message: '已连接，无需扫码'
      });
    } else {
      res.json({
        hasQR: false,
        phase: currentState.phase,
        connected: false,
        message: currentState.phase === 'connecting' ? '连接中，等待二维码生成...' : '等待二维码生成中...'
      });
    }
  } catch (error) {
    logger.error('[QR API] 获取二维码失败:', { error: error.message });
    res.status(500).json({
      hasQR: false,
      error: error.message
    });
  }
});

// 调试端点：直接查看 QR 码原始数据
router.get('/qr/debug', requireAdminAuth, async (req, res) => {
  try {
    const qrData = enhancedWhatsAppService.getQRCode();
    const state = getConnectionStatus();

    res.json({
      hasQR: !!qrData,
      qrLength: qrData ? qrData.length : 0,
      qrPreview: qrData ? qrData.substring(0, 100) + '...' : null,
      phase: state.phase,
      connected: state.connected,
      isConnecting: state.isConnecting,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 重置连接（清除认证并重新生成二维码）
router.post('/reset', requireAdminAuth, async (req, res) => {
  try {
    const result = await enhancedWhatsAppService.resetConnection();

    if (result.success) {
      res.json({
        success: true,
        message: result.message
      });
    } else {
      res.status(500).json({
        success: false,
        error: result.error
      });
    }
  } catch (error) {
    logger.error('重置连接失败:', { error: error.message });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});
}
