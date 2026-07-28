import { jest } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let dataDir;
let repository;
let previousDataDir;
let staticDataDir;
let previousStaticDataDir;
let previousDevotionalBook;

function calendarItem(date, content, extra = {}) {
  return { date, content, ...extra };
}

function bibleReadingPlan(identity, content = `读经内容 ${identity}`, extra = {}) {
  return { id: identity, date: identity, content, ...extra };
}

function fullCommonYearCalendar(contentPrefix = '全年内容') {
  return Array.from({ length: 365 }, (_, offset) => {
    const date = new Date(Date.UTC(2025, 0, offset + 1)).toISOString().slice(0, 10);
    return calendarItem(date, `${contentPrefix} ${date}`);
  });
}

function fullBilingualYearCalendar(chinesePrefix = '中文内容', englishPrefix = 'English content') {
  return fullCommonYearCalendar(chinesePrefix).map(item => ({
    ...item,
    content_en: `${englishPrefix} ${item.date}`,
    title_en: `English title ${item.date}`,
    verse_en: `English verse ${item.date}`,
  }));
}

async function readDataFile(fileName) {
  return JSON.parse(await fs.readFile(path.join(dataDir, fileName), 'utf-8'));
}

async function writeDataFile(fileName, value) {
  await fs.writeFile(path.join(dataDir, fileName), JSON.stringify(value, null, 2), 'utf-8');
}

function authorityPayload({
  bookKey = 'kuangye',
  version = 3,
  date = '2026-03-11',
  content = '旧权威内容',
} = {}) {
  return {
    data: [{ id: date, date, content, bookKey }],
    total_count: 1,
    meta: {
      version,
      bookKey,
      bookFile: `${bookKey}-calendar.json`,
      source: 'test',
    },
  };
}

beforeAll(async () => {
  previousDataDir = process.env.DATA_DIR;
  previousStaticDataDir = process.env.STATIC_DATA_DIR;
  previousDevotionalBook = process.env.DEVOTIONAL_BOOK;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-reading-plan-repository-'));
  staticDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'awcaio-reading-plan-static-'));
  await fs.cp(path.join(process.cwd(), 'static-data'), staticDataDir, { recursive: true });
  process.env.DATA_DIR = dataDir;
  process.env.STATIC_DATA_DIR = staticDataDir;
  process.env.DEVOTIONAL_BOOK = 'kuangye';
  repository = await import(`../../../backend/repositories/reading-plan-repository.js?test=${Date.now()}`);
});

beforeEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.mkdir(dataDir, { recursive: true });
  process.env.DEVOTIONAL_BOOK = 'kuangye';
});

afterAll(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.rm(staticDataDir, { recursive: true, force: true });
  if (previousDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = previousDataDir;
  if (previousStaticDataDir === undefined) delete process.env.STATIC_DATA_DIR;
  else process.env.STATIC_DATA_DIR = previousStaticDataDir;
  if (previousDevotionalBook === undefined) delete process.env.DEVOTIONAL_BOOK;
  else process.env.DEVOTIONAL_BOOK = previousDevotionalBook;
});

