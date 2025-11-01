// 将抓取的灵命日粮数据导入系统
const fs = require('fs');
const path = require('path');

// 导入数据库模块
const { db } = require('../backend/local-db');

async function convertODBToSystemFormat(odbData) {
    console.log(`\n🔄 转换ODB数据为系统格式...`);

    const convertedData = [];

    for (const item of odbData) {
        // 构建系统格式的数据
        const converted = {
            id: item.date,
            date: item.date,
            year: item.year,
            month: item.month,
            day: item.day,
            weekday: item.weekday,
            // 使用verses数组作为chapters
            chapters: item.verses,
            // 构建formatted content
            content: `❤️2025读经计划❤️\n${item.month}月${item.day}日 (${item.weekday})\n${item.verses_string}`,
            // 保留原始标题作为额外的元数据
            title: item.title,
            scripture: item.scripture,
            verses_string: item.verses_string,
            url: item.url,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };

        convertedData.push(converted);
    }

    console.log(`✅ 成功转换 ${convertedData.length} 条数据`);
    return convertedData;
}

async function importODBData() {
    console.log('='.repeat(80));
    console.log('🌟 将灵命日粮真实数据导入系统');
    console.log('='.repeat(80));

    try {
        // 1. 读取ODB测试数据
        console.log('\n1. 读取ODB测试数据...');
        const odbDataPath = path.join(__dirname, '..', 'temp', 'odb-reading-plans-test.json');
        const odbData = JSON.parse(fs.readFileSync(odbDataPath, 'utf8'));
        console.log(`   读取到 ${odbData.length} 条ODB数据`);

        // 2. 转换为系统格式
        console.log('\n2. 转换数据格式...');
        const convertedData = await convertODBToSystemFormat(odbData);

        // 3. 保存转换后的数据
        console.log('\n3. 保存转换后的数据...');
        const tempDir = path.join(__dirname, '..', 'temp');
        if (!fs.existsSync(tempDir)) {
            fs.mkdirSync(tempDir, { recursive: true });
        }

        const outputFile = path.join(tempDir, 'reading-plans.json');
        fs.writeFileSync(outputFile, JSON.stringify(convertedData, null, 2), 'utf8');
        console.log(`   转换数据已保存到: ${outputFile}`);

        // 4. 导入到系统
        console.log('\n4. 导入到系统数据库...');
        const importResult = await db.saveBibleReadingPlans(convertedData);
        console.log(`   导入结果:`, importResult);

        // 5. 验证导入结果
        console.log('\n5. 验证导入结果...');
        const testDates = ['2025-01-01', '2025-01-02', '2025-01-03'];

        for (const date of testDates) {
            const plan = await db.getBibleReadingPlan(date);
            if (plan) {
                console.log(`   ✅ ${date}: ${plan.content.split('\n').slice(-2).join(' ')}`);
            } else {
                console.log(`   ❌ ${date}: 未找到数据`);
            }
        }

        // 6. 展示数据对比
        console.log('\n6. 数据对比展示...');
        console.log('   原始ODB数据 vs 系统格式数据');
        console.log('   ─'.repeat(40));

        const sampleItem = odbData[0];
        const convertedItem = convertedData[0];

        console.log('   原始ODB数据:');
        console.log(`   📝 标题: ${sampleItem.title}`);
        console.log(`   📖 经文: ${sampleItem.verses_string}`);
        console.log(`   🔗 URL: ${sampleItem.url}`);

        console.log('\n   转换后系统数据:');
        console.log(`   📝 内容: ${convertedItem.content}`);

        console.log('\n' + '='.repeat(80));
        console.log('🎉 灵命日粮数据导入完成！');
        console.log('='.repeat(80));
        console.log(`✅ 成功导入 ${convertedData.length} 条真实灵命日粮读经计划`);
        console.log(`📁 转换数据文件: ${outputFile}`);
        console.log(`🌐 数据来源: simplified-odb.org`);
        console.log(`📊 现在您可以通过以下方式查询真实数据:`);
        console.log('   curl http://localhost:3008/api/daily-plan?date=2025-01-01');
        console.log('   访问 http://localhost:3008 查看前端效果');

        return convertedData;

    } catch (error) {
        console.error('❌ 导入过程中出错:', error.message);
        console.error('详细错误:', error);
        throw error;
    }
}

// 主函数
async function main() {
    try {
        await importODBData();
    } catch (error) {
        console.error('❌ 程序执行失败:', error.message);
    }
}

// 运行脚本
main();