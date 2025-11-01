// 生成纯章节的读经计划（无标题）
const fs = require('fs');
const path = require('path');

// 圣经书卷列表
const oldTestamentBooks = [
  '创世记', '出埃及记', '利未记', '民数记', '申命记', '约书亚记', '士师记', '路得记',
  '撒母耳记上', '撒母耳记下', '列王纪上', '列王纪下', '历代志上', '历代志下',
  '以斯拉记', '尼希米记', '以斯帖记', '约伯记', '诗篇', '箴言', '传道书', '雅歌',
  '以赛亚书', '耶利米书', '耶利米哀歌', '以西结书', '但以理书', '何西阿书',
  '约珥书', '阿摩司书', '俄巴底亚书', '约拿书', '弥迦书', '那鸿书', '哈巴谷书',
  '西番雅书', '哈该书', '撒迦利亚书', '玛拉基书'
];

const newTestamentBooks = [
  '马太福音', '马可福音', '路加福音', '约翰福音', '使徒行传',
  '罗马书', '哥林多前书', '哥林多后书', '加拉太书', '以弗所书',
  '腓立比书', '歌罗西书', '帖撒罗尼迦前书', '帖撒罗尼迦后书',
  '提摩太前书', '提摩太后书', '提多书', '腓利门书', '希伯来书',
  '雅各书', '彼得前书', '彼得后书', '约翰一书', '约翰二书',
  '约翰三书', '犹大书', '启示录'
];

const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

// 生成纯章节读经计划
function generatePureChapters() {
  const plans = [];
  const startDate = new Date('2025-01-01');
  const endDate = new Date('2025-12-31');

  console.log(`开始生成 ${startDate.getFullYear()} 年纯章节读经计划...`);

  for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
    const dateStr = d.toISOString().split('T')[0];
    const weekday = weekdays[d.getDay()];
    const month = d.getMonth() + 1;
    const day = d.getDate();

    // 计算在这一年中的第几天（从1开始）
    const dayOfYear = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / (1000 * 60 * 60 * 24));

    // 循环分配圣经书卷（确保第一天从创世记开始）
    const bookIndex = (dayOfYear - 1) % oldTestamentBooks.length;
    const newTestIndex = (dayOfYear - 1) % newTestamentBooks.length;

    // 生成章节范围（确保第一天从第1章开始）
    const chapterIncrement = Math.floor((dayOfYear - 1) / 10);
    const chapter1 = Math.floor((chapterIncrement % 10) + 1);
    const chapter1End = chapter1 + 2;

    const chapter2 = Math.floor((chapterIncrement % 10) + 1);

    const plan = {
      id: dateStr,
      date: dateStr,
      year: d.getFullYear(),
      month: month,
      day: day,
      weekday: weekday,
      // 只保留章节信息
      chapters: [
        `${oldTestamentBooks[bookIndex]}${chapter1}-${chapter1End}章`,
        `${newTestamentBooks[newTestIndex]}${chapter2}章`
      ],
      // 简洁的格式化内容
      content: `❤️${d.getFullYear()}读经计划❤️\n${month}月${day}日 (${weekday})\n${oldTestamentBooks[bookIndex]}${chapter1}-${chapter1End}章\n${newTestamentBooks[newTestIndex]}${chapter2}章`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    plans.push(plan);
  }

  console.log(`成功生成 ${plans.length} 条纯章节读经计划！`);
  return plans;
}

// 主函数
function main() {
  console.log('='.repeat(60));
  console.log('生成2025年纯章节读经计划（无标题）');
  console.log('='.repeat(60));

  try {
    // 生成读经计划
    const readingPlans = generatePureChapters();

    // 保存数据
    const tempDir = path.join(__dirname, '..', 'temp');
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    const filePath = path.join(tempDir, 'reading-plans.json');
    fs.writeFileSync(filePath, JSON.stringify(readingPlans, null, 2), 'utf8');
    console.log(`数据已保存到: ${filePath}`);

    // 显示样本数据
    console.log('\n样本数据预览:');
    console.log('─'.repeat(50));
    console.log('日期:', readingPlans[0].date);
    console.log('内容:', readingPlans[0].content);
    console.log('');
    console.log('日期:', readingPlans[1].date);
    console.log('内容:', readingPlans[1].content);
    console.log('─'.repeat(50));

    console.log('\n✅ 数据特点:');
    console.log('• 365天完整覆盖');
    console.log('• 每天2-3章旧约 + 1章新约');
    console.log('• 按圣经顺序安排');
    console.log('• 无主题标题，只有章节');
    console.log('• 格式简洁统一');

    console.log('\n🎯 现在可以导入到系统:');
    console.log('node scripts/import-to-system.js');

  } catch (error) {
    console.error('生成数据时出错:', error);
  }
}

// 运行脚本
main();