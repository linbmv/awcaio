// backend/middleware/rate-limit.js
// 轻量内存速率限制,按 IP 计数,支持多窗口

const nowMs = () => Date.now();

function hit(store, windowMs) {
  const cutoff = nowMs() - windowMs;
  return store.filter(ts => ts > cutoff);
}

function calcRetryAfter(stamps, windowMs, max) {
  if (stamps.length < max) return 0;
  const sorted = [...stamps].sort((a, b) => a - b);
  const oldest = sorted[sorted.length - max];
  const retryMs = windowMs - (nowMs() - oldest);
  return retryMs > 0 ? retryMs : 0;
}

export function buildLoginRateLimiter(config = {}) {
  const windows = config.windows || [
    { windowMs: 60 * 1000, max: 5 },
    { windowMs: 60 * 60 * 1000, max: 20 }
  ];

  const buckets = windows.map(() => new Map());

  return function loginRateLimiter(req, res, next) {
    const ip = req.ip || req.connection?.remoteAddress || 'unknown';
    const now = nowMs();

    let blocked = false;
    let retryAfterMs = 0;

    windows.forEach((win, idx) => {
      const bucket = buckets[idx];
      const history = bucket.get(ip) || [];
      const recent = hit(history, win.windowMs);
      recent.push(now);
      bucket.set(ip, recent);

      if (recent.length > win.max) {
        blocked = true;
        retryAfterMs = Math.max(retryAfterMs, calcRetryAfter(recent, win.windowMs, win.max));
      }
    });

    if (blocked) {
      const retryAfter = Math.ceil(retryAfterMs / 1000);
      res.setHeader('Retry-After', retryAfter);
      return res.status(429).json({
        error: '登录过于频繁，请稍后再试',
        retryAfterSeconds: retryAfter
      });
    }

    next();
  };
}
