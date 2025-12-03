// 从灵命日粮网站抓取读经数据 - CLI 包装器
// 使用 backend/scraper.js 中的统一实现
const fs = require('fs');
const path = require('path');

// 导入 backend 模块
const { getBibleReadingPlanForYear, getBibleReadingPlanForWeek, getBibleReadingPlanFromWebsite } = require('../backend/scraper.js');

// 解析命令行参数
const args = process.argv.slice(2);
const command = args[0] || 'year'; // year, week, day
const dateParam = args[1] || new Date().toISOString().split('T')[0]; // 默认今天

async function main() {
    try {
        console.log('🚀 开始抓取读经数据...\n');

        let result;

        switch (command) {
            case 'year':
                console.log(`📅 抓取全年读经计划 (${dateParam})`);
                result = await getBibleReadingPlanForYear(dateParam);
                break;

            case 'week':
                console.log(`📅 抓取一周读经计划 (从 ${dateParam} 开始)`);
                result = await getBibleReadingPlanForWeek(dateParam);
                break;

            case 'day':
                console.log(`📅 抓取单日读经计划 (${dateParam})`);
                result = await getBibleReadingPlanFromWebsite(dateParam);
                break;

            default:
                console.error('❌ 错误的命令');
                console.log('用法: node scrape-odb.js [year|week|day] [YYYY-MM-DD]');
                console.log('  year: 抓取全年 (默认)');
                console.log('  week: 抓取一周');
                console.log('  day:  抓取单日');
                process.exit(1);
        }

        // 保存结果到文件
        const dataDir = path.join(__dirname, '..', 'data');
        if (!fs.existsSync(dataDir)) {
            fs.mkdirSync(dataDir, { recursive: true });
        }

        let filename;
        if (command === 'year') {
            filename = `reading-plans-${new Date(dateParam).getFullYear()}.json`;
        } else if (command === 'week') {
            filename = `reading-plan-week-${dateParam}.json`;
        } else {
            filename = `reading-plan-${dateParam}.json`;
        }

        const filepath = path.join(dataDir, filename);
        fs.writeFileSync(filepath, JSON.stringify(result, null, 2));

        console.log(`\n✅ 抓取完成！`);
        console.log(`📄 数据已保存到: ${filepath}`);
        console.log(`📊 抓取条数: ${Array.isArray(result) ? result.length : 1}`);

    } catch (error) {
        console.error('❌ 抓取失败:', error.message);
        process.exit(1);
    }
}

// 运行主函数
main();