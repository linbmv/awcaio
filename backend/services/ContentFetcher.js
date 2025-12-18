import axios from 'axios';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

class ContentFetcher {
  constructor(config) {
    this.config = config;
    this.cache = new Map();
    this.cacheDir = path.join(__dirname, '../data/cache');
  }

  async initialize() {
    try {
      await fs.mkdir(this.cacheDir, { recursive: true });
    } catch (error) {
      console.error('创建缓存目录失败:', error);
    }
  }

  formatDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  async getDailyContent(date = new Date()) {
    const cacheKey = this.formatDate(date);

    if (this.cache.has(cacheKey)) {
      const cached = this.cache.get(cacheKey);
      if (Date.now() - cached.timestamp < this.config.cacheTime) {
        console.log(`使用缓存内容: ${cacheKey}`);
        return cached.content;
      }
    }

    try {
      console.log(`获取每日内容: ${cacheKey}`);

      const [bibleReading, dailyWord] = await Promise.all([
        this.fetchContent(this.config.bibleReading.url, 'bible_reading'),
        this.fetchContent(this.config.dailyWord.url, 'daily_word')
      ]);

      const content = {
        date: cacheKey,
        bibleReading,
        dailyWord,
        timestamp: Date.now()
      };

      this.cache.set(cacheKey, { content, timestamp: Date.now() });
      await this.saveToDisk(cacheKey, content);

      return content;

    } catch (error) {
      console.error('获取内容失败，尝试使用缓存:', error.message);
      return await this.getFallbackContent(cacheKey);
    }
  }

  async fetchContent(url, type) {
    try {
      const response = await axios.get(url, {
        timeout: 30000,
        headers: {
          'User-Agent': 'AWCA-Bot/1.0'
        }
      });

      const text = response.data;
      console.log(`成功获取 ${type} 内容，长度: ${text.length}`);
      return text;

    } catch (error) {
      console.error(`获取 ${type} 失败:`, error.message);
      throw error;
    }
  }

  async getFallbackContent(cacheKey) {
    const cachedFile = path.join(this.cacheDir, `${cacheKey}.json`);

    try {
      const fileContent = await fs.readFile(cachedFile, 'utf-8');
      const content = JSON.parse(fileContent);
      console.log(`使用磁盘缓存: ${cacheKey}`);
      return content;
    } catch (error) {
      console.error('读取磁盘缓存失败:', error.message);

      return {
        date: cacheKey,
        bibleReading: '暂无读经计划内容，请检查网络连接',
        dailyWord: '暂无圣徒日历内容，请检查网络连接',
        timestamp: Date.now(),
        isEmergency: true
      };
    }
  }

  async saveToDisk(cacheKey, content) {
    const filePath = path.join(this.cacheDir, `${cacheKey}.json`);

    try {
      await fs.writeFile(filePath, JSON.stringify(content, null, 2), 'utf-8');
      console.log(`内容已保存到磁盘: ${filePath}`);
    } catch (error) {
      console.error('保存内容到磁盘失败:', error.message);
    }
  }

  clearCache() {
    this.cache.clear();
    console.log('内存缓存已清空');
  }
}

export default ContentFetcher;
