const STATUS_STARTING = 'starting';
const STATUS_READY = 'ready';
const STATUS_FAILED = 'failed';
const API_PREFIX = '/api/';
const READY_PATH = '/api/ready';
const SERVICE_NOT_READY = 'SERVICE_NOT_READY';

function buildSnapshot(status, startedAt, updatedAt, error = null) {
  return { status, startedAt, updatedAt, error };
}

function serializeError(error) {
  if (!error) return null;
  return {
    message: error instanceof Error ? error.message : String(error),
    code: error?.code
  };
}

export function createReadinessState(now = () => new Date().toISOString()) {
  const startedAt = now();
  let snapshot = buildSnapshot(STATUS_STARTING, startedAt, startedAt);

  return {
    isReady: () => snapshot.status === STATUS_READY,
    markReady() {
      snapshot = buildSnapshot(STATUS_READY, startedAt, now());
    },
    markFailed(error) {
      snapshot = buildSnapshot(STATUS_FAILED, startedAt, now(), serializeError(error));
    },
    snapshot: () => ({ ...snapshot })
  };
}

export function readinessEndpoint(readinessState) {
  return (_req, res) => {
    const snapshot = readinessState.snapshot();
    res.status(readinessState.isReady() ? 200 : 503).json(snapshot);
  };
}

export function readinessGate(readinessState, options = {}) {
  const apiPrefix = options.apiPrefix || API_PREFIX;
  const allowPaths = new Set(options.allowPaths || [READY_PATH]);

  return (req, res, next) => {
    if (!req.path.startsWith(apiPrefix) || allowPaths.has(req.path)) return next();
    if (readinessState.isReady()) return next();

    return res.status(503).json({
      error: '服务正在启动，请稍后重试',
      code: SERVICE_NOT_READY,
      readiness: readinessState.snapshot()
    });
  };
}