describe('reading-plan repository devotional authority contract', () => {
  test('导出按书查询函数，并返回带 key 的稳定排序书籍数组', async () => {
    expect(typeof repository.getDevotionalCalendarByBook).toBe('function');
    expect(typeof repository.getDevotionalFootnoteSettings).toBe('function');
    expect(typeof repository.saveDevotionalFootnoteSettings).toBe('function');
    expect(typeof repository.getActiveDevotionalBookKey).toBe('function');
    expect(typeof repository.setActiveDevotionalBook).toBe('function');
    expect(repository.DevotionalRepositoryError).toBeDefined();

    const books = await repository.listDevotionalBooks();

    expect(Array.isArray(books)).toBe(true);
    expect(books.map(book => book.key)).toEqual(
      [...books.map(book => book.key)].sort((left, right) => left.localeCompare(right)),
    );
    expect(books.find(book => book.key === 'kuangye')).toEqual(expect.objectContaining({
      key: 'kuangye',
      file: 'kuangye-calendar.json',
      active: true,
      ready: true,
      contentCount: 365,
      coveredDayCount: 365,
      missingDayCount: 0,
      contentSource: 'static',
      deletable: false,
    }));
    for (const [bookKey, file] of [
      ['glorypress-hmgq', 'glorypress-hmgq-calendar.json'],
      ['qcgl', 'qcgl-calendar.json'],
      ['faith-checkbook', 'faith-checkbook-calendar.json'],
    ]) {
      expect(books.find(book => book.key === bookKey)).toEqual(expect.objectContaining({
        key: bookKey,
        file,
        active: false,
        ready: true,
        contentCount: 366,
        coveredDayCount: 365,
        missingDayCount: 0,
        contentSource: 'static',
        deletable: true,
      }));
    }
    expect(books.find(book => book.key === 'mrlg')).toEqual(expect.objectContaining({
      active: false,
      ready: false,
      contentCount: 0,
      coveredDayCount: 0,
      missingDayCount: 365,
      contentSource: 'missing',
    }));
  });

  test('非当前书籍可物理删除静态配置、运行时覆盖和两处内容文件', async () => {
    const bookKey = 'delete-static-book';
    const file = `${bookKey}-calendar.json`;
    const staticBooksPath = path.join(staticDataDir, 'devotional-books.json');
    const staticBooks = JSON.parse(await fs.readFile(staticBooksPath, 'utf-8'));
    staticBooks[bookKey] = { name: '待删除书籍', file };
    await fs.writeFile(staticBooksPath, JSON.stringify(staticBooks, null, 2), 'utf-8');
    await fs.writeFile(path.join(staticDataDir, file), JSON.stringify({
      data: [calendarItem('2025-01-01', '静态正文')],
      total_count: 1,
    }), 'utf-8');
    await writeDataFile('devotional-books.json', {
      [bookKey]: { name: '待删除书籍覆盖', file },
    });
    await writeDataFile(file, {
      data: [calendarItem('2025-01-02', '运行时正文')],
      total_count: 1,
      meta: { version: 1, bookKey },
    });

    const result = await repository.deleteDevotionalBook(bookKey);
    expect(result).toEqual({
      deleted: true,
      bookKey,
      mode: 'deleted',
      fileDeleted: true,
      filesDeleted: 2,
      archivePath: expect.stringMatching(/^backups\/devotional-trash\/delete-static-book-/),
    });
    const archiveDir = path.join(dataDir, result.archivePath);
    await expect(readDataFile(path.join(result.archivePath, `data__${file}`)))
      .resolves.toEqual(expect.objectContaining({ total_count: 1 }));
    await expect(fs.readFile(path.join(archiveDir, `static__${file}`), 'utf-8'))
      .resolves.toContain('静态正文');
    expect(await readDataFile('devotional-books.json')).toEqual({});
    expect(JSON.parse(await fs.readFile(staticBooksPath, 'utf-8'))).not.toHaveProperty(bookKey);
    await expect(fs.access(path.join(dataDir, file))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(path.join(staticDataDir, file))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(repository.getDevotionalBook(bookKey)).resolves.toBeNull();
  });

  test('纯运行时书籍删除配置和内容文件，不改动静态清单', async () => {
    const bookKey = 'runtime-only-book';
    const file = `${bookKey}-calendar.json`;
    const staticBooksPath = path.join(staticDataDir, 'devotional-books.json');
    const staticBefore = await fs.readFile(staticBooksPath, 'utf-8');
    await writeDataFile('devotional-books.json', {
      [bookKey]: { name: '运行时书籍', file },
    });
    await writeDataFile(file, {
      data: [calendarItem('2025-01-01', '运行时正文')],
      total_count: 1,
      meta: { version: 1, bookKey },
    });

    const result = await repository.deleteDevotionalBook(bookKey);
    expect(result).toEqual({
      deleted: true,
      bookKey,
      mode: 'deleted',
      fileDeleted: true,
      filesDeleted: 1,
      archivePath: expect.stringMatching(/^backups\/devotional-trash\/runtime-only-book-/),
    });
    await expect(readDataFile(path.join(result.archivePath, `data__${file}`)))
      .resolves.toEqual(expect.objectContaining({ total_count: 1 }));
    expect(await readDataFile('devotional-books.json')).toEqual({});
    expect(await fs.readFile(staticBooksPath, 'utf-8')).toBe(staticBefore);
    await expect(fs.access(path.join(dataDir, file))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('内容归档失败时中止删除，保留书籍配置和原文件', async () => {
    const bookKey = 'archive-failure-book';
    const file = `${bookKey}-calendar.json`;
    await writeDataFile('devotional-books.json', {
      [bookKey]: { name: '归档失败测试', file },
    });
    await writeDataFile(file, {
      data: [calendarItem('2025-01-01', '不可丢失的正文')],
      total_count: 1,
      meta: { version: 1, bookKey },
    });
    const copySpy = jest.spyOn(fs, 'copyFile').mockRejectedValueOnce(new Error('模拟归档失败'));

    try {
      await expect(repository.deleteDevotionalBook(bookKey)).rejects.toThrow('模拟归档失败');
    } finally {
      copySpy.mockRestore();
    }

    expect(await readDataFile('devotional-books.json')).toHaveProperty(bookKey);
    await expect(readDataFile(file)).resolves.toEqual(expect.objectContaining({ total_count: 1 }));
  });

  test('当前使用中的书籍拒绝删除且不修改配置或内容', async () => {
    const staticBooksPath = path.join(staticDataDir, 'devotional-books.json');
    const configBefore = await fs.readFile(staticBooksPath, 'utf-8');
    const contentBefore = await fs.readFile(path.join(staticDataDir, 'kuangye-calendar.json'), 'utf-8');

    await expect(repository.deleteDevotionalBook('kuangye')).rejects.toMatchObject({
      code: 'ACTIVE_DEVOTIONAL_BOOK_DELETE_FORBIDDEN',
      statusCode: 409,
      details: { bookKey: 'kuangye' },
    });
    expect(await fs.readFile(staticBooksPath, 'utf-8')).toBe(configBefore);
    expect(await fs.readFile(path.join(staticDataDir, 'kuangye-calendar.json'), 'utf-8')).toBe(contentBefore);
    await expect(fs.access(path.join(dataDir, 'devotional-books.json')))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('持久化设置存在后覆盖 DEVOTIONAL_BOOK，缺失时仍以环境变量作为部署默认值', async () => {
    process.env.DEVOTIONAL_BOOK = 'mrlg';
    await expect(repository.getActiveDevotionalBookKey()).resolves.toBe('mrlg');

    await writeDataFile('devotional-settings.json', {
      version: 4,
      activeBookKey: 'kuangye',
      source: 'admin-switch',
    });

    await expect(repository.getActiveDevotionalBookKey()).resolves.toBe('kuangye');
  });

  test('脚标模板和开关独立持久化，关闭时剥离正文旧脚标，开启时按书籍元数据渲染', async () => {
    const defaultTemplate = '以上内容选自{作者}{弟兄/姐妹}的《{书名}》，由泛亚基督徒聚会中文读经组按日转载';
    await expect(repository.getDevotionalFootnoteSettings()).resolves.toEqual({
      enabled: true,
      template: defaultTemplate,
      historicalTemplates: [],
      version: 0,
    });

    await expect(repository.saveDevotionalFootnoteSettings({
      enabled: false,
      template: defaultTemplate,
    })).resolves.toEqual(expect.objectContaining({
      enabled: false,
      template: defaultTemplate,
      historicalTemplates: [],
      version: 1,
    }));
    expect(await readDataFile('devotional-settings.json')).toEqual(expect.objectContaining({
      activeBookKey: 'kuangye',
      footnoteEnabled: false,
      footnoteTemplate: defaultTemplate,
      footnoteTemplateHistory: [],
      source: 'admin-footnote',
    }));

    const withoutFootnote = await repository.getSaintCalendar('2026-03-11', { forSend: true });
    expect(withoutFootnote.content).not.toContain('以上内容选自');

    const customTemplate = '来源：{作者}{弟兄/姐妹}《{书名}》';
    await repository.saveDevotionalFootnoteSettings({ enabled: true, template: customTemplate });
    await expect(repository.getDevotionalFootnoteSettings()).resolves.toEqual(expect.objectContaining({
      template: customTemplate,
      historicalTemplates: [defaultTemplate],
    }));
    const withFootnote = await repository.getSaintCalendar('2026-03-11', { forSend: true });
    expect(withFootnote.content).toMatch(/^🌿旷野的筵席 3\.11🌿\n\n/);
    expect(withFootnote.content.match(/🌿旷野的筵席 3\.11🌿/g)).toHaveLength(1);
    expect(withFootnote.content).toContain('来源：倪柝声弟兄《旷野的筵席》');
    expect(withFootnote.content.match(/来源：倪柝声弟兄《旷野的筵席》/g)).toHaveLength(1);

    await repository.saveDevotionalBook('kuangye', {
      citationTitle: '更新后的旷野',
      emoji: '✨',
    });
    const withUpdatedTitle = await repository.getSaintCalendar('2026-03-11', { forSend: true });
    expect(withUpdatedTitle.content).toMatch(/^✨更新后的旷野 3\.11✨\n\n/);
    expect(withUpdatedTitle.content).not.toContain('🌿旷野的筵席 3.11🌿');
    expect(withUpdatedTitle.content).toContain('来源：倪柝声弟兄《更新后的旷野》');
  });

  test('预览仅精确剥离已知历史脚标，并保留相似的正文末段', async () => {
    const defaultTemplate = '以上内容选自{作者}{弟兄/姐妹}的《{书名}》，由泛亚基督徒聚会中文读经组按日转载';
    const historicalFootnote = '以上内容选自倪柝声弟兄的《旷野的筵席》，由泛亚基督徒聚会处中文读经组按日转载';
    const known = await repository.renderDevotionalDeliveryPreview({
      book: {
        name: '旷野的筵席',
        author: '倪柝声',
        honorific: '弟兄',
        emoji: '🌿',
        deliveryLanguage: 'zh',
      },
      entry: { content: `正文\n\n${historicalFootnote}` },
      date: '2026-03-11',
    });
    expect(known.content).toContain('\n\n正文\n\n');
    expect(known.content).not.toContain('聚会处中文读经组');
    expect(known.content.match(/以上内容选自/g)).toHaveLength(1);

    const bodyEnding = '以上原则值得每日研读并按日转载';
    const preserved = await repository.renderDevotionalDeliveryPreview({
      book: { name: '测试书籍', deliveryLanguage: 'zh' },
      entry: { content: `正文\n\n${bodyEnding}` },
      date: '2026-03-11',
      footnoteSettings: { enabled: false, template: defaultTemplate },
    });
    expect(preserved.content).toContain(`正文\n\n${bodyEnding}`);

    const previousTemplate = '旧脚标：{作者}{弟兄/姐妹}《{书名}》';
    const currentTemplate = '新脚标：{作者}{弟兄/姐妹}《{书名}》';
    await repository.saveDevotionalFootnoteSettings({ enabled: true, template: previousTemplate });
    await repository.saveDevotionalFootnoteSettings({ enabled: true, template: currentTemplate });
    const replacedHistorical = await repository.renderDevotionalDeliveryPreview({
      book: {
        name: '测试书籍',
        author: '测试作者',
        honorific: '弟兄',
        deliveryLanguage: 'zh',
      },
      entry: { content: '正文\n\n旧脚标：测试作者弟兄《测试书籍》' },
      date: '2026-03-11',
    });
    expect(replacedHistorical.content).not.toContain('旧脚标：测试作者');
    expect(replacedHistorical.content).toContain('新脚标：测试作者弟兄《测试书籍》');
  });

  test('五本双语书预览保留每日文章标题，并按实际日期生成书名标题层和单一脚标', async () => {
    const sent = await repository.getSaintCalendar('2028-01-01', {
      bookKey: 'faith-checkbook',
      forSend: true,
    });

    expect(sent.content).toMatch(/^✅信心的支票簿 1\.1✅\n\n圣经的第一个应许\n\n/);
    expect(sent.content).toContain('\n\n--------------------\n\nThe Bible\'s First Promise');
    expect(sent.content.match(/✅信心的支票簿 1\.1✅/g)).toHaveLength(1);
    expect(sent.content.match(/以上内容选自司布真弟兄的《信心的支票簿》/g)).toHaveLength(1);
  });

  test('切换每日发送书籍时保留独立脚标设置', async () => {
    const template = '脚标：{作者}《{书名}》';
    await repository.saveDevotionalFootnoteSettings({ enabled: false, template });
    await writeDataFile('devotional-books.json', {
      mrlg: { name: '每日灵粮', file: 'mrlg-calendar.json' },
    });
    const calendar = fullCommonYearCalendar('每日灵粮');
    await writeDataFile('mrlg-calendar.json', {
      data: calendar,
      total_count: calendar.length,
      meta: { version: 1, bookKey: 'mrlg' },
    });

    await repository.setActiveDevotionalBook('mrlg');

    expect(await readDataFile('devotional-settings.json')).toEqual(expect.objectContaining({
      activeBookKey: 'mrlg',
      footnoteEnabled: false,
      footnoteTemplate: template,
      source: 'admin-switch',
    }));
    await expect(repository.getDevotionalFootnoteSettings()).resolves.toEqual(expect.objectContaining({
      enabled: false,
      template,
    }));
  });

  test('脚标设置拒绝缺字段、空模板和超长模板', async () => {
    await expect(repository.saveDevotionalFootnoteSettings({ enabled: true }))
      .rejects.toMatchObject({ code: 'INVALID_DEVOTIONAL_FOOTNOTE', statusCode: 400 });
    await expect(repository.saveDevotionalFootnoteSettings({ enabled: true, template: '   ' }))
      .rejects.toMatchObject({ code: 'INVALID_DEVOTIONAL_FOOTNOTE', statusCode: 400 });
    await expect(repository.saveDevotionalFootnoteSettings({ enabled: true, template: 'x'.repeat(1001) }))
      .rejects.toMatchObject({ code: 'INVALID_DEVOTIONAL_FOOTNOTE', statusCode: 400 });
  });

  test('损坏的持久化设置失败关闭，不静默回退到环境变量', async () => {
    await fs.writeFile(path.join(dataDir, 'devotional-settings.json'), '{ broken settings', 'utf-8');

    await expect(repository.getActiveDevotionalBookKey()).rejects.toMatchObject({
      code: 'DEVOTIONAL_SETTINGS_SOURCE_INVALID',
      statusCode: 500,
    });
    await expect(repository.listDevotionalBooks()).rejects.toMatchObject({
      code: 'DEVOTIONAL_SETTINGS_SOURCE_INVALID',
      statusCode: 500,
    });
  });

  test('只有覆盖平年 365 天的书籍可以原子切换，并持久化发送权威源', async () => {
    await writeDataFile('devotional-books.json', {
      mrlg: { name: '每日灵粮', file: 'mrlg-calendar.json' },
    });
    const mrlgCalendar = fullCommonYearCalendar('每日灵粮');
    await writeDataFile('mrlg-calendar.json', {
      data: mrlgCalendar,
      total_count: mrlgCalendar.length,
      meta: { version: 7, bookKey: 'mrlg' },
    });

    const result = await repository.setActiveDevotionalBook('mrlg');

    expect(result).toEqual(expect.objectContaining({
      changed: true,
      previousActiveBookKey: 'kuangye',
      activeBookKey: 'mrlg',
      authorityTotal: 365,
      settingsVersion: 1,
    }));
    expect(await readDataFile('devotional-settings.json')).toEqual(expect.objectContaining({
      version: 1,
      activeBookKey: 'mrlg',
      source: 'admin-switch',
    }));
    expect(await readDataFile('saint-calendar.json')).toEqual(expect.objectContaining({
      total_count: 365,
      meta: expect.objectContaining({ bookKey: 'mrlg', bookFile: 'mrlg-calendar.json' }),
    }));
    await expect(repository.getActiveDevotionalBookKey()).resolves.toBe('mrlg');
    expect((await repository.listDevotionalBooks()).find(book => book.key === 'mrlg'))
      .toEqual(expect.objectContaining({ active: true, ready: true, missingDayCount: 0 }));
  });

  test('缺失或内容不完整的书籍不能成为当前发送源', async () => {
    await expect(repository.setActiveDevotionalBook('mrlg')).rejects.toMatchObject({
      code: 'DEVOTIONAL_BOOK_NOT_READY',
      statusCode: 409,
      details: expect.objectContaining({ bookKey: 'mrlg', missingDayCount: 365 }),
    });
    await expect(repository.setActiveDevotionalBook('not-configured')).rejects.toMatchObject({
      code: 'DEVOTIONAL_BOOK_NOT_FOUND',
      statusCode: 404,
    });
    await expect(fs.access(path.join(dataDir, 'devotional-settings.json')))
      .rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(path.join(dataDir, 'saint-calendar.json')))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('双语书按中英文分别统计覆盖，并以无语言标签的中英正文发送', async () => {
    await writeDataFile('devotional-books.json', {
      mrlg: {
        name: '双语每日灵粮',
        author: '慕安德烈',
        file: 'mrlg-calendar.json',
        deliveryLanguage: 'bilingual',
      },
    });
    const calendar = fullBilingualYearCalendar();
    await writeDataFile('mrlg-calendar.json', {
      data: calendar,
      total_count: calendar.length,
      meta: { version: 2, bookKey: 'mrlg' },
    });

    const book = (await repository.listDevotionalBooks()).find(item => item.key === 'mrlg');
    expect(book).toEqual(expect.objectContaining({
      deliveryLanguage: 'bilingual',
      ready: true,
      bilingualReady: true,
      coveredDayCount: 365,
      englishContentCount: 365,
      englishCoveredDayCount: 365,
      missingEnglishDayCount: 0,
      bilingualCoveredDayCount: 365,
      missingBilingualDayCount: 0,
      deliveryCoveredDayCount: 365,
      deliveryMissingDayCount: 0,
    }));

    await repository.setActiveDevotionalBook('mrlg');
    const sent = await repository.getSaintCalendar('2025-03-11', { forSend: true });
    expect(sent.content).toContain('中文内容 2025-03-11\n\n--------------------\n\nEnglish content 2025-03-11');
    expect(sent.content).not.toContain('\n中文\n');
    expect(sent.content).not.toContain('\nEnglish\n');
    expect(sent.content.match(/以上内容选自/g)).toHaveLength(1);

    const authority = await readDataFile('saint-calendar.json');
    expect(authority.data.find(item => item.date === '2025-03-11')).toEqual(expect.objectContaining({
      content: '中文内容 2025-03-11',
      content_en: 'English content 2025-03-11',
      title_en: 'English title 2025-03-11',
      verse_en: 'English verse 2025-03-11',
    }));
  });

  test('当前书切换英文发送模式时原子重建投影，英文不完整或非法模式均拒绝', async () => {
    process.env.DEVOTIONAL_BOOK = 'mrlg';
    await writeDataFile('devotional-books.json', {
      mrlg: { name: '每日灵粮', file: 'mrlg-calendar.json' },
    });
    const calendar = fullBilingualYearCalendar();
    await writeDataFile('mrlg-calendar.json', {
      data: calendar,
      total_count: calendar.length,
      meta: { version: 1, bookKey: 'mrlg' },
    });

    await repository.getSaintCalendar('2025-03-11', { forSend: true });
    const before = await readDataFile('saint-calendar.json');
    const saved = await repository.saveDevotionalBook('mrlg', { deliveryLanguage: 'en' });
    const after = await readDataFile('saint-calendar.json');

    expect(saved.deliveryLanguage).toBe('en');
    expect(after.meta.version).toBe(before.meta.version + 1);
    expect(after.meta.bookConfigFingerprint).not.toBe(before.meta.bookConfigFingerprint);
    const sent = await repository.getSaintCalendar('2025-03-11', { forSend: true });
    expect(sent.content).toMatch(/^🌾每日灵粮 3\.11🌾\n\nEnglish content 2025-03-11/);
    expect(sent.content).not.toContain('中文内容 2025-03-11');

    calendar[0] = { ...calendar[0] };
    delete calendar[0].content_en;
    await writeDataFile('mrlg-calendar.json', {
      data: calendar,
      total_count: calendar.length,
      meta: { version: 2, bookKey: 'mrlg' },
    });
    await expect(repository.saveDevotionalBook('mrlg', { deliveryLanguage: 'bilingual' }))
      .rejects.toMatchObject({
        code: 'DEVOTIONAL_BOOK_NOT_READY',
        statusCode: 409,
        details: expect.objectContaining({
          missingEnglishDayCount: 1,
          missingBilingualDayCount: 1,
          deliveryMissingDayCount: 1,
        }),
      });
    await expect(repository.saveDevotionalBook('mrlg', { deliveryLanguage: 'invalid' }))
      .rejects.toMatchObject({ code: 'INVALID_DEVOTIONAL_BOOK', statusCode: 400 });
  });

  test('整本书批量处理须先预览，以 OpenCC 转简体并原子同步当前发送源', async () => {
    process.env.DEVOTIONAL_BOOK = 'mrlg';
    await writeDataFile('devotional-books.json', {
      mrlg: { name: '每日灵粮', file: 'mrlg-calendar.json' },
    });
    const calendar = fullCommonYearCalendar('上帝賜福');
    await writeDataFile('mrlg-calendar.json', {
      data: calendar,
      total_count: calendar.length,
      meta: { version: 4, bookKey: 'mrlg' },
    });

    const preview = await repository.transformDevotionalCalendar('mrlg', {
      toSimplified: true,
      replacements: [{ from: '上帝', to: '神' }],
      dryRun: true,
    });

    expect(preview).toEqual(expect.objectContaining({
      success: true,
      bookKey: 'mrlg',
      dryRun: true,
      applied: false,
      total: 365,
      changed: 365,
      converted: 365,
      replaced: 365,
      authoritySynced: false,
    }));
    expect(preview.sourceDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(preview.replacementCounts).toEqual([
      { from: '上帝', to: '神', count: 365 },
    ]);
    expect(preview.samples[0]).toEqual(expect.objectContaining({
      before: expect.stringContaining('上帝賜福'),
      after: expect.stringContaining('神赐福'),
    }));
    await expect(fs.access(path.join(dataDir, 'saint-calendar.json')))
      .rejects.toMatchObject({ code: 'ENOENT' });

    const applied = await repository.transformDevotionalCalendar('mrlg', {
      toSimplified: true,
      replacements: [{ from: '上帝', to: '神' }],
      dryRun: false,
      expectedDigest: preview.sourceDigest,
    });

    expect(applied).toEqual(expect.objectContaining({
      applied: true,
      changed: 365,
      authoritySynced: true,
      authorityTotal: 365,
    }));
    expect(applied.resultDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(applied.resultDigest).not.toBe(preview.sourceDigest);
    expect((await readDataFile('mrlg-calendar.json')).meta).toEqual(expect.objectContaining({
      version: 5,
      source: 'devotional-batch-transform',
      bookKey: 'mrlg',
    }));
    await expect(repository.getDevotionalCalendarByBook('2025-03-11', 'mrlg'))
      .resolves.toEqual(expect.objectContaining({ content: expect.stringContaining('神赐福') }));
    expect((await readDataFile('saint-calendar.json')).data.every(item => (
      item.content.includes('神赐福') && !item.content.includes('上帝')
    ))).toBe(true);

    await expect(repository.transformDevotionalCalendar('mrlg', {
      toSimplified: true,
      replacements: [{ from: '上帝', to: '神' }],
      dryRun: false,
      expectedDigest: preview.sourceDigest,
    })).rejects.toMatchObject({
      code: 'DEVOTIONAL_TRANSFORM_SOURCE_CHANGED',
      statusCode: 409,
    });
  });

  test('批量处理拒绝跳过预览、空操作和重复替换来源', async () => {
    await expect(repository.transformDevotionalCalendar('kuangye', {
      toSimplified: true,
      dryRun: false,
    })).rejects.toMatchObject({
      code: 'INVALID_DEVOTIONAL_TRANSFORM',
      statusCode: 400,
    });
    await expect(repository.transformDevotionalCalendar('kuangye', {
      toSimplified: false,
      replacements: [],
      dryRun: true,
    })).rejects.toMatchObject({
      code: 'INVALID_DEVOTIONAL_TRANSFORM',
      statusCode: 400,
    });
    await expect(repository.transformDevotionalCalendar('kuangye', {
      replacements: [
        { from: '上帝', to: '神' },
        { from: '上帝', to: '主' },
      ],
      dryRun: true,
    })).rejects.toMatchObject({
      code: 'INVALID_DEVOTIONAL_TRANSFORM',
      statusCode: 400,
    });
  });

  test('设置文件写入失败时回滚已写入的 authority，保留原发送源', async () => {
    await writeDataFile('devotional-books.json', {
      mrlg: { name: '每日灵粮', file: 'mrlg-calendar.json' },
    });
    const mrlgCalendar = fullCommonYearCalendar('每日灵粮');
    await writeDataFile('mrlg-calendar.json', {
      data: mrlgCalendar,
      total_count: mrlgCalendar.length,
      meta: { version: 1, bookKey: 'mrlg' },
    });
    const previousAuthority = authorityPayload();
    await writeDataFile('saint-calendar.json', previousAuthority);
    const externalSettingsPath = path.join(dataDir, 'settings-target.json');
    await fs.writeFile(externalSettingsPath, JSON.stringify({
      version: 1,
      activeBookKey: 'kuangye',
    }), 'utf-8');
    await fs.symlink(externalSettingsPath, path.join(dataDir, 'devotional-settings.json'));

    await expect(repository.setActiveDevotionalBook('mrlg')).rejects.toMatchObject({
      code: 'UNSAFE_BACKUP_SOURCE',
    });

    expect(await readDataFile('saint-calendar.json')).toEqual(previousAuthority);
    expect(JSON.parse(await fs.readFile(externalSettingsPath, 'utf-8'))).toEqual({
      version: 1,
      activeBookKey: 'kuangye',
    });
    expect((await fs.lstat(path.join(dataDir, 'devotional-settings.json'))).isSymbolicLink()).toBe(true);
  });

  test('公开按书读取接口严格拒绝非法 key，合法但不存在的书返回 null', async () => {
    await expect(repository.getDevotionalBook('../kuangye')).rejects.toMatchObject({
      code: 'INVALID_BOOK_KEY',
      statusCode: 400,
    });
    await expect(repository.getDevotionalCalendarByBook('2026-03-11', '../kuangye')).rejects.toMatchObject({
      code: 'INVALID_BOOK_KEY',
      statusCode: 400,
    });
    await expect(repository.getSaintCalendar('2026-03-11', { bookKey: '../kuangye' })).rejects.toMatchObject({
      code: 'INVALID_BOOK_KEY',
      statusCode: 400,
    });
    await expect(repository.getDevotionalBook('not-configured')).resolves.toBeNull();
    await expect(repository.getDevotionalCalendarByBook('2026-03-11', 'not-configured')).resolves.toBeNull();
  });

  test('限制 bookKey/文件名长度并严格校验 defaultYear', async () => {
    await expect(repository.saveDevotionalBook('a'.repeat(65), {})).rejects.toMatchObject({
      code: 'INVALID_BOOK_KEY',
      statusCode: 400,
    });
    await expect(repository.saveDevotionalBook('long-file', {
      file: `${'x'.repeat(120)}-calendar.json`,
    })).rejects.toMatchObject({
      code: 'INVALID_DEVOTIONAL_FILE',
      statusCode: 400,
    });

    for (const defaultYear of [-1, 1899, 3000, '2026']) {
      await expect(repository.saveDevotionalCalendar(
        'mrlg',
        [calendarItem('3-11', '年份边界内容')],
        { defaultYear },
      )).rejects.toMatchObject({
        code: 'INVALID_DEFAULT_YEAR',
        statusCode: 400,
      });
    }
    await expect(repository.saveDevotionalCalendar(
      'mrlg',
      [calendarItem('3-11', '非法覆盖选项')],
      { overwrite: 'true' },
    )).rejects.toMatchObject({
      code: 'INVALID_OVERWRITE',
      statusCode: 400,
    });
    await expect(repository.saveDevotionalCalendar(
      'mrlg',
      [calendarItem('3-11', '显式 undefined 也不是布尔值')],
      { overwrite: undefined },
    )).rejects.toMatchObject({
      code: 'INVALID_OVERWRITE',
      statusCode: 400,
    });

    const valid = await repository.saveDevotionalCalendar(
      'mrlg',
      [calendarItem('3-11', '合法年份内容')],
      { defaultYear: 1900 },
    );
    expect(valid.parsed).toBe(1);
    expect((await readDataFile('mrlg-calendar.json')).year).toBe(1900);
  });

  test('首次 runtime 增量以 static 全量为基线，overwrite=false 时书文件与 authority 一致保留旧值', async () => {
    const staticPayload = JSON.parse(
      await fs.readFile(path.join(process.cwd(), 'static-data', 'kuangye-calendar.json'), 'utf-8'),
    );
    const original = staticPayload.data.find(item => item.date === '2026-03-11');

    const result = await repository.saveDevotionalCalendar(
      'kuangye',
      [calendarItem('2026-03-11', '不应覆盖静态基线')],
      { overwrite: false },
    );

    const bookPayload = await readDataFile('kuangye-calendar.json');
    const authority = await readDataFile('saint-calendar.json');
    const bookEntry = bookPayload.data.find(item => item.date === '2026-03-11');
    const authorityEntry = authority.data.find(item => item.date === '2026-03-11');
    expect(result).toEqual(expect.objectContaining({
      file: 'kuangye-calendar.json',
      added: 0,
      updated: 0,
      skipped: 1,
      total: staticPayload.data.length,
      parsed: 1,
      rejected: 0,
      duplicates: 0,
      authoritySynced: true,
      authorityTotal: staticPayload.data.length,
    }));
    expect(bookPayload.total_count).toBe(staticPayload.data.length);
    expect(authority.total_count).toBe(staticPayload.data.length);
    expect(bookEntry.content).toBe(original.content);
    expect(authorityEntry.content).toBe(original.content);
  });

  test('overwrite=true 同步更新书籍主数据与当前启用书 authority', async () => {
    const result = await repository.saveDevotionalCalendar(
      'kuangye',
      [calendarItem('2026-03-11', '覆盖后的内容', { bookKey: 'forged-book' })],
      { overwrite: true },
    );

    const bookPayload = await readDataFile('kuangye-calendar.json');
    const authority = await readDataFile('saint-calendar.json');
    expect(result.updated).toBe(1);
    expect(bookPayload.data.find(item => item.date === '2026-03-11').content).toBe('覆盖后的内容');
    expect(authority.data.find(item => item.date === '2026-03-11')).toEqual(expect.objectContaining({
      content: '覆盖后的内容',
      bookKey: 'kuangye',
    }));
    expect(authority.meta.bookKey).toBe('kuangye');
    expect(authority.meta.version).toBe(1);
    expect(authority.meta.bookVersion).toBe(1);
    expect(authority.meta.bookTotal).toBe(authority.total_count);
    expect(typeof authority.meta.bookConfigFingerprint).toBe('string');
  });

  test('单日 overwrite 继承 static 循环 id，跨年仍命中更新后的内容', async () => {
    await repository.saveDevotionalCalendar(
      'kuangye',
      [calendarItem('2026-01-01', '循环条目覆盖内容')],
      { overwrite: true },
    );

    const bookPayload = await readDataFile('kuangye-calendar.json');
    const authority = await readDataFile('saint-calendar.json');
    expect(bookPayload.data.find(item => item.date === '2026-01-01').id).toBe('1-1');
    expect(authority.data.find(item => item.date === '2026-01-01').id).toBe('1-1');
    await expect(repository.getDevotionalCalendarByBook('2027-01-01', 'kuangye')).resolves.toEqual(
      expect.objectContaining({ date: '2027-01-01', content: '循环条目覆盖内容' }),
    );
    await expect(repository.getSaintCalendar('2027-01-01')).resolves.toEqual(
      expect.objectContaining({ date: '2027-01-01', content: '循环条目覆盖内容' }),
    );
  });

  test('真实全年导入后保留 canonical M-D id 与跨年查询能力', async () => {
    const staticPayload = JSON.parse(
      await fs.readFile(path.join(process.cwd(), 'static-data', 'kuangye-calendar.json'), 'utf-8'),
    );

    const result = await repository.saveDevotionalCalendar('kuangye', staticPayload.data, {
      overwrite: true,
    });
    const runtimePayload = await readDataFile('kuangye-calendar.json');

    expect(result.parsed).toBe(staticPayload.data.length);
    expect(runtimePayload.data[0].id).toBe('1-1');
    await expect(repository.getDevotionalCalendarByBook('2027-12-31', 'kuangye')).resolves.toEqual(
      expect.objectContaining({ date: '2027-12-31', id: '2027-12-31' }),
    );
  });

  test('跨源不同年份 exact runtime 覆盖 static recurring 且保持 365 条投影', async () => {
    await writeDataFile('kuangye-calendar.json', {
      data: [calendarItem('2027-01-01', '2027 runtime 覆盖内容')],
      total_count: 1,
      meta: { version: 9, bookKey: 'kuangye' },
    });

    const byBook = await repository.getDevotionalCalendarByBook('2027-01-01', 'kuangye');
    const forSend = await repository.getSaintCalendar('2027-01-01');
    const authority = await readDataFile('saint-calendar.json');

    expect(byBook).toEqual(expect.objectContaining({
      id: '1-1',
      date: '2027-01-01',
      content: '2027 runtime 覆盖内容',
    }));
    expect(forSend.content).toContain('2027 runtime 覆盖内容');
    expect(authority.total_count).toBe(365);
    expect(authority.meta.bookTotal).toBe(365);
  });

  test('连续增量导入和并发同书导入均不丢数据', async () => {
    await repository.saveDevotionalCalendar(
      'mrlg',
      [calendarItem('2027-01-01', '第一天')],
      { file: 'mrlg-calendar.json' },
    );
    await Promise.all([
      repository.saveDevotionalCalendar('mrlg', [calendarItem('2027-01-02', '第二天')]),
      repository.saveDevotionalCalendar('mrlg', [calendarItem('2027-01-03', '第三天')]),
    ]);

    const payload = await readDataFile('mrlg-calendar.json');
    expect(payload.data.map(item => item.date)).toEqual([
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
    expect(payload.meta.version).toBe(3);
  });

  test('非启用书不读取或改写已损坏的 authority', async () => {
    const authorityPath = path.join(dataDir, 'saint-calendar.json');
    await fs.writeFile(authorityPath, '{ broken authority', 'utf-8');

    const result = await repository.saveDevotionalCalendar(
      'mrlg',
      [calendarItem('2027-02-01', '每日灵粮内容')],
      { file: 'mrlg-calendar.json' },
    );

    expect(result).toEqual(expect.objectContaining({
      file: 'mrlg-calendar.json',
      authoritySynced: false,
      authorityTotal: null,
      total: 1,
    }));
    expect(await fs.readFile(authorityPath, 'utf-8')).toBe('{ broken authority');
  });

  test('显式查询非启用书只读书文件，authority 损坏也不会触发 heal/rebuild', async () => {
    await writeDataFile('devotional-books.json', {
      mrlg: { name: '每日灵粮', file: 'mrlg-calendar.json' },
    });
    await writeDataFile('mrlg-calendar.json', {
      data: [calendarItem('2027-02-02', '只读预览内容')],
      meta: { version: 1 },
    });
    await fs.writeFile(path.join(dataDir, 'saint-calendar.json'), '{ damaged', 'utf-8');

    const result = await repository.getSaintCalendar('2027-02-02', { bookKey: 'mrlg' });

    expect(result.content).toBe('只读预览内容');
    expect(await fs.readFile(path.join(dataDir, 'saint-calendar.json'), 'utf-8')).toBe('{ damaged');
  });

  test('部分元数据更新与并发更新保留 undefined 和未提供字段', async () => {
    await repository.saveDevotionalBook('mrlg', {
      name: '每日灵粮',
      author: '慕安德烈',
      note: '初始备注',
      file: 'mrlg-calendar.json',
    });
    await Promise.all([
      repository.saveDevotionalBook('mrlg', { author: undefined, note: '新备注' }),
      repository.saveDevotionalBook('mrlg', { emoji: '🌾' }),
    ]);

    const book = await repository.getDevotionalBook('mrlg');
    expect(book).toEqual(expect.objectContaining({
      name: '每日灵粮',
      author: '慕安德烈',
      note: '新备注',
      emoji: '🌾',
      file: 'mrlg-calendar.json',
    }));
  });

  test('旧书籍 suffix 自动迁移为引用书名和称谓，后续保存不再保留整句脚标', async () => {
    await writeDataFile('devotional-books.json', {
      legacy: {
        name: '旧书名',
        author: '旧作者',
        file: 'legacy-calendar.json',
        suffix: '以上内容选自旧作者姐妹的《引用书名》，由泛亚基督徒聚会中文读经组按日转载',
      },
    });

    await expect(repository.getDevotionalBook('legacy')).resolves.toEqual(expect.objectContaining({
      citationTitle: '引用书名',
      honorific: '姐妹',
    }));
    expect(await repository.getDevotionalBook('legacy')).not.toHaveProperty('suffix');

    await repository.saveDevotionalBook('legacy', { note: '完成迁移' });
    const runtimeBooks = await readDataFile('devotional-books.json');
    expect(runtimeBooks.legacy).toEqual(expect.objectContaining({
      citationTitle: '引用书名',
      honorific: '姐妹',
      note: '完成迁移',
    }));
    expect(runtimeBooks.legacy).not.toHaveProperty('suffix');
  });

  test('拒绝路径、保留名、非日历数据文件及大小写不敏感的文件归属冲突', async () => {
    await expect(repository.saveDevotionalBook('badpath', {
      file: '../badpath-calendar.json',
    })).rejects.toMatchObject({ code: 'INVALID_DEVOTIONAL_FILE', statusCode: 400 });
    await expect(repository.saveDevotionalBook('reserved', {
      file: 'saint-calendar.json',
    })).rejects.toMatchObject({ code: 'DEVOTIONAL_FILE_RESERVED', statusCode: 409 });
    await expect(repository.saveDevotionalBook('contacts', {
      file: 'contacts.json',
    })).rejects.toMatchObject({ code: 'INVALID_DEVOTIONAL_FILE', statusCode: 400 });

    await expect(repository.saveDevotionalBook('uppercase', {
      file: 'Uppercase-calendar.json',
    })).rejects.toMatchObject({ code: 'INVALID_DEVOTIONAL_FILE', statusCode: 400 });
    await expect(repository.saveDevotionalBook('dotted', {
      file: 'foo.v2-calendar.json',
    })).rejects.toMatchObject({ code: 'INVALID_DEVOTIONAL_FILE', statusCode: 400 });

    await repository.saveDevotionalBook('alpha', { file: 'shared-calendar.json' });
    await expect(repository.saveDevotionalBook('beta', {
      file: 'shared-calendar.json',
    })).rejects.toMatchObject({
      code: 'DEVOTIONAL_FILE_CONFLICT',
      statusCode: 409,
      details: expect.objectContaining({ ownerBookKey: 'alpha' }),
    });
  });

  test('既有书籍的增量导入拒绝隐式改名，避免从新空文件截断旧全量', async () => {
    await repository.saveDevotionalCalendar(
      'mrlg',
      [calendarItem('2027-03-01', '旧文件中的完整内容')],
    );

    await expect(repository.saveDevotionalCalendar(
      'mrlg',
      [calendarItem('2027-03-02', '改名时的新批次')],
      { file: 'renamed-mrlg-calendar.json' },
    )).rejects.toMatchObject({
      code: 'DEVOTIONAL_FILE_CONFLICT',
      statusCode: 409,
      details: expect.objectContaining({
        currentFile: 'mrlg-calendar.json',
        requestedFile: 'renamed-mrlg-calendar.json',
        reason: 'migration_required',
      }),
    });

    const original = await readDataFile('mrlg-calendar.json');
    expect(original.data.map(item => item.date)).toEqual(['2027-03-01']);
    await expect(fs.access(path.join(dataDir, 'renamed-mrlg-calendar.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test.each([
    ['损坏 JSON', '{ invalid', 'DEVOTIONAL_BOOKS_SOURCE_INVALID'],
    ['错误 shape', '[]', 'DEVOTIONAL_BOOKS_SOURCE_INVALID'],
    ['含越界文件字段', '{"unsafe":{"file":"contacts.json"}}', 'DEVOTIONAL_BOOKS_SOURCE_INVALID'],
  ])('runtime 配置%s时失败关闭', async (_label, source, expectedCode) => {
    await fs.writeFile(path.join(dataDir, 'devotional-books.json'), source, 'utf-8');

    await expect(repository.listDevotionalBooks()).rejects.toMatchObject({
      code: expectedCode,
      statusCode: 500,
    });
  });

  test('runtime 书籍日历损坏时不回退或覆盖证据', async () => {
    await fs.writeFile(path.join(dataDir, 'kuangye-calendar.json'), '{ broken calendar', 'utf-8');

    await expect(repository.saveDevotionalCalendar(
      'kuangye',
      [calendarItem('2027-04-01', '新内容')],
    )).rejects.toMatchObject({ code: 'DEVOTIONAL_CALENDAR_SOURCE_INVALID', statusCode: 500 });
    expect(await fs.readFile(path.join(dataDir, 'kuangye-calendar.json'), 'utf-8')).toBe('{ broken calendar');
    await expect(fs.access(path.join(dataDir, 'saint-calendar.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('单个日历源的重复日期、错误 total_count 与循环 id/date 冲突均失败关闭', async () => {
    await writeDataFile('devotional-books.json', {
      mrlg: { name: '每日灵粮', file: 'mrlg-calendar.json' },
    });
    const invalidPayloads = [
      {
        data: [
          { id: '1-1', date: '2026-01-01', content: '循环项' },
          { id: '2026-01-01', date: '2026-01-01', content: '同日精确项' },
        ],
        total_count: 2,
      },
      {
        data: [calendarItem('2027-01-01', '计数不符')],
        total_count: 2,
      },
      {
        data: [{ id: '1-1', date: '2026-02-02', content: '循环 id 与日期冲突' }],
        total_count: 1,
      },
    ];

    for (const payload of invalidPayloads) {
      await writeDataFile('mrlg-calendar.json', payload);
      await expect(repository.getDevotionalCalendarByBook('2026-01-01', 'mrlg')).rejects.toMatchObject({
        code: 'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
        statusCode: 500,
      });
    }
  });

  test('direct import 拒绝循环 id 与 date 月日不一致并准确计入 rejected', async () => {
    await expect(repository.saveDevotionalCalendar('mrlg', [
      { id: '1-1', date: '2026-02-02', content: '冲突输入' },
    ])).rejects.toMatchObject({
      code: 'EMPTY_CALENDAR_IMPORT',
      statusCode: 400,
      details: expect.objectContaining({ rejected: 1 }),
    });
  });

  test('saveSaintCalendar 拒绝空导入且不清空现有 authority', async () => {
    const existing = authorityPayload();
    await writeDataFile('saint-calendar.json', existing);

    await expect(repository.saveSaintCalendar([])).rejects.toMatchObject({
      code: 'EMPTY_SAINT_CALENDAR',
      statusCode: 400,
    });
    expect(await readDataFile('saint-calendar.json')).toEqual(existing);
  });

  test('saveSaintCalendar 使用当前启用书主数据与派生 authority 的同一事务语义', async () => {
    const result = await repository.saveSaintCalendar([
      calendarItem('2026-03-11', '旧入口导入的新内容'),
    ]);

    const bookPayload = await readDataFile('kuangye-calendar.json');
    const authority = await readDataFile('saint-calendar.json');
    const bookEntry = bookPayload.data.find(item => item.date === '2026-03-11');
    const authorityEntry = authority.data.find(item => item.date === '2026-03-11');
    expect(result).toEqual(expect.objectContaining({
      bookKey: 'kuangye',
      file: 'kuangye-calendar.json',
      updated: 1,
      authoritySynced: true,
      authorityTotal: bookPayload.total_count,
    }));
    expect(bookEntry.content).toBe('旧入口导入的新内容');
    expect(authorityEntry.content).toBe(bookEntry.content);
    expect(authority.total_count).toBe(bookPayload.total_count);
  });

  test('准确报告 rejected/duplicates，重复日期以最后一个有效条目为准', async () => {
    const result = await repository.saveDevotionalCalendar('mrlg', [
      { id: '5-1', date: '2027-05-01', content: '第一份' },
      { date: 'not-a-date', content: '无效项' },
      calendarItem('2027-05-01', '最后一份'),
    ]);

    expect(result).toEqual(expect.objectContaining({
      parsed: 1,
      rejected: 1,
      duplicates: 1,
      added: 1,
      total: 1,
      file: 'mrlg-calendar.json',
    }));
    expect((await readDataFile('mrlg-calendar.json')).data[0]).toEqual(expect.objectContaining({
      id: '5-1',
      content: '最后一份',
    }));
  });

  test('incoming 同 recurring id 跨年及 recurring/exact 同月日统一归并', async () => {
    const result = await repository.saveDevotionalCalendar('mrlg', [
      { id: '1-1', date: '2026-01-01', content: '2026 循环内容' },
      { id: '1-1', date: '2027-01-01', content: '2027 循环内容' },
      { date: '2028-01-01', content: '最后的精确日期内容' },
    ]);

    expect(result).toEqual(expect.objectContaining({
      parsed: 1,
      duplicates: 2,
      added: 1,
      total: 1,
    }));
    expect((await readDataFile('mrlg-calendar.json')).data).toEqual([
      expect.objectContaining({
        id: '1-1',
        date: '2028-01-01',
        content: '最后的精确日期内容',
      }),
    ]);
  });

  test('authority 的 meta.bookKey 与 active 不符时从 active 完整重建', async () => {
    await writeDataFile('saint-calendar.json', authorityPayload({
      bookKey: 'mrlg',
      version: 7,
      content: '错误发送源',
    }));

    const result = await repository.getSaintCalendar('2026-03-11');
    const authority = await readDataFile('saint-calendar.json');

    expect(result.content).not.toBe('错误发送源');
    expect(result.bookKey).toBe('kuangye');
    expect(authority.meta).toEqual(expect.objectContaining({
      bookKey: 'kuangye',
      bookFile: 'kuangye-calendar.json',
      version: 8,
    }));
    expect(authority.total_count).toBeGreaterThan(300);
  });

  test('同 key/file 但 bookVersion 或 bookTotal 陈旧时从主书全量重建 authority', async () => {
    await writeDataFile('kuangye-calendar.json', {
      data: [calendarItem('2026-03-11', '主书版本 9 的新正文')],
      total_count: 1,
      meta: { version: 9, bookKey: 'kuangye' },
    });
    const staleAuthority = authorityPayload({
      bookKey: 'kuangye',
      version: 4,
      content: '陈旧 authority 正文',
    });
    staleAuthority.meta.bookVersion = 9;
    staleAuthority.meta.bookTotal = 365;
    staleAuthority.meta.bookConfigFingerprint = JSON.stringify([
      'kuangye-calendar.json',
      '旷野的筵席',
      '倪柝声',
      '以上内容选自倪柝声弟兄的《旷野的筵席》，由泛亚基督徒聚会中文读经组按日转载',
      '',
    ]);
    await writeDataFile('saint-calendar.json', staleAuthority);

    const result = await repository.getSaintCalendar('2026-03-11');
    const rebuilt = await readDataFile('saint-calendar.json');

    expect(result.content).toBe('主书版本 9 的新正文');
    expect(rebuilt.meta).toEqual(expect.objectContaining({
      bookKey: 'kuangye',
      bookFile: 'kuangye-calendar.json',
      bookVersion: 9,
      bookTotal: rebuilt.total_count,
      version: 5,
    }));
    expect(rebuilt.total_count).toBeGreaterThan(300);
  });

  test('bookConfigFingerprint 与当前 merged config 不符时重建 authority 元数据投影', async () => {
    await repository.saveDevotionalCalendar(
      'kuangye',
      [calendarItem('2026-03-11', '配置指纹测试正文')],
      { overwrite: true },
    );
    const before = await readDataFile('saint-calendar.json');
    const runtimeBooks = await readDataFile('devotional-books.json');
    runtimeBooks.kuangye.name = '更新后的书名';
    runtimeBooks.kuangye.author = '更新后的作者';
    await writeDataFile('devotional-books.json', runtimeBooks);

    const result = await repository.getSaintCalendar('2026-03-11');
    const rebuilt = await readDataFile('saint-calendar.json');

    expect(rebuilt.meta.version).toBe(before.meta.version + 1);
    expect(rebuilt.meta.bookConfigFingerprint).not.toBe(before.meta.bookConfigFingerprint);
    expect(result).toEqual(expect.objectContaining({
      bookName: '更新后的书名',
      author: '更新后的作者',
    }));
  });

  test('主书同 version/total 但正文被手改时由 bookDigest 检出并重建 authority', async () => {
    await repository.saveDevotionalCalendar(
      'kuangye',
      [calendarItem('2026-03-11', '摘要测试旧正文')],
      { overwrite: true },
    );
    const beforeAuthority = await readDataFile('saint-calendar.json');
    const runtimeBook = await readDataFile('kuangye-calendar.json');
    runtimeBook.data.find(item => item.date === '2026-03-11').content = '同版本手改后的新正文';
    await writeDataFile('kuangye-calendar.json', runtimeBook);

    const result = await repository.getSaintCalendar('2026-03-11');
    const rebuilt = await readDataFile('saint-calendar.json');

    expect(result.content).toBe('同版本手改后的新正文');
    expect(rebuilt.meta.bookVersion).toBe(beforeAuthority.meta.bookVersion);
    expect(rebuilt.meta.version).toBe(beforeAuthority.meta.version + 1);
    expect(rebuilt.meta.bookDigest).not.toBe(beforeAuthority.meta.bookDigest);
    expect(rebuilt.meta.bookDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  test('authority 同 shape/长度但正文被手改时由 authorityDigest 检出并恢复投影', async () => {
    await repository.saveDevotionalCalendar(
      'kuangye',
      [calendarItem('2026-03-11', 'authority 摘要对应的主书正文')],
      { overwrite: true },
    );
    const authority = await readDataFile('saint-calendar.json');
    const originalVersion = authority.meta.version;
    const originalDigest = authority.meta.authorityDigest;
    authority.data.find(item => item.date === '2026-03-11').content = '被手改的投影正文';
    await writeDataFile('saint-calendar.json', authority);

    const result = await repository.getSaintCalendar('2026-03-11');
    const rebuilt = await readDataFile('saint-calendar.json');

    expect(result.content).toBe('authority 摘要对应的主书正文');
    expect(rebuilt.meta.version).toBe(originalVersion + 1);
    expect(rebuilt.meta.authorityDigest).not.toBe(originalDigest);
    expect(rebuilt.meta.authorityDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  test('authority 的 meta 或条目含可清洗伪造 key 时不视为 active 所有权', async () => {
    for (const { metaBookKey, entryBookKey } of [
      { metaBookKey: '../kuangye', entryBookKey: 'kuangye' },
      { metaBookKey: 'kuangye', entryBookKey: '../kuangye' },
    ]) {
      const payload = authorityPayload({ bookKey: 'kuangye', content: '伪造 authority 内容' });
      payload.meta.bookKey = metaBookKey;
      payload.data[0].bookKey = entryBookKey;
      await writeDataFile('saint-calendar.json', payload);

      const result = await repository.getSaintCalendar('2026-03-11');
      const rebuilt = await readDataFile('saint-calendar.json');
      expect(result.content).not.toBe('伪造 authority 内容');
      expect(rebuilt.meta.bookKey).toBe('kuangye');
      expect(rebuilt.data.every(item => item.bookKey === 'kuangye')).toBe(true);
    }
  });

  test('损坏 authority 对启用书操作失败关闭且不被自动覆盖', async () => {
    const authorityPath = path.join(dataDir, 'saint-calendar.json');
    await fs.writeFile(authorityPath, '{ broken authority', 'utf-8');

    await expect(repository.getSaintCalendar('2026-03-11')).rejects.toMatchObject({
      code: 'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      statusCode: 500,
    });
    expect(await fs.readFile(authorityPath, 'utf-8')).toBe('{ broken authority');
  });

  test('active 配置不存在时不信任 bookKey 看似匹配的遗留 authority', async () => {
    process.env.DEVOTIONAL_BOOK = 'missing-active';
    await writeDataFile('saint-calendar.json', authorityPayload({
      bookKey: 'missing-active',
      content: '不应被信任的遗留内容',
    }));

    let capturedError;
    try {
      await repository.getSaintCalendar('2026-03-11');
    } catch (error) {
      capturedError = error;
    }
    expect(capturedError).toMatchObject({
      code: 'ACTIVE_DEVOTIONAL_BOOK_MISSING',
      statusCode: 500,
    });
    expect(capturedError.details).toBeUndefined();
  });

  test('非法 DEVOTIONAL_BOOK 环境值失败关闭，不清洗成另一书籍', async () => {
    process.env.DEVOTIONAL_BOOK = '../kuangye';
    const existing = authorityPayload({ content: '不应被返回的内容' });
    await writeDataFile('saint-calendar.json', existing);

    let capturedError;
    try {
      await repository.getSaintCalendar('2026-03-11');
    } catch (error) {
      capturedError = error;
    }
    expect(capturedError).toMatchObject({
      code: 'ACTIVE_DEVOTIONAL_BOOK_INVALID',
      statusCode: 500,
    });
    expect(capturedError.details).toBeUndefined();
    expect(await readDataFile('saint-calendar.json')).toEqual(existing);
  });

  test('循环 month-day 条目跨年查询时返回请求年份日期', async () => {
    const result = await repository.getDevotionalCalendarByBook('2027-01-01', 'kuangye');

    expect(result).toEqual(expect.objectContaining({
      id: '2027-01-01',
      date: '2027-01-01',
      year: 2027,
      month: 1,
      day: 1,
    }));
  });

  test('多文件提交后续写失败时逆序回滚已写入的书籍主数据', async () => {
    const originalBook = {
      data: [calendarItem('2027-06-01', '提交前内容')],
      total_count: 1,
      meta: { version: 4, bookKey: 'kuangye' },
    };
    const originalAuthority = authorityPayload({ date: '2027-06-01', content: '提交前内容' });
    await writeDataFile('kuangye-calendar.json', originalBook);
    await writeDataFile('saint-calendar.json', originalAuthority);

    const authorityPath = path.join(dataDir, 'saint-calendar.json');
    const originalRename = fs.rename.bind(fs);
    let injected = false;
    const renameSpy = jest.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (!injected && path.resolve(destination) === authorityPath) {
        injected = true;
        const error = new Error('injected authority write failure');
        error.code = 'EIO';
        throw error;
      }
      return await originalRename(source, destination);
    });

    try {
      await expect(repository.saveDevotionalCalendar(
        'kuangye',
        [calendarItem('2027-06-02', '不应部分提交')],
      )).rejects.toThrow('injected authority write failure');
    } finally {
      renameSpy.mockRestore();
    }

    expect(await readDataFile('kuangye-calendar.json')).toEqual(originalBook);
    expect(await readDataFile('saint-calendar.json')).toEqual(originalAuthority);
    await expect(fs.access(path.join(dataDir, 'devotional-books.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('reading-plan repository Bible plan save contract', () => {
  test('按完整业务日期动态渲染星期，且不修改年度循环源数据', async () => {
    const recurring = bibleReadingPlan(
      '7-21',
      '❤️{YEAR}读经计划❤️\n07 月 21 日 ({WEEKDAY})\n诗篇29-30篇',
    );
    await writeDataFile('reading-plans.json', [recurring]);

    await expect(repository.getBibleReadingPlan('2026-07-21')).resolves.toEqual({
      ...recurring,
      content: '❤️{YEAR}读经计划❤️\n07 月 21 日 (星期二)\n诗篇29-30篇',
    });
    await expect(repository.getBibleReadingPlan('2027-07-21')).resolves.toEqual({
      ...recurring,
      content: '❤️{YEAR}读经计划❤️\n07 月 21 日 (星期三)\n诗篇29-30篇',
    });
    await expect(repository.getBibleReadingPlan('7-21')).resolves.toEqual(recurring);
    expect(await readDataFile('reading-plans.json')).toEqual([recurring]);
  });

  test('闰日计划按闰年真实星期渲染', async () => {
    const leapDay = bibleReadingPlan(
      '2-29',
      '❤️{YEAR}读经计划❤️\n02 月 29 日（{WEEKDAY}）\n闰日读经',
    );
    await writeDataFile('reading-plans-leap.json', [leapDay]);

    await expect(repository.getBibleReadingPlan('2028-02-29')).resolves.toEqual({
      ...leapDay,
      content: '❤️{YEAR}读经计划❤️\n02 月 29 日（星期二）\n闰日读经',
    });
  });

  test('闰年使用 2/21-3/15 覆盖窗口，平年和窗口外日期继续使用平年全年计划', async () => {
    await expect(repository.getBibleReadingPlan('2028-02-28')).resolves.toEqual(
      expect.objectContaining({
        chapters: ['民数记17-18章', '马可福音6章14-29节'],
        content: expect.stringContaining('02 月 28 日 (星期一)'),
      }),
    );
    await expect(repository.getBibleReadingPlan('2028-02-29')).resolves.toEqual(
      expect.objectContaining({
        chapters: ['民数记19-20章', '马可福音6章30-56节'],
        content: expect.stringContaining('02 月 29 日 (星期二)'),
      }),
    );
    await expect(repository.getBibleReadingPlan('2028-03-01')).resolves.toEqual(
      expect.objectContaining({
        chapters: ['民数记21-22章', '马可福音7章1-13节'],
        content: expect.stringContaining('03 月 01 日 (星期三)'),
      }),
    );
    // 窗口内其余日期同样命中闰年覆盖（3/2 属于 24 天窗口）
    await expect(repository.getBibleReadingPlan('2028-03-02')).resolves.toEqual(
      expect.objectContaining({
        chapters: ['民数记23-25章', '马可福音7章14-37节'],
        content: expect.stringContaining('03 月 02 日 (星期四)'),
      }),
    );

    await expect(repository.getBibleReadingPlan('2026-02-28')).resolves.toEqual(
      expect.objectContaining({
        chapters: ['民数记20-22章', '马可福音7章1-13节'],
        content: expect.stringContaining('02 月 28 日 (星期六)'),
      }),
    );
    // 窗口结束后（3/16 起）回退平年全年计划，且与窗口末日无缝衔接
    await expect(repository.getBibleReadingPlan('2028-03-16')).resolves.toEqual(
      expect.objectContaining({
        chapters: ['申命记28-29章', '马可福音14章54-72节'],
        content: expect.stringContaining('03 月 16 日 (星期四)'),
      }),
    );
  });

  test('兼容 legacy 数组、recurring M-D 与 exact YYYY-MM-DD，并以 existing-wins 去重', async () => {
    const recurring = bibleReadingPlan('1-1', '年度循环内容');
    const exact = bibleReadingPlan('2025-01-01', '2025 特定内容');
    await writeDataFile('reading-plans.json', [recurring]);

    await expect(repository.saveBibleReadingPlans([exact])).resolves.toEqual({ added: 1, total: 2 });
    const firstPayload = await readDataFile('reading-plans.json');
    expect(firstPayload).toEqual(expect.objectContaining({
      total_count: 2,
      meta: expect.objectContaining({ version: 1, source: 'api-import' }),
    }));
    expect(firstPayload.data).toEqual(expect.arrayContaining([recurring, exact]));
    await expect(repository.getBibleReadingPlan('2025-01-01')).resolves.toEqual(exact);
    await expect(repository.getBibleReadingPlan('2026-01-01')).resolves.toEqual(recurring);

    const beforeDuplicateImport = await fs.readFile(path.join(dataDir, 'reading-plans.json'), 'utf8');
    await expect(repository.saveBibleReadingPlans([
      bibleReadingPlan('2025-01-01', '不应覆盖 existing 的内容'),
    ])).resolves.toEqual({ added: 0, total: 2 });
    expect(await fs.readFile(path.join(dataDir, 'reading-plans.json'), 'utf8'))
      .toBe(beforeDuplicateImport);
  });

  test('同一批 canonical identity 重复时整体拒绝且不创建 runtime 文件', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(repository.saveBibleReadingPlans([
        bibleReadingPlan('1-1', '第一条'),
        bibleReadingPlan('01-01', '同一 canonical identity'),
      ])).rejects.toMatchObject({
        name: 'BibleReadingPlanRepositoryError',
        code: 'DUPLICATE_BIBLE_READING_PLAN_IDENTITY',
        statusCode: 400,
        details: expect.objectContaining({ identity: '1-1', firstIndex: 0, index: 1 }),
      });
    } finally {
      errorSpy.mockRestore();
    }
    await expect(fs.access(path.join(dataDir, 'reading-plans.json')))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });

  test.each([
    ['非数组', null, 'INVALID_BIBLE_READING_PLANS'],
    ['空数组', [], 'EMPTY_BIBLE_READING_PLANS'],
    ['非对象 item', [null], 'INVALID_BIBLE_READING_PLAN_ITEM'],
    ['虚假 recurring 日期', [bibleReadingPlan('2-30')], 'INVALID_BIBLE_READING_PLAN_ITEM'],
    ['虚假 exact 日期', [bibleReadingPlan('2026-02-29')], 'INVALID_BIBLE_READING_PLAN_ITEM'],
    ['空 content', [bibleReadingPlan('1-1', '   ')], 'INVALID_BIBLE_READING_PLAN_ITEM'],
    ['id/date 不一致', [{ id: '1-1', date: '1-2', content: '不一致' }], 'INVALID_BIBLE_READING_PLAN_ITEM'],
    ['id/date identity 类型混用', [{ id: '1-1', date: '2025-01-01', content: 'identity 模糊' }], 'INVALID_BIBLE_READING_PLAN_ITEM'],
    ['非 JSON 值', [bibleReadingPlan('1-1', '内容', { invalid: () => true })], 'INVALID_BIBLE_READING_PLAN_ITEM'],
  ])('拒绝%s并保持文件系统不变', async (_label, input, code) => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(repository.saveBibleReadingPlans(input)).rejects.toMatchObject({
        name: 'BibleReadingPlanRepositoryError',
        code,
        statusCode: 400,
      });
    } finally {
      errorSpy.mockRestore();
    }
    await expect(fs.access(path.join(dataDir, 'reading-plans.json')))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });

  test.each([
    ['缺少 data', { unexpected: [] }],
    ['data 非数组', { data: 'bad' }],
    ['total_count 错误', { data: [bibleReadingPlan('1-1')], total_count: 2 }],
    ['meta shape 错误', { data: [bibleReadingPlan('1-1')], total_count: 1, meta: [] }],
    ['已有 item 无效', { data: [bibleReadingPlan('2-30')], total_count: 1 }],
    ['已有 canonical 重复', {
      data: [bibleReadingPlan('1-1'), bibleReadingPlan('01-01')],
      total_count: 2,
    }],
  ])('现有 source %s 时失败关闭且不覆盖证据', async (_label, source) => {
    await writeDataFile('reading-plans.json', source);
    const before = await fs.readFile(path.join(dataDir, 'reading-plans.json'), 'utf8');
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(repository.saveBibleReadingPlans([bibleReadingPlan('1-2')]))
        .rejects.toMatchObject({
          name: 'BibleReadingPlanRepositoryError',
          code: 'BIBLE_READING_PLAN_SOURCE_INVALID',
          statusCode: 500,
        });
    } finally {
      errorSpy.mockRestore();
    }
    expect(await fs.readFile(path.join(dataDir, 'reading-plans.json'), 'utf8')).toBe(before);
  });

  test('损坏 JSON 保存失败关闭并包装为 source error，不覆盖原始字节', async () => {
    const filePath = path.join(dataDir, 'reading-plans.json');
    const damaged = '{ damaged json';
    await fs.writeFile(filePath, damaged, 'utf8');
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(repository.saveBibleReadingPlans([bibleReadingPlan('1-2')]))
        .rejects.toMatchObject({
          name: 'BibleReadingPlanRepositoryError',
          code: 'BIBLE_READING_PLAN_SOURCE_INVALID',
          statusCode: 500,
          cause: expect.any(SyntaxError),
        });
    } finally {
      errorSpy.mockRestore();
    }
    expect(await fs.readFile(filePath, 'utf8')).toBe(damaged);
  });

  test('runtime 缺失时回退真实 static recurring；runtime 损坏时不静默回退', async () => {
    await expect(repository.getBibleReadingPlan('2026-01-01')).resolves.toEqual(
      expect.objectContaining({ id: '1-1', date: '1-1' }),
    );

    await writeDataFile('reading-plans.json', { data: 'bad' });
    await expect(repository.getBibleReadingPlan('2026-01-01')).rejects.toMatchObject({
      name: 'BibleReadingPlanRepositoryError',
      code: 'BIBLE_READING_PLAN_SOURCE_INVALID',
      statusCode: 500,
    });
  });

  test('并发不同 identity 不丢数据，并发相同 identity 仅一个请求实际新增', async () => {
    const distinctResults = await Promise.all([
      repository.saveBibleReadingPlans([bibleReadingPlan('1-1')]),
      repository.saveBibleReadingPlans([bibleReadingPlan('2025-01-01')]),
    ]);
    expect(distinctResults.map(result => result.added)).toEqual([1, 1]);
    expect(distinctResults.map(result => result.total).sort((a, b) => a - b)).toEqual([1, 2]);
    expect((await readDataFile('reading-plans.json')).data).toHaveLength(2);

    await fs.rm(path.join(dataDir, 'reading-plans.json'), { force: true });
    const sameResults = await Promise.all([
      repository.saveBibleReadingPlans([bibleReadingPlan('2-1', '请求 A')]),
      repository.saveBibleReadingPlans([bibleReadingPlan('2-1', '请求 B')]),
    ]);
    expect(sameResults.map(result => result.added).sort((a, b) => a - b)).toEqual([0, 1]);
    expect(sameResults.map(result => result.total)).toEqual([1, 1]);
    const payload = await readDataFile('reading-plans.json');
    expect(payload.total_count).toBe(1);
    expect(payload.data).toHaveLength(1);
  });

  test('原子 rename 写失败时上抛原错误并保留原 source', async () => {
    const original = {
      data: [bibleReadingPlan('1-1', '原内容')],
      total_count: 1,
      meta: { version: 4, source: 'test' },
    };
    await writeDataFile('reading-plans.json', original);
    const filePath = path.join(dataDir, 'reading-plans.json');
    const originalRename = fs.rename.bind(fs);
    const writeError = Object.assign(new Error('injected reading plan write failure'), { code: 'EIO' });
    let injected = false;
    const renameSpy = jest.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (!injected && path.resolve(destination) === filePath) {
        injected = true;
        throw writeError;
      }
      return await originalRename(source, destination);
    });
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await expect(repository.saveBibleReadingPlans([bibleReadingPlan('1-2')]))
        .rejects.toBe(writeError);
    } finally {
      renameSpy.mockRestore();
      errorSpy.mockRestore();
    }
    expect(await readDataFile('reading-plans.json')).toEqual(original);
  });
});
