import { Router } from 'express';
import path from 'path';
import { requireAdminAuth, requireAssistantAuth } from '../middleware/auth.js';

function normalizeBookKey(bookKey = '') {
    return String(bookKey || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '');
}

function toISODate(year, month, day) {
    const y = Number(year);
    const m = Number(month);
    const d = Number(day);

    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
        return null;
    }
    if (m < 1 || m > 12 || d < 1 || d > 31) {
        return null;
    }

    const candidate = new Date(y, m - 1, d);
    if (candidate.getFullYear() !== y || candidate.getMonth() !== m - 1 || candidate.getDate() !== d) {
        return null;
    }

    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizeCalendarDate(rawDate, defaultYear = new Date().getFullYear()) {
    const value = String(rawDate || '').trim();
    if (!value) {
        return null;
    }

    let match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (match) {
        return toISODate(match[1], match[2], match[3]);
    }

    match = value.match(/^(\d{4})[\/.](\d{1,2})[\/.](\d{1,2})$/);
    if (match) {
        return toISODate(match[1], match[2], match[3]);
    }

    match = value.match(/^(\d{1,2})[-\/.](\d{1,2})$/);
    if (match) {
        return toISODate(defaultYear, match[1], match[2]);
    }

    match = value.match(/^(\d{1,2})月(\d{1,2})日?$/);
    if (match) {
        return toISODate(defaultYear, match[1], match[2]);
    }

    return null;
}

function extractDateFromText(text, defaultYear = new Date().getFullYear()) {
    const value = String(text || '').trim();
    if (!value) {
        return null;
    }

    const patterns = [
        /(\d{4}-\d{1,2}-\d{1,2})/,
        /(\d{4}\.\d{1,2}\.\d{1,2})/,
        /(\d{1,2}[-\/.]\d{1,2})/,
        /(\d{1,2}月\d{1,2}日?)/,
    ];

    for (const pattern of patterns) {
        const match = value.match(pattern);
        if (!match) continue;
        const normalized = normalizeCalendarDate(match[1], defaultYear);
        if (normalized) {
            return normalized;
        }
    }

    return null;
}

function parseDevotionalTextEntries(rawText = '', defaultYear = new Date().getFullYear()) {
    const text = String(rawText || '').replace(/\r\n?/g, '\n').trim();
    if (!text) {
        return [];
    }

    const lines = text.split('\n');
    const entries = [];
    let currentDate = null;
    let buffer = [];

    const flush = () => {
        const content = buffer.join('\n').trim();
        if (currentDate && content) {
            entries.push({ date: currentDate, content });
        }
        currentDate = null;
        buffer = [];
    };

    for (const line of lines) {
        const lineDate = extractDateFromText(line, defaultYear);
        if (lineDate && (currentDate || buffer.length > 0)) {
            flush();
        }
        if (lineDate && !currentDate) {
            currentDate = lineDate;
        }
        buffer.push(line);
    }
    flush();

    if (entries.length > 0) {
        return entries;
    }

    return text
        .split(/\n\s*\n+/)
        .map(block => {
            const content = block.trim();
            if (!content) return null;
            const date = extractDateFromText(content, defaultYear);
            if (!date) return null;
            return { date, content };
        })
        .filter(Boolean);
}

function normalizeImportedCalendarItems(input, options = {}) {
    const defaultYear = Number(options.defaultYear) || new Date().getFullYear();
    const items = [];

    const pushItem = (rawItem) => {
        if (!rawItem || typeof rawItem !== 'object') {
            return;
        }

        const date = normalizeCalendarDate(rawItem.date || rawItem.id || rawItem.day || rawItem.dayKey, defaultYear)
            || extractDateFromText(rawItem.title || rawItem.content || rawItem.text, defaultYear);
        const content = String(rawItem.content || rawItem.text || '').trim();
        if (!date || !content) {
            return;
        }

        const [yearText, monthText, dayText] = date.split('-');
        const year = Number(yearText);
        const month = Number(monthText);
        const day = Number(dayText);
        const weekday = String(rawItem.weekday || '').trim() || ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][new Date(year, month - 1, day).getDay()];

        const normalized = {
            id: date,
            date,
            year,
            month,
            day,
            weekday,
            content,
        };

        for (const field of ['verse', 'quote', 'explanation', 'source']) {
            const value = String(rawItem[field] || '').trim();
            if (value) {
                normalized[field] = value;
            }
        }

        items.push(normalized);
    };

    if (typeof input === 'string') {
        parseDevotionalTextEntries(input, defaultYear).forEach(pushItem);
    } else if (Array.isArray(input)) {
        input.forEach(pushItem);
    } else if (input && typeof input === 'object') {
        if (Array.isArray(input.items)) {
            input.items.forEach(pushItem);
        } else if (Array.isArray(input.data)) {
            input.data.forEach(pushItem);
        }
    }

    const dedupe = new Map();
    for (const item of items) {
        dedupe.set(item.id, item);
    }
    return Array.from(dedupe.values()).sort((a, b) => a.id.localeCompare(b.id));
}

