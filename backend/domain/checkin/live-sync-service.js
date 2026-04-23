import { EventEmitter } from 'node:events';
import { BusEvents, messageBus } from '../../messaging/message-bus.js';

function normalizeGroupIds(groupIds = [], fallbackGroupId = null) {
  const normalized = Array.isArray(groupIds)
    ? groupIds.map(groupId => String(groupId || '').trim()).filter(Boolean)
    : [];

  if (normalized.length > 0) {
    return [...new Set(normalized)];
  }

  const fallback = String(fallbackGroupId || '').trim();
  return fallback ? [fallback] : [];
}

class CheckinLiveSyncService {
  constructor() {
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(100);
    this.sequence = 0;
  }

  publish(payload = {}) {
    this.sequence += 1;
    const groupIds = normalizeGroupIds(payload.groupIds, payload.groupId);
    const event = {
      id: this.sequence,
      type: String(payload.type || 'checkin_sync').trim() || 'checkin_sync',
      scope: String(payload.scope || 'devotional_checkin').trim() || 'devotional_checkin',
      reason: String(payload.reason || 'unspecified').trim() || 'unspecified',
      groupId: groupIds[0] || null,
      groupIds,
      businessDate: payload.businessDate || null,
      userId: payload.userId != null ? String(payload.userId) : null,
      userName: payload.userName || null,
      recordId: payload.recordId != null ? String(payload.recordId) : null,
      source: payload.source || null,
      saved: Number.isFinite(Number(payload.saved)) ? Number(payload.saved) : 0,
      skipped: Number.isFinite(Number(payload.skipped)) ? Number(payload.skipped) : 0,
      timestamp: Date.now(),
      ...payload,
    };

    event.groupIds = groupIds;
    event.groupId = groupIds[0] || null;
    event.id = this.sequence;
    event.timestamp = Number.isFinite(Number(event.timestamp)) ? Number(event.timestamp) : Date.now();

    this.emitter.emit('sync', event);
    return event;
  }

  subscribe(listener) {
    if (typeof listener !== 'function') {
      return () => {};
    }

    this.emitter.on('sync', listener);
    return () => {
      this.emitter.off('sync', listener);
    };
  }

  resetForTests() {
    this.sequence = 0;
    this.emitter.removeAllListeners('sync');
  }
}

export const checkinLiveSyncService = new CheckinLiveSyncService();

let bridgeInitialized = false;

function ensureMessageBusBridge() {
  if (bridgeInitialized) return;
  bridgeInitialized = true;

  messageBus.on(BusEvents.CHECKIN_DETECTED, (payload = {}) => {
    checkinLiveSyncService.publish({
      type: 'checkin_detected',
      scope: 'devotional_checkin',
      reason: 'message_processed',
      source: payload?.source || 'message_bus',
      groupId: payload?.chatId || null,
      groupIds: payload?.chatId ? [payload.chatId] : [],
      userName: payload?.userName || null,
      saved: payload?.saved || 0,
      skipped: payload?.skipped || 0,
    });
  });
}

ensureMessageBusBridge();

export function publishCheckinLiveSync(payload = {}) {
  return checkinLiveSyncService.publish(payload);
}

export function subscribeCheckinLiveSync(listener) {
  return checkinLiveSyncService.subscribe(listener);
}

export function __resetCheckinLiveSyncServiceForTests() {
  checkinLiveSyncService.resetForTests();
}

export default checkinLiveSyncService;
