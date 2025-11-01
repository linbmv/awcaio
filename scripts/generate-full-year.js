// 生成完整的365天读经计划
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

// 生成一年的读经计划
function generateFullYearReadingPlans() {
  const plans = [];
  const startDate = new Date('2025-01-01');
  const endDate = new Date('2025-12-31');

  console.log(`开始生成 ${startDate.getFullYear()} 年全年读经计划...`);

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
    // 每过10天章节号加1，循环增长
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
      chapters: [
        `${oldTestamentBooks[bookIndex]}${chapter1}-${chapter1End}章`,
        `${newTestamentBooks[newTestIndex]}${chapter2}章`
      ],
      content: `❤️${d.getFullYear()}读经计划❤️\n${month}月${day}日 (${weekday})\n${oldTestamentBooks[bookIndex]}${chapter1}-${chapter1End}章\n${newTestamentBooks[newTestIndex]}${chapter2}章`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    plans.push(plan);
  }

  console.log(`成功生成 ${plans.length} 条读经计划！`);
  return plans;
}

// 生成圣徒日历
function generateFullYearSaintCalendar() {
  const calendar = [];
  const startDate = new Date('2025-01-01');
  const endDate = new Date('2025-12-31');
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

  // 经典经文和分享内容
  const verses = [
    {
      verse: '「只是在你们中间，不可这样；你们中间谁愿为大，就必作你们的用人；」（太二十26）',
      quote: '凡想作领袖人物的，就必须先学习不以领袖的姿态去管辖那些神托付他去照顾的人...',
    },
    {
      verse: '「所以，我亲爱的弟兄们，你们务要坚固，不可摇动，常常竭力多作主工，因为知道你们的劳苦，在主里面不是徒然的。」（林前十五58）',
      quote: '基督徒的服事不是基于一时的冲动，而是建立在稳固的根基上...',
    },
    {
      verse: '「你们要进窄门。因为引到灭亡，那门是宽的，路是大的，进去的人也多；引到永生，那门是窄的，路是小的，找着的人也少。」（太七13-14）',
      quote: '主耶稣提醒我们，通往永生的路是窄的，需要谨慎选择...',
    },
    {
      verse: '「你要保守你心，胜过保守一切，因为一生的果效，是由心发出。」（箴四23）',
      quote: '心是生命的泉源，我们的思想、情感和意志都从心发出...',
    },
    {
      verse: '「我们若认自己的罪，神是信实的，是公义的，必要赦免我们的罪，洗净我们一切的不义。」（约一书一9）',
      quote: '神的慈爱和怜悯临到每一个悔改的人...',
    },
    {
      verse: '「神爱世人，甚至将他的独生子赐给他们，叫一切信他的，不至灭亡，反得永生。」（约三16）',
      quote: '神的爱是无条件的，他的恩典是丰盛的...',
    },
    {
      verse: '「应当一无挂虑，只要凡事藉着祷告、祈求和感谢，将你们所要的告诉神。」（腓四6）',
      quote: '在一切事情上，我们都可以来到神面前祷告...',
    }
  ];

  console.log(`开始生成 ${startDate.getFullYear()} 年全年圣徒日历...`);

  for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
    const dateStr = d.toISOString().split('T')[0];
    const weekday = weekdays[d.getDay()];
    const month = d.getMonth() + 1;
    const day = d.getDate();

    // 循环使用经文
    const dayOfYear = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / (1000 * 60 * 60 * 24));
    const verseIndex = dayOfYear % verses.length;
    const sample = verses[verseIndex];

    const calendarItem = {
      id: dateStr,
      date: dateStr,
      year: d.getFullYear(),
      month: month,
      day: day,
      weekday: weekday,
      verse: sample.verse,
      quote: sample.quote,
      explanation: sample.quote,
      content: `🌹圣徒日历 ${month}.${day}🌹\n\n${sample.verse}\n\n${sample.quote}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    calendar.push(calendarItem);
  }

  console.log(`成功生成 ${calendar.length} 条圣徒日历！`);
  return calendar;
}

// 保存数据到文件
function saveToFile(data, filename) {
  const tempDir = path.join(__dirname, '..', 'temp');
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }

  const filePath = path.join(tempDir, filename);
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  console.log(`数据已保存到: ${filePath}`);
}

// 主函数
async function main() {
  console.log('='.repeat(60));
  console.log('生成2025年全年读经计划和圣徒日历');
  console.log('='.repeat(60));

  try {
    // 生成读经计划
    const readingPlans = generateFullYearReadingPlans();
    saveToFile(readingPlans, 'reading-plans.json');

    // 生成圣徒日历
    const saintCalendar = generateFullYearSaintCalendar();
    saveToFile(saintCalendar, 'saint-calendar.json');

    console.log('\n' + '='.repeat(60));
    console.log('🎉 所有数据生成完成！');
    console.log(`📚 读经计划: ${readingPlans.length} 条记录`);
    console.log(`🌹 圣徒日历: ${saintCalendar.length} 条记录`);
    console.log('='.repeat(60));
    console.log('\n现在您可以导入这些数据到系统中：');
    console.log('curl -X POST http://localhost:3008/api/admin/content \\');
    console.log('  -H "Authorization: Bearer admin_secret_2025" \\');
    console.log('  -H "Content-Type: application/json" \\');
    console.log('  -d @temp/reading-plans.json');
    console.log('');
    console.log('curl -X POST http://localhost:3008/api/admin/content \\');
    console.log('  -H "Authorization: Bearer admin_secret_2025" \\');
    console.log('  -H "Content-Type: application/json" \\');
    console.log('  -d @temp/saint-calendar.json');
  } catch (error) {
    console.error('生成数据时出错:', error);
  }
}

// 运行脚本
main();