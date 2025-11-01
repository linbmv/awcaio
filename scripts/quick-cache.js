// 快速缓存最近几天的数据
const { getBibleReadingPlanFromWebsite, getSaintCalendarFromWebsite } = require('../backend/scraper');
const fs = require('fs').promises;
const path = require('path');

async function quickCache() {
  console.log('开始快速缓存读经计划和圣徒日历数据...');

  try {
    const year = new Date().getFullYear();
    const plans = [];
    const calendars = [];

    // 获取从今天开始未来30天的数据
    for (let i = 0; i < 30; i++) {
      const date = new Date();
      date.setDate(date.getDate() + i);
      const dateStr = date.toISOString().split('T')[0];

      console.log(`\n缓存 ${dateStr} 的数据...`);

      // 缓存读经计划
      try {
        const plan = await getBibleReadingPlanFromWebsite(dateStr);
        plans.push(plan);
        console.log(`✓ ${dateStr} 读经计划缓存成功`);
      } catch (error) {
        console.error(`✗ ${dateStr} 读经计划缓存失败:`, error.message);
      }

      // 缓存圣徒日历
      try {
        const calendar = await getSaintCalendarFromWebsite(dateStr);
        calendars.push(calendar);
        console.log(`✓ ${dateStr} 圣徒日历缓存成功`);
      } catch (error) {
        console.error(`✗ ${dateStr} 圣徒日历缓存失败:`, error.message);
      }

      // 添加短暂延迟
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    // 保存到本地文件
    const tempDir = path.join(__dirname, '..', 'temp');
    await fs.mkdir(tempDir, { recursive: true });

    // 保存读经计划
    const plansFilePath = path.join(tempDir, `reading-plans-${year}.json`);
    await fs.writeFile(plansFilePath, JSON.stringify(plans, null, 2), 'utf8');

    // 保存圣徒日历
    const calendarsFilePath = path.join(tempDir, `saint-calendar-${year}.json`);
    await fs.writeFile(calendarsFilePath, JSON.stringify(calendars, null, 2), 'utf8');

    console.log(`\n✅ 快速缓存完成！`);
    console.log(`📖 读经计划: ${plans.length} 条记录保存到 ${plansFilePath}`);
    console.log(`🌹 圣徒日历: ${calendars.length} 条记录保存到 ${calendarsFilePath}`);
    console.log('现在API将优先从本地缓存读取数据，响应速度将大大提升！');

  } catch (error) {
    console.error('快速缓存失败:', error);
  }
}

// 运行脚本
quickCache();