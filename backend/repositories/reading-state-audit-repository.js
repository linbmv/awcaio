import { randomUUID } from 'crypto';
import path from 'path';
import {
  DATA_DIR,
  readJSONIfMissing,
  writeJSON,
} from './_shared.js';

const AUDIT_FILE = path.join(DATA_DIR, 'reading-state-audit-log.json');

function sortAuditEntries(entries = []) {
  return [...entries].sort((left, right) => {
    const leftTimestamp = Number(left?.timestamp || 0);
    const rightTimestamp = Number(right?.timestamp || 0);
    if (leftTimestamp !== rightTimestamp) {
      return rightTimestamp - leftTimestamp;
    }
    return String(right?.id || '').localeCompare(String(left?.id || ''));
  });
}

export async function listReadingStateAuditEntries(filters = {}) {
  const entries = await readJSONIfMissing(AUDIT_FILE, []);
  return sortAuditEntries(Array.isArray(entries) ? entries : []).filter(entry => {
    if (filters.userId && String(entry?.userId || '') !== String(filters.userId)) return false;
    if (filters.action && String(entry?.action || '') !== String(filters.action)) return false;
    if (filters.source && String(entry?.source || '') !== String(filters.source)) return false;
    return true;
  });
}

export async function appendReadingStateAuditEntry(entry = {}) {
  const current = await listReadingStateAuditEntries();
  const nextEntry = {
    id: entry?.id || randomUUID(),
    timestamp: Number(entry?.timestamp || Date.now()),
    createdAt: entry?.createdAt || new Date().toISOString(),
    ...entry,
  };
  current.unshift(nextEntry);
  await writeJSON(AUDIT_FILE, current.slice(0, 5000));
  return nextEntry;
}

export default {
  listReadingStateAuditEntries,
  appendReadingStateAuditEntry,
};
