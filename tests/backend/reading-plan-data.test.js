import fs from 'node:fs/promises';
import path from 'node:path';

const DATA_FILES = [
  'data/reading-plans.json',
  'static-data/reading-plans.json',
];

const SINGLE_CHAPTER_BOOKS = new Set([
  '俄巴底亚书',
  '腓利门书',
  '约翰二书',
  '约翰三书',
  '犹大书',
]);

function isCanonicalReference(reference) {
  if (SINGLE_CHAPTER_BOOKS.has(reference)) return true;
  if (/^诗篇\d+(?:-\d+)?篇(?:\d+(?:-\d+)?节)?$/u.test(reference)) return true;
  return /^[\p{Script=Han}]+\d+(?:-\d+)?章(?:\d+(?:-\d+)?节)?$/u.test(reference);
}

describe.each(DATA_FILES)('%s', (relativePath) => {
  test('平年元数据和全年经文引用格式有效', async () => {
    const filePath = path.join(process.cwd(), relativePath);
    const payload = JSON.parse(await fs.readFile(filePath, 'utf8'));
    const plans = payload.data;

    expect(payload.meta).toEqual(expect.objectContaining({
      calendar_type: 'common-year',
      february_days: 28,
      recurring_day_count: 365,
    }));
    expect(plans.filter(plan => /^\d{1,2}-\d{1,2}$/.test(plan.id))).toHaveLength(365);
    expect(plans.some(plan => plan.id === '2-29')).toBe(false);

    for (const plan of plans) {
      for (const reference of plan.chapters || []) {
        expect(isCanonicalReference(reference)).toBe(true);
        expect(plan.content.split('\n')).toContain(reference);
      }
    }
  });
});
