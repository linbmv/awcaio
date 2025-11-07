// /backend/scraper.js - 从灵命日粮官网获取读经计划（仅使用Puppeteer方法）
const puppeteer = require('puppeteer');
const fs = require('fs').promises;
const path = require('path');

const CHINESE_WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

// 浏览器配置选项
const BROWSER_OPTIONS = {
  headless: process.env.NODE_ENV === 'production' ? 'new' : false, // Use 'new' headless mode in production
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--lang=zh-CN,zh;q=0.9,en;q=0.8',
    '--disable-blink-features=AutomationControlled'
  ],
  env: {
    LANG: 'zh_CN.UTF-8',
    LC_ALL: 'zh_CN.UTF-8'
  }
};

/**
 * 创建浏览器页面的辅助函数
 * @returns {Promise<Object>} 包含浏览器和页面对象的配置
 */
async function createBrowserPage() {
  const browser = await puppeteer.launch(BROWSER_OPTIONS);
  const page = await browser.newPage();

  // 设置更真实的用户代理
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
  await page.setViewport({ width: 1280, height: 800 });
  await page.setExtraHTTPHeaders({ 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' });

  // 隐藏自动化特征
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    Object.defineProperty(navigator, 'language', { get: () => 'zh-CN' });
    Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh', 'en'] });
    Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
  });

  return { browser, page };
}

/**
 * 从simplified-odb.org/today获取每日读经计划（使用Puppeteer）
 * @returns {Promise<Array>} 读经章节数组
 */
async function getBibleReadingPlanFromTodayPage() {
  let browser = null;
  let page = null;
  try {
    const PLAN_URL = 'https://simplified-odb.org/today';
    console.log(`\n通过 Puppeteer 从 /today 页面获取《每日读经》: ${PLAN_URL}`);

    const browserPage = await createBrowserPage();
    browser = browserPage.browser;
    page = browserPage.page;

    // 访问页面并等待内容加载
    await page.goto(PLAN_URL, { waitUntil: 'networkidle2', timeout: 60_000 });

    // 等待页面元素加载
    await page.waitForSelector('ul.verse-list', { timeout: 30_000 });

    // 添加等待时间确保动态内容加载完成
    try {
      await page.waitForTimeout(2000);
    } catch (error) {
      // 如果waitForTimeout不可用，使用替代方法
      await new Promise(resolve => setTimeout(resolve, 2000));
    }

    // 获取读经计划内容
    const plan = await page.evaluate(() => {
      const verseListItems = document.querySelectorAll('ul.verse-list li a');
      return Array.from(verseListItems)
        .map(a => a.textContent?.trim())
        .filter(text => text && /[\u4E00-\u9FFF]/.test(text) && text.includes('章')); // 只保留包含中文和"章"字的条目
    });

    if (plan.length > 0) {
      console.log('从 /today 页面获取到读经计划:', plan);
      return plan;
    } else {
      console.log('从 /today 页面未找到读经计划内容');
      return null;
    }
  } catch (err) {
    console.error('从 /today 页面获取读经计划失败：', err);
    return null;
  } finally {
    if (page) {
      try {
        await page.close();
      } catch (error) {
        console.warn('关闭页面时出错:', error);
      }
    }
    if (browser) {
      try {
        await browser.close();
      } catch (error) {
        console.warn('关闭浏览器时出错:', error);
      }
    }
  }
}

/**
 * 从灵命日粮官网获取指定日期的读经计划（仅使用Puppeteer方法）
 * @param {string} dateStr - 日期字符串，格式：YYYY-MM-DD
 * @returns {Promise<Object>} 读经计划对象
 */
