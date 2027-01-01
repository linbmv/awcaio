// 待审最小原文片段（2027-01-01 批准启用，Astra 补审整改）：默认开、
// 仅 unrecorded/ambiguous/locked/pending、只提取日期/天数/关键词
// 必要片段绝不回完整原文、掩码手机号样式数字串/邮箱、不含
// JID/LID、真实日历日期保留。全部合成文本。
import {
  buildPendingSnippet,
  isPendingSnippetEnabled,
  maskSnippetText,
  PENDING_SNIPPET_MAX_LENGTH,
} from '../../../../backend/domain/checkin/pending-snippet.js';

test('snippet switch defaults on, kill switch tolerates off-value formats', () => {
  expect(isPendingSnippetEnabled({})).toBe(true);
  expect(isPendingSnippetEnabled({ MUSE_PENDING_SNIPPET_ENABLED: 'true' })).toBe(true);
  expect(isPendingSnippetEnabled({ MUSE_PENDING_SNIPPET_ENABLED: 'false' })).toBe(false);
  // 紧急关闭容错：大小写/空白/常见关值不得静默失效。
  for (const off of ['FALSE', ' false ', '0', 'off', 'OFF', 'no', 'disabled', '']) {
    expect(isPendingSnippetEnabled({ MUSE_PENDING_SNIPPET_ENABLED: off })).toBe(false);
  }
});

test('only unrecorded/ambiguous/locked/pending classifications get a snippet', () => {
  const text = '合成补读完成';
  for (const classification of [
    'unrecorded_invalid_date', 'unrecorded_report_like', 'unrecorded_suspected_report',
    'pending_no_keyword', 'pending_review', 'recorded_partial', 'recorded_locked',
  ]) {
    // 只提取必要片段，绝不回完整原文（Astra P0）。
    expect(buildPendingSnippet({ classification, text })).toBe('补读…完成');
  }
  // revoked 不在批准范围：撤回内容绝不经片段再出口。
  for (const classification of ['recorded', 'non_report', 'duplicate', 'revoked', undefined]) {
    expect(buildPendingSnippet({ classification, text })).toBeNull();
  }
  expect(buildPendingSnippet({ classification: 'pending_review', text: '' })).toBeNull();
  expect(buildPendingSnippet({ classification: 'pending_review', text: '   ' })).toBeNull();
});

test('snippet extracts only date/days/keywords from long text and masks identifiers', () => {
  const filler = '合成闲聊'.repeat(40);
  const text = `${filler} 12月27-31日补读完成 电话 +65 8123-4567 合成尾巴`.repeat(2);
  const snippet = buildPendingSnippet({ classification: 'pending_review', text });
  expect(Array.from(snippet).length).toBeLessThanOrEqual(PENDING_SNIPPET_MAX_LENGTH);
  expect(snippet).toContain('12月27-31日');
  expect(snippet).toContain('补读');
  expect(snippet).not.toContain('合成闲聊');
  expect(snippet).not.toContain('合成尾巴');
  expect(snippet).not.toContain('8123');
  expect(snippet).toContain('[redacted-phone]');

  const withJid = buildPendingSnippet({
    classification: 'recorded_locked',
    text: '合成 10000000001@s.whatsapp.net 10000000002@lid 10000000003@g.us 补读完成',
  });
  expect(withJid).not.toMatch(/@s\.whatsapp\.net|@lid|@g\.us|10000000001|10000000002|10000000003/);
});

