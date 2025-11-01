// 从灵命日粮网站抓取2025年全年读经数据
const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');

// 中文星期数组
const CHINESE_WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

// 从日期获取中文星期
function getChineseWeekday(date) {
    return CHINESE_WEEKDAYS[date.getDay()];
}

// 格式化日期为两位数
function formatDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return { year, month, day, dateStr: `${year}/${month}/${day}` };
}

// 从页面抓取读经数据
async function scrapeODBReadingPlan(date) {
    const { year, month, day } = formatDate(date);
    const formatted_date = `${year}/${month}/${day}`;
    const weekday = getChineseWeekday(date);
    const url = `https://simplified-odb.org/${formatted_date}/`;

    console.log(`\n获取《每日读经》: ${formatted_date} (星期${weekday})`);
    console.log(`URL: ${url}`);

    try {
        // 启动浏览器（静默模式，不显示浏览器窗口）
        const browser = await puppeteer.launch({
            headless: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        });

        const page = await browser.newPage();

        // 设置用户代理
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');

        // 访问页面
        await page.goto(url, { timeout: 60000, waitUntil: 'networkidle2' });

        // 等待页面加载完成
        await page.waitForTimeout(3000);

        // 抓取标题
        let title = '';
        try {
            title = await page.$eval('.entry-title, h1', el => el.innerText.trim());
        } catch (e) {
            console.log('  未找到标题');
        }

        // 抓取经文引用
        let scripture = '';
        try {
            scripture = await page.$eval('.verse-list-item a[test="biblegateway"], .verse-reference', el => el.innerText.trim());
        } catch (e) {
            console.log('  未找到经文引用');
        }

        // 抓取经文内容
        let verses = [];
        try {
            verses = await page.$$eval('.verse-list-item a[test="biblegateway"]', elements =>
                elements.map(el => el.innerText.trim())
            );
        } catch (e) {
            console.log('  未找到经文列表');
        }

        // 抓取每日分享内容
        let content = '';
        try {
            content = await page.$eval('.entry-content, .post-content', el => el.innerText.trim());
            // 如果内容太长，只保留前500字符
            if (content.length > 500) {
                content = content.substring(0, 500) + '...';
            }
        } catch (e) {
            console.log('  未找到分享内容');
        }

        // 关闭浏览器
        await browser.close();

        // 构建返回数据
        const data = {
            id: `${year}-${month}-${day}`,
            date: `${year}-${month}-${day}`,
            year: year,
            month: parseInt(month),
            day: parseInt(day),
            weekday: `星期${weekday}`,
            title: title,
            scripture: scripture,
            verses: verses,
            verses_string: verses.join(', '),
            content: content,
            url: url,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };

        console.log(`  ✅ 成功抓取数据`);
        if (title) console.log(`  📝 标题: ${title.substring(0, 50)}...`);
        if (verses.length > 0) console.log(`  📖 经文: ${verses.slice(0, 2).join(', ')}...`);
        if (content) console.log(`  📄 内容: ${content.substring(0, 50)}...`);

        return data;

    } catch (error) {
        console.log(`  ❌ 抓取失败: ${error.message}`);
        return null;
    }
}

// 抓取全年数据
async function scrapeFullYear() {
    console.log('='.repeat(80));
    console.log('🌟 开始从灵命日粮网站抓取2025年全年读经数据');
    console.log('='.repeat(80));

    const startDate = new Date('2025-01-01');
    const endDate = new Date('2025-12-31');

    const readingPlans = [];
    let successCount = 0;
    let failCount = 0;

    // 逐天抓取
    for (let currentDate = new Date(startDate); currentDate <= endDate; currentDate.setDate(currentDate.getDate() + 1)) {
        const data = await scrapeODBReadingPlan(currentDate);

        if (data) {
            readingPlans.push(data);
            successCount++;
        } else {
            failCount++;
        }

        // 每抓取10天暂停一下，避免被网站限制
        if (readingPlans.length % 10 === 0) {
            console.log(`\n⏸️  已抓取 ${readingPlans.length} 天，暂停5秒...`);
            await new Promise(resolve => setTimeout(resolve, 5000));
        }

        // 每抓取50天保存一次，避免丢失
        if (readingPlans.length % 50 === 0) {
            const tempDir = path.join(__dirname, '..', 'temp');
            if (!fs.existsSync(tempDir)) {
                fs.mkdirSync(tempDir, { recursive: true });
            }
            const tempFile = path.join(tempDir, `odb-reading-plans-temp-${readingPlans.length}.json`);
            fs.writeFileSync(tempFile, JSON.stringify(readingPlans, null, 2), 'utf8');
            console.log(`💾 已保存临时文件: ${tempFile}`);
        }
    }

    // 保存最终数据
    const tempDir = path.join(__dirname, '..', 'temp');
    if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
    }

    const outputFile = path.join(tempDir, 'odb-reading-plans-2025.json');
    fs.writeFileSync(outputFile, JSON.stringify(readingPlans, null, 2), 'utf8');

    console.log('\n' + '='.repeat(80));
    console.log('🎉 数据抓取完成！');
    console.log('='.repeat(80));
    console.log(`✅ 成功抓取: ${successCount} 天`);
    console.log(`❌ 抓取失败: ${failCount} 天`);
    console.log(`📁 数据文件: ${outputFile}`);
    console.log(`📊 总记录数: ${readingPlans.length}`);

    return readingPlans;
}

// 主函数
async function main() {
    try {
        const plans = await scrapeFullYear();

        // 如果抓取到数据，提供导入指南
        if (plans.length > 0) {
            console.log('\n' + '='.repeat(80));
            console.log('📝 导入指南');
            console.log('='.repeat(80));
            console.log('要导入这些数据到系统，请运行：');
            console.log('node scripts/import-odb-to-system.js');
        }

    } catch (error) {
        console.error('❌ 抓取过程中出错:', error.message);
        console.error('详细错误:', error);
    }
}

// 运行脚本
main();