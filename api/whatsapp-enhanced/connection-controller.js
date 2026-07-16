export function createConnectionControllerMethods(dependencies) {
  const {
    baileys,
    path,
    fs,
    qrcodeTerminal,
    MAX_PUSH_NAME_CACHE_SIZE,
    MAX_GROUP_CACHE_SIZE,
    trimMapToSize,
    makeWASocket,
    Browsers,
    useMultiFileAuthState,
    makeInMemoryStore,
  } = dependencies;

  return {
async _hasExistingAuth() {
    try {
      await fs.access(path.join(this.authDir, 'creds.json'));
      return true;
    } catch {
      return false;
    }
  },

async _backupAndClearAuth() {
    const authDir = this.authDir;
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupDir = path.join('data', 'backups', `whatsapp-auth-auto-reset-${timestamp}`);
    try {
      await fs.mkdir(backupDir, { recursive: true });
      const files = await fs.readdir(authDir);
      for (const file of files) {
        await fs.copyFile(path.join(authDir, file), path.join(backupDir, file));
      }
      console.log(`✅ 旧认证已备份到 ${backupDir}`);
    } catch (err) {
      console.warn('⚠️ 备份旧认证失败:', err.message);
    }
    try {
      await fs.rm(authDir, { recursive: true, force: true });
      await fs.mkdir(authDir, { recursive: true });
      console.log('✅ 认证目录已重置，将生成新二维码');
    } catch (err) {
      console.warn('⚠️ 清空认证目录失败:', err.message);
    }
  },

async connect() {
    // 防重入保护
    if (this._connecting) {
      console.log('⏳ 连接正在进行中，跳过重复调用');
      return;
    }

    if (this.isConnected()) {
      console.log('✅ 已连接，跳过');
      return;
    }

    this._connecting = true;
    this.connectionPhase = 'connecting';
    console.log('正在连接到WhatsApp (增强版)...');

    try {
      // 从数据库加载用户关联信息
      await this.loadUserMappingsFromDatabase();
      // 加载 LID ↔ 手机号映射（Baileys 通信过程中自动积累）
      await this._loadLidPhoneMappings();

    const authDir = './whatsapp_auth';
    try {
      await fs.access(authDir);
    } catch {
      await fs.mkdir(authDir, { recursive: true });
    }

    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    this.authState = state;
    this.saveCreds = saveCreds;

    // 创建内存存储实例（如果函数存在）
    if (typeof makeInMemoryStore === 'function') {
      this.store = makeInMemoryStore({ logger: baileys.logger });
    } else {
      console.warn('⚠️ makeInMemoryStore 函数不可用，跳过store初始化');
      // 在Baileys v7中，可能需要直接从sock访问联系人数据
      this.store = null;
    }

    this.sock = makeWASocket({
      auth: state,
      browser: Browsers.baileys('Desktop'), // 使用Baileys推荐的桌面浏览器标识
      // 优化网络配置以确保稳定性
      connectTimeoutMs: 60000,           // 连接超时（1分钟）
      defaultQueryTimeoutMs: 60000,      // 默认查询超时（1分钟）
      keepAliveIntervalMs: 30000,        // 保活间隔（30秒）
      emitOwnEvents: false,              // 不发送自有事件
      syncFullHistory: true,             // 同步完整历史以获取联系人数据
      markOnlineOnConnect: false,        // 连接时不标记在线（避免被检测）
      // 优化网络性能
      retryRequestDelayMs: 250,          // 请求重试延迟
      maxMsgRetryCount: 4,               // 最大消息重试次数
      maxMsgRetryCountPreKeys: 4,        // 预密钥消息最大重试次数
      // 优化连接稳定性
      connectCooldownMs: 5000,           // 连接冷却时间
      shouldSyncHistoryMessage: (_msg) => true, // 同步历史消息以获取联系人
      // 跳过预密钥验证以提高稳定性
      skipValidation: false,
      // XML解析错误处理
      patchMessageBeforeSending: (message) => {
        const deviceIdentity = message.deviceSentMessage?.deviceListMetadata;
        if (deviceIdentity && !deviceIdentity.identity) {
          deviceIdentity.identity = null; // 修复身份验证问题
        }
        return message;
      }
    });

    // 将store绑定到socket
    if (this.store) {
      this.store.bind(this.sock.ev);
      console.log('内存存储已绑定到socket');
    }

    // 设置事件监听器（必须在 Promise 前，因为 ev.process 是独占的）
    this.setupEventListeners();

    // 等待 QR 码或连接建立
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('连接超时：60秒内未生成二维码或建立连接'));
      }, 60000);

      // 使用 _connectionResolver 在 setupEventListeners 中触发
      this._connectionResolver = () => {
        clearTimeout(timeout);
        resolve();
      };
    });

    console.log('WhatsApp增强版服务初始化完成');
    } catch (error) {
      this.connectionPhase = 'disconnected';
      this._connecting = false;

      const hadAuth = await this._hasExistingAuth();
      const noQrGenerated = !this.qrCode;
      const isTimeout = error?.message?.includes('连接超时');

      if (hadAuth && noQrGenerated && isTimeout && !this._authAutoResetAttempted) {
        this._authAutoResetAttempted = true;
        console.warn('⚠️ 检测到旧登录凭据疑似失效（有 creds 但无法生成二维码），自动备份并重置...');
        await this._backupAndClearAuth();
        return this.connect();
      }

      console.error('❌ WhatsApp连接失败:', error);
      throw error;
    } finally {
      this._connecting = false;
      if (this.connectionPhase === 'connecting') {
        this.connectionPhase = this.isReady ? 'ready_for_send' : (this.qrCode ? 'qr_ready' : 'disconnected');
      }
    }
  },

