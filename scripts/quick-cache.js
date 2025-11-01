// 快速缓存最近几天的数据
const { getBibleReadingPlanFromWebsite } = require('../backend/scraper');
const fs = require('fs').promises;
const path = require('path');

async function quickCache() {
  console.log('开始快速缓存读经计划数据...');

  try {
    const year = new Date().getFullYear();
    const plans = [];

    // 获取从今天开始未来30天的数据
    for (let i = 0; i < 30; i++) {
      const date = new Date();
      date.setDate(date.getDate() + i);
      const dateStr = date.toISOString().split('T')[0];

      console.log(`缓存 ${dateStr} 的数据...`);
      try {
        const plan = await getBibleReadingPlanFromWebsite(dateStr);
        plans.push(plan);
        console.log(`✓ ${dateStr} 缓存成功`);
      } catch (error) {
        console.error(`✗ ${dateStr} 缓存失败:`, error.message);
      }

      // 添加短暂延迟
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    // 保存到本地文件
    const tempDir = path.join(__dirname, '..', 'temp');
    await fs.mkdir(tempDir, { recursive: true });

    const filePath = path.join(tempDir, `reading-plans-${year}.json`);
    await fs.writeFile(filePath, JSON.stringify(plans, null, 2), 'utf8');

    console.log(`\n✅ 快速缓存完成！已保存 ${plans.length} 条记录到 ${filePath}`);
    console.log('现在API将优先从本地缓存读取数据，响应速度将大大提升！');

  } catch (error) {
    console.error('快速缓存失败:', error);
  }
}

// 运行脚本
quickCache();