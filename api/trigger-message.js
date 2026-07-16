import logger from '../backend/observability/logger/enhanced.js';
import { registry } from '../backend/service-registry.js';
import {
  buildTriggerFailureResult,
  normalizeTriggerResult,
  sendTriggerResponse,
  triggerErrorToResult,
} from './_lib/scheduler-trigger-response.js';

export default async (req, res) => {
  const { method } = req;

  if (method !== 'POST') {
    return res.status(405).json({ error: '方法不允许' });
  }

  const id = typeof req.query?.id === 'string' ? req.query.id.trim() : '';
  if (!id) {
    return sendTriggerResponse(
      res,
      buildTriggerFailureResult(null, 'MISSING_JOB_ID', '缺少任务ID'),
    );
  }

  const scheduler = registry.get('messageScheduler');
  if (!scheduler || typeof scheduler.triggerJob !== 'function') {
    return sendTriggerResponse(
      res,
      buildTriggerFailureResult(id, 'SCHEDULER_UNAVAILABLE', '调度器未初始化'),
    );
  }

  try {
    const result = normalizeTriggerResult(await scheduler.triggerJob(id), id);
    return sendTriggerResponse(res, result);
  } catch (error) {
    logger.error('触发消息失败:', {
      jobId: id,
      error: error?.message || String(error),
    });
    return sendTriggerResponse(res, triggerErrorToResult(error, id));
  }
};
