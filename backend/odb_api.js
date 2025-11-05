// /backend/odb_api.js - 使用 WordPress REST API 获取读经计划
const axios = require('axios');
const dayjs = require('dayjs');

const ODB_API = 'https://simplified-odb.org/wp-json/wp/v2/posts';

async function fetchDailyPostByDate(dateStr) {
  // 取当天 00:00 ~ 23:59（加减一点 buffer）
  const start = dayjs(dateStr).startOf('day').subtract(1, 'hour').toISOString();
  const end   = dayjs(dateStr).endOf('day').add(1, 'hour').toISOString();

  try {
    const { data } = await axios.get(ODB_API, {
      params: {
        per_page: 5, // 减少获取的文章数量以提高响应速度
        orderby: 'date',
        order: 'desc',
        after: start,
        before: end,
        lang: 'zh-hans' // 尝试获取中文版本
      },
      timeout: 30000, // 增加超时时间
      headers: {
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Safari/537.36',
        'Referer': 'https://simplified-odb.org/',
        'Connection': 'keep-alive'
      }
    });

    // 在获取的文章中查找包含读经计划内容的文章
    for (const post of data) {
      const content = post.content?.rendered || '';
      const title = post.title?.rendered || '';

      // 检查文章是否包含圣经书名（中文或英文）
      const hasBibleContent = /创世记|出埃及记|利未记|民数记|申命记|约书亚记|士师记|路得记|撒母耳记|列王纪|历代志|以斯拉记|尼希米记|以斯帖记|约伯记|诗篇|箴言|传道书|雅歌|以赛亚书|耶利米书|耶利米哀歌|以西结书|但以理书|何西阿书|约珥书|阿摩司书|俄巴底亚书|约拿书|弥迦书|那鸿书|哈巴谷书|西番雅书|哈该书|撒迦利亚书|玛拉基书|马太福音|马可福音|路加福音|约翰福音|使徒行传|罗马书|哥林多|加拉太书|以弗所书|腓立比书|歌罗西书|帖撒罗尼迦|提摩太|提多书|腓利门书|希伯来书|雅各书|彼得|约翰|犹大书|启示录|Genesis|Exodus|Leviticus|Numbers|Deuteronomy|Joshua|Judges|Ruth|Samuel|Kings|Chronicles|Ezra|Nehemiah|Esther|Job|Psalms|Proverbs|Ecclesiastes|Song|Isaiah|Jeremiah|Lamentations|Ezekiel|Daniel|Hosea|Joel|Amos|Obadiah|Jonah|Micah|Nahum|Habakkuk|Zephaniah|Haggai|Zechariah|Malachi|Matthew|Mark|Luke|John|Acts|Romans|Corinthians|Galatians|Ephesians|Philippians|Colossians|Thessalonians|Timothy|Titus|Philemon|Hebrews|James|Peter|John|Jude|Revelation/i.test(content + title);

      if (hasBibleContent) {
        console.log(`找到包含圣经内容的文章: ${title}`);
        return post;
      }
    }

    console.log(`在日期 ${dateStr} 未找到包含圣经内容的文章`);
    return null;
  } catch (error) {
    console.warn('WP-JSON API 请求失败:', error.message);
    return null;
  }
}

// 提取中文章节（示例规则，可按页面格式微调）
function extractChaptersFromHtml(html) {
  if (!html) return [];

  // 简单去标签，保留换行
  const text = html.replace(/<[^>]+>/g, '\n');
  const lines = text.split(/\n+/).map(s => s.trim()).filter(Boolean);

  // 首先尝试提取包含中文圣经书名和章节号的行
  const chineseChapterPattern = /(?:创世记|出埃及记|利未记|民数记|申命记|约书亚记|士师记|路得记|撒母耳记|列王纪|历代志|以斯拉记|尼希米记|以斯帖记|约伯记|诗篇|箴言|传道书|雅歌|以赛亚书|耶利米书|耶利米哀歌|以西结书|但以理书|何西阿书|约珥书|阿摩司书|俄巴底亚书|约拿书|弥迦书|那鸿书|哈巴谷书|西番雅书|哈该书|撒迦利亚书|玛拉基书|马太福音|马可福音|路加福音|约翰福音|使徒行传|罗马书|哥林多|加拉太书|以弗所书|腓立比书|歌罗西书|帖撒罗尼迦|提摩太|提多书|腓利门书|希伯来书|雅各书|彼得|约翰|犹大书|启示录)[\s\u00A0]*[第]?\s*[\d\s-~\u00A0章]+/g;

  const chineseChapters = [];
  for (const line of lines) {
    const matches = line.match(chineseChapterPattern);
    if (matches) {
      matches.forEach(match => {
        const formattedMatch = match.trim().replace(/\s+/g, ' ');
        if (!chineseChapters.includes(formattedMatch)) {
          chineseChapters.push(formattedMatch);
        }
      });
    }
  }

  if (chineseChapters.length > 0) {
    return chineseChapters.slice(0, 2);
  }

  // 如果没有找到中文章节，尝试提取包含英文圣经书名和章节号的行
  const englishChapterPattern = /(?:Genesis|Exodus|Leviticus|Numbers|Deuteronomy|Joshua|Judges|Ruth|Samuel|Kings|Chronicles|Ezra|Nehemiah|Esther|Job|Psalms|Proverbs|Ecclesiastes|Song|Isaiah|Jeremiah|Lamentations|Ezekiel|Daniel|Hosea|Joel|Amos|Obadiah|Jonah|Micah|Nahum|Habakkuk|Zephaniah|Haggai|Zechariah|Malachi|Matthew|Mark|Luke|John|Acts|Romans|Corinthians|Galatians|Ephesians|Philippians|Colossians|Thessalonians|Timothy|Titus|Philemon|Hebrews|James|Peter|John|Jude|Revelation)[\s\u00A0]+\d+[\s\u00A0]*[-~\d\s\u00A0章节]*\d*/gi;

  const englishChapters = [];
  for (const line of lines) {
    const matches = line.match(englishChapterPattern);
    if (matches) {
      matches.forEach(match => {
        const formattedMatch = match.trim().replace(/\s+/g, ' ');
        if (!englishChapters.includes(formattedMatch)) {
          englishChapters.push(formattedMatch);
        }
      });
    }
  }

  if (englishChapters.length > 0) {
    return englishChapters.slice(0, 2);
  }

  // 提取包含中文、数字和章节标识的行（备选方案）
  const candidates = lines.filter(l =>
    /[\u4E00-\u9FFF]/.test(l) && /\d/.test(l) && /(章|节|:|：)/.test(l) && l.length <= 40
  );

  // 只要前两条
  return candidates.slice(0, 2);
}

