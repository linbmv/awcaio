// 抓取灵命日粮网站数据（正确的版本）
const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');

// 中文星期数组
const CHINESE_WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

// 格式化日期
function formatDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return { year, month, day, weekday: CHINESE_WEEKDAYS[date.getDay()] };
}

// 抓取单日数据
async function scrapeDailyData(date) {
    const { year, month, day, weekday } = formatDate(date);
    const dateStr = `${year}-${month}-${day}`;
    const url = `https://simplified-odb.org/${year}/${month}/${day}/`;

    console.log(`\n🌟 抓取《每日读经》: ${dateStr} (星期${weekday})`);
    console.log(`📍 URL: ${url}`);

    let browser = null;
    try {
        browser = await puppeteer.launch({
            headless: process.env.PUPPETEER_HEADLESS_MODE || 'new', // 默认 'new'，可通过环境变量降级为 true
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-gpu',
                '--disable-background-timer-throttling',
                '--disable-backgrounding-occluded-windows',
                '--disable-renderer-backgrounding',
                '--disable-features=TranslateUI,VizDisplayCompositor',
                '--disable-extensions',
                '--disable-default-apps'
            ]
        });

        const page = await browser.newPage();
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');

        await page.goto(url, { timeout: 60000, waitUntil: 'networkidle2' });
        // 等待JavaScript加载完成
        await page.waitForSelector('.verse-list', { timeout: 30000 });
        await new Promise(resolve => setTimeout(resolve, 8000));

        // 抓取标题
        let title = '';
        try {
            title = await page.$eval('.entry-title, h1', el => el.innerText.trim());
        } catch (e) {
            console.log('  ⚠️ 未找到标题');
        }

        // 抓取经文列表（关键！）
        let verses = [];
        try {
            // 主选择器：等待 ul.verse-list 加载后提取
            verses = await page.$$eval('.verse-list li.verse-list-item a[test="biblegateway"]', elements =>
                elements.map(el => {
                    const text = el.innerText.trim();
                    console.log(`  🔍 找到元素: ${text}`);
                    return text;
                })
            );
            console.log(`  ✅ 找到 ${verses.length} 个章节: ${verses.join(', ')}`);
        } catch (e) {
            console.log('  ❌ 主选择器失败，尝试备用方案');

            // 备用方案1：所有verse-list下的链接
            try {
                verses = await page.$$eval('.verse-list a', elements =>
                    elements.map(el => el.innerText.trim()).filter(text => text && text.includes('章'))
                );
                if (verses.length > 0) {
                    console.log(`  🔄 备用方案1找到: ${verses.join(', ')}`);
                }
            } catch (err) {
                console.log('  ❌ 备用方案1失败');
            }

            // 备用方案2：从页面内容中提取
            if (verses.length === 0) {
                try {
                    const pageContent = await page.content();
                    const verseMatches = pageContent.match(/耶利米书\d+-\d+章|希伯来书\d+章|马太福音\d+章|创世记\d+章|以赛亚书\d+章|诗篇\d+章/g);
                    if (verseMatches) {
                        verses = [...new Set(verseMatches)];
                        console.log(`  🔄 备用方案2找到: ${verses.join(', ')}`);
                    }
                } catch (err) {
                    console.log('  ❌ 备用方案2失败');
                }
            }
        }

        // 如果仍然没有数据，抛出错误而不是使用默认章节
        if (verses.length === 0) {
            throw new Error('未能抓取到经文数据，网站结构可能已变更');
        }

        await browser.close();

        // 构建存储数据（简化格式）
        const readingPlan = {
            id: `${month}-${day}`,
            date: `${month}-${day}`,
            month: parseInt(month),
            day: parseInt(day),
            chapters: verses,
            content: `❤️{YEAR}读经计划❤️\n${parseInt(month)}月${parseInt(day)}日 (星期${weekday})\n${verses.join('\n')}`,
            url: url,
            source: 'simplified-odb.org',
            scraped_at: new Date().toISOString()
        };

        return readingPlan;

    } catch (error) {
        console.log(`  ❌ 抓取失败: ${error.message}`);
        if (browser) await browser.close();
        return null;
    }
}

