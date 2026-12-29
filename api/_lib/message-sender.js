// 统一的消息发送入口：解析 @mentions + 复用增强服务 + 自动连接 + 发送
import * as connectionEnhanced from '../../backend/services/whatsapp/connection-enhanced.js';

const PARTICIPANT_NAME_FIELDS = Object.freeze([
  'name',
  'notify',
  'pushName',
  'pushname',
  'displayName',
]);
const PARTICIPANT_JID_REGEX = /^[^@\s]+@(s\.whatsapp\.net|c\.us|lid)$/;

function isMentionStartBoundary(text, atIndex) {
  if (atIndex === 0) return true;
  return !/[\p{L}\p{N}_@]/u.test(text[atIndex - 1]);
}

function isMentionEndBoundary(text, afterIndex) {
  if (afterIndex >= text.length) return true;
  return !/[\p{L}\p{N}_@-]/u.test(text[afterIndex]);
}

function buildParticipantNameCandidates(participants) {
  const names = new Map();

  for (const participant of participants) {
    const jid = typeof participant?.id === 'string' ? participant.id.trim() : '';
    if (!PARTICIPANT_JID_REGEX.test(jid)) continue;

    const participantNames = new Set(
      PARTICIPANT_NAME_FIELDS
        .map(field => typeof participant?.[field] === 'string' ? participant[field].trim() : '')
        .filter(Boolean),
    );

    for (const name of participantNames) {
      if (!names.has(name)) names.set(name, new Set());
      names.get(name).add(jid);
    }
  }

  return [...names.entries()]
    .map(([name, jids]) => ({ name, jids }))
    .sort((left, right) => right.name.length - left.name.length);
}

function findParticipantCandidate(text, nameStart, candidates) {
  return candidates.find(({ name }) => (
    text.startsWith(name, nameStart)
    && isMentionEndBoundary(text, nameStart + name.length)
  ));
}

// 只有目标群内、显示名唯一匹配的实际 participant 才能升级为真实 mention。
function resolveMentionsAndText(service, groupId, text) {
  const originalText = String(text ?? '');
  if (typeof groupId !== 'string' || !groupId.endsWith('@g.us')) {
    return { text: originalText, mentionedJids: [] };
  }

  const group = service.groupChats?.get(groupId);
  const participants = Array.isArray(group?.participants) ? group.participants : [];
  if (participants.length === 0) {
    return { text: originalText, mentionedJids: [] };
  }

  const candidates = buildParticipantNameCandidates(participants);
  if (candidates.length === 0) {
    return { text: originalText, mentionedJids: [] };
  }

  const mentionedJids = [];
  const mentionedJidSet = new Set();
  let processed = '';
  let cursor = 0;

  while (cursor < originalText.length) {
    const mentionAt = originalText.indexOf('@', cursor);
    if (mentionAt === -1) {
      processed += originalText.slice(cursor);
      break;
    }

    processed += originalText.slice(cursor, mentionAt);
    if (!isMentionStartBoundary(originalText, mentionAt)) {
      processed += '@';
      cursor = mentionAt + 1;
      continue;
    }

    const candidate = findParticipantCandidate(originalText, mentionAt + 1, candidates);
    if (!candidate || candidate.jids.size !== 1) {
      processed += '@';
      cursor = mentionAt + 1;
      continue;
    }

    const [jid] = candidate.jids;
    processed += `@${jid.split('@')[0]}`;
    cursor = mentionAt + 1 + candidate.name.length;

    if (!mentionedJidSet.has(jid)) {
      mentionedJidSet.add(jid);
      mentionedJids.push(jid);
    }
  }

  return { text: processed, mentionedJids };
}

export async function sendText(to, message) {
  const leaseReason = 'send-text';
  const lease = await connectionEnhanced.ensureConnectedWithLease(false, { reason: leaseReason });
  const { service } = lease;

  try {
    if (!service.isConnected()) {
      const state = typeof service.getConnectionStatus === 'function'
        ? service.getConnectionStatus()
        : null;
      const phase = state?.phase || 'disconnected';

      const err = new Error(`WhatsApp not ready_for_send (phase=${phase})`);
      err.code = 'WHATSAPP_NOT_READY_FOR_SEND';
      err.phase = phase;
      throw err;
    }

    const { text, mentionedJids } = resolveMentionsAndText(service, to, message);
    const result = await service.sendMessage(to, text, 3, 60000, mentionedJids);
    connectionEnhanced.refreshConnectionActivity('send-text-success');
    return result;
  } finally {
    lease.release();
  }
}

export async function sendMedia(to, mediaContent) {
  const lease = await connectionEnhanced.ensureConnectedWithLease(false, { reason: 'send-media' });
  const { service } = lease;

  try {
    if (!service.isConnected()) {
      const state = typeof service.getConnectionStatus === 'function'
        ? service.getConnectionStatus()
        : null;
      const phase = state?.phase || 'disconnected';

      const err = new Error(`WhatsApp not ready_for_send (phase=${phase})`);
      err.code = 'WHATSAPP_NOT_READY_FOR_SEND';
      err.phase = phase;
      err.deliveryStatus = 'not_sent';
      err.retryable = true;
      throw err;
    }

    const result = await service.sendMediaMessage(to, mediaContent, 3, 180000);
    connectionEnhanced.refreshConnectionActivity('send-media-success');
    return result;
  } finally {
    lease.release();
  }
}

export default { sendText, sendMedia };
