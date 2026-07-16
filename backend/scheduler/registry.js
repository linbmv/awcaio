import cron from 'node-cron';
import { cronJobCounter, cronJobLastSuccessTimestamp } from '../observability/metrics/prometheus.js';

const RESULT_STATUSES = new Set(['success', 'partial', 'failed', 'busy']);

function createEmptyCounts() {
  return { total: 0, success: 0, partial: 0, failed: 0, busy: 0 };
}

export class SchedulerRegistry {
  constructor() {
    this.tasks = new Map();
  }

  buildResult(id, status, overrides = {}) {
    return {
      success: status === 'success',
      status,
      jobId: id,
      summary: { total: 0, succeeded: 0, failed: 0 },
      results: [],
      ...overrides,
    };
  }

  normalizeResult(id, result) {
    if (!result || typeof result !== 'object') {
      return this.buildResult(id, 'success');
    }

    const status = RESULT_STATUSES.has(result.status)
      ? result.status
      : result.success === false
        ? 'failed'
        : 'success';
    const summary = result.summary && typeof result.summary === 'object'
      ? {
          total: Number(result.summary.total) || 0,
          succeeded: Number(result.summary.succeeded) || 0,
          failed: Number(result.summary.failed) || 0,
        }
      : { total: 0, succeeded: 0, failed: 0 };

    return {
      ...result,
      success: status === 'success',
      status,
      jobId: result.jobId || id,
      summary,
      results: Array.isArray(result.results) ? result.results : [],
    };
  }

  recordMetrics(task, status) {
    const metricStatus = status === 'failed' ? 'failure' : status;
    try {
      cronJobCounter.inc({ job: task.id, status: metricStatus });
      if (status === 'success') {
        cronJobLastSuccessTimestamp.set({ job: task.id }, Date.now() / 1000);
      }
    } catch (error) {
      console.error(`调度任务指标记录失败 (${task.id}):`, error?.message || String(error));
    }
  }

  recordResult(task, result) {
    const now = new Date().toISOString();
    const status = result.status;
    task.lastResult = result;
    task.counts.total += 1;
    task.counts[status] += 1;

    if (status === 'success') {
      task.lastSuccessAt = now;
      task.lastError = null;
    } else if (status === 'partial' || status === 'failed') {
      task.lastFailureAt = now;
      task.lastError = result.error || result.code || '任务执行失败';
    }

    this.recordMetrics(task, status);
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

    const previousCounts = existing?.counts || createEmptyCounts();

    const task = {
      id,
      name: name || id,
      cron: cronTime,
      timezone,
      enabled,
      status: enabled ? 'scheduled' : 'disabled',
      lastRunAt: existing?.lastRunAt || null,
      lastSuccessAt: existing?.lastSuccessAt || null,
      lastFailureAt: existing?.lastFailureAt || null,
      lastError: existing?.lastError || null,
      lastResult: existing?.lastResult || null,
      counts: { ...createEmptyCounts(), ...previousCounts },
      running: false,
      handler,
      run: null,
      job: null,
    };

    const wrappedHandler = async () => {
      if (task.running) {
        const busyResult = this.buildResult(id, 'busy', {
          code: 'JOB_BUSY',
          error: '任务正在执行中',
        });
        this.recordResult(task, busyResult);
        return busyResult;
      }
      task.running = true;
      task.lastRunAt = new Date().toISOString();

      try {
        const result = this.normalizeResult(id, await handler());
        this.recordResult(task, result);
        return result;
      } catch (error) {
        const errorMessage = error?.message || String(error);
        const failedResult = this.buildResult(id, 'failed', {
          code: error?.code || 'TASK_HANDLER_FAILED',
          error: errorMessage,
        });
        this.recordResult(task, failedResult);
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

  async runTask(id) {
    const task = this.tasks.get(id);
    if (!task) {
      const error = new Error(`找不到调度任务: ${id}`);
      error.code = 'TASK_NOT_FOUND';
      throw error;
    }
    return task.run();
  }

  stopTask(id) {
    const task = this.tasks.get(id);
    if (!task) return false;
    task.job?.stop();
    task.enabled = false;
    task.status = 'disabled';
    return true;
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
      lastFailureAt: task.lastFailureAt,
      lastError: task.lastError,
      lastResult: task.lastResult
        ? {
            ...task.lastResult,
            summary: { ...task.lastResult.summary },
            results: task.lastResult.results.map(result => ({ ...result })),
          }
        : null,
      counts: { ...task.counts },
    };
  }
}

export const schedulerRegistry = new SchedulerRegistry();
export default schedulerRegistry;
