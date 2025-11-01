// 测试抓取灵命日粮数据（前10天）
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
        // 启动浏览器
        const browser = await puppeteer.launch({
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        });

        const page = await browser.newPage();

        // 设置用户代理
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

        // 访问页面
        await page.goto(url, { timeout: 30000, waitUntil: 'networkidle0' });

        // 等待页面加载完成（使用setTimeout而不是waitForTimeout）
        await new Promise(resolve => setTimeout(resolve, 2000));

        // 抓取标题
        let title = '';
        try {
            title = await page.$eval('h1, .entry-title', el => el.innerText.trim());
        } catch (e) {
            console.log('  未找到标题');
        }

        // 抓取经文引用
        let scripture = '';
        try {
            scripture = await page.$eval('.verse-reference, .verse-list-item a', el => el.innerText.trim());
        } catch (e) {
            console.log('  未找到经文引用');
        }

        // 抓取经文内容
        let verses = [];
        try {
            verses = await page.$$eval('.verse-list-item a', elements =>
                elements.map(el => el.innerText.trim())
            );
        } catch (e) {
            console.log('  未找到经文列表');
        }

        // 抓取每日分享内容
        let content = '';
        try {
            content = await page.$eval('.entry-content p', el => el.innerText.trim());
            // 如果内容太长，只保留前300字符
            if (content.length > 300) {
                content = content.substring(0, 300) + '...';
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
        if (title) console.log(`  📝 标题: ${title}`);
        if (verses.length > 0) console.log(`  📖 经文: ${verses.slice(0, 2).join(', ')}`);
        if (content) console.log(`  📄 内容: ${content.substring(0, 100)}...`);

        return data;

    } catch (error) {
        console.log(`  ❌ 抓取失败: ${error.message}`);
        return null;
    }
}

// 抓取前10天数据
async function scrapeTestData() {
    console.log('='.repeat(80));
    console.log('🧪 测试抓取灵命日粮前10天数据');
    console.log('='.repeat(80));

    const startDate = new Date('2025-01-01');
    const endDate = new Date('2025-01-10');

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

        // 每抓取3天暂停一下
        if (readingPlans.length % 3 === 0) {
            console.log(`\n⏸️  已抓取 ${readingPlans.length} 天，暂停3秒...`);
            await new Promise(resolve => setTimeout(resolve, 3000));
        }
    }

    // 保存测试数据
    const tempDir = path.join(__dirname, '..', 'temp');
    if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
    }

    const outputFile = path.join(tempDir, 'odb-reading-plans-test.json');
    fs.writeFileSync(outputFile, JSON.stringify(readingPlans, null, 2), 'utf8');

    console.log('\n' + '='.repeat(80));
    console.log('🎉 测试数据抓取完成！');
    console.log('='.repeat(80));
    console.log(`✅ 成功抓取: ${successCount} 天`);
    console.log(`❌ 抓取失败: ${failCount} 天`);
    console.log(`📁 测试数据文件: ${outputFile}`);
    console.log(`📊 总记录数: ${readingPlans.length}`);

    if (readingPlans.length > 0) {
        console.log('\n📄 样本数据预览:');
        console.log(JSON.stringify(readingPlans[0], null, 2).substring(0, 500) + '...');
    }

    return readingPlans;
}

// 主函数
async function main() {
    try {
        const plans = await scrapeTestData();

        // 如果抓取到数据，提供导入指南
        if (plans.length > 0) {
            console.log('\n' + '='.repeat(80));
            console.log('📝 下一步');
            console.log('='.repeat(80));
            console.log('1. 查看测试数据文件: temp/odb-reading-plans-test.json');
            console.log('2. 如果测试成功，可以运行: node scripts/scrape-odb.js 抓取全年数据');
        }

    } catch (error) {
        console.error('❌ 抓取过程中出错:', error.message);
        console.error('详细错误:', error);
    }
}

// 运行脚本
main();