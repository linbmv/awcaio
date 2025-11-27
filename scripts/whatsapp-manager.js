#!/usr/bin/env node
// WhatsApp服务管理脚本 - 用于处理频率限制和连接问题

const { spawn } = require('child_process');
const fs = require('fs').promises;
const path = require('path');

class WhatsAppManager {
  constructor() {
    this.statusFile = './data/whatsapp-status.json';
    this.logFile = './logs/whatsapp-manager.log';
  }

  // 记录日志
  async log(message) {
    const timestamp = new Date().toISOString();
    const logMessage = `[${timestamp}] ${message}\n`;
    console.log(message);

    try {
      await fs.mkdir('logs', { recursive: true });
      await fs.appendFile(this.logFile, logMessage);
    } catch (error) {
      console.warn('写入日志失败:', error.message);
    }
  }

  // 读取状态
  async readStatus() {
    try {
      const data = await fs.readFile(this.statusFile, 'utf8');
      return JSON.parse(data);
    } catch (error) {
      return {
        lastRestart: null,
        restartCount: 0,
        disabledUntil: null,
        rateLimitHits: 0
      };
    }
  }

  // 写入状态
  async writeStatus(status) {
    try {
      await fs.mkdir('data', { recursive: true });
      await fs.writeFile(this.statusFile, JSON.stringify(status, null, 2));
    } catch (error) {
      console.warn('写入状态失败:', error.message);
    }
  }

  // 检查是否需要重启WhatsApp服务
  async shouldRestart() {
    const status = await this.readStatus();
    const now = Date.now();

    // 如果被禁用，检查是否到了重新启用的时间
    if (status.disabledUntil && now < status.disabledUntil) {
      const remainingMinutes = Math.ceil((status.disabledUntil - now) / 60000);
      await this.log(`WhatsApp服务已禁用，${remainingMinutes}分钟后重新启用`);
      return false;
    }

    // 如果在过去1小时内重启超过5次，禁用30分钟
    const oneHourAgo = now - 3600000;
    if (status.lastRestart && status.lastRestart > oneHourAgo && status.restartCount >= 5) {
      status.disabledUntil = now + 1800000; // 30分钟
      status.restartCount = 0;
      await this.writeStatus(status);
      await this.log('达到重启次数限制，禁用WhatsApp服务30分钟');
      return false;
    }

    return true;
  }

  // 获取服务器进程PID
  async getServerPid() {
    try {
      const { execSync } = require('child_process');
      const output = execSync('netstat -ano | findstr :3001', { encoding: 'utf8' });
      const lines = output.split('\n').filter(line => line.includes('LISTENING'));
      if (lines.length > 0) {
        const pid = lines[0].trim().split(/\s+/).pop();
        return pid;
      }
    } catch (error) {
      await this.log(`获取服务器PID失败: ${error.message}`);
    }
    return null;
  }

  // 重启WhatsApp服务
  async restartWhatsApp() {
    const status = await this.readStatus();
    const now = Date.now();

    await this.log('开始重启WhatsApp服务...');

    // 更新重启状态
    const oneHourAgo = now - 3600000;
    if (status.lastRestart && status.lastRestart > oneHourAgo) {
      status.restartCount++;
    } else {
      status.restartCount = 1;
    }
    status.lastRestart = now;
    await this.writeStatus(status);

    return new Promise(async (resolve, reject) => {
      // 获取服务器进程PID
      const serverPid = await this.getServerPid();

      if (!serverPid) {
        await this.log('未找到运行中的服务器进程，直接启动新进程');
        this.startServer(resolve, reject);
        return;
      }

      await this.log(`找到服务器进程 PID: ${serverPid}`);

      // 只杀死特定PID的进程
      const killProcess = spawn('taskkill', ['/f', '/pid', serverPid], { shell: true });

      killProcess.on('close', async (code) => {
        await this.log(`进程已终止，退出码: ${code}`);
        setTimeout(() => {
          this.startServer(resolve, reject);
        }, 3000); // 等待3秒后启动
      });

      killProcess.on('error', async (error) => {
        await this.log(`杀死进程失败: ${error.message}`);
        reject(error);
      });
    });
  }

  // 启动服务器
  startServer(resolve, reject) {
    const startProcess = spawn('node', ['server.js'], {
      cwd: process.cwd(),
      shell: true,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, PORT: '3001' }
    });

    startProcess.on('error', async (error) => {
      await this.log(`服务器启动错误: ${error.message}`);
      reject(error);
    });

    startProcess.unref();

    // 等待5秒后检查服务是否启动成功
    setTimeout(async () => {
      const newPid = await this.getServerPid();
      if (newPid) {
        await this.log(`服务器重启成功，新PID: ${newPid}`);
        resolve(true);
      } else {
        await this.log('服务器启动失败，未检测到监听端口');
        reject(new Error('服务器启动失败'));
      }
    }, 5000);
  }

  // 检查WhatsApp服务健康状态
  async checkHealth() {
    try {
      const response = await fetch('http://localhost:3001/api/health');
      const data = await response.json();

      if (data.whatsapp && data.whatsapp.connected) {
        await this.log('WhatsApp服务健康检查通过');
        return true;
      } else {
        await this.log('WhatsApp服务未连接，准备重启...');
        return false;
      }
    } catch (error) {
      await this.log(`健康检查失败: ${error.message}`);
      return false;
    }
  }

  // 主控制循环
  async run() {
    await this.log('WhatsApp管理器启动');

    while (true) {
      try {
        // 检查是否应该重启
        if (await this.shouldRestart()) {
          // 检查健康状态
          const isHealthy = await this.checkHealth();

          if (!isHealthy) {
            await this.restartWhatsApp();
          }
        }

        // 每5分钟检查一次
        await new Promise(resolve => setTimeout(resolve, 300000));
      } catch (error) {
        await this.log(`管理器错误: ${error.message}`);
        await new Promise(resolve => setTimeout(resolve, 60000)); // 出错后等待1分钟
      }
    }
  }
}

// 启动管理器
const manager = new WhatsAppManager();
manager.run().catch(error => {
  console.error('WhatsApp管理器启动失败:', error);
  process.exit(1);
});