export function buildContentRouter({ db, ingestManualCheckinEvent, buildUserLookupMap }) {
    const router = Router();

    router.post('/test-cron', requireAdminAuth, async (req, res) => {
        try {
            const { runCronJob } = await import('../../server-cron.js');
            const result = await runCronJob();
            res.json({ message: 'Cron job executed successfully', result });
        } catch (error) {
            res.status(500).json({ error: 'Cron job failed' });
        }
    });

    router.post('/audit-checkins', requireAdminAuth, async (req, res) => {
        try {
            const { days = 7, autoFix = false, groupId } = req.body;

            // 强制要求 groupId，防止跨群审核
            if (!groupId) {
                return res.status(400).json({ success: false, error: '缺少 groupId 参数' });
            }

            const { extractCheckinEvents } = await import('../../backend/checkin-detector.js');
            const whatsappMessages = await db.getWhatsAppMessages({ chatId: groupId });
            const users = await db.getUsers();
            const userMap = buildUserLookupMap(users);
            const config = await db.getAutoCheckinConfig();

            const endDate = new Date();
            const startDate = new Date();
            startDate.setDate(startDate.getDate() - days);
            const allCheckins = await db.getCheckinRecords({
                fromDate: startDate.toISOString().split('T')[0],
                toDate: endDate.toISOString().split('T')[0]
            });

            const checkinIndex = new Map();
            allCheckins.forEach(c => checkinIndex.set(`${c.userId}_${c.date}`, c));

            const issues = [];
            const stats = { totalMessages: 0, messagesWithKeyword: 0, userNotFound: 0, missingCheckin: 0, hasCheckin: 0 };

            for (const msg of whatsappMessages) {
                stats.totalMessages++;
                const messageObj = {
                    id: msg.id, chatId: msg.chatId,
                    from: { id: msg.from?.id, name: msg.from?.name },
                    message: msg.message, timestamp: msg.timestamp
                };
                const events = await extractCheckinEvents(messageObj, config, db, userMap);
                if (events.length > 0) stats.messagesWithKeyword++;

                for (const event of events) {
                    if (!event.user) {
                        issues.push({ type: 'user_not_found', message: '发送者未关联到任何用户', details: {
                            sender: event.senderName || event.senderJid, senderId: event.senderJid,
                            extractedUserName: event.parsedUserName, date: event.date,
                            content: event.line, timestamp: event.timestamp
                        }});
                        stats.userNotFound++;
                        continue;
                    }
                    const hasCheckin = checkinIndex.has(`${event.user.id}_${event.date}`);
                    if (!hasCheckin) {
                        issues.push({ type: 'missing_checkin', message: '用户发送了"读经完成"但没有打卡记录', details: {
                            userName: event.user.name, userId: event.user.id,
                            sender: event.senderName || event.senderJid, senderId: event.senderJid,
                            chatId: event.chatId, messageId: event.messageId,
                            date: event.date, days: event.days || 1, content: event.line, timestamp: event.timestamp
                        }});
                        stats.missingCheckin++;
                    } else {
                        stats.hasCheckin++;
                    }
                }
            }

            let fixedCount = 0;
            if (autoFix) {
                const configData = await db.getConfig();
                for (const issue of issues.filter(i => i.type === 'missing_checkin')) {
                    try {
                        const user = await db.getUserById(issue.details.userId);
                        if (!user) {
                            continue;
                        }

                        const ingestResult = await ingestManualCheckinEvent({
                            db,
                            user,
                            event: {
                                days: issue.details.days || 1,
                                date: issue.details.date,
                                source: 'audit-fix',
                                timestamp: issue.details.timestamp,
                                chatId: issue.details.chatId,
                                senderJid: issue.details.senderId,
                                messageId: issue.details.messageId,
                                line: issue.details.content,
                            },
                            config: configData,
                        });

                        if (ingestResult?.success && ingestResult.saved) {
                            fixedCount++;
                        }
                    } catch (error) {
                        console.error('创建打卡记录失败:', error);
                    }
                }
            }

            res.json({ success: true, groupId, stats, issues, fixed: autoFix ? fixedCount : undefined, period: {
                start: startDate.toISOString().split('T')[0],
                end: endDate.toISOString().split('T')[0], days
            }});
        } catch (error) {
            res.status(500).json({ error: '审核失败', message: error.message });
        }
    });

    router.get('/daily-plan', requireAssistantAuth, async (req, res) => {
        try {
            const { date: queryDate, type, bookKey: rawBookKey } = req.query;
            const date = queryDate || new Date().toISOString().split('T')[0];
            const bookKey = normalizeBookKey(rawBookKey);
            let result;
            if (type === 'reading') {
                result = await db.getBibleReadingPlan(date);
            } else if (type === 'calendar') {
                result = bookKey
                    ? await db.getDevotionalCalendarByBook(date, bookKey)
                    : await db.getSaintCalendar(date);
            } else {
                const [readingPlan, saintCalendar] = await Promise.all([
                    db.getBibleReadingPlan(date),
                    bookKey ? db.getDevotionalCalendarByBook(date, bookKey) : db.getSaintCalendar(date)
                ]);
                result = { readingPlan, saintCalendar };
            }
            if (!result) return res.status(404).json({ error: '未找到指定日期的内容' });
            res.status(200).json(result);
        } catch {
            res.status(500).json({ error: '服务器错误' });
        }
    });

    router.get('/admin/devotional-books', requireAdminAuth, async (_req, res) => {
        try {
            const books = await db.listDevotionalBooks();
            res.status(200).json({ books });
        } catch (error) {
            res.status(500).json({ error: '服务器错误', message: error.message });
        }
    });

    router.post('/admin/devotional-books/import', requireAdminAuth, async (req, res) => {
        try {
            const {
                bookKey: rawBookKey,
                data,
                text,
                overwrite = false,
                defaultYear,
                name,
                author,
                emoji,
                suffix,
                file,
                note,
            } = req.body || {};

            const bookKey = normalizeBookKey(rawBookKey);
            if (!bookKey) {
                return res.status(400).json({ error: 'bookKey 无效' });
            }

            const source = data ?? text;
            const normalizedItems = normalizeImportedCalendarItems(source, { defaultYear });
            if (!normalizedItems.length) {
                return res.status(400).json({ error: '未解析出有效的日历内容' });
            }

            const result = await db.saveDevotionalCalendar(bookKey, normalizedItems, {
                overwrite: overwrite === true,
                defaultYear,
                name,
                author,
                emoji,
                suffix,
                file,
                note,
            });

            return res.status(200).json({
                success: true,
                ...result,
            });
        } catch (error) {
            return res.status(500).json({ error: '导入失败', message: error.message });
        }
    });

    router.get('/admin/devotional-books/:bookKey', requireAdminAuth, async (req, res) => {
        try {
            const bookKey = normalizeBookKey(req.params.bookKey);
            if (!bookKey) {
                return res.status(400).json({ error: 'bookKey 无效' });
            }
            const book = await db.getDevotionalBook(bookKey);
            if (!book) {
                return res.status(404).json({ error: '书籍不存在' });
            }
            return res.status(200).json(book);
        } catch (error) {
            return res.status(500).json({ error: '服务器错误', message: error.message });
        }
    });

    router.post('/admin/devotional-books', requireAdminAuth, async (req, res) => {
        try {
            const { bookKey: rawBookKey, ...bookInfo } = req.body || {};
            const bookKey = normalizeBookKey(rawBookKey);
            if (!bookKey) {
                return res.status(400).json({ error: 'bookKey 无效' });
            }
            const saved = await db.saveDevotionalBook(bookKey, bookInfo);
            return res.status(200).json(saved);
        } catch (error) {
            return res.status(500).json({ error: '保存失败', message: error.message });
        }
    });

    router.get('/admin/devotional-books/:bookKey/calendar', requireAdminAuth, async (req, res) => {
        try {
            const bookKey = normalizeBookKey(req.params.bookKey);
            const date = String(req.query.date || '').trim();
            if (!bookKey) {
                return res.status(400).json({ error: 'bookKey 无效' });
            }
            if (!date) {
                return res.status(400).json({ error: '缺少 date 参数' });
            }
            const result = await db.getDevotionalCalendarByBook(date, bookKey);
            if (!result) {
                return res.status(404).json({ error: '未找到指定日期的内容' });
            }
            return res.status(200).json(result);
        } catch (error) {
            return res.status(500).json({ error: '服务器错误', message: error.message });
        }
    });

    router.post('/admin/devotional-books/:bookKey/content', requireAdminAuth, async (req, res) => {
        try {
            const bookKey = normalizeBookKey(req.params.bookKey);
            if (!bookKey) {
                return res.status(400).json({ error: 'bookKey 无效' });
            }

            const {
                data,
                text,
                overwrite = false,
                defaultYear,
                name,
                author,
                emoji,
                suffix,
                file,
                note,
            } = req.body || {};

            const source = data ?? text;
            const normalizedItems = normalizeImportedCalendarItems(source, { defaultYear });
            if (!normalizedItems.length) {
                return res.status(400).json({ error: '未解析出有效的日历内容' });
            }

            const result = await db.saveDevotionalCalendar(bookKey, normalizedItems, {
                overwrite: overwrite === true,
                defaultYear,
                name,
                author,
                emoji,
                suffix,
                file,
                note,
            });

            return res.status(200).json({
                success: true,
                ...result,
            });
        } catch (error) {
            return res.status(500).json({ error: '导入失败', message: error.message });
        }
    });

    router.get('/user-reading-status', requireAdminAuth, async (req, res) => {
        try {
            const { date } = req.query;
            const userId = req.headers['user-id'];
            if (!userId || !date) return res.status(400).json({ error: '缺少用户ID或日期参数' });
            const status = await db.getUserReadingStatus(userId, date);
            res.status(200).json(status || { is_read: false });
        } catch {
            res.status(500).json({ error: '服务器错误' });
        }
    });

    router.post('/user-reading-status', requireAdminAuth, async (req, res) => {
        try {
            const { date, days = 1 } = req.body;
            const userId = req.headers['user-id'];
            if (!userId || !date) return res.status(400).json({ error: '缺少用户ID或日期参数' });
            const user = await db.getUserById(userId);
            if (!user) return res.status(404).json({ error: '用户不存在' });
            const config = await db.getConfig();
            const ingestResult = await ingestManualCheckinEvent({
                db, user, event: { days, date, source: 'manual', timestamp: Date.now() }, config
            });
            const readingStatus = await db.getUserReadingStatus(userId, date);
            const updatedUser = await db.getUserById(userId);
            res.status(200).json({
                ...(readingStatus || { is_read: false }), source: 'manual',
                userState: { id: updatedUser?.id, isRead: updatedUser?.isRead, unreadDays: updatedUser?.unreadDays, frozen: updatedUser?.frozen },
                ingest: ingestResult
            });
        } catch {
            res.status(500).json({ error: '服务器错误' });
        }
    });

    router.post('/admin/content', requireAdminAuth, async (req, res) => {
        try {
            const {
                type,
                data,
                text,
                bookKey: rawBookKey,
                overwrite = false,
                defaultYear,
                name,
                author,
                emoji,
                suffix,
                file,
                note,
            } = req.body || {};

            if (type === 'bible-reading-plans') {
                const result = await db.saveBibleReadingPlans(data);
                return res.status(200).json(result);
            }
            if (type === 'saint-calendar') {
                const result = await db.saveSaintCalendar(data);
                return res.status(200).json(result);
            }
            if (type === 'devotional-book') {
                const bookKey = normalizeBookKey(rawBookKey);
                if (!bookKey) {
                    return res.status(400).json({ error: 'bookKey 无效' });
                }
                const result = await db.saveDevotionalBook(bookKey, {
                    name,
                    author,
                    emoji,
                    suffix,
                    file,
                    note,
                });
                return res.status(200).json(result);
            }
            if (type === 'devotional-calendar' || type === 'devotional-book-import') {
                const bookKey = normalizeBookKey(rawBookKey);
                if (!bookKey) {
                    return res.status(400).json({ error: 'bookKey 无效' });
                }
                const source = data ?? text;
                const normalizedItems = normalizeImportedCalendarItems(source, { defaultYear });
                if (!normalizedItems.length) {
                    return res.status(400).json({ error: '未解析出有效的日历内容' });
                }
                const result = await db.saveDevotionalCalendar(bookKey, normalizedItems, {
                    overwrite: overwrite === true,
                    defaultYear,
                    name,
                    author,
                    emoji,
                    suffix,
                    file,
                    note,
                });
                return res.status(200).json({ success: true, ...result });
            }
            res.status(400).json({ error: '无效的请求' });
        } catch (error) {
            res.status(500).json({ error: '服务器错误', message: error.message });
        }
    });

    router.post('/admin/week-plan', requireAdminAuth, async (req, res) => {
        try {
            const { startDate } = req.body;
            if (!startDate) return res.status(400).json({ error: '缺少开始日期参数' });
            const plans = [];
            const start = new Date(startDate);
            for (let i = 0; i < 7; i++) {
                const date = new Date(start);
                date.setDate(date.getDate() + i);
                const plan = await db.getBibleReadingPlan(date.toISOString().split('T')[0]);
                if (plan) plans.push(plan);
            }
            res.status(200).json({ message: `从 ${startDate} 开始的一周读经计划获取完成`, count: plans.length, plans });
        } catch {
            res.status(500).json({ error: '服务器错误' });
        }
    });

    router.post('/send-daily-plan', requireAdminAuth, async (req, res) => {
        try {
            const { sendReadingPackages } = await import('../../backend/services/whatsapp/messaging.js');
            const today = new Date().toISOString().split('T')[0];
            const [data, calendar] = await Promise.all([
                db.getBibleReadingPlan(today),
                db.getSaintCalendar(today, { forSend: true })
            ]);
            const groups = [
                process.env.WHATSAPP_GROUP_1,
                process.env.WHATSAPP_GROUP_2,
                process.env.WHATSAPP_GROUP_3
            ].filter(Boolean);
            const planContent = data?.content || '';
            const calendarContent = calendar?.content || '';

            await sendReadingPackages({
                groups,
                planContent,
                calendarContent,
                delayMs: 2000,
            });

            res.json({
                success: true,
                results: groups.map(groupId => ({ groupId, status: 'success' })),
            });
        } catch (error) {
            res.status(500).json({ error: error.message });
        }
    });

    router.get('/admin/content', requireAdminAuth, async (req, res) => {
        try {
            if (req.query.type === 'bible-reading-plan' && req.query.date) {
                return res.status(200).json(await db.getBibleReadingPlan(req.query.date) || {});
            }
            if (req.query.type === 'saint-calendar' && req.query.date) {
                const bookKey = normalizeBookKey(req.query.bookKey);
                return res.status(200).json(await db.getSaintCalendar(req.query.date, bookKey ? { bookKey } : undefined) || {});
            }
            if (req.query.type === 'devotional-books') {
                return res.status(200).json({ books: await db.listDevotionalBooks() });
            }
            if (req.query.type === 'devotional-book' && req.query.bookKey) {
                const bookKey = normalizeBookKey(req.query.bookKey);
                if (!bookKey) {
                    return res.status(400).json({ error: 'bookKey 无效' });
                }
                const book = await db.getDevotionalBook(bookKey);
                if (!book) {
                    return res.status(404).json({ error: '书籍不存在' });
                }
                return res.status(200).json(book);
            }
            res.status(400).json({ error: '无效的请求' });
        } catch (error) {
            res.status(500).json({ error: '服务器错误', message: error.message });
        }
    });

    return router;
}