test('masking keeps disposition-relevant dates, hides phone-like and email', () => {
  // ISO 日期与中文日期范围保留，供处置判断天数。
  expect(maskSnippetText('2027-01-01补读5天')).toBe('2027-01-01补读5天');
  expect(maskSnippetText('12月27-31日补读完成')).toBe('12月27-31日补读完成');
  // 手机号样式：连续、分隔、全角、@提及号码、长数字串一律掩码。
  expect(maskSnippetText('电话81234567')).toContain('[redacted-phone]');
  expect(maskSnippetText('电话 +65 8123 4567')).not.toContain('8123');
  expect(maskSnippetText('电话８１２３４５６７')).not.toContain('81234567');
  expect(maskSnippetText('@81234567 补读')).not.toContain('81234567');
  expect(maskSnippetText('编号1234567890123')).not.toContain('1234567890123');
  expect(maskSnippetText('邮箱 synthetic@example.com 补读')).not.toContain('synthetic@example.com');
  expect(maskSnippetText('邮箱 synthetic＠example.com 补读')).not.toContain('synthetic');
  // 形似 ISO 日期的号码串（月份不成立）照常掩码。
  expect(maskSnippetText('联系我 8123-45-67')).not.toContain('8123');
  expect(maskSnippetText('联系我 8123-45-67')).toContain('[redacted-phone]');
  // 长短横/括号分隔的号码照常掩码；日期范围保留。
  expect(maskSnippetText('电话 8123–4567')).not.toContain('8123');
  expect(maskSnippetText('电话 +65 (8123) 4567')).not.toContain('8123');
  expect(maskSnippetText('12/27-12/31补读')).toBe('12/27-12/31补读');
  expect(maskSnippetText('2026-12-27至2027-01-01补读')).toContain('2026-12-27');
  // 成对分组/粘连的号码串不借日期豁免漏出（复审 N1 回归）。
  for (const leak of ['81-23-45-67', '12-34567890', '2010-12-31234567', '+65 81-23-45-67', '8123－4567', '8123_4567']) {
    const masked = maskSnippetText(`联系我 ${leak} 补读`);
    expect(masked).toContain('[redacted-phone]');
    expect(masked).not.toContain(leak.replace(/\D/gu, '').slice(0, 4));
  }
  // 短数字（天数）不误伤。
  expect(maskSnippetText('补读3天共5天')).toBe('补读3天共5天');
});

test('short date ranges require real calendar dates with unified ordering', () => {
  // 各月实际天数：2月30日、4月31日任何年份不存在，不豁免。
  expect(maskSnippetText('02/30-03/01补读')).toContain('[redacted-phone]');
  expect(maskSnippetText('04/31-05/01补读')).toContain('[redacted-phone]');
  expect(maskSnippetText('06/31-07/01补读')).toContain('[redacted-phone]');
  // 无年份闰日规则：2月29日可能存在（闰年），豁免保留。
  expect(maskSnippetText('02/29-03/01补读')).toBe('02/29-03/01补读');
  // 两端点排列统一：同为月/日或同为日/月都保留，混合排列不豁免。
  expect(maskSnippetText('12/27-12/31补读')).toBe('12/27-12/31补读');
  expect(maskSnippetText('27/12-31/12补读')).toBe('27/12-31/12补读');
  expect(maskSnippetText('12/27-31/12补读')).toContain('[redacted-phone]');
  // 月份上限：13月不存在，13/13 两端点任何排列都不成立。
  expect(maskSnippetText('13/13-13/14补读')).toContain('[redacted-phone]');
});

test('short messages never return the full original text', () => {
  // ≤80 字短消息同样只提取必要片段（Astra P0 最小披露）。
  expect(buildPendingSnippet({
    classification: 'unrecorded_invalid_date', text: '合成补读汇报',
  })).toBe('补读');
  expect(buildPendingSnippet({
    classification: 'pending_review', text: '补了2天、还是3天？',
  })).toBe('2天…还是…3天…？');
  // 整条只有必要片段、无严格子集可提取时返回 null，不回原文。
  expect(buildPendingSnippet({ classification: 'pending_review', text: '补读' })).toBeNull();
  expect(buildPendingSnippet({ classification: 'pending_review', text: '补读完成' })).toBeNull();
  expect(buildPendingSnippet({ classification: 'pending_review', text: '全部补完' })).toBeNull();
  // 无任何必要片段返回 null，不回闲聊原文。
  expect(buildPendingSnippet({
    classification: 'pending_no_keyword', text: '合成闲聊'.repeat(40),
  })).toBeNull();
  expect(buildPendingSnippet({
    classification: 'pending_no_keyword', text: '大家晚上好',
  })).toBeNull();
});

test('snippet extraction is code-point safe around emoji boundaries', () => {
  const snippet = buildPendingSnippet({
    classification: 'pending_review',
    text: '😀😀合成补读3天完成😀𐀀合成尾巴',
  });
  expect(snippet).toBe('补读…3天…完成');
  // 无孤代理：往返编码不变。
  expect(Buffer.from(snippet, 'utf8').toString('utf8')).toBe(snippet);
  expect(snippet).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u);
});
