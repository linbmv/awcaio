import logger, {
  getCurrentTraceId,
  runWithTraceId,
  setLogLevel,
  setTraceId
} from './enhanced.js';

export { logger, getCurrentTraceId, runWithTraceId, setLogLevel, setTraceId };
export default logger;