// 存储到本地文件系统
async function saveToFile(readingPlan) {
    if (!readingPlan) return false;

    try {
        // 保存到每日备份文件
        const backupDir = path.join(__dirname, '../temp/daily-backup');
        if (!fs.existsSync(backupDir)) {
            fs.mkdirSync(backupDir, { recursive: true });
        }

        const backupFile = path.join(backupDir, `reading-plan-${readingPlan.date}.json`);
        fs.writeFileSync(backupFile, JSON.stringify(readingPlan, null, 2), 'utf8');
        console.log(`  💾 已保存到: ${backupFile}`);

        // 同时更新主数据文件
        const mainDataFile = path.join(__dirname, '../data/reading-plans-2025.json');
        let existingData = [];

        if (fs.existsSync(mainDataFile)) {
            try {
                existingData = JSON.parse(fs.readFileSync(mainDataFile, 'utf8'));
            } catch (e) {
                console.log(`  ⚠️ 无法读取主数据文件，将创建新文件`);
            }
        }

        // 查找并更新或添加今日数据（完全替换旧数据）
        const todayIndex = existingData.findIndex(item => item.date === readingPlan.date);
        if (todayIndex >= 0) {
            // 完全替换旧数据，确保没有旧字段（如title、year、weekday）
            existingData[todayIndex] = {
                ...readingPlan,
                updated_at: new Date().toISOString()
            };
            console.log(`  🔄 已替换主数据文件中的 ${readingPlan.date} 数据`);
        } else {
            existingData.push({
                ...readingPlan,
                updated_at: new Date().toISOString()
            });
            console.log(`  ➕ 已添加 ${readingPlan.date} 数据到主文件`);
        }

        // 保存主数据文件
        fs.writeFileSync(mainDataFile, JSON.stringify(existingData, null, 2), 'utf8');
        console.log(`  💾 已更新主数据文件: ${mainDataFile}`);

        return true;

    } catch (error) {
        console.log(`  ❌ 存储失败: ${error.message}`);
        return false;
    }
}

// 主函数：抓取指定日期
async function main() {
    // 解析命令行参数或使用今天的日期
    let date;
    const arg = process.argv[2];

    if (arg) {
        // 如果提供了日期参数，使用该日期
        date = new Date(arg);
        if (isNaN(date.getTime())) {
            console.error('❌ 无效的日期格式，请使用 YYYY-MM-DD 格式');
            process.exit(1);
        }
    } else {
        // 否则使用今天的日期
        date = new Date();
    }

    console.log('='.repeat(80));
    console.log(`🚀 开始抓取 ${date.toISOString().split('T')[0]} 的读经数据`);
    console.log('='.repeat(80));

    // 抓取数据
    const readingPlan = await scrapeDailyData(date);

    if (readingPlan) {
        // 存储到文件系统
        const saved = await saveToFile(readingPlan);

        if (saved) {
            console.log('\n' + '='.repeat(80));
            console.log('✅ 抓取任务完成！');
            console.log(`📖 今日读经: ${readingPlan.chapters.join(', ')}`);
            console.log('='.repeat(80));
            return true;
        } else {
            console.log('\n❌ 抓取完成但存储失败');
            return false;
        }
    } else {
        console.log('\n❌ 抓取失败，无法获取数据');
        return false;
    }
}

// 如果直接运行此脚本
if (require.main === module) {
    main().then(success => {
        process.exit(success ? 0 : 1);
    }).catch(error => {
        console.error('❌ 任务执行失败:', error);
        process.exit(1);
    });
}

module.exports = { scrapeDailyData, saveToFile };
