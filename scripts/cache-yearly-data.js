// 缓存全年数据的脚本
const { getBibleReadingPlanForYear } = require('../backend/scraper');

async function cacheYearlyData() {
  console.log('开始缓存2025年全年读经计划数据...');

  try {
    // 获取2025年全年的数据
    await getBibleReadingPlanForYear(2025);
    console.log('2025年全年数据缓存完成！');
  } catch (error) {
    console.error('缓存数据失败:', error);
  }
}

// 运行脚本
cacheYearlyData();