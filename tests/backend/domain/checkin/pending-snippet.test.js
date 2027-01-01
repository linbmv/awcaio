// 待审最小原文片段设计验证：默认关、仅 unrecorded/ambiguous/locked、
// 截断约 80 字、掩码手机号样式数字串、不含 JID/LID。全部合成文本。
import {
  buildPendingSnippet,
  isPendingSnippetEnabled,
  PENDING_SNIPPET_MAX_LENGTH,
} from '../../../../backend/domain/checkin/pending-snippet.js';

test('snippet switch defaults off', () => {
  expect(isPendingSnippetEnabled({})).toBe(false);
  expect(isPendingSnippetEnabled({ MUSE_PENDING_SNIPPET_ENABLED: 'false' })).toBe(false);
  expect(isPendingSnippetEnabled({ MUSE_PENDING_SNIPPET_ENABLED: 'true' })).toBe(true);
});

test('only unrecorded/ambiguous/locked classifications get a snippet', () => {
  const text = '合成补读完成';
  for (const classification of [
    'unrecorded_invalid_date', 'unrecorded_report_like', 'unrecorded_suspected_report',
    'pending_no_keyword', 'pending_review', 'recorded_partial', 'recorded_locked', 'revoked',
  ]) {
    expect(buildPendingSnippet({ classification, text })).toBe(text);
  }
  for (const classification of ['recorded', 'non_report', 'duplicate', undefined]) {
    expect(buildPendingSnippet({ classification, text })).toBeNull();
  }
  expect(buildPendingSnippet({ classification: 'pending_review', text: '' })).toBeNull();
});

test('snippet truncates around keyword/date anchor and masks identifiers', () => {
  const filler = '合成闲聊'.repeat(40);
  const text = `${filler} 12月27-31日补读完成 电话 +65 8123-4567 合成尾巴`.repeat(2);
  const snippet = buildPendingSnippet({ classification: 'pending_review', text });
  expect(snippet.length).toBeLessThanOrEqual(PENDING_SNIPPET_MAX_LENGTH + 2);
  expect(snippet).toContain('补读');
  expect(snippet).not.toContain('8123');
  expect(snippet).toContain('[redacted-phone]');

  const withJid = buildPendingSnippet({
    classification: 'recorded_locked',
    text: '合成 10000000001@s.whatsapp.net 10000000002@lid 补读完成',
  });
  expect(withJid).not.toMatch(/@s\.whatsapp\.net|@lid|10000000001|10000000002/);
});