async function getBibleReadingPlanFromWebsite(dateStr) {
  // 只使用 Puppeteer /today 页面方法，持续重试直到成功
  let attempts = 0;
  const maxAttempts = 5;

  while (attempts < maxAttempts) {
    try {
      console.log(`尝试获取读经计划 (第 ${attempts + 1}/${maxAttempts} 次): ${dateStr}`);
      const todayPlan = await getBibleReadingPlanFromTodayPage();

      if (todayPlan && todayPlan.length > 0) {
        const date = new Date(dateStr);
        const year = date.getFullYear();
        const month = date.getMonth() + 1;
        const day = date.getDate();
        const weekday = date.getDay();

        console.log(`成功获取读经计划: ${todayPlan.join(', ')}`);

        return {
          id: `${month}-${day}`,
          date: `${month}-${day}`,
          month,
          day,
          chapters: todayPlan,
          content: `❤️{YEAR}读经计划❤️\n${String(month).padStart(2,'0')}月${String(day).padStart(2,'0')}日 (${CHINESE_WEEKDAYS[weekday]})\n${todayPlan.join('\n')}`,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          source: 'puppeteer-today'
        };
      } else {
        console.log(`第 ${attempts + 1} 次尝试未获取到有效数据，准备重试...`);
      }
    } catch (e) {
      console.error(`第 ${attempts + 1} 次尝试失败:`, e?.message || e);
    }

    attempts++;
    if (attempts < maxAttempts) {
      // 等待一段时间后重试
      await new Promise(resolve => setTimeout(resolve, 5000 * attempts)); // 递增等待时间
    }
  }

  console.error(`已达到最大重试次数 (${maxAttempts})，获取读经计划失败`);
  // 最终回退到备用数据
  return generateFallbackReadingPlan(dateStr);
}

/**
 * 批量获取一周的读经计划并保存到本地
 * @param {string} startDateStr - 开始日期字符串，格式：YYYY-MM-DD
 * @returns {Promise<Array>} 读经计划数组
 */