setupEventListeners() {
    this.sock.ev.process(async (events) => {
      try {

      // 连接更新
      if (events['connection.update']) {
        const { connection, qr } = events['connection.update'];

        // 如果有二维码，保存它
        if (qr) {
          this.qrCode = qr;
          this.connectionPhase = 'qr_ready';
          console.log('✅ 二维码已获取，等待扫码...');

          // 尝试在终端打印二维码
          try {
            qrcodeTerminal.generate(qr, { small: true });
            console.log('✅ 请使用 WhatsApp 扫描上方二维码');
          } catch (err) {
            console.error('❌ 终端打印二维码失败:', err.message);
          }

          // 触发 connect() 的 Promise resolver
          if (this._connectionResolver) {
            this._connectionResolver();
            this._connectionResolver = null;
          }
        }

        if (connection === 'open') {
          console.log('✅ 已成功连接到WhatsApp');
          this.isReady = true;
          this._connecting = false;
          this.qrCode = null; // 连接成功后清除二维码
          this.connectionPhase = 'ready_for_send';
          // 触发 connect() 的 Promise resolver（如果还未触发）
          if (this._connectionResolver) {
            this._connectionResolver();
            this._connectionResolver = null;
          }
          // 加载持久化的 pushName 缓存（在加载群组前，确保姓名补齐可用）
          await this._loadPushNameCache();
          await this.loadGroupChats();
          // 保存联系人和群组信息到本地
          await this.saveContactsAndGroups();
          // 启动保活机制
          this.startKeepAlive();

          // 重连后主动补拉监控群组消息（补偿 syncFullHistory 可能遗漏的消息）
          if (this._hasConnectedBefore) {
            const disconnectDuration = this._disconnectedAt
              ? Math.round((Date.now() - this._disconnectedAt) / 1000)
              : '未知';
            console.log(`🔄 检测到重连（断连 ${disconnectDuration} 秒），将在 15 秒后主动补拉监控群组消息`);
            this._scheduleReconnectBackfill();
          }
          this._hasConnectedBefore = true;
          this._disconnectedAt = null;
        } else if (connection === 'close') {
          console.log('⚠️ 与WhatsApp断开连接');
          this.isReady = false;
          this._connecting = false;
          this._disconnectedAt = Date.now();
          this.connectionPhase = 'disconnected';
          this.stopKeepAlive();
          // 取消待执行的重连补拉
          if (this._reconnectBackfillTimer) {
            clearTimeout(this._reconnectBackfillTimer);
            this._reconnectBackfillTimer = null;
          }
        }
      }

      // 凭据更新
      if (events['creds.update']) {
        await this.saveCreds();
      }

      // 联系人更新 - 获取所有联系人信息
      if (events['contacts.set']) {
        const contacts = events['contacts.set'];
        console.log(`📞 联系人数据已更新，共 ${contacts.length} 个联系人`);

        // 从 contacts.set 事件中提取 notify/name 到 pushNameCache
        if (Array.isArray(contacts)) {
          for (const contact of contacts) {
            if (!contact) continue;
            const id = contact.id?._serialized || contact.id;
            const name = contact.notify || contact.name || contact.pushName || contact.pushname;
            if (id && name && !/^\d+$/.test(name)) {
              const existing = this.pushNameCache.get(id);
              if (existing !== name) {
                this.pushNameCache.set(id, name);
                trimMapToSize(this.pushNameCache, MAX_PUSH_NAME_CACHE_SIZE);
                this._pushNameDirty = true;
              }
            }
          }
        }

        // 如果store存在，数据会自动存储在store中
        // 如果store不存在，我们仍然需要处理contacts数据
        if (!this.store && contacts && Array.isArray(contacts)) {
          console.log('📞 Store不可用，但收到联系人数据，尝试保存到内部变量');
          // 为兼容性考虑，保存联系人数据到内部变量
          if (!this.internalContacts) {
            this.internalContacts = new Map();
          }

          for (const contact of contacts) {
            if (contact && contact.id) {
              const id = contact.id._serialized || contact.id;
              this.internalContacts.set(id, contact);
            }
          }
        }

        // 联系人更新后保存到本地缓存
        await this.saveContactsAndGroups();
      }

      // 联系人增量更新（对方修改显示名等）
      if (events['contacts.update']) {
        for (const contact of events['contacts.update']) {
          if (!contact) continue;
          const id = contact.id?._serialized || contact.id;
          const name = contact.notify || contact.name || contact.pushName || contact.pushname;
          if (id && name && !/^\d+$/.test(name)) {
            this.pushNameCache.set(id, name);
            trimMapToSize(this.pushNameCache, MAX_PUSH_NAME_CACHE_SIZE);
            this._pushNameDirty = true;
          }
          // 更新 internalContacts
          if (id && this.internalContacts) {
            const existing = this.internalContacts.get(id) || {};
            this.internalContacts.set(id, { ...existing, ...contact });
          }
        }
        if (this._pushNameDirty) {
          this._savePushNameCache().catch(e => console.warn('pushName 缓存保存失败:', e.message));
        }
      }

      // 消息接收 - 使用队列串行化处理
      if (events['messages.upsert']) {
        this._incomingMessageQueue = this._incomingMessageQueue.then(async () => {
          try {
            await this.handleIncomingMessage(events['messages.upsert']);
          } catch (error) {
            console.error('处理消息时出错', error.message);
            // 如果是XML解析错误，记录并继续
            if (error.message?.includes('xml-not-well-formed')) {
              console.warn('忽略XML解析错误，继续处理其他消息');
            }
          }
        }).catch(err => console.error('消息队列处理失败:', err));
      }

      // 消息编辑 - messages.update 事件包含编辑后的消息
      if (events['messages.update']) {
        this._incomingMessageQueue = this._incomingMessageQueue.then(async () => {
          try {
            await this.handleMessageUpdate(events['messages.update']);
          } catch (error) {
            console.error('处理编辑消息时出错', error.message);
          }
        }).catch(err => console.error('编辑消息队列处理失败:', err));
      }

      // 群组更新
      if (events['groups.update']) {
        try {
          await this.handleGroupUpdate(events['groups.update']);
          // 群组更新后保存到本地缓存
          await this.saveContactsAndGroups();
        } catch (error) {
          console.error('处理群组更新时出错', error.message);
        }
      }

      // 群组元数据更新
      if (events['group-metadata.update']) {
        console.log('📊 群组元数据更新');
      }

      // 添加对messaging-history.set事件的监听，用于获取历史消息和联系人
      if (events['messaging-history.set']) {
        console.log('📋 消息历史已设置');
        // 检查是否有联系人数据
        const historyContacts = events['messaging-history.set'].contacts;
        if (historyContacts && Array.isArray(historyContacts)) {
          console.log(`📞 从消息历史获取了 ${historyContacts.length} 个联系人`);
          // 将联系人数据保存到内部存储
          if (!this.internalContacts) {
            this.internalContacts = new Map();
          }

          for (const contact of historyContacts) {
            if (contact && contact.id) {
              const id = contact.id._serialized || contact.id;
              this.internalContacts.set(id, contact);
            }
          }
        }
      }
      } catch (error) {
        console.error('❌ 事件处理失败:', error);
      }
    });
  },

