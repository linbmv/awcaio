import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import { signTokens } from '../../../backend/auth/jwt.js';
import {
  buildContentRouter,
  installContentImportBodyParser,
} from '../../../backend/routes/content.js';

const REAL_CALENDAR_PATH = path.join(process.cwd(), 'static-data', 'kuangye-calendar.json');
const TWO_MEGABYTES = 2 * 1024 * 1024;

let realCalendarPayload;
let realCalendarBytes;

function createAdminAuthHeaders() {
  const token = signTokens({ role: 'admin', method: 'content-import-test' }).accessToken;
  return { Authorization: `Bearer ${token}` };
}

function createDbStub() {
  return {
    listDevotionalBooks: jest.fn(async () => ({})),
    getActiveDevotionalBookKey: jest.fn(async () => 'kuangye'),
    getDevotionalFootnoteSettings: jest.fn(async () => ({
      enabled: true,
      template: '以上内容选自{作者}{弟兄/姐妹}的《{书名}》，由泛亚基督徒聚会中文读经组按日转载',
      version: 0,
    })),
    saveDevotionalFootnoteSettings: jest.fn(async settings => ({ ...settings, version: 1 })),
    setActiveDevotionalBook: jest.fn(async bookKey => ({
      changed: true,
      previousActiveBookKey: 'kuangye',
      activeBookKey: bookKey,
    })),
    deleteDevotionalBook: jest.fn(async bookKey => ({
      deleted: true,
      bookKey,
      mode: 'deleted',
      fileDeleted: true,
      filesDeleted: 1,
      archivePath: `backups/devotional-trash/${bookKey}-20260728-000000-abcdef`,
    })),
    renderDevotionalDeliveryPreview: jest.fn(async payload => ({
      content: `后端预览：${payload.entry?.content || ''}`,
    })),
    getDevotionalBook: jest.fn(async () => null),
    getSaintCalendar: jest.fn(async () => null),
    getDevotionalCalendarByBook: jest.fn(async () => null),
    saveDevotionalBook: jest.fn(async (bookKey, bookInfo) => ({ key: bookKey, ...bookInfo })),
    saveBibleReadingPlans: jest.fn(async plans => ({ added: plans.length, total: plans.length })),
    saveDevotionalCalendar: jest.fn(async (bookKey, items) => ({
      bookKey,
      file: `${bookKey}-calendar.json`,
      added: items.length,
      updated: 0,
      skipped: 0,
      total: items.length,
      parsed: items.length,
      rejected: 0,
      duplicates: 0,
      authoritySynced: true,
      authorityTotal: items.length,
    })),
    transformDevotionalCalendar: jest.fn(async (bookKey, options) => ({
      success: true,
      bookKey,
      bookName: '测试书籍',
      file: `${bookKey}-calendar.json`,
      dryRun: options.dryRun,
      applied: !options.dryRun,
      total: 365,
      changed: 12,
      unchanged: 353,
      converted: options.toSimplified ? 12 : 0,
      replaced: options.replacements?.length ? 5 : 0,
      changedFields: 17,
      replacementCounts: (options.replacements || []).map(item => ({ ...item, count: 5 })),
      samples: [],
      sourceDigest: 'a'.repeat(64),
      resultDigest: options.dryRun ? 'a'.repeat(64) : 'b'.repeat(64),
      authoritySynced: !options.dryRun,
      authorityTotal: options.dryRun ? null : 365,
    })),
  };
}

function createApp(db) {
  const app = express();

  // 与 server.js 保持同一装配顺序：导入入口先认证并使用 2MB 解析器，
  // 其余入口随后经过 Express 默认约 100KB 的 JSON 解析器。
  installContentImportBodyParser(app);
  app.use(express.json({ encoding: 'utf-8' }));
  app.post('/api/ordinary-json', (_req, res) => res.status(200).json({ success: true }));
  app.use('/api', buildContentRouter({
    db,
    ingestManualCheckinEvent: jest.fn(),
    buildUserLookupMap: jest.fn(),
  }));
  app.use((error, _req, res, _next) => {
    const status = error?.statusCode || error?.status || 500;
    res.status(status).json({
      success: false,
      code: error?.code || error?.type || 'REQUEST_FAILED',
      error: error?.message || '请求失败',
    });
  });

  return app;
}

function validCalendarItem() {
  return { date: '2026-03-11', content: '今日内容' };
}

function repositoryError(code, message, statusCode, details) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  if (details !== undefined) error.details = details;
  return error;
}

beforeAll(async () => {
  const rawCalendar = await fs.readFile(REAL_CALENDAR_PATH, 'utf-8');
  realCalendarBytes = Buffer.byteLength(rawCalendar, 'utf-8');
  realCalendarPayload = JSON.parse(rawCalendar);
});

