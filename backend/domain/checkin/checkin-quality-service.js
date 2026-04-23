const HIGH_RISK_PATTERNS = Object.freeze([
  { tag: 'multi_person_report', test: (context = {}) => (context.targetNames?.length || 0) > 1 },
  { tag: 'high_volume_catch_up', test: (context = {}) => Boolean(context.parsed?.allCatchUp) || Number(context.days || 0) > 2 },
  { tag: 'admin_review_required', test: (context = {}) => Boolean(context.parsed?.needsAdminReview || context.needsAdminReview) },
  { tag: 'ambiguous_proxy', test: (context = {}) => Boolean(context.parsed?.isProxy && !context.userId) },
  { tag: 'keyword_outside_report', test: (context = {}) => context.type === 'no_keyword' },
  { tag: 'locked_record', test: (context = {}) => Boolean(context.locked) },
]);

function normalizeLevel(score) {
  if (score >= 90) return 'high';
  if (score >= 65) return 'medium';
  return 'low';
}

export function evaluateCheckinQuality(context = {}) {
  let score = 95;

  if (context.type === 'no_keyword') score -= 45;
  if (context.type === 'candidate_pending') score -= 35;
  if (!context.userId) score -= 25;
  if (context.parsed?.isProxy) score -= 10;
  if (context.parsed?.needsAdminReview || context.needsAdminReview) score -= 20;
  if (context.parsed?.allCatchUp || Number(context.days || 0) > 2) score -= 15;
  if (Boolean(context.locked)) score -= 10;
  if (context.type === 'state_mismatch') score -= 20;

  const riskTags = HIGH_RISK_PATTERNS
    .filter(pattern => pattern.test(context))
    .map(pattern => pattern.tag);

  if (riskTags.length >= 2) {
    score -= 10;
  }

  const normalizedScore = Math.max(0, Math.min(100, Math.round(score)));
  const requireManualReview = riskTags.some(tag => [
    'multi_person_report',
    'high_volume_catch_up',
    'ambiguous_proxy',
  ].includes(tag));
  return {
    score: normalizedScore,
    level: normalizeLevel(normalizedScore),
    highRisk: riskTags.length > 0,
    riskTags,
    requireManualReview,
  };
}

function tokenizeSuggestionText(text = '') {
  return String(text || '')
    .trim()
    .split(/[\s,，。；;!！?？]+/)
    .map(token => token.trim())
    .filter(token => token.length >= 2 && token.length <= 12);
}

export function buildRuleSuggestion(item = {}) {
  const normalizedText = String(item?.normalizedText || item?.rawText || '').trim();
  const keywordCandidate = tokenizeSuggestionText(normalizedText)
    .find(token => /读|经|补|完成|已读|读完/.test(token));

  return {
    keyword: keywordCandidate || null,
    normalization: item?.normalizedText && item?.rawText && item.normalizedText !== item.rawText
      ? {
        from: String(item.rawText).trim(),
        to: String(item.normalizedText).trim(),
      }
      : null,
  };
}

export function buildNoKeywordSuggestions(items = []) {
  const buckets = new Map();
  for (const item of items || []) {
    if (!item) continue;
    const key = String(item.normalizedText || item.rawText || '').trim();
    if (!key) continue;
    const current = buckets.get(key) || { count: 0, sample: item };
    current.count += 1;
    buckets.set(key, current);
  }

  const ranked = [...buckets.entries()]
    .map(([phrase, info]) => ({
      phrase,
      count: info.count,
      sample: info.sample,
      suggestion: buildRuleSuggestion(info.sample),
    }))
    .sort((left, right) => right.count - left.count || left.phrase.localeCompare(right.phrase));

  return {
    topPhrases: ranked.slice(0, 10),
    keywordSuggestions: ranked
      .map(item => item.suggestion.keyword)
      .filter(Boolean)
      .filter((value, index, array) => array.indexOf(value) === index)
      .slice(0, 10),
    normalizationSuggestions: ranked
      .map(item => item.suggestion.normalization)
      .filter(Boolean)
      .slice(0, 10),
  };
}

export default {
  buildNoKeywordSuggestions,
  buildRuleSuggestion,
  evaluateCheckinQuality,
};
