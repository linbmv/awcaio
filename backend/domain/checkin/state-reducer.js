// 兼容旧导入名：实际规则集中在 checkin-state-engine.js。
import { applyCheckinRecordToCard } from './checkin-state-engine.js';

export function applyCheckinEvent(user, event = {}, config = {}) {
  return applyCheckinRecordToCard(user, event, config);
}

export default {
  applyCheckinEvent
};
