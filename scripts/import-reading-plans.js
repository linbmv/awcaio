// scripts/import-reading-plans.js
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

// 解决ES模块中__dirname未定义的问题
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 导入数据库模块
const { db } = await import('../api/_lib/db.js');

// 生成一年的读经计划数据
function generateAnnualReadingPlans() {
  const plans = [];
  const startDate = new Date('2025-01-01');
  const endDate = new Date('2025-12-31');
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

  // 示例读经计划数据（实际应从管理员提供的数据中读取）
  // 这里使用一个简化的计划，实际使用时应该从文件导入
  const bibleBooks = [
    '创世记', '出埃及记', '利未记', '民数记', '申命记', '约书亚记', '士师记', '路得记',
    '撒母耳记上', '撒母耳记下', '列王纪上', '列王纪下', '历代志上', '历代志下',
    '以斯拉记', '尼希米记', '以斯帖记', '约伯记', '诗篇', '箴言', '传道书', '雅歌',
    '以赛亚书', '耶利米书', '耶利米哀歌', '以西结书', '但以理书', '何西阿书',
    '约珥书', '阿摩司书', '俄巴底亚书', '约拿书', '弥迦书', '那鸿书', '哈巴谷书',
    '西番雅书', '哈该书', '撒迦利亚书', '玛拉基书', '马太福音', '马可福音', '路加福音',
    '约翰福音', '使徒行传', '罗马书', '哥林多前书', '哥林多后书', '加拉太书', '以弗所书',
    '腓立比书', '歌罗西书', '帖撒罗尼迦前书', '帖撒罗尼迦后书', '提摩太前书', '提摩太后书',
    '提多书', '腓利门书', '希伯来书', '雅各书', '彼得前书', '彼得后书', '约翰一书',
    '约翰二书', '约翰三书', '犹大书', '启示录'
  ];

  for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
    const dateStr = d.toISOString().split('T')[0];
    const weekday = weekdays[d.getDay()];
    const month = d.getMonth() + 1;
    const day = d.getDate();

    // 使用循环方式分配圣经书卷，确保一年内覆盖大部分书卷
    const bookIndex = (d.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24);
    const book1 = bibleBooks[Math.floor(bookIndex) % bibleBooks.length];
    const book2 = bibleBooks[(Math.floor(bookIndex) + 1) % bibleBooks.length];

    // 生成简单的章节范围
    const chapter1 = ((bookIndex % 10) + 1) + '-' + ((bookIndex % 5) + 3);
    const chapter2 = ((bookIndex % 7) + 1);

    const chapters = [
      `${book1}${chapter1}章`,
      `${book2}${chapter2}章`
    ];

    const plan = {
      id: dateStr,
      date: dateStr,
      year: d.getFullYear(),
      month: month,
      day: day,
      weekday: weekday,
      chapters: chapters,
      content: `❤️2025读经计划❤️\n${month}月${day}日 (${weekday})\n${chapters.join('\n')}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    plans.push(plan);
  }

  return plans;
}

// 生成一年的圣徒日历数据
function generateAnnualSaintCalendar() {
  const calendar = [];
  const startDate = new Date('2025-01-01');
  const endDate = new Date('2025-12-31');
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

  // 示例圣徒日历数据（实际应从管理员提供的数据中读取）
  const sampleVerses = [
    {
      verse: '「只是在你们中间，不可这样；你们中间谁愿为大，就必作你们的用人；」（太二十26）',
      quote: '凡想作领袖人物的，就必须先学习不以领袖的姿态去管辖那些神托付他去照顾的人，或在前面带头时走得太快，以致使他们无法跟得上...为了让人听见神的信息，这负担应当更驱使我们怀着恐惧战兢的心亲近神。不管我们的信念多么坚定，我们必须学习不信任自己。因为我们都容易犯错，我们越自信，就越可能误入歧途。'
    },
    {
      verse: '「所以，我亲爱的弟兄们，你们务要坚固，不可摇动，常常竭力多作主工，因为知道你们的劳苦，在主里面不是徒然的。」（林前十五58）',
      quote: '基督徒的服事不是基于一时的冲动，而是建立在稳固的根基上。我们的服事有永恒的价值，因为是在主里面进行的。即使在困难和挫折中，我们也不应该灰心，因为知道我们的劳苦在主里面不是徒然的。'
    },
    {
      verse: '「你们要进窄门。因为引到灭亡，那门是宽的，路是大的，进去的人也多；引到永生，那门是窄的，路是小的，找着的人也少。」（太七13-14）',
      quote: '主耶稣提醒我们，通往永生的路是窄的，而通往灭亡的路是宽的。这不仅是指最终的结局，更是指每一天的生活选择。我们应当选择顺服神的道路，即使这道路看起来更加艰难。'
    },
    {
      verse: '「你要保守你心，胜过保守一切，因为一生的果效，是由心发出。」（箴四23）',
      quote: '心是生命的泉源，我们的思想、情感和意志都从心发出。因此，保守我们的心是极其重要的。我们需要让神的话语充满我们的心，用祷告来守望我们的心。'
    },
    {
      verse: '「我们晓得万事都互相效力，叫爱神的人得益处，就是按他旨意被召的人。」（罗八28）',
      quote: '神在万事中工作，使它们互相效力，让爱神的人得益处。这不意味着所有的事件本身都是好的，而是神能够使用它们来达成他的美意。'
    }
  ];

  for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
    const dateStr = d.toISOString().split('T')[0];
    const weekday = weekdays[d.getDay()];
    const month = d.getMonth() + 1;
    const day = d.getDate();

    // 使用样本数据，循环使用
    const verseIndex = (d.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24);
    const sample = sampleVerses[Math.floor(verseIndex) % sampleVerses.length];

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

  return calendar;
}

// 从JSON文件导入数据
async function importDataFromFile(filePath) {
  try {
    const data = await fs.readFile(filePath, 'utf8');
    const jsonData = JSON.parse(data);

    if (jsonData.type === 'bible-reading-plans') {
      console.log(`开始导入 ${jsonData.data.length} 条读经计划...`);
      const result = await db.saveBibleReadingPlans(jsonData.data);
      console.log('读经计划导入结果:', result);
    } else if (jsonData.type === 'saint-calendar') {
      console.log(`开始导入 ${jsonData.data.length} 条圣徒日历...`);
      const result = await db.saveSaintCalendar(jsonData.data);
      console.log('圣徒日历导入结果:', result);
    } else {
      console.error('未知的数据类型:', jsonData.type);
    }
  } catch (error) {
    console.error('从文件导入数据失败:', error);
  }
}

// 导入数据到数据库
async function importData() {
  console.log('开始导入读经计划数据...');

  try {
    // 生成示例数据（实际使用时应从文件导入）
    const readingPlans = generateAnnualReadingPlans();
    const saintCalendar = generateAnnualSaintCalendar();

    // 保存到数据库
    console.log(`准备导入 ${readingPlans.length} 条读经计划...`);
    const readingResult = await db.saveBibleReadingPlans(readingPlans);
    console.log(`读经计划导入完成:`, readingResult);

    console.log(`准备导入 ${saintCalendar.length} 条圣徒日历...`);
    const calendarResult = await db.saveSaintCalendar(saintCalendar);
    console.log(`圣徒日历导入完成:`, calendarResult);

    console.log('数据导入完成！');
  } catch (error) {
    console.error('数据导入失败:', error);
  }
}

// 导出数据到文件
async function exportDataToFile(outputPath, dataType) {
  try {
    let data = [];
    let type = '';

    if (dataType === 'reading-plans') {
      // 这里需要实现从数据库读取数据的功能
      console.log('导出功能需要从数据库读取数据，目前仅支持导入。');
      type = 'bible-reading-plans';
    } else if (dataType === 'saint-calendar') {
      console.log('导出功能需要从数据库读取数据，目前仅支持导入。');
      type = 'saint-calendar';
    } else {
      console.error('未知的数据类型:', dataType);
      return;
    }

    const exportData = {
      type: type,
      data: data,
      export_date: new Date().toISOString()
    };

    await fs.writeFile(outputPath, JSON.stringify(exportData, null, 2), 'utf8');
    console.log(`数据已导出到: ${outputPath}`);
  } catch (error) {
    console.error('导出数据失败:', error);
  }
}

// 主函数
async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    console.log('使用方法:');
    console.log('  node import-reading-plans.js generate  - 生成示例数据并导入');
    console.log('  node import-reading-plans.js import <file>  - 从文件导入数据');
    console.log('  node import-reading-plans.js export <type> <file>  - 导出数据到文件');
    return;
  }

  const command = args[0];

  switch (command) {
    case 'generate':
      await importData();
      break;
    case 'import':
      if (args.length < 2) {
        console.error('请提供要导入的文件路径');
        return;
      }
      await importDataFromFile(args[1]);
      break;
    case 'export':
      if (args.length < 3) {
        console.error('请提供数据类型和输出文件路径');
        return;
      }
      await exportDataToFile(args[2], args[1]);
      break;
    default:
      console.error('未知命令:', command);
      break;
  }
}

// 如果直接运行此脚本
if (process.argv[1] === __filename || process.argv[1].endsWith('import-reading-plans.js')) {
  main().catch(console.error);
}

export {
  generateAnnualReadingPlans,
  generateAnnualSaintCalendar,
  importData,
  importDataFromFile,
  exportDataToFile
};