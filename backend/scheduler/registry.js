import cron from 'node-cron';
import { cronJobCounter, cronJobLastSuccessTimestamp } from '../observability/metrics/prometheus.js';

class SchedulerRegistry {
  constructor() {
    this.tasks = new Map();
  }

  registerCron({ id, name, cronTime, timezone = 'Asia/Shanghai', enabled = true, handler }) {
    if (!id || typeof id !== 'string') {
      throw new Error('任务注册失败：id 必须是非空字符串');
    }
    if (typeof handler !== 'function') {
      throw new Error(`任务注册失败：${id} 缺少 handler`);
    }
    if (!cron.validate(cronTime)) {
      throw new Error(`任务注册失败：${id} 的 cron 表达式无效 (${cronTime})`);
    }

    const existing = this.tasks.get(id);
    if (existing?.job) {
      existing.job.stop();
    }

    const task = {
      id,
      name: name || id,
      cron: cronTime,
      timezone,
      enabled,
      status: enabled ? 'scheduled' : 'disabled',
      lastRunAt: null,
      lastSuccessAt: null,
      lastError: null,
      running: false,
      handler,
      run: null,
      job: null,
    };

    const wrappedHandler = async () => {
      if (task.running) return;
      task.running = true;
      task.lastRunAt = new Date().toISOString();
      task.lastError = null;

      try {
        await handler();
        task.lastSuccessAt = new Date().toISOString();
        cronJobCounter.inc({ job: id, status: 'success' });
        cronJobLastSuccessTimestamp.set({ job: id }, Date.now() / 1000);
      } catch (error) {
        task.lastError = error?.message || String(error);
        cronJobCounter.inc({ job: id, status: 'failure' });
        throw error;
      } finally {
        task.running = false;
      }
    };

    task.run = wrappedHandler;
    // node-cron v4：schedule() 创建后即自动启动，且不再支持 v3 的 `scheduled` 选项。
    // 因此对 enabled=false 的任务需在创建后显式 stop()，以保持"注册但不运行"的语义。
    task.job = cron.schedule(cronTime, wrappedHandler, {
      timezone,
    });
    if (!enabled) {
      task.job.stop();
    }

    this.tasks.set(id, task);
    return this.getTask(id);
  }

  startTask(id) {
    const task = this.tasks.get(id);
    if (!task) return false;
    task.job?.start();
    task.enabled = true;
    task.status = 'scheduled';
    return true;
  }

  stopTask(id) {
    const task = this.tasks.get(id);
    if (!task) return false;
    task.job?.stop();
    task.enabled = false;
    task.status = 'disabled';
    return true;
  }

  async runTaskNow(id) {
    const task = this.tasks.get(id);
    if (!task) throw new Error(`任务不存在: ${id}`);
    if (typeof task.run !== 'function') {
      throw new Error(`任务不可执行: ${id}`);
    }
    await task.run();
    return this.getTask(id);
  }

  getTask(id) {
    const task = this.tasks.get(id);
    if (!task) return null;
    return {
      id: task.id,
      name: task.name,
      cron: task.cron,
      timezone: task.timezone,
      enabled: task.enabled,
      status: task.status,
      running: task.running,
      lastRunAt: task.lastRunAt,
      lastSuccessAt: task.lastSuccessAt,
      lastError: task.lastError,
    };
  }

  listTasks() {
    return Array.from(this.tasks.keys()).map(id => this.getTask(id));
  }

  stopAll() {
    for (const task of this.tasks.values()) {
      task.job?.stop();
      task.enabled = false;
      task.status = 'disabled';
    }
  }
}

export const schedulerRegistry = new SchedulerRegistry();
export default schedulerRegistry;
