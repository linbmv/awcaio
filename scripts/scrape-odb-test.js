// 读经数据抓取测试脚本 - CLI 包装器
// 使用 backend/scraper.js 中的统一实现
const { getBibleReadingPlanFromWebsite } = require('../backend/scraper.js');

// 解析命令行参数
const args = process.argv.slice(2);
const dateParam = args[0] || new Date().toISOString().split('T')[0]; // 默认今天

async function main() {
    try {
        console.log('🧪 测试读经数据抓取...\n');
        console.log(`📅 测试日期: ${dateParam}`);

        const result = await getBibleReadingPlanFromWebsite(dateParam);

        if (result) {
            console.log('\n✅ 抓取成功！');
            console.log('📊 抓取结果:');
            console.log(`   日期: ${result.date}`);
            console.log(`   年份: ${result.year}`);
            console.log(`   月份: ${result.month}`);
            console.log(`   日期: ${result.day}`);
            console.log(`   星期: ${result.weekday}`);
            console.log(`   标题: ${result.title}`);
            console.log(`   经文: ${result.scripture}`);
            console.log(`   内容长度: ${result.content ? result.content.length : 0} 字符`);
            console.log(`   章节数: ${result.chapters ? result.chapters.length : 0}`);
        } else {
            console.log('❌ 抓取失败：返回空结果');
        }

    } catch (error) {
        console.error('❌ 测试失败:', error.message);
        process.exit(1);
    }
}

// 运行主函数
main();