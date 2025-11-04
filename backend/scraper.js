// /backend/scraper.js - 从灵命日粮官网获取读经计划
const puppeteer = require('puppeteer');
const fs = require('fs').promises;
const path = require('path');

const CHINESE_WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

/**
 * 从灵命日粮官网获取指定日期的读经计划
 * @param {string} dateStr - 日期字符串，格式：YYYY-MM-DD
 * @returns {Promise<Object>} 读经计划对象
 */
async function getBibleReadingPlanFromWebsite(dateStr) {
  let browser = null;
  try {
    // 解析日期
    const date = new Date(dateStr);
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const weekday = date.getDay();
    const formattedDate = `${year}/${month.toString().padStart(2, '0')}/${day.toString().padStart(2, '0')}`;
    const url = `https://simplified-odb.org/${formattedDate}`;

    console.log(`\n获取《每日读经》: ${formattedDate} (${CHINESE_WEEKDAYS[weekday]})`);
    console.log('网址:', url);

    // 启动浏览器
    browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--ignore-certificate-errors', '--ignore-certificate-errors-spki-list', '--disable-web-security', '--disable-features=VizDisplayCompositor']
    });

    const page = await browser.newPage();

    // 设置用户代理和语言偏好，避免被拒绝
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' });
    await page.setViewport({ width: 1280, height: 800 });

    // 访问页面
    await page.goto(url, {
      timeout: 120000,
      waitUntil: ['networkidle2', 'domcontentloaded']
    });

    // 等待页面加载
    const selectors = [
      '.verse-list-item a[test="biblegateway"]',
      'a.rtBibleRef',
      '[data-testid*="verse"]',
      'a[href*="biblegateway"]',
      '.reading-plan a',  // 尝试新的中文选择器
      '.bible-reading a',
      '.daily-reading a',
      '.content a[href*="biblegateway"]',
      '.verse-item a'
    ];

    // 等待页面加载
    let foundSelector = false;
    for (const selector of selectors) {
      try {
        await page.waitForSelector(selector, { timeout: 15000 }); // 给每个选择器15秒的等待时间
        foundSelector = true;
        break; // 找到即跳出循环
      } catch (e) {
        console.warn(`等待选择器 "${selector}" 超时或失败。`);
      }
    }

    if (!foundSelector) {
      // 如果所有选择器都未找到，则抛出错误
      throw new Error('未能从任何选择器获取到读经章节 (等待超时)。');
    }

    let elementValues = [];

    for (const selector of selectors) {
      try {
        elementValues = await page.$$eval(selector, elements =>
          Array.from(elements).map(el => el.innerText.trim())
        );
        if (elementValues.length > 0) {
          break; // 找到即跳出循环
        }
      } catch (e) {
        // 尝试下一个选择器
        console.log(`选择器 "${selector}" 未找到内容，尝试下一个。`);
      }
    }

    if (elementValues.length === 0) {
      throw new Error('未能从任何选择器获取到读经章节。');
    }

    // 将英文章节名转换为中文
    const bibleBookMapping = {
      'Genesis': '创世记',
      'Exodus': '出埃及记',
      'Leviticus': '利未记',
      'Numbers': '民数记',
      'Deuteronomy': '申命记',
      'Joshua': '约书亚记',
      'Judges': '士师记',
      'Ruth': '路得记',
      '1 Samuel': '撒母耳记上',
      '2 Samuel': '撒母耳记下',
      '1 Kings': '列王纪上',
      '2 Kings': '列王纪下',
      '1 Chronicles': '历代志上',
      '2 Chronicles': '历代志下',
      'Ezra': '以斯拉记',
      'Nehemiah': '尼希米记',
      'Esther': '以斯帖记',
      'Job': '约伯记',
      'Psalms': '诗篇',
      'Proverbs': '箴言',
      'Ecclesiastes': '传道书',
      'Song of Songs': '雅歌',
      'Isaiah': '以赛亚书',
      'Jeremiah': '耶利米书',
      'Lamentations': '耶利米哀歌',
      'Ezekiel': '以西结书',
      'Daniel': '但以理书',
      'Hosea': '何西阿书',
      'Joel': '约珥书',
      'Amos': '阿摩司书',
      'Obadiah': '俄巴底亚书',
      'Jonah': '约拿书',
      'Micah': '弥迦书',
      'Nahum': '那鸿书',
      'Habakkuk': '哈巴谷书',
      'Zephaniah': '西番雅书',
      'Haggai': '哈该书',
      'Zechariah': '撒迦利亚书',
      'Malachi': '玛拉基书',
      'Matthew': '马太福音',
      'Mark': '马可福音',
      'Luke': '路加福音',
      'John': '约翰福音',
      'Acts': '使徒行传',
      'Romans': '罗马书',
      '1 Corinthians': '哥林多前书',
      '2 Corinthians': '哥林多后书',
      'Galatians': '加拉太书',
      'Ephesians': '以弗所书',
      'Philippians': '腓立比书',
      'Colossians': '歌罗西书',
      '1 Thessalonians': '帖撒罗尼迦前书',
      '2 Thessalonians': '帖撒罗尼迦后书',
      '1 Timothy': '提摩太前书',
      '2 Timothy': '提摩太后书',
      'Titus': '提多书',
      'Philemon': '腓利门书',
      'Hebrews': '希伯来书',
      'James': '雅各书',
      '1 Peter': '彼得前书',
      '2 Peter': '彼得后书',
      '1 John': '约翰一书',
      '2 John': '约翰二书',
      '3 John': '约翰三书',
      'Jude': '犹大书',
      'Revelation': '启示录'
    };

    const selectedChapters = elementValues.map(chapter => {
      // 尝试将英文书名转换为中文
      for (const [englishName, chineseName] of Object.entries(bibleBookMapping)) {
        if (chapter.startsWith(englishName)) {
          return chapter.replace(englishName, chineseName);
        }
      }
      // 如果没有匹配的映射，则返回原始章节名
      return chapter;
    });

    if (selectedChapters.length === 0) {
      throw new Error('未能获取到读经章节。');
    }

    // 仅保留前两个章节
    const limitedChapters = selectedChapters.slice(0, 2);

    // 构建内容
    const content = `❤️${year}读经计划❤️\n${month.toString().padStart(2, '0')}月${day.toString().padStart(2, '0')}日 (${CHINESE_WEEKDAYS[weekday]})\n${limitedChapters.join('\n')}`;

    // 构建返回对象
    const result = {
      id: dateStr,
      date: dateStr,
      year: year,
      month: month,
      day: day,
      weekday: CHINESE_WEEKDAYS[weekday],
      chapters: limitedChapters,
      content: content,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    console.log('《每日读经》内容获取完成');
    return result;

  } catch (error) {
    console.error('获取读经计划失败:', error);

    // 如果获取失败，返回生成的示例数据
    return generateFallbackReadingPlan(dateStr);
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

/**
 * 批量获取一年的读经计划并保存到本地
 * @param {number} year - 年份
 * @returns {Promise<Array>} 读经计划数组
 */
async function getBibleReadingPlanForYear(year) {
  console.log(`开始获取${year}年全年读经计划...`);

  const plans = [];
  const startDate = new Date(`${year}-01-01`);
  const endDate = new Date(`${year}-12-31`);

  // 计算总天数
  const totalDays = Math.ceil((endDate - startDate) / (1000 * 60 * 60 * 24)) + 1;
  let processedDays = 0;

  let currentDate = new Date(startDate);

  while (currentDate <= endDate) {
    const dateStr = currentDate.toISOString().split('T')[0];

    try {
      console.log(`正在获取 ${dateStr} 的读经计划... (${++processedDays}/${totalDays})`);
      const plan = await getBibleReadingPlanFromWebsite(dateStr);
      plans.push(plan);
    } catch (error) {
      console.error(`获取 ${dateStr} 的读经计划失败:`, error);
      // 即使失败也继续处理下一天
      const fallbackPlan = generateFallbackReadingPlan(dateStr);
      plans.push(fallbackPlan);
    }


    // 移动到下一天
    currentDate.setDate(currentDate.getDate() + 1);
  }

  console.log(`${year}年读经计划获取完成，共${plans.length}条记录`);

  // 保存到本地文件
  const tempDir = path.join(__dirname, '..', 'temp');
  await fs.mkdir(tempDir, { recursive: true });

  const filePath = path.join(tempDir, `reading-plans-${year}.json`);
  await fs.writeFile(filePath, JSON.stringify(plans, null, 2), 'utf8');

  console.log(`数据已保存到: ${filePath}`);

  return plans;
}

/**
 * 从基督学院获取圣徒日历
 * @param {string} dateStr - 日期字符串，格式：YYYY-MM-DD
 * @returns {Promise<Object>} 圣徒日历对象
 */
async function getSaintCalendarFromWebsite(dateStr) {
  let browser = null;
  try {
    // 解析日期
    const date = new Date(dateStr);
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();

    // 基督学院圣徒日历URL
    const url = `https://www.academyofchrist.net/dailyword/index.php?lang2=sc`;

    console.log(`\n获取《圣徒日历》: ${year}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}`);
    console.log('网址:', url);

    // 启动浏览器
    browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--ignore-certificate-errors', '--ignore-certificate-errors-spki-list', '--disable-web-security', '--disable-features=VizDisplayCompositor']
    });

    const page = await browser.newPage();

    // 设置用户代理，避免被拒绝
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');

    // 访问页面
    await page.goto(url, { timeout: 60000 });

    // 等待页面加载完成 - 尝试多个可能的选择器
    await page.waitForSelector('body', { timeout: 60000 });

    // 等待页面加载完成
    await page.waitForSelector('#dailywordMain', { timeout: 30000 });

    // 获取标题
    const title_raw = await page.$eval('#dailywordVerse', el => el.innerText.trim())
                      .catch(() => '未找到标题');

    // 清理标题：移除末尾的日期信息和开头的标题格式
    let cleaned_title = title_raw.replace(/\s*\d{4}年\d{1,2}月\d{1,2}日$/, '').trim();
    // 同时移除可能存在的"🌹圣徒日历 XX.XX🌹"格式
    cleaned_title = cleaned_title.replace(/^🌹圣徒日历 \d{1,2}\.\d{1,2}🌹\s*/, '').trim();
    // 移除可能的引号或括号中的标题
    cleaned_title = cleaned_title.replace(/^[「"]/, '').replace(/[」"]$/, '').trim();

    // 获取主要内容
    const content_raw = await page.$eval('#dailywordMain', el => el.innerText.trim())
                       .catch(() => '未找到内容');

    // 获取注释
    const note_raw = await page.$eval('#dailywordNote', el => el.innerText.trim())
                    .catch(() => '未找到注释');

    // 构建格式化内容 - 使用指定日期而不是当前日期
    const formatted_date_title = `${month.toString().padStart(2, '0')}.${day.toString().padStart(2, '0')}`;

    // 清理重复内容 - 移除版权信息和标题重复
    let cleaned_content_raw = content_raw;
    let cleaned_note_raw = note_raw;

    // 检查是否有重复的版权信息并移除
    const copyrightText = '以上为倪柝声弟兄的信息选辑，由活泉出版社出版，本网页按日转载。';

    // 移除内容中可能的标题重复
    const titlePattern = /^🌹圣徒日历 \d{1,2}\.\d{1,2}🌹\s*/;
    if (cleaned_content_raw.match(titlePattern)) {
      cleaned_content_raw = cleaned_content_raw.replace(titlePattern, '').trim();
    }

    // 移除内容末尾的版权信息（如果存在）
    if (cleaned_content_raw.includes(copyrightText)) {
      const lastIndex = cleaned_content_raw.lastIndexOf(copyrightText);
      cleaned_content_raw = cleaned_content_raw.substring(0, lastIndex).trim();
    }

    // 移除注释末尾的版权信息（如果存在）
    if (cleaned_note_raw.includes(copyrightText)) {
      const lastIndex = cleaned_note_raw.lastIndexOf(copyrightText);
      cleaned_note_raw = cleaned_note_raw.substring(0, lastIndex).trim();
    }

    // 移除注释中可能的标题重复
    if (cleaned_note_raw.match(titlePattern)) {
      cleaned_note_raw = cleaned_note_raw.replace(titlePattern, '').trim();
    }

    const full_content = `🌹圣徒日历 ${formatted_date_title}🌹\n\n${cleaned_title}\n\n${cleaned_content_raw}${cleaned_note_raw}\n\n${copyrightText}`;

    // 构建返回对象
    const result = {
      id: dateStr,
      date: dateStr,
      year: year,
      month: month,
      day: day,
      content: full_content,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    console.log('《圣徒日历》内容获取完成');
    return result;

  } catch (error) {
    console.error('获取圣徒日历失败:', error);

    // 如果获取失败，返回生成的示例数据
    return generateFallbackSaintCalendar(dateStr);
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

/**
 * 生成备用圣徒日历（当网络请求失败时使用）
 * @param {string} dateStr - 日期字符串
 * @returns {Object} 备用圣徒日历
 */
function generateFallbackSaintCalendar(dateStr) {
  const date = new Date(dateStr);
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();

  return {
    id: dateStr,
    date: dateStr,
    year: year,
    month: month,
    day: day,
    content: `🌹圣徒日历 ${month}.${day}🌹\n\n「只是在你们中间，不可这样；你们中间谁愿为大，就必作你们的用人；」（太二十26）\n\n基督徒的服事不是基于一时的冲动，而是建立在稳固的根基上。我们的服事有永恒的价值，因为是在主里面进行的。`,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    error: '无法从网站获取数据，使用备用数据'
  };
}

/**
 * 生成备用读经计划（当网络请求失败时使用）
 * @param {string} dateStr - 日期字符串
 * @returns {Object} 备用读经计划
 */
function generateFallbackReadingPlan(dateStr) {
  const date = new Date(dateStr);
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const weekday = date.getDay();

  return {
    id: dateStr,
    date: dateStr,
    year: year,
    month: month,
    day: day,
    weekday: CHINESE_WEEKDAYS[weekday],
    chapters: [], // 获取失败时，章节为空
    content: `❤️${year}读经计划❤️\n${month.toString().padStart(2, '0')}月${day.toString().padStart(2, '0')}日 (${CHINESE_WEEKDAYS[weekday]})\n\n[读经计划获取失败，请稍后再试或检查网络]`, // 提供更友好的提示
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    error: '无法从网站获取数据，使用备用数据'
  };
}

module.exports = {
  getBibleReadingPlanFromWebsite,
  getBibleReadingPlanForYear,
  getSaintCalendarFromWebsite
};