async function getBibleReadingPlanForWeek(startDateStr) {
  console.log(`开始获取从 ${startDateStr} 开始的一周读经计划...`);

  const plans = [];
  const startDate = new Date(startDateStr);
  const endDate = new Date(startDate);
  endDate.setDate(endDate.getDate() + 6); // 一周7天，包括开始日期

  const totalDays = 7;
  let processedDays = 0;

  let currentDate = new Date(startDate);

  while (currentDate <= endDate) {
    const dateStr = currentDate.toISOString().split('T')[0];

    try {
      console.log(`正在获取 ${dateStr} 的读经计划... (${++processedDays}/${totalDays})`);
      const plan = await getBibleReadingPlanFromWebsite(dateStr);
      plans.push(plan);

      // 添加延迟以避免请求过于频繁
      await new Promise(resolve => setTimeout(resolve, 100));
    } catch (error) {
      console.error(`获取 ${dateStr} 的读经计划失败:`, error);
      const fallbackPlan = generateFallbackReadingPlan(dateStr);
      plans.push(fallbackPlan);
    }

    currentDate.setDate(currentDate.getDate() + 1);
  }

  console.log(`一周读经计划获取完成，共${plans.length}条记录`);

  const tempDir = path.join(__dirname, '..', 'temp');
  await fs.mkdir(tempDir, { recursive: true });

  // 保存到以开始日期命名的文件中
  const startDateFormatted = startDateStr.replace(/-/g, '');
  const filePath = path.join(tempDir, `reading-plans-${startDateFormatted}-week.json`);
  await fs.writeFile(filePath, JSON.stringify(plans, null, 2), 'utf8');

  console.log(`数据已保存到: ${filePath}`);

  return plans;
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

  const totalDays = Math.ceil((endDate - startDate) / (1000 * 60 * 60 * 24)) + 1;
  let processedDays = 0;

  let currentDate = new Date(startDate);

  while (currentDate <= endDate) {
    const dateStr = currentDate.toISOString().split('T')[0];

    try {
      console.log(`正在获取 ${dateStr} 的读经计划... (${++processedDays}/${totalDays})`);
      const plan = await getBibleReadingPlanFromWebsite(dateStr);
      plans.push(plan);

      // 添加延迟以避免请求过于频繁
      await new Promise(resolve => setTimeout(resolve, 100));
    } catch (error) {
      console.error(`获取 ${dateStr} 的读经计划失败:`, error);
      const fallbackPlan = generateFallbackReadingPlan(dateStr);
      plans.push(fallbackPlan);
    }

    currentDate.setDate(currentDate.getDate() + 1);
  }

  console.log(`${year}年读经计划获取完成，共${plans.length}条记录`);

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
  let page = null;
  try {
    const date = new Date(dateStr);
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();

    const url = `https://www.academyofchrist.net/dailyword/index.php?lang2=sc`;

    console.log(
      `\n获取《圣徒日历》: ${year}-${month.toString().padStart(2, '0')}-${day
        .toString()
        .padStart(2, '0')}`
    );
    console.log('网址:', url);

    const browserPage = await createBrowserPage();
    browser = browserPage.browser;
    page = browserPage.page;

    await page.goto(url, { timeout: 60000, waitUntil: 'networkidle2' });
    await page.waitForSelector('body', { timeout: 60000 });
    await page.waitForSelector('#dailywordMain', { timeout: 30000 });

    const title_raw =
      (await page.$eval('#dailywordVerse', (el) => el.innerText.trim()).catch(() => null)) ||
      '未找到标题';

    const content_raw =
      (await page.$eval('#dailywordMain', (el) => el.innerText.trim()).catch(() => null)) ||
      '未找到内容';

    const note_raw =
      (await page.$eval('#dailywordNote', (el) => el.innerText.trim()).catch(() => null)) ||
      '';

    // 清理标题
    let cleaned_title = title_raw
      .replace(/\s*\d{4}年\d{1,2}月\d{1,2}日$/, '')
      .replace(/^🌹圣徒日历 \d{1,2}\.\d{1,2}🌹\s*/, '')
      .replace(/^[「"]/, '')
      .replace(/[」"]$/, '')
      .trim();

    // 清理重复/版权
    const copyrightText =
      '以上为倪柝声弟兄的信息选辑，由活泉出版社出版，本网页按日转载。';

    const stripTail = (txt) => {
      if (!txt) return '';
      const titlePattern = /^🌹圣徒日历 \d{1,2}\.\d{1,2}🌹\s*/;
      if (titlePattern.test(txt)) txt = txt.replace(titlePattern, '').trim();
      if (txt.includes(copyrightText)) {
        const lastIndex = txt.lastIndexOf(copyrightText);
        txt = txt.substring(0, lastIndex).trim();
      }
      return txt;
    };

    let cleaned_content_raw = stripTail(content_raw);
    let cleaned_note_raw = stripTail(note_raw);

    const formatted_date_title = `${month.toString().padStart(2, '0')}.${day
      .toString()
      .padStart(2, '0')}`;

    const full_content = `🌹圣徒日历 ${formatted_date_title}🌹\n\n${cleaned_title}\n\n${cleaned_content_raw}${cleaned_note_raw}\n\n${copyrightText}`;

    const result = {
      id: dateStr,
      date: dateStr,
      year,
      month,
      day,
      content: full_content,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    console.log('《圣徒日历》内容获取完成');
    return result;
  } catch (error) {
    console.error('获取圣徒日历失败:', error);
    return generateFallbackSaintCalendar(dateStr);
  } finally {
    if (page) {
      try {
        await page.close();
      } catch (error) {
        console.warn('关闭页面时出错:', error);
      }
    }
    if (browser) {
      try {
        await browser.close();
      } catch (error) {
        console.warn('关闭浏览器时出错:', error);
      }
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
    year,
    month,
    day,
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
    id: `${month}-${day}`,
    date: `${month}-${day}`,
    month,
    day,
    chapters: [],
    content: `❤️{YEAR}读经计划❤️\n${month
      .toString()
      .padStart(2, '0')}月${day.toString().padStart(2, '0')}日 (${
      CHINESE_WEEKDAYS[weekday]
    })\n\n[读经计划获取失败，请稍后再试或检查网络]`,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    error: '无法从网站获取数据，使用备用数据'
  };
}

module.exports = {
  getBibleReadingPlanFromWebsite,
  getBibleReadingPlanForWeek,
  getBibleReadingPlanForYear,
  getSaintCalendarFromWebsite
};
