// backend/observability/logger/index.js
import logger, { setLogLevel, getCurrentTraceId, setTraceId } from './enhanced.js';
export { logger, setLogLevel, getCurrentTraceId, setTraceId };
export default logger;