isConnected() {
    // 主要检查isReady 标志和socket 是否存在
    // ws.readyState 检查在新版本中可能不稳定
    return this.isReady && this.sock !== null;
  },

getConnectionStatus() {
    const connected = this.isConnected();
    const hasQR = Boolean(this.qrCode);
    const phase = connected
      ? 'ready_for_send'
      : (this._connecting
        ? (hasQR ? 'qr_ready' : 'connecting')
        : (hasQR ? 'qr_ready' : 'disconnected'));

    return {
      phase,
      connected,
      hasQR,
      isConnecting: this._connecting,
      isReady: this.isReady
    };
  },

startKeepAlive() {
    if (this.keepAliveInterval) {
      clearInterval(this.keepAliveInterval);
    }
    if (this.cacheRefreshInterval) {
      clearInterval(this.cacheRefreshInterval);
    }

    // 每30秒检查一次连接状态（保活机制）
    this.keepAliveInterval = setInterval(async () => {
      if (this.isConnected()) {
        try {
          // no-op: 连接正常
        } catch (error) {
          console.warn('保活检查失败', error.message);
        }
      }
    }, 30000);

    // 每5分钟自动保存联系人和群组到本地缓存
    this.cacheRefreshInterval = setInterval(async () => {
      if (this.isConnected()) {
        try {
          // 如果有待保存的数据，强制保存
          if (this._savePending) {
            this._lastSaveTime = 0; // 重置时间，强制保存
            await this.saveContactsAndGroups();
          }
        } catch (error) {
          console.warn('自动刷新缓存失败:', error.message);
        }
      }
    }, 5 * 60 * 1000); // 5分钟

    // 保活机制已启动
  },

