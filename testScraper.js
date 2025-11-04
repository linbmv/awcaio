const { getBibleReadingPlanFromWebsite } = require('./backend/scraper');

async function testScraper() {
  const dateStr = '2025-11-04'; // 使用今天的日期进行测试
  console.log(`\n--- 测试 getBibleReadingPlanFromWebsite (${dateStr}) ---`);
  try {
    const result = await getBibleReadingPlanFromWebsite(dateStr);
    console.log('测试成功，获取到的读经计划：', JSON.stringify(result, null, 2));
  } catch (error) {
    console.error('测试失败，错误信息：', error);
  }
}

testScraper();