describe('content import API contract', () => {
  let db;
  let app;
  let authHeaders;

  beforeEach(() => {
    db = createDbStub();
    app = createApp(db);
    authHeaders = createAdminAuthHeaders();
  });

  test('两个书籍列表入口把对象 Map、原生 Map 和数组统一为带 key 的排序数组', async () => {
    db.listDevotionalBooks
      .mockResolvedValueOnce(new Map([
        ['shengtulili', { name: '圣徒日历', file: 'shengtulili-calendar.json' }],
        ['kuangye', { name: '旷野的筵席', file: 'kuangye-calendar.json' }],
      ]))
      .mockResolvedValueOnce([
        { key: 'shengtulili', name: '圣徒日历', file: 'shengtulili-calendar.json' },
        { key: 'kuangye', name: '旷野的筵席', file: 'kuangye-calendar.json' },
      ]);

    const dedicatedResponse = await request(app)
      .get('/api/admin/devotional-books')
      .set(authHeaders);
    const genericResponse = await request(app)
      .get('/api/admin/content')
      .query({ type: 'devotional-books' })
      .set(authHeaders);

    expect(dedicatedResponse.status).toBe(200);
    expect(genericResponse.status).toBe(200);
    expect(dedicatedResponse.body.books).toEqual([
      { key: 'kuangye', name: '旷野的筵席', file: 'kuangye-calendar.json' },
      { key: 'shengtulili', name: '圣徒日历', file: 'shengtulili-calendar.json' },
    ]);
    expect(genericResponse.body.books).toEqual(dedicatedResponse.body.books);
    expect(dedicatedResponse.body.activeBookKey).toBe('kuangye');
    expect(genericResponse.body.activeBookKey).toBe('kuangye');
  });

  test('圣徒日历脚标设置需要管理员认证，并原样委托仓储读写', async () => {
    const unauthenticated = await request(app)
      .put('/api/admin/devotional-footnote')
      .send({ enabled: false, template: '脚标模板' });
    expect(unauthenticated.status).toBe(401);
    expect(db.saveDevotionalFootnoteSettings).not.toHaveBeenCalled();

    const read = await request(app)
      .get('/api/admin/devotional-footnote')
      .set(authHeaders);
    expect(read.status).toBe(200);
    expect(read.body).toEqual(expect.objectContaining({ enabled: true, version: 0 }));

    const saved = await request(app)
      .put('/api/admin/devotional-footnote')
      .set(authHeaders)
      .send({ enabled: false, template: '脚标模板' });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ enabled: false, template: '脚标模板', version: 1 });
    expect(db.saveDevotionalFootnoteSettings).toHaveBeenCalledWith({
      enabled: false,
      template: '脚标模板',
    });
  });

  test('按书日期接口可显式返回带全局脚标设置的真实发送内容', async () => {
    db.getSaintCalendar.mockResolvedValueOnce({
      id: '2026-03-11',
      content: '正文\n\n脚标',
    });

    const response = await request(app)
      .get('/api/admin/devotional-books/kuangye/calendar')
      .query({ date: '2026-03-11', forSend: 'true' })
      .set(authHeaders);

    expect(response.status).toBe(200);
    expect(response.body.content).toBe('正文\n\n脚标');
    expect(db.getSaintCalendar).toHaveBeenCalledWith('2026-03-11', {
      bookKey: 'kuangye',
      forSend: true,
    });
    expect(db.getDevotionalCalendarByBook).not.toHaveBeenCalled();

    const invalid = await request(app)
      .get('/api/admin/devotional-books/kuangye/calendar')
      .query({ date: '2026-03-11', forSend: 'yes' })
      .set(authHeaders);
    expect(invalid.status).toBe(400);
  });

  test('当前书籍切换接口需要管理员认证，并委托仓储完成原子切换', async () => {
    const unauthenticated = await request(app)
      .put('/api/admin/devotional-books/active')
      .send({ bookKey: 'hmgq' });
    expect(unauthenticated.status).toBe(401);
    expect(db.setActiveDevotionalBook).not.toHaveBeenCalled();

    const invalid = await request(app)
      .put('/api/admin/devotional-books/active')
      .set(authHeaders)
      .send({ bookKey: '../hmgq' });
    expect(invalid.status).toBe(400);
    expect(db.setActiveDevotionalBook).not.toHaveBeenCalled();

    const switched = await request(app)
      .put('/api/admin/devotional-books/active')
      .set(authHeaders)
      .send({ bookKey: ' HMGQ ' });
    expect(switched.status).toBe(200);
    expect(switched.body).toEqual(expect.objectContaining({ activeBookKey: 'hmgq' }));
    expect(db.setActiveDevotionalBook).toHaveBeenCalledWith('hmgq');
  });

  test('书籍删除接口需要管理员认证，校验 key 并返回物理删除结果', async () => {
    const unauthenticated = await request(app)
      .delete('/api/admin/devotional-books/old-book');
    expect(unauthenticated.status).toBe(401);
    expect(db.deleteDevotionalBook).not.toHaveBeenCalled();

    const invalid = await request(app)
      .delete('/api/admin/devotional-books/bad.key')
      .set(authHeaders);
    expect(invalid.status).toBe(400);
    expect(db.deleteDevotionalBook).not.toHaveBeenCalled();

    const deleted = await request(app)
      .delete('/api/admin/devotional-books/Old-Book')
      .set(authHeaders);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({
      success: true,
      deleted: true,
      bookKey: 'old-book',
      mode: 'deleted',
      fileDeleted: true,
      filesDeleted: 1,
      archivePath: 'backups/devotional-trash/old-book-20260728-000000-abcdef',
    });
    expect(db.deleteDevotionalBook).toHaveBeenCalledWith('old-book');
  });

  test('草稿发送预览需要管理员认证，并原样委托后端发送渲染管线', async () => {
    const payload = {
      book: { name: '旷野的筵席', deliveryLanguage: 'zh' },
      entry: { content: '未保存正文' },
      date: '2026-03-11',
      footnoteSettings: { enabled: false, template: '脚标：{书名}' },
    };
    const unauthenticated = await request(app)
      .post('/api/admin/devotional-books/preview')
      .send(payload);
    expect(unauthenticated.status).toBe(401);
    expect(db.renderDevotionalDeliveryPreview).not.toHaveBeenCalled();

    const preview = await request(app)
      .post('/api/admin/devotional-books/preview')
      .set(authHeaders)
      .send(payload);
    expect(preview.status).toBe(200);
    expect(preview.body).toEqual({ content: '后端预览：未保存正文' });
    expect(db.renderDevotionalDeliveryPreview).toHaveBeenCalledWith(payload);
  });

  test('删除不存在或当前使用中的书籍分别返回 404 和 409', async () => {
    db.deleteDevotionalBook
      .mockResolvedValueOnce({ deleted: false, reason: 'not_found' })
      .mockRejectedValueOnce(repositoryError(
        'ACTIVE_DEVOTIONAL_BOOK_DELETE_FORBIDDEN',
        '不能删除当前启用书籍: kuangye',
        409,
        { bookKey: 'kuangye' },
      ));

    const missing = await request(app)
      .delete('/api/admin/devotional-books/missing-book')
      .set(authHeaders);
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({
      success: false,
      code: 'DEVOTIONAL_BOOK_NOT_FOUND',
      error: '书籍不存在',
    });

    const active = await request(app)
      .delete('/api/admin/devotional-books/kuangye')
      .set(authHeaders);
    expect(active.status).toBe(409);
    expect(active.body).toEqual({
      success: false,
      code: 'ACTIVE_DEVOTIONAL_BOOK_DELETE_FORBIDDEN',
      error: '不能删除当前启用书籍: kuangye',
      details: { bookKey: 'kuangye' },
    });
  });

  test('整本书批量处理需要管理员认证，并原样委托预览与摘要确认参数', async () => {
    const payload = {
      toSimplified: true,
      replacements: [{ from: '上帝', to: '神' }],
      dryRun: true,
    };
    const unauthenticated = await request(app)
      .post('/api/admin/devotional-books/faith-checkbook/transform')
      .send(payload);
    expect(unauthenticated.status).toBe(401);
    expect(db.transformDevotionalCalendar).not.toHaveBeenCalled();

    const preview = await request(app)
      .post('/api/admin/devotional-books/faith-checkbook/transform')
      .set(authHeaders)
      .send(payload);
    expect(preview.status).toBe(200);
    expect(preview.body).toEqual(expect.objectContaining({
      bookKey: 'faith-checkbook',
      dryRun: true,
      applied: false,
      changed: 12,
    }));
    expect(db.transformDevotionalCalendar).toHaveBeenCalledWith('faith-checkbook', payload);

    const invalid = await request(app)
      .post('/api/admin/devotional-books/bad.key/transform')
      .set(authHeaders)
      .send(payload);
    expect(invalid.status).toBe(400);
  });

  test('批量处理的预览过期冲突按 409 返回，不泄露内部路径', async () => {
    db.transformDevotionalCalendar.mockRejectedValueOnce(repositoryError(
      'DEVOTIONAL_TRANSFORM_SOURCE_CHANGED',
      '书籍内容在预览后已发生变化，请重新预览再应用',
      409,
      { bookKey: 'faith-checkbook', file: '/private/runtime/faith-checkbook-calendar.json' },
    ));

    const response = await request(app)
      .post('/api/admin/devotional-books/faith-checkbook/transform')
      .set(authHeaders)
      .send({
        toSimplified: true,
        dryRun: false,
        expectedDigest: 'a'.repeat(64),
      });

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      success: false,
      code: 'DEVOTIONAL_TRANSFORM_SOURCE_CHANGED',
      error: '书籍内容在预览后已发生变化，请重新预览再应用',
      details: { bookKey: 'faith-checkbook' },
    });
    expect(JSON.stringify(response.body)).not.toContain('/private');
  });

  test('不完整目标书籍按 409 返回可操作错误且不泄露内部路径', async () => {
    db.setActiveDevotionalBook.mockRejectedValueOnce(repositoryError(
      'DEVOTIONAL_BOOK_NOT_READY',
      '属灵书籍内容尚未覆盖全年，不能设为当前书籍: hmgq',
      409,
      { bookKey: 'hmgq', missingDayCount: 353 },
    ));

    const response = await request(app)
      .put('/api/admin/devotional-books/active')
      .set(authHeaders)
      .send({ bookKey: 'hmgq' });

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      success: false,
      code: 'DEVOTIONAL_BOOK_NOT_READY',
      error: '属灵书籍内容尚未覆盖全年，不能设为当前书籍: hmgq',
      details: { bookKey: 'hmgq', missingDayCount: 353 },
    });
    expect(JSON.stringify(response.body)).not.toContain('/private');
  });

  test.each([
    ['null', null],
    ['undefined', undefined],
    ['重复 key 数组', [
      { key: 'kuangye', file: 'kuangye-calendar.json' },
      { key: ' KuangYe ', file: 'other-calendar.json' },
    ]],
    ['缺少 file 的数组', [
      { key: 'kuangye', name: '旷野的筵席' },
    ]],
    ['file basename 含点的数组', [
      { key: 'kuangye', file: 'kuangye.v2-calendar.json' },
    ]],
    ['file 含大写字符的数组', [
      { key: 'kuangye', file: 'KuangYe-calendar.JSON' },
    ]],
    ['保留 file 的数组', [
      { key: 'kuangye', file: 'saint-calendar.json' },
    ]],
    ['重复 file 的数组', [
      { key: 'kuangye', file: 'shared-calendar.json' },
      { key: 'other', file: 'shared-calendar.json' },
    ]],
  ])('仓储返回%s书籍列表时 fail-closed，不伪装成空列表', async (_label, rawBooks) => {
    db.listDevotionalBooks.mockResolvedValueOnce(rawBooks);

    const response = await request(app)
      .get('/api/admin/devotional-books')
      .set(authHeaders);

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      code: 'DEVOTIONAL_BOOKS_RESPONSE_INVALID',
      error: '属灵书籍列表响应无效',
    });
  });

  test.each([
    {
      label: '专用导入入口',
      url: '/api/admin/devotional-books/import',
      body: { bookKey: 'kuangye', data: [validCalendarItem()] },
    },
    {
      label: '按书导入入口',
      url: '/api/admin/devotional-books/kuangye/content',
      body: { data: [validCalendarItem()] },
    },
    {
      label: '通用内容入口',
      url: '/api/admin/content',
      body: { type: 'devotional-book-import', bookKey: 'kuangye', data: [validCalendarItem()] },
    },
  ])('$label 不把未提供的元数据传入仓储', async ({ url, body }) => {
    const response = await request(app)
      .post(url)
      .set(authHeaders)
      .send(body);

    expect(response.status).toBe(200);
    expect(db.saveDevotionalCalendar).toHaveBeenCalledTimes(1);
    expect(db.saveDevotionalCalendar.mock.calls[0][2]).toEqual({ overwrite: false });
    expect(response.body).toEqual(expect.objectContaining({
      success: true,
      bookKey: 'kuangye',
      parsed: 1,
      authoritySynced: true,
    }));
  });

  test('只透传请求体中明确提供的可选字段', async () => {
    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({
        bookKey: ' KuangYe ',
        data: [validCalendarItem()],
        overwrite: true,
        defaultYear: 2026,
        name: '旷野的筵席',
        citationTitle: '旷野的筵席',
        honorific: '弟兄',
        deliveryLanguage: 'bilingual',
      });

    expect(response.status).toBe(200);
    expect(db.saveDevotionalCalendar.mock.calls[0][2]).toEqual({
      overwrite: true,
      defaultYear: 2026,
      name: '旷野的筵席',
      citationTitle: '旷野的筵席',
      honorific: '弟兄',
      deliveryLanguage: 'bilingual',
    });
  });

  test('双语 JSON 导入完整保留英文标题、经文和正文', async () => {
    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({
        bookKey: 'faith-checkbook',
        overwrite: true,
        data: [{
          id: '3-11',
          date: '2026-03-11',
          title: '简体标题',
          verse: '简体经文',
          content: '简体正文',
          title_en: ' English title ',
          verse_en: ' English verse ',
          content_en: ' English content ',
        }],
      });

    expect(response.status).toBe(200);
    expect(db.saveDevotionalCalendar.mock.calls[0][1]).toEqual([
      expect.objectContaining({
        id: '3-11',
        date: '2026-03-11',
        content: '简体正文',
        title_en: 'English title',
        verse_en: 'English verse',
        content_en: 'English content',
      }),
    ]);
  });

  test('接受 64 字符 bookKey、128 字符 file 及年份边界的合法输入', async () => {
    const bookKey = `a${'b'.repeat(63)}`;
    const file = `${'a'.repeat(114)}-calendar.json`;
    db.saveDevotionalCalendar.mockImplementationOnce(async (savedBookKey, items) => ({
      bookKey: savedBookKey,
      file,
      added: items.length,
      updated: 0,
      skipped: 0,
      total: items.length,
      parsed: items.length,
      rejected: 0,
      duplicates: 0,
      authoritySynced: false,
      authorityTotal: null,
    }));

    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({
        bookKey,
        file,
        defaultYear: 1900,
        overwrite: false,
        data: [{ date: '1-1', content: '边界内容' }],
      });

    expect(response.status).toBe(200);
    expect(db.saveDevotionalCalendar.mock.calls[0][0]).toBe(bookKey);
    expect(db.saveDevotionalCalendar.mock.calls[0][2]).toEqual({
      overwrite: false,
      defaultYear: 1900,
      file,
    });
    expect(response.body).toEqual(expect.objectContaining({ bookKey, file }));
  });

  test('准确统计非法项和同批重复日期，并与仓储统计合并', async () => {
    db.saveDevotionalCalendar.mockResolvedValueOnce({
      bookKey: 'kuangye',
      file: 'kuangye-calendar.json',
      added: 1,
      updated: 0,
      skipped: 1,
      total: 2,
      parsed: 2,
      rejected: 1,
      duplicates: 1,
      authoritySynced: false,
      authorityTotal: null,
    });

    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({
        bookKey: 'kuangye',
        data: [
          { date: '2026-03-11', content: '先出现的内容' },
          { date: 'not-a-date', content: '非法日期' },
          { date: '2026-03-11', content: '同日后出现的内容' },
          { date: '2026-03-12', content: '' },
          { date: '2026-03-13', content: '第二个有效日期' },
        ],
      });

    expect(response.status).toBe(200);
    const savedItems = db.saveDevotionalCalendar.mock.calls[0][1];
    expect(savedItems).toHaveLength(2);
    expect(savedItems.find(item => item.date === '2026-03-11')?.content).toBe('同日后出现的内容');
    expect(response.body).toEqual(expect.objectContaining({
      parsed: 2,
      skipped: 1,
      rejected: 3,
      duplicates: 2,
      authoritySynced: false,
      authorityTotal: null,
    }));
  });

  test('跨年 recurring 与 exact 同月日归并为一项，最后内容胜出并保留 recurring id', async () => {
    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({
        bookKey: 'kuangye',
        data: [
          { id: '1-1', date: '2026-01-01', content: '2026 recurring' },
          { id: '01-01', date: '2027-01-01', content: '2027 recurring' },
          { date: '2028-01-01', content: '2028 exact 最后内容' },
          { id: '1-2', date: '2028-01-03', content: 'id/date 冲突，应拒绝' },
        ],
      });

    expect(response.status).toBe(200);
    const savedItems = db.saveDevotionalCalendar.mock.calls[0][1];
    expect(savedItems).toEqual([
      expect.objectContaining({
        id: '1-1',
        date: '2028-01-01',
        content: '2028 exact 最后内容',
      }),
    ]);
    expect(response.body).toEqual(expect.objectContaining({
      parsed: 1,
      rejected: 1,
      duplicates: 2,
    }));
  });

  test('数千条 exact 与 recurring 冲突可完成线性索引归并且统计稳定', async () => {
    const exactItems = Array.from({ length: 8000 }, (_unused, index) => {
      const date = new Date(Date.UTC(2000, 0, index + 1)).toISOString().slice(0, 10);
      return { date, content: `exact-${index}` };
    });
    const recurringItems = Array.from({ length: 366 }, (_unused, index) => {
      const date = new Date(Date.UTC(2000, 0, index + 1)).toISOString().slice(0, 10);
      const [, monthText, dayText] = date.split('-');
      return {
        id: `${Number(monthText)}-${Number(dayText)}`,
        date,
        content: `recurring-${index}`,
      };
    });

    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({
        bookKey: 'kuangye',
        data: [...exactItems, ...recurringItems],
      });

    expect(response.status).toBe(200);
    const savedItems = db.saveDevotionalCalendar.mock.calls[0][1];
    expect(savedItems).toHaveLength(366);
    expect(savedItems[0]).toEqual(expect.objectContaining({
      id: '1-1',
      date: '2000-01-01',
      content: 'recurring-0',
    }));
    expect(response.body).toEqual(expect.objectContaining({
      parsed: 366,
      rejected: 0,
      duplicates: 8000,
    }));
  }, 15000);

  test.each([
    ['已同步 active 书', true, 1],
    ['未同步非 active 书', false, null],
  ])('成功 DTO 接受%s的权威源联合契约', async (_label, authoritySynced, authorityTotal) => {
    const baseResult = await createDbStub().saveDevotionalCalendar('kuangye', [validCalendarItem()]);
    db.saveDevotionalCalendar.mockResolvedValueOnce({
      ...baseResult,
      authoritySynced,
      authorityTotal,
    });

    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({ bookKey: 'kuangye', data: [validCalendarItem()] });

    expect(response.status).toBe(200);
    expect(response.body).toEqual(expect.objectContaining({
      authoritySynced,
      authorityTotal,
    }));
  });

  test.each([
    {
      label: '缺少 authoritySynced',
      patch: { authoritySynced: undefined },
    },
    {
      label: '计数字段为字符串',
      patch: { added: '1' },
    },
    {
      label: '缺少 skipped',
      patch: { skipped: undefined },
    },
    {
      label: '计数字段为 NaN',
      patch: { duplicates: Number.NaN },
    },
    {
      label: '计数字段超过 safe integer',
      patch: { total: Number.MAX_SAFE_INTEGER + 1 },
    },
    {
      label: '计数字段为负数',
      patch: { authorityTotal: -1 },
    },
    {
      label: '已同步时 authorityTotal 为 null',
      patch: { authoritySynced: true, authorityTotal: null },
    },
    {
      label: '未同步时 authorityTotal 缺失',
      patch: { authoritySynced: false, authorityTotal: undefined },
    },
    {
      label: '未同步时 authorityTotal 伪造为 0',
      patch: { authoritySynced: false, authorityTotal: 0 },
    },
    {
      label: 'parsed 少报',
      patch: { parsed: 0 },
    },
    {
      label: 'added 加 updated 大于 parsed',
      patch: { added: 1, updated: 1, parsed: 1 },
    },
    {
      label: 'added、updated、skipped 合计与 parsed 不一致',
      patch: { skipped: 1 },
    },
    {
      label: 'total 小于本次变更数',
      patch: { total: 0, added: 1, updated: 0 },
    },
    {
      label: '已同步时 authorityTotal 不等于 total',
      patch: { authoritySynced: true, authorityTotal: 2, total: 1 },
    },
    {
      label: 'file 不符合安全格式',
      patch: { file: '../kuangye-calendar.json' },
    },
    {
      label: 'file 含大写字符',
      patch: { file: 'KuangYe-calendar.JSON' },
    },
    {
      label: 'file basename 含点',
      patch: { file: 'kuangye.v2-calendar.json' },
    },
    {
      label: 'file 使用系统保留名',
      patch: { file: 'saint-calendar.json' },
    },
    {
      label: 'bookKey 不是 canonical 小写',
      patch: { bookKey: 'KuangYe' },
    },
    {
      label: 'file 超过 128 字符',
      patch: { file: `${'a'.repeat(115)}-calendar.json` },
    },
  ])('仓储成功 DTO $label 时 fail-closed', async ({ patch: resultPatch }) => {
    const baseResult = await createDbStub().saveDevotionalCalendar('kuangye', [validCalendarItem()]);
    db.saveDevotionalCalendar.mockResolvedValueOnce({ ...baseResult, ...resultPatch });

    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({ bookKey: 'kuangye', data: [validCalendarItem()] });

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      code: 'CONTENT_IMPORT_FAILED',
      error: '导入失败',
    });
  });

  test('输入校验错误返回稳定的 400 结构', async () => {
    const invalidBookResponse = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({ bookKey: '../kuangye', data: [validCalendarItem()] });
    const emptyImportResponse = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({ bookKey: 'kuangye', data: [] });

    expect(invalidBookResponse.status).toBe(400);
    expect(invalidBookResponse.body).toEqual({
      success: false,
      code: 'INVALID_BOOK_KEY',
      error: 'bookKey 无效',
    });
    expect(emptyImportResponse.status).toBe(400);
    expect(emptyImportResponse.body).toEqual({
      success: false,
      code: 'EMPTY_CALENDAR_IMPORT',
      error: '未解析出有效日历内容',
    });
    expect(db.saveDevotionalCalendar).not.toHaveBeenCalled();
  });

  test.each([
    {
      label: '非数组输入',
      data: { date: '2026-01-01', content: '非数组' },
      code: 'INVALID_BIBLE_READING_PLANS',
      message: '读经计划输入必须是数组',
      details: undefined,
    },
    {
      label: '空数组输入',
      data: [],
      code: 'EMPTY_BIBLE_READING_PLANS',
      message: '读经计划输入不能为空',
      details: undefined,
    },
    {
      label: '非法条目',
      data: [{ id: '1-1', content: '' }],
      code: 'INVALID_BIBLE_READING_PLAN_ITEM',
      message: '读经计划条目 content 不能为空',
      details: { index: 0 },
    },
    {
      label: '批内重复 identity',
      data: [
        { id: '1-1', content: '第一条' },
        { date: '1-1', content: '第二条' },
      ],
      code: 'DUPLICATE_BIBLE_READING_PLAN_IDENTITY',
      message: '同一批读经计划包含重复 identity',
      details: { identity: '1-1', firstIndex: 0, index: 1 },
    },
  ])('Bible reading plan $label保留仓储错误契约并返回 400', async ({
    data,
    code,
    message,
    details,
  }) => {
    db.saveBibleReadingPlans.mockRejectedValueOnce(repositoryError(
      code,
      message,
      400,
      details,
    ));

    const response = await request(app)
      .post('/api/admin/content')
      .set(authHeaders)
      .send({ type: 'bible-reading-plans', data });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      success: false,
      code,
      error: message,
      ...(details === undefined ? {} : { details }),
    });
    expect(db.saveBibleReadingPlans).toHaveBeenCalledTimes(1);
    expect(db.saveBibleReadingPlans).toHaveBeenCalledWith(data);
  });

  test('Bible reading plan 仓储源损坏仍净化为 500，不误映射为输入错误', async () => {
    db.saveBibleReadingPlans.mockRejectedValueOnce(repositoryError(
      'BIBLE_READING_PLAN_SOURCE_INVALID',
      '解析 /private/runtime/reading-plans.json 失败',
      500,
      { file: '/private/runtime/reading-plans.json' },
    ));

    const response = await request(app)
      .post('/api/admin/content')
      .set(authHeaders)
      .send({
        type: 'bible-reading-plans',
        data: [{ date: '2026-01-01', content: '有效输入' }],
      });

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      code: 'BIBLE_READING_PLAN_SOURCE_INVALID',
      error: '读经计划数据源无效',
    });
    expect(JSON.stringify(response.body)).not.toContain('/private/runtime');
  });

  test.each([
    {
      label: 'bookKey 超过 64 字符',
      body: { bookKey: `a${'b'.repeat(64)}`, data: [validCalendarItem()] },
      code: 'INVALID_BOOK_KEY',
    },
    {
      label: 'file 不符合 *-calendar.json',
      body: { bookKey: 'kuangye', file: 'kuangye.json', data: [validCalendarItem()] },
      code: 'INVALID_DEVOTIONAL_FILE',
    },
    {
      label: 'file 含大写字符',
      body: { bookKey: 'kuangye', file: 'KuangYe-calendar.JSON', data: [validCalendarItem()] },
      code: 'INVALID_DEVOTIONAL_FILE',
    },
    {
      label: 'file basename 含点',
      body: { bookKey: 'kuangye', file: 'kuangye.v2-calendar.json', data: [validCalendarItem()] },
      code: 'INVALID_DEVOTIONAL_FILE',
    },
    {
      label: 'file 超过 128 字符',
      body: {
        bookKey: 'kuangye',
        file: `${'a'.repeat(115)}-calendar.json`,
        data: [validCalendarItem()],
      },
      code: 'INVALID_DEVOTIONAL_FILE',
    },
    {
      label: 'defaultYear 不是 number 整数',
      body: { bookKey: 'kuangye', defaultYear: '2026', data: [validCalendarItem()] },
      code: 'INVALID_DEFAULT_YEAR',
    },
    {
      label: 'defaultYear 超出 1900-2999',
      body: { bookKey: 'kuangye', defaultYear: 3000, data: [validCalendarItem()] },
      code: 'INVALID_DEFAULT_YEAR',
    },
    {
      label: 'overwrite 显式提供非 boolean',
      body: { bookKey: 'kuangye', overwrite: 'false', data: [validCalendarItem()] },
      code: 'INVALID_OVERWRITE',
    },
  ])('$label 时在调用仓储前返回 400', async ({ body, code }) => {
    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send(body);

    expect(response.status).toBe(400);
    expect(response.body).toEqual(expect.objectContaining({
      success: false,
      code,
    }));
    expect(db.saveDevotionalCalendar).not.toHaveBeenCalled();
  });

  test('仓储文件冲突映射为 409 并保留可操作详情', async () => {
    db.saveDevotionalCalendar.mockRejectedValueOnce(repositoryError(
      'DEVOTIONAL_FILE_CONFLICT',
      '文件名已被其他书籍使用',
      409,
      { ownerBookKey: 'other-book' },
    ));

    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({ bookKey: 'kuangye', data: [validCalendarItem()] });

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      success: false,
      code: 'DEVOTIONAL_FILE_CONFLICT',
      error: '文件名已被其他书籍使用',
      details: { ownerBookKey: 'other-book' },
    });
  });

  test('系统保留 file 在调用仓储前映射为 409', async () => {
    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({
        bookKey: 'kuangye',
        file: 'saint-calendar.json',
        data: [validCalendarItem()],
      });

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      success: false,
      code: 'DEVOTIONAL_FILE_RESERVED',
      error: 'file 是系统保留文件: saint-calendar.json',
    });
    expect(db.saveDevotionalCalendar).not.toHaveBeenCalled();
  });

  test.each([
    ['ACTIVE_DEVOTIONAL_BOOK_MISSING', '当前启用属灵书籍配置缺失'],
    ['ACTIVE_DEVOTIONAL_BOOK_INVALID', '当前启用属灵书籍配置无效'],
  ])('%s 按服务端配置故障映射为净化后的 500', async (code, publicMessage) => {
    db.saveDevotionalCalendar.mockRejectedValueOnce(repositoryError(
      code,
      '当前启用配置缺失: /private/runtime/devotional-books.json',
      500,
    ));

    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({ bookKey: 'kuangye', data: [validCalendarItem()] });

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      code,
      error: publicMessage,
    });
    expect(JSON.stringify(response.body)).not.toContain('/private/runtime');
  });

  test('仓储损坏源错误以 500 fail-closed，且不泄露内部路径', async () => {
    db.saveDevotionalCalendar.mockRejectedValueOnce(repositoryError(
      'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      '解析 /private/runtime/kuangye-calendar.json 失败',
      500,
    ));

    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({ bookKey: 'kuangye', data: [validCalendarItem()] });

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      code: 'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      error: '属灵日历数据源无效',
    });
    expect(JSON.stringify(response.body)).not.toContain('/private/runtime');
  });

  test('书籍列表和按书日历读取的源损坏错误均返回净化后的结构', async () => {
    db.listDevotionalBooks.mockRejectedValueOnce(repositoryError(
      'DEVOTIONAL_BOOKS_SOURCE_INVALID',
      '解析 /private/runtime/devotional-books.json 失败',
      500,
    ));
    db.getDevotionalCalendarByBook.mockRejectedValueOnce(repositoryError(
      'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      '解析 /private/runtime/kuangye-calendar.json 失败',
      500,
    ));

    const listResponse = await request(app)
      .get('/api/admin/devotional-books')
      .set(authHeaders);
    const calendarResponse = await request(app)
      .get('/api/admin/devotional-books/kuangye/calendar')
      .query({ date: '2026-03-11' })
      .set(authHeaders);

    expect(listResponse.status).toBe(500);
    expect(listResponse.body).toEqual({
      success: false,
      code: 'DEVOTIONAL_BOOKS_SOURCE_INVALID',
      error: '属灵书籍配置源无效',
    });
    expect(calendarResponse.status).toBe(500);
    expect(calendarResponse.body).toEqual({
      success: false,
      code: 'DEVOTIONAL_CALENDAR_SOURCE_INVALID',
      error: '属灵日历数据源无效',
    });
    expect(JSON.stringify([listResponse.body, calendarResponse.body])).not.toContain('/private/runtime');
  });

  test('管理员专用入口可解析真实约 556KB 日历请求', async () => {
    expect(realCalendarBytes).toBeGreaterThan(100 * 1024);
    expect(realCalendarBytes).toBeLessThan(TWO_MEGABYTES);

    const response = await request(app)
      .post('/api/admin/devotional-books/import')
      .set(authHeaders)
      .send({ bookKey: 'kuangye', data: realCalendarPayload });

    expect(response.status).toBe(200);
    expect(db.saveDevotionalCalendar).toHaveBeenCalledTimes(1);
    const importedItems = db.saveDevotionalCalendar.mock.calls[0][1];
    expect(importedItems.length).toBeGreaterThan(300);
    expect(importedItems[0]).toEqual(expect.objectContaining({
      id: '1-1',
      date: '2026-01-01',
    }));
    expect(response.body.parsed).toBeGreaterThan(300);
  });

  test('普通 API 对同一真实大请求仍保持默认约 100KB 限制', async () => {
    const response = await request(app)
      .post('/api/ordinary-json')
      .send({ data: realCalendarPayload });

    expect(response.status).toBe(413);
  });

  test('未认证的超 2MB 导入请求在解析前返回 401', async () => {
    const response = await request(app)
      .post('/api/admin/devotional-books/kuangye/content')
      .send({ text: 'x'.repeat(TWO_MEGABYTES + 64 * 1024) });

    expect(response.status).toBe(401);
    expect(response.body.code).toBe('UNAUTHENTICATED');
  });

  test('已认证导入请求超过 2MB 时返回结构化 413', async () => {
    const response = await request(app)
      .post('/api/admin/content')
      .set(authHeaders)
      .send({
        type: 'devotional-book-import',
        bookKey: 'kuangye',
        text: 'x'.repeat(TWO_MEGABYTES + 64 * 1024),
      });

    expect(response.status).toBe(413);
    expect(response.body).toEqual({
      success: false,
      code: 'CONTENT_IMPORT_BODY_TOO_LARGE',
      error: '导入请求体超过 2MB 限制',
    });
    expect(db.saveDevotionalCalendar).not.toHaveBeenCalled();
  });
});