stopKeepAlive() {
    if (this.keepAliveInterval) {
      clearInterval(this.keepAliveInterval);
      this.keepAliveInterval = null;
    }
    if (this.cacheRefreshInterval) {
      clearInterval(this.cacheRefreshInterval);
      this.cacheRefreshInterval = null;
    }
  },

_scheduleReconnectBackfill() {
    if (this._reconnectBackfillTimer) {
      clearTimeout(this._reconnectBackfillTimer);
      this._reconnectBackfillTimer = null;
    }
    console.log('ℹ️ 重连补扫已停用：自动打卡只处理 WhatsApp 实时群消息事件');
  },

async handleGroupUpdate(groups) {
    if (!groups || !Array.isArray(groups)) return;

    for (const group of groups) {
      const existingGroup = this.groupChats.get(group.id);
      if (existingGroup) {
        existingGroup.lastActivity = new Date();
        this.groupChats.set(group.id, existingGroup);
        trimMapToSize(this.groupChats, MAX_GROUP_CACHE_SIZE);
      }
    }
  },

getQRCode() {
    return this.qrCode;
  },

async resetConnection() {
    try {
      console.log('正在重置WhatsApp连接...');

      // 停止当前连接
      this.stopKeepAlive();
      this.isReady = false;

      // 删除认证文件
      const authDir = './whatsapp_auth';
      try {
        await fs.rm(authDir, { recursive: true, force: true });
        console.log('✅ 认证文件已删除');
      } catch (error) {
        console.warn('删除认证文件失败:', error.message);
      }

      // 重新连接
      await this.connect();

      return {
        success: true,
        message: '连接已重置，请扫描新二维码'
      };
    } catch (error) {
      console.error('重置连接失败:', error);
      return {
        success: false,
        error: error.message
      };
    }
  },

async reconnect() {
    console.log('🔄 开始重连..');
    this.isReady = false;

    try {
      // 干净地关闭现有连接
      if (this.sock) {
        try {
          // 先调用 end() 清理事件监听器和内部状态
          this.sock.end(undefined);
          // 再关闭 WebSocket
          this.sock.ws?.close();
        } catch (e) {
          console.warn('⚠️ 关闭旧连接时出错:', e.message);
        }
        this.sock = null;
      }

      // 等待一段时间让连接完全关闭
      await this.sleep(2000);

      // 重新创建连接
      await this.connect();

      // 等待连接稳定
      await this.sleep(3000);

      console.log('✅ 重连完成');
    } catch (error) {
      console.error('❌ 重连失败:', error.message);
      throw error;
    }
  },

sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
  };
}
