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
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    const page = await browser.newPage();

    // 设置用户代理，避免被拒绝
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');

    // 访问页面
    await page.goto(url, { timeout: 60000 });

    // 等待页面加载完成
    await page.waitForSelector('.verse-list-item a[test="biblegateway"]', { timeout: 60000 });

    // 获取读经章节列表
    const elementValues = await page.$$eval('.verse-list-item a[test="biblegateway"]', elements =>
      elements.map(el => el.innerText.trim())
    );

    console.log('获取到的章节:', elementValues);

    // 构建内容
    const content = `❤️${year}读经计划❤️\n${month.toString().padStart(2, '0')}月${day.toString().padStart(2, '0')}日 (${CHINESE_WEEKDAYS[weekday]})\n${elementValues.join('\n')}`;

    // 构建返回对象
    const result = {
      id: dateStr,
      date: dateStr,
      year: year,
      month: month,
      day: day,
      weekday: CHINESE_WEEKDAYS[weekday],
      chapters: elementValues,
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

    // 添加延迟以避免请求过于频繁
    await new Promise(resolve => setTimeout(resolve, 2000));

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
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    const page = await browser.newPage();

    // 设置用户代理，避免被拒绝
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');

    // 访问页面
    await page.goto(url, { timeout: 60000 });

    // 等待页面加载完成 - 尝试多个可能的选择器
    await page.waitForSelector('body', { timeout: 60000 });

    // 尝试获取页面内容的多种方式
    let content = '';
    try {
      // 尝试多种可能的选择器
      const selectors = ['.content', '.dailyword', '.daily-word', 'body', '.main-content', '.post-content'];
      for (const selector of selectors) {
        try {
          content = await page.$eval(selector, el => el.innerText.trim());
          if (content && content.length > 10) { // 确保内容不为空
            break;
          }
        } catch (e) {
          continue; // 尝试下一个选择器
        }
      }

      // 如果上述选择器都失败，获取整个body的内容
      if (!content || content.length <= 10) {
        content = await page.evaluate(() => document.body.innerText);
      }
    } catch (e) {
      console.log('无法通过CSS选择器获取内容，使用全文本提取');
      content = await page.evaluate(() => document.body.innerText);
    }

    // 提取与日期相关的部分（可能包含圣徒日历内容）
    // 根据日期提取相关内容
    const datePattern = new RegExp(`${month}月${day}日|${month}/${day}|${day}/${month}|${day}日|${month}月`, 'g');
    const dateMatches = content.match(datePattern);

    // 如果找到了日期，尝试提取相关内容
    if (dateMatches) {
      // 寻找包含日期的段落
      const paragraphs = content.split('\n');
      const relevantParagraphs = paragraphs.filter(p => datePattern.test(p));
      if (relevantParagraphs.length > 0) {
        content = relevantParagraphs.join('\n');
      }
    }

    // 构建返回对象 - 按照用户指定的格式
    const result = {
      id: dateStr,
      date: dateStr,
      year: year,
      month: month,
      day: day,
      content: `🌹圣徒日历 ${month}.${day}🌹\n\n${content.substring(0, 500)}...`, // 限制长度并按指定格式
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
    chapters: ['创世记1-2章', '马太福音1章'],
    content: `❤️${year}读经计划❤️\n${month.toString().padStart(2, '0')}月${day.toString().padStart(2, '0')}日 (${CHINESE_WEEKDAYS[weekday]})\n创世记1-2章\n马太福音1章`,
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