// 英文圣经书名到中文的映射
const englishToChineseMapping = {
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

// 将英文内容转换为中文
function convertEnglishToChinese(text) {
  if (!text) return text;

  // 检查是否包含英文圣经书名
  for (const [englishName, chineseName] of Object.entries(englishToChineseMapping)) {
    if (text.includes(englishName)) {
      // 提取章节号并添加"章"
      const chapterMatch = text.match(/.*?\s+(.*)/);
      if (chapterMatch) {
        let chapterRange = chapterMatch[1];
        // 如果章节范围包含连字符（如 32-33），则在每个数字后添加"章"
        if (chapterRange.includes('-')) {
          const parts = chapterRange.split('-');
          const formattedParts = parts.map(part => part.trim() + '章');
          chapterRange = formattedParts.join('-');
        } else {
          // 如果是单个章节，则添加"章"
          chapterRange = chapterRange + '章';
        }
        return `${chineseName} ${chapterRange}`;
      }
      return text.replace(englishName, chineseName);
    }
  }

  // 如果没有匹配的映射，但文本包含数字，尝试添加"章"字
  if (!text.includes('章') && /\d/.test(text)) {
    const chapterWithNumber = text.replace(/(\d+)([-\s]*\d*)/g, (match, firstNum, rest) => {
      if (rest && rest.includes('-')) {
        const rangeParts = rest.split('-');
        if (rangeParts.length === 2) {
          const secondNum = rangeParts[1].trim();
          return `${firstNum}章-${secondNum}章`;
        }
      } else if (rest && rest.trim()) {
        return `${firstNum}章${rest}章`;
      } else {
        return `${firstNum}章`;
      }
      return match;
    });
    return chapterWithNumber;
  }

  return text;
}

async function getBibleReadingPlanFromAPI(dateStr) {
  const post = await fetchDailyPostByDate(dateStr);
  if (!post) return null;

  let chapters = extractChaptersFromHtml(post.content?.rendered || '');

  // 如果没有提取到中文章节，尝试从标题或其他字段提取
  if (!chapters.length) {
    const titleChapters = extractChaptersFromHtml(post.title?.rendered || '');
    if (titleChapters.length) {
      chapters = titleChapters;
    }
  }

  // 如果还是没有，尝试从英文内容转换
  if (!chapters.length) {
    const allContent = (post.title?.rendered || '') + ' ' + (post.content?.rendered || '');
    const lines = allContent.replace(/<[^>]+>/g, '\n').split(/\n+/).map(s => s.trim()).filter(Boolean);

    // 找包含英文圣经书名的行
    const englishLines = lines.filter(l =>
      Object.keys(englishToChineseMapping).some(book => l.includes(book))
    );

    if (englishLines.length) {
      chapters = englishLines.slice(0, 2).map(line => convertEnglishToChinese(line));
    }
  }

  if (chapters.length === 0) {
    // 最后的备选：尝试直接从post内容中找英文章节并转换
    const contentText = post.content?.rendered || '';
    const lines = contentText.replace(/<[^>]+>/g, '\n').split(/\n+/).map(s => s.trim()).filter(Boolean);

    for (const line of lines) {
      for (const bookName of Object.keys(englishToChineseMapping)) {
        if (line.includes(bookName)) {
          const converted = convertEnglishToChinese(line);
          if (converted && !chapters.includes(converted)) {
            chapters.push(converted);
            if (chapters.length >= 2) break;
          }
        }
      }
      if (chapters.length >= 2) break;
    }
  }

  if (chapters.length === 0) return null;

  return {
    source: 'wp-json',
    post_id: post.id,
    title: post.title?.rendered?.replace(/<[^>]+>/g, '') || '',
    url: post.link,
    chapters
  };
}

module.exports = { getBibleReadingPlanFromAPI };