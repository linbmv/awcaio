export function createDeliveryControllerMethods(dependencies) {
  const {
    refreshConnectionActivity,
    createDeliveryError,
    assertValidSendOptions,
    createQueueDeadlineError,
    createConfirmedNotSentError,
    waitForOperationUntilDeadline,
    isSendTimeoutError,
    isRetryableSendConnectionError,
    waitForSendResult,
    scheduleDeadline,
  } = dependencies;

  return {
_runQueueSafely() {
    void this.processQueue().catch(error => {
      console.error('❌ 消息发送队列处理异常:', error?.message || String(error));
    });
  },

_clearQueueTaskDeadline(task) {
    if (typeof task?.cancelDeadline === 'function') {
      task.cancelDeadline();
      task.cancelDeadline = null;
    }
  },

_settleQueueTask(task, outcome, value) {
    if (!task || task.settled) return false;
    task.settled = true;
    task.state = 'settled';
    this._clearQueueTaskDeadline(task);
    task[outcome](value);
    return true;
  },

_expireQueuedTask(task) {
    if (!task || task.state !== 'queued' || task.settled) return false;
    const queueIndex = this.sendQueue.indexOf(task);
    if (queueIndex === -1) return false;

    this.sendQueue.splice(queueIndex, 1);
    return this._settleQueueTask(task, 'reject', createQueueDeadlineError());
  },

async processQueue() {
    if (this.isProcessingQueue || this.sendQueue.length === 0) return;

    this.isProcessingQueue = true;
    try {
      while (this.sendQueue.length > 0) {
        const task = this.sendQueue.shift();
        if (!task || task.state !== 'queued' || task.settled) continue;

        task.state = 'processing';
        this._clearQueueTaskDeadline(task);
        const remainingBudgetMs = task.deadlineAt - Date.now();
        if (remainingBudgetMs <= 0) {
          this._settleQueueTask(task, 'reject', createQueueDeadlineError());
          continue;
        }

        try {
          const result = task.mediaContent
            ? await this._sendMediaDirect(
              task.to,
              task.mediaContent,
              task.maxRetries,
              remainingBudgetMs,
            )
            : await this._sendMessageDirect(
              task.to,
              task.message,
              task.maxRetries,
              remainingBudgetMs,
              task.mentionedJids,
            );
          this._settleQueueTask(task, 'resolve', result);
        } catch (error) {
          // 当前任务必须保持原始拒绝语义，不能因队列恢复而吞错。
          this._settleQueueTask(task, 'reject', error);
        }

        try {
          await this.sleep(2000 + Math.random() * 1000); // 限速：2-3秒
        } catch (error) {
          // sleep 理论上不会拒绝；若被取消或实现异常，记录后继续处理后续任务。
          console.error('❌ 消息发送队列限速等待失败，继续处理后续任务:', error?.message || String(error));
        }
      }
    } finally {
      this.isProcessingQueue = false;
      if (this.sendQueue.length > 0) {
        // 防止 finally 与新入队任务交错后留下无人处理的任务。
        queueMicrotask(() => this._runQueueSafely());
      }
    }
  },

async sendMessage(to, message, maxRetries = 3, timeoutMs = 60000, mentionedJids = []) {
    assertValidSendOptions(maxRetries, timeoutMs);
    if (!this.isConnected()) {
      throw createConfirmedNotSentError(
        'WHATSAPP_NOT_CONNECTED',
        'WhatsApp未连接，请先调用ensureConnected()',
      );
    }

    return new Promise((resolve, reject) => {
      if (this.sendQueue.length >= this.maxSendQueueSize) {
        return reject(createConfirmedNotSentError(
          'SEND_QUEUE_FULL',
          `发送队列已满（上限 ${this.maxSendQueueSize}），请稍后重试`,
        ));
      }

      const task = {
        to,
        message,
        maxRetries,
        timeoutMs,
        mentionedJids,
        resolve,
        reject,
        deadlineAt: Date.now() + timeoutMs,
        cancelDeadline: null,
        state: 'queued',
        settled: false,
      };
      this.sendQueue.push(task);
      task.cancelDeadline = scheduleDeadline(task.deadlineAt, () => {
        this._expireQueuedTask(task);
      });
      this._runQueueSafely();
    });
  },

async sendMediaMessage(to, mediaContent, maxRetries = 3, timeoutMs = 180000) {
    assertValidSendOptions(maxRetries, timeoutMs);
    if (!this.isConnected()) {
      throw createConfirmedNotSentError(
        'WHATSAPP_NOT_CONNECTED',
        'WhatsApp未连接，请先调用ensureConnected()',
      );
    }
    const hasDocument = Buffer.isBuffer(mediaContent?.document);
    const hasAudio = Buffer.isBuffer(mediaContent?.audio);
    if (hasDocument === hasAudio) {
      throw createConfirmedNotSentError(
        'INVALID_MEDIA_CONTENT',
        '媒体内容必须且只能包含 document 或 audio Buffer',
      );
    }

    return new Promise((resolve, reject) => {
      if (this.sendQueue.length >= this.maxSendQueueSize) {
        return reject(createConfirmedNotSentError(
          'SEND_QUEUE_FULL',
          `发送队列已满（上限 ${this.maxSendQueueSize}），请稍后重试`,
        ));
      }

      const task = {
        to,
        mediaContent,
        maxRetries,
        timeoutMs,
        mentionedJids: [],
        resolve,
        reject,
        deadlineAt: Date.now() + timeoutMs,
        cancelDeadline: null,
        state: 'queued',
        settled: false,
      };
      this.sendQueue.push(task);
      task.cancelDeadline = scheduleDeadline(task.deadlineAt, () => {
        this._expireQueuedTask(task);
      });
      this._runQueueSafely();
    });
  },

async _sendMessageDirect(to, message, maxRetries = 3, timeoutMs = 60000, mentionedJids = []) {
    const messageOptions = { text: this.encodeMessage(message) };
    if (mentionedJids && mentionedJids.length > 0) {
      messageOptions.mentions = mentionedJids;
    }
    return this._sendDirect(to, messageOptions, maxRetries, timeoutMs);
  },

async _sendMediaDirect(to, mediaContent, maxRetries = 3, timeoutMs = 180000) {
    return this._sendDirect(to, mediaContent, maxRetries, timeoutMs);
  },

async _sendDirect(to, messageOptions, maxRetries = 3, timeoutMs = 60000) {
    assertValidSendOptions(maxRetries, timeoutMs);
    if (!this.isConnected()) {
      throw createConfirmedNotSentError('WHATSAPP_NOT_CONNECTED', 'WhatsApp未连接');
    }

    const deadlineAt = Date.now() + timeoutMs;

    // LID 与传统 JID 都是合法 WhatsApp 身份。这里只做同域规范化，
    // 禁止根据可能过期的映射跨域替换为另一身份，以免误投。
    const formattedNumber = this.formatPhoneNumber(to);

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      let sendCallFailedSynchronously = false;
      try {
        const remainingBudgetMs = deadlineAt - Date.now();
        if (remainingBudgetMs <= 0) {
          throw createQueueDeadlineError('消息在调用底层发送前已超过发送截止时间');
        }

        let sendPromise;
        try {
          sendPromise = this.sock.sendMessage(formattedNumber, messageOptions);
        } catch (error) {
          // 尚未取得 Promise，底层发送流程没有开始；只有这种同步失败可证明未投递。
          sendCallFailedSynchronously = true;
          throw error;
        }
        const result = await waitForSendResult(sendPromise, remainingBudgetMs);

        if (typeof result?.key?.id !== 'string' || !result.key.id.trim()) {
          throw createDeliveryError(
            'DELIVERY_NOT_CONFIRMED',
            'WhatsApp 未返回有效消息 key.id，无法确认投递成功',
            'unconfirmed',
          );
        }

        console.log(`✅ 消息发送成功`);
        refreshConnectionActivity('send-message-direct');
        return result;
      } catch (error) {
        console.error(`❌ 发送消息失败(尝试 ${attempt}/${maxRetries}):`, error?.message || String(error));

        if (
          error?.code === 'DELIVERY_STATUS_UNKNOWN'
          || error?.code === 'DELIVERY_NOT_CONFIRMED'
          || error?.code === 'SEND_QUEUE_DEADLINE_EXCEEDED'
        ) {
          throw error;
        }

        // 底层或第三方超时同样意味着投递状态未知，不允许自动重试。
        if (isSendTimeoutError(error)) {
          const unknownError = createDeliveryError(
            'DELIVERY_STATUS_UNKNOWN',
            error?.message || 'WhatsApp 投递状态未知',
            'unknown',
          );
          unknownError.cause = error;
          throw unknownError;
        }

        const retryableConnectionError = isRetryableSendConnectionError(error);
        const confirmedNotSent = sendCallFailedSynchronously ||
          error?.deliveryStatus === 'not_sent' ||
          error?.safeToRetry === true;

        if (retryableConnectionError && !confirmedNotSent) {
          const unknownError = createDeliveryError(
            'DELIVERY_STATUS_UNKNOWN',
            'WhatsApp 连接在等待投递确认时中断，实际投递状态未知',
            'unknown',
          );
          unknownError.cause = error;
          throw unknownError;
        }

        if (!retryableConnectionError || attempt === maxRetries) {
          throw error;
        }

        console.log('🔄 检测到可恢复连接问题，尝试重连..');
        this.isReady = false;

        try {
          await waitForOperationUntilDeadline(
            () => this.reconnect(),
            deadlineAt,
            () => createQueueDeadlineError('消息在重连完成前已超过发送截止时间'),
          );
          console.log('✅ 重连成功');
        } catch (reconnectError) {
          console.error('❌ 重连失败:', reconnectError?.message || String(reconnectError));
          if (reconnectError?.code === 'SEND_QUEUE_DEADLINE_EXCEEDED') {
            throw reconnectError;
          }
          throw error;
        }

        // 等待一段时间后重试
        if (attempt < maxRetries) {
          const delayMs = 2000 * attempt; // 指数退避
          console.log(`⌛ 等待 ${delayMs}ms 后重试..`);
          await waitForOperationUntilDeadline(
            () => this.sleep(delayMs),
            deadlineAt,
            () => createQueueDeadlineError('消息在重试等待期间已超过发送截止时间'),
          );
        }
      }
    }

    throw new Error(`消息发送失败，已重试${maxRetries} 次`);
  }
  };
}
