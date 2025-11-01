// 直接导入数据到系统
const fs = require('fs');
const path = require('path');

// 导入数据库模块
const { db } = require('../backend/local-db');

async function importToSystem() {
  console.log('='.repeat(60));
  console.log('开始将365天数据导入系统');
  console.log('='.repeat(60));

  try {
    // 读取读经计划数据
    console.log('\n1. 读取读经计划数据...');
    const readingPlansPath = path.join(__dirname, '..', 'temp', 'reading-plans.json');
    const readingPlansData = JSON.parse(fs.readFileSync(readingPlansPath, 'utf8'));
    console.log(`   读取到 ${readingPlansData.length} 条读经计划`);

    // 读取圣徒日历数据
    console.log('\n2. 读取圣徒日历数据...');
    const saintCalendarPath = path.join(__dirname, '..', 'temp', 'saint-calendar.json');
    const saintCalendarData = JSON.parse(fs.readFileSync(saintCalendarPath, 'utf8'));
    console.log(`   读取到 ${saintCalendarData.length} 条圣徒日历`);

    // 导入读经计划
    console.log('\n3. 导入读经计划到系统...');
    const readingResult = await db.saveBibleReadingPlans(readingPlansData);
    console.log('   读经计划导入结果:', readingResult);

    // 导入圣徒日历
    console.log('\n4. 导入圣徒日历到系统...');
    const calendarResult = await db.saveSaintCalendar(saintCalendarData);
    console.log('   圣徒日历导入结果:', calendarResult);

    // 验证导入结果
    console.log('\n5. 验证导入结果...');
    const testDate = '2025-01-01';
    const readingPlan = await db.getBibleReadingPlan(testDate);
    const saintCalendar = await db.getSaintCalendar(testDate);

    console.log(`   测试日期: ${testDate}`);
    console.log('   读经计划查询结果:', readingPlan ? '✅ 成功' : '❌ 失败');
    console.log('   圣徒日历查询结果:', saintCalendar ? '✅ 成功' : '❌ 失败');

    // 测试多个日期
    console.log('\n6. 测试多个日期...');
    const testDates = ['2025-01-01', '2025-06-15', '2025-12-25'];
    for (const date of testDates) {
      const plan = await db.getBibleReadingPlan(date);
      const calendar = await db.getSaintCalendar(date);
      console.log(`   ${date}: 读经计划 ${plan ? '✅' : '❌'}, 圣徒日历 ${calendar ? '✅' : '❌'}`);
    }

    console.log('\n' + '='.repeat(60));
    console.log('🎉 所有数据导入和验证完成！');
    console.log('='.repeat(60));
    console.log('\n现在您可以通过以下方式查询数据：');
    console.log('  - API: GET http://localhost:3008/api/daily-plan?date=2025-01-01');
    console.log('  - 前端: 访问 http://localhost:3008 查看每日内容');

  } catch (error) {
    console.error('❌ 导入过程中出错:', error.message);
    console.error('详细错误:', error);
  }
}

// 运行导入
importToSystem();