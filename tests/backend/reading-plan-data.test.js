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

test('static-data/reading-plans-leap.json 覆盖闰年 2/21-3/15 完整替换窗口', async () => {
  const filePath = path.join(process.cwd(), 'static-data/reading-plans-leap.json');
  const payload = JSON.parse(await fs.readFile(filePath, 'utf8'));
  const expectedChapters = new Map([
    ['2-21', ['民数记1-2章', '马可福音3章1-19节']],
    ['2-22', ['民数记3-4章', '马可福音3章20-35节']],
    ['2-23', ['民数记5-6章', '马可福音4章1-20节']],
    ['2-24', ['民数记7-8章', '马可福音4章21-41节']],
    ['2-25', ['民数记9-11章', '马可福音5章1-20节']],
    ['2-26', ['民数记12-14章', '马可福音5章21-43节']],
    ['2-27', ['民数记15-16章', '马可福音6章1-13节']],
    ['2-28', ['民数记17-18章', '马可福音6章14-29节']],
    ['2-29', ['民数记19-20章', '马可福音6章30-56节']],
    ['3-1', ['民数记21-22章', '马可福音7章1-13节']],
    ['3-2', ['民数记23-25章', '马可福音7章14-37节']],
    ['3-3', ['民数记26-28章', '马可福音8章']],
    ['3-4', ['民数记29-31章', '马可福音9章1-29节']],
    ['3-5', ['民数记32-34章', '马可福音9章30-50节']],
    ['3-6', ['民数记35-36章', '马可福音10章1-31节']],
    ['3-7', ['申命记1-3章', '马可福音10章32-52节']],
    ['3-8', ['申命记4-6章', '马可福音11章1-18节']],
    ['3-9', ['申命记7-9章', '马可福音11章19-33节']],
    ['3-10', ['申命记10-12章', '马可福音12章1-27节']],
    ['3-11', ['申命记13-15章', '马可福音12章28-44节']],
    ['3-12', ['申命记16-18章', '马可福音13章1-20节']],
    ['3-13', ['申命记19-21章', '马可福音13章21-37节']],
    ['3-14', ['申命记22-24章', '马可福音14章1-26节']],
    ['3-15', ['申命记25-27章', '马可福音14章27-53节']],
  ]);

  expect(payload.meta).toEqual(expect.objectContaining({
    calendar_type: 'leap-year-overrides',
    february_days: 29,
    override_day_count: 24,
  }));
  expect(payload.total_count).toBe(24);
  expect(payload.data.map(plan => plan.id)).toEqual([...expectedChapters.keys()]);

  for (const plan of payload.data) {
    expect(plan.date).toBe(plan.id);
    expect(plan.chapters).toEqual(expectedChapters.get(plan.id));
    expect(plan.content).toContain('{WEEKDAY}');
    for (const reference of plan.chapters) {
      expect(isCanonicalReference(reference)).toBe(true);
      expect(plan.content.split('\n')).toContain(reference);
    }
  }
});

test('闰年覆盖窗口与平年计划首尾无缝衔接（无重复无遗漏）', async () => {
  const leapPayload = JSON.parse(
    await fs.readFile(path.join(process.cwd(), 'static-data/reading-plans-leap.json'), 'utf8'),
  );
  const yearlyPayload = JSON.parse(
    await fs.readFile(path.join(process.cwd(), 'static-data/reading-plans.json'), 'utf8'),
  );
  const yearlyById = new Map(yearlyPayload.data.map(plan => [plan.id, plan]));

  // 入口：平年 2/20 止于利未记 26-27 章，闰年窗口 2/21 起于民数记 1 章
  expect(yearlyById.get('2-20').chapters).toEqual(['利未记26-27章', '马可福音2章']);
  expect(leapPayload.data[0].id).toBe('2-21');
  expect(leapPayload.data[0].chapters[0]).toBe('民数记1-2章');

  // 出口：闰年窗口 3/15 止于申命记 25-27 章 + 可 14:27-53，平年 3/16 起于申命记 28-29 章 + 可 14:54-72
  const last = leapPayload.data[leapPayload.data.length - 1];
  expect(last.id).toBe('3-15');
  expect(last.chapters).toEqual(['申命记25-27章', '马可福音14章27-53节']);
  expect(yearlyById.get('3-16').chapters).toEqual(['申命记28-29章', '马可福音14章54-72节']);

  // 窗口内旧约链条连续：民数记 1→36 章接申命记 1→27 章，逐日无缝
  let expectBook = '民数记';
  let expectChapter = 1;
  for (const plan of leapPayload.data) {
    const match = plan.chapters[0].match(/^([\p{Script=Han}]+?)(\d+)(?:-(\d+))?章$/u);
    expect(match).not.toBeNull();
    const [, book, startText, endText] = match;
    expect(book).toBe(expectBook);
    expect(Number(startText)).toBe(expectChapter);
    const end = Number(endText || startText);
    expectChapter = end + 1;
    if (book === '民数记' && end === 36) {
      expectBook = '申命记';
      expectChapter = 1;
    }
  }
  expect(expectBook).toBe('申命记');
  expect(expectChapter).toBe(28);
});
