// backend/observability/metrics/http-middleware.js
import { performance } from 'perf_hooks';
import { httpRequestCounter, httpRequestDuration } from './prometheus.js';

export function prometheusHttpMetrics(req, res, next) {
  const start = performance.now();

  res.on('finish', () => {
    const duration = (performance.now() - start) / 1000;
    const path = req.route?.path || req.path;

    httpRequestCounter.inc({
      method: req.method,
      path,
      status: res.statusCode
    });

    httpRequestDuration.observe(
      { method: req.method, path, status: res.statusCode },
      duration
    );
  });

  next();
}