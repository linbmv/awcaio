import { randomUUID } from 'crypto';
import path from 'path';
import {
  DATA_DIR,
  fsSync,
  readJSONIfMissing,
  writeJSON,
} from './_shared.js';
import { updateJSON } from '../data-store.js';
import { normalizeReadingStateEvent } from '../domain/checkin/reading-state-event-model.js';

const EVENTS_FILE = path.join(DATA_DIR, 'reading-state-events.json');

function sortEvents(events = []) {
  return [...events].sort((left, right) => {
    const leftTimestamp = Number(left?.timestamp || 0);
    const rightTimestamp = Number(right?.timestamp || 0);
    if (leftTimestamp !== rightTimestamp) {
      return leftTimestamp - rightTimestamp;
    }
    return String(left?.id || '').localeCompare(String(right?.id || ''));
  });
}

async function readEvents() {
  const raw = await readJSONIfMissing(EVENTS_FILE, []);
  const normalized = Array.isArray(raw)
    ? raw.map(event => normalizeReadingStateEvent(event)).filter(Boolean)
    : [];

  if (!fsSync.existsSync(EVENTS_FILE)) {
    await writeJSON(EVENTS_FILE, normalized);
  }
  return sortEvents(normalized);
}

export async function listReadingStateEvents(filters = {}) {
  const events = await readEvents();
  return events.filter(event => {
    if (filters.userId && String(event.userId) !== String(filters.userId)) return false;
    if (filters.final === true && event.final !== true) return false;
    if (filters.businessDate && String(event.businessDate || '') !== String(filters.businessDate)) return false;
    if (filters.fromTimestamp && Number(event.timestamp || 0) < Number(filters.fromTimestamp)) return false;
    if (filters.toTimestamp && Number(event.timestamp || 0) > Number(filters.toTimestamp)) return false;
    return true;
  });
}

export async function appendReadingStateEvent(event = {}, config = {}) {
  const nextEvent = normalizeReadingStateEvent({
    id: event?.id || randomUUID(),
    timestamp: event?.timestamp || Date.now(),
    createdAt: event?.createdAt || new Date().toISOString(),
    final: true,
    ...event,
  }, config);

  if (!nextEvent) {
    throw new Error('invalid_reading_state_event');
  }

  // 使用 updateJSON 将「读取-修改-写入」合并进单一串行队列，
  // 避免并发 append 时后写覆盖先写导致裁定事件丢失。
  await updateJSON(EVENTS_FILE, (raw) => {
    const current = Array.isArray(raw)
      ? raw.map(event => normalizeReadingStateEvent(event)).filter(Boolean)
      : [];

    // 如果新事件是 final，将同一用户、同一业务日期的旧 final 事件标记为非 final
    if (nextEvent.final && nextEvent.userId && nextEvent.businessDate) {
      for (const existingEvent of current) {
        if (
          existingEvent.final &&
          existingEvent.userId === nextEvent.userId &&
          existingEvent.businessDate === nextEvent.businessDate &&
          existingEvent.id !== nextEvent.id
        ) {
          existingEvent.final = false;
        }
      }
    }

    current.push(nextEvent);
    return sortEvents(current);
  }, { defaultValue: [] });

  return nextEvent;
}

export default {
  listReadingStateEvents,
  appendReadingStateEvent,
};
