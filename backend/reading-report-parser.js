import fs from 'fs/promises';
import path from 'path';
import { DEFAULT_CHECKIN_KEYWORDS } from './domain/checkin/default-keywords.js';

// 默认关键词引用共享常量
const DEFAULT_KEYWORDS = DEFAULT_CHECKIN_KEYWORDS;
let cachedConfig = null;
let cachedMtime = 0;
let compiledPatterns = [];

// 从环境变量读取默认监测群组
function getDefaultMonitoredGroups() {
  const groups = [];
  for (let i = 1; i <= 3; i++) {
    const group = process.env[`WHATSAPP_GROUP_${i}`];
    if (group && group.trim()) {
      groups.push(group.trim());
    }
  }
  return groups;
}

class ReadingReportParser {
  constructor(dbModule) {
    this.dbModule = dbModule;
    this.configPath = path.join(process.cwd(), 'data', 'reading-report-config.json');
    this.processedMessages = new Set(); // 幂等性：记录已处理的消息
  }

  // 加载配置并预编译正则
  async loadConfig() {
    const defaultGroups = getDefaultMonitoredGroups();
    try {
      const stat = await fs.stat(this.configPath);

      // 如果文件未修改且有缓存，直接返回
      if (stat.mtimeMs === cachedMtime && cachedConfig) {
        return cachedConfig;
      }

      const content = await fs.readFile(this.configPath, 'utf8');
      const config = JSON.parse(content);
      const mergedKeywords = [...new Set([...DEFAULT_KEYWORDS, ...(config.keywords || [])])];
      const monitoredGroups = config.monitoredGroups?.length > 0 ? config.monitoredGroups : defaultGroups;

      // 预编译正则表达式
      compiledPatterns = mergedKeywords.map(keyword => {
        try {
          return new RegExp(keyword, 'i');
        } catch (error) {
          console.warn(`⚠️ 无效的正则表达式: ${keyword}`);
          return null;
        }
      }).filter(Boolean);

      cachedConfig = { ...config, keywords: mergedKeywords, monitoredGroups };
      cachedMtime = stat.mtimeMs;

      console.log(`✅ 已加载读经报告配置，${compiledPatterns.length} 个关键词`);
      return cachedConfig;
    } catch (error) {
      console.error('❌ 加载读经报告配置失败:', error.message);
      cachedConfig = {
        enabled: false,
        monitoredGroups: defaultGroups,
        keywords: [...DEFAULT_KEYWORDS]
      };
      return cachedConfig;
    }
  }

  // 保存配置
  async saveConfig(config) {
    try {
      await fs.writeFile(this.configPath, JSON.stringify(config, null, 2), 'utf8');
      // 清除缓存，强制重新加载
      cachedConfig = null;
      cachedMtime = 0;
      return true;
    } catch (error) {
      console.error('❌ 保存读经报告配置失败:', error.message);
      return false;
    }
  }

  // 中文数字转阿拉伯数字
  chineseToNumber(chinese) {
    const map = {
      '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
      '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10
    };

    if (map[chinese] !== undefined) {
      return map[chinese];
    }

    // 处理"十一"、"十二"等
    if (chinese.startsWith('十')) {
      if (chinese.length === 1) return 10;
      return 10 + (map[chinese[1]] || 0);
    }

    // 处理"二十"、"三十"等
    if (chinese.endsWith('十')) {
      const first = map[chinese[0]] || 0;
      if (chinese.length === 2) return first * 10;
      return first * 10 + (map[chinese[2]] || 0);
    }

    return null;
  }

  // 解析日期（支持多种格式）
  parseDate(dateStr) {
    if (!dateStr) {
      return new Date().toISOString().split('T')[0];
    }

    // 移除空格
    dateStr = dateStr.trim();

    // 格式1: YYYY-MM-DD 或 YYYY/MM/DD
    const fullMatch = dateStr.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (fullMatch) {
      const [, year, month, day] = fullMatch;
      return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    }

    // 格式2: MM-DD 或 MM/DD (使用当前年份)
    const shortMatch = dateStr.match(/(\d{1,2})[-/](\d{1,2})/);
    if (shortMatch) {
      const [, month, day] = shortMatch;
      const year = new Date().getFullYear();
      return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    }

    // 默认返回今天
    return new Date().toISOString().split('T')[0];
  }

  // 解析消息，提取读经报告信息
  parseMessage(message) {
    if (!cachedConfig || !cachedConfig.enabled) {
      return null;
    }

    // 检查是否包含关键词
    const hasKeyword = compiledPatterns.some(pattern => pattern.test(message));
    if (!hasKeyword) {
      return null;
    }

    const result = {
      userName: null,
      days: 1,
      isProxy: false,
      date: null
    };

    // 匹配模式：
    // 1. "读经完成" - 自己报告当天
    // 2. "2日读经完成" 或 "二日读经完成" - 自己报告多天
    // 3. "李四读经完成" - 代他人报告当天
    // 4. "王五3日读经完成" - 代他人报告多天
    // 5. "11-12 读经完成" - 指定日期

    // 提取"读经完成"前的内容
    const match = message.match(/^(.+?)读经完成/);
    if (!match) {
      return result; // 只有"读经完成"，自己当天
    }

    const prefix = match[1].trim();

    // 检查是否包含日期
    const dateMatch = prefix.match(/(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2})/);
    if (dateMatch) {
      result.date = this.parseDate(dateMatch[1]);
      // 移除日期部分，继续解析用户名和天数
      const remaining = prefix.replace(dateMatch[0], '').trim();
      if (remaining) {
        // 检查天数
        const daysMatch = remaining.match(/([0-9零一二两三四五六七八九十]+)日$/);
        if (daysMatch) {
          const daysStr = daysMatch[1];
          const days = /^\d+$/.test(daysStr) ? parseInt(daysStr) : this.chineseToNumber(daysStr);
          if (days) {
            result.days = days;
          }
          // 提取用户名
          const userName = remaining.replace(/[0-9零一二两三四五六七八九十]+日$/, '').trim();
          if (userName) {
            result.userName = userName;
            result.isProxy = true;
          }
        } else {
          // 没有天数，只有用户名
          result.userName = remaining;
          result.isProxy = true;
        }
      }
      return result;
    }

    // 检查是否包含天数（支持"日"和"天"结尾）
    const daysMatch = prefix.match(/([0-9零一二两三四五六七八九十]+)[天日]$/);
    if (daysMatch) {
      const daysStr = daysMatch[1];
      const days = /^\d+$/.test(daysStr) ? parseInt(daysStr) : this.chineseToNumber(daysStr);
      if (days) {
        result.days = days;
      }

      // 提取用户名（去掉天数部分）
      const userName = prefix.replace(/[0-9零一二两三四五六七八九十]+[天日]$/, '').trim();
      if (userName) {
        result.userName = userName;
        result.isProxy = true;
      }
    } else if (prefix) {
      // 没有天数，但有用户名
      result.userName = prefix;
      result.isProxy = true;
    }

    return result;
  }

  // 检查群组是否被监听
  isGroupMonitored(groupId) {
    if (!cachedConfig || !cachedConfig.enabled) {
      return false;
    }

    // 空数组表示监控所有群组
    if (cachedConfig.monitoredGroups.length === 0) {
      return true;
    }

    return cachedConfig.monitoredGroups.includes(groupId);
  }

  // 生成幂等性键
  generateDedupKey(senderJid, date, userName) {
    return `${senderJid}:${date}:${userName || 'self'}`;
  }

  // 检查消息是否已处理
  isMessageProcessed(dedupKey) {
    return this.processedMessages.has(dedupKey);
  }

  // 标记消息已处理
  markMessageProcessed(dedupKey) {
    this.processedMessages.add(dedupKey);

    // 限制缓存大小（保留最近1000条）
    if (this.processedMessages.size > 1000) {
      const iterator = this.processedMessages.values();
      for (let i = 0; i < 100; i++) {
        const value = iterator.next().value;
        if (value) {
          this.processedMessages.delete(value);
        }
      }
    }
  }

  // 处理读经报告
  async processReport(groupId, senderJid, senderName, message, jidToUserMap) {
    if (!this.isGroupMonitored(groupId)) {
      return null;
    }

    const report = this.parseMessage(message);
    if (!report) {
      return null;
    }

    // 确定日期
    const targetDate = report.date || new Date().toISOString().split('T')[0];

    // 确定目标用户
    let targetUserId = null;
    let targetUserName = null;

    if (report.isProxy && report.userName) {
      // 代报：根据用户名查找用户ID
      targetUserName = report.userName;
      targetUserId = await this.findUserIdByName(report.userName);
    } else {
      // 自己报告：根据 JID 查找用户ID
      targetUserId = jidToUserMap.get(senderJid);
      targetUserName = senderName;
    }

    if (!targetUserId) {
      console.log(`⚠️ 无法找到用户: ${targetUserName || senderName}`);
      return {
        success: false,
        reason: 'user_not_found',
        userName: targetUserName || senderName
      };
    }

    // 幂等性检查
    const dedupKey = this.generateDedupKey(senderJid, targetDate, targetUserName);
    if (this.isMessageProcessed(dedupKey)) {
      console.log(`⚠️ 消息已处理，跳过: ${dedupKey}`);
      return {
        success: false,
        reason: 'already_processed',
        dedupKey
      };
    }

    // 更新读经状态（支持多天）
    const results = [];

    for (let i = 0; i < report.days; i++) {
      const date = new Date(targetDate);
      date.setDate(date.getDate() - i);
      const dateStr = date.toISOString().split('T')[0];

      try {
        await this.dbModule.updateUserReadingStatus(targetUserId, dateStr, {
          is_read: true,
          read_time: new Date().toISOString(),
          reported_by: report.isProxy ? senderName : null
        });

        results.push({
          date: dateStr,
          success: true
        });

        console.log(`✅ 已更新读经状态: 用户=${targetUserName}, 日期=${dateStr}`);
      } catch (error) {
        console.error(`❌ 更新读经状态失败: ${error.message}`);
        results.push({
          date: dateStr,
          success: false,
          error: error.message
        });
      }
    }

    // 标记消息已处理
    this.markMessageProcessed(dedupKey);

    return {
      success: true,
      userId: targetUserId,
      userName: targetUserName,
      days: report.days,
      isProxy: report.isProxy,
      results
    };
  }

  // 根据用户名查找用户ID（支持连续两字符模糊匹配）
  async findUserIdByName(userName) {
    try {
      const users = await this.dbModule.getUsers();
      const normalize = value => String(value || '').trim();
      const target = normalize(userName);

      const user = users.find(u => {
        const candidates = [u.name, u.username, u.nickname]
          .map(normalize)
          .filter(Boolean);

        return candidates.some(candidate => {
          // 精确匹配
          if (candidate === target) return true;

          // 连续两字符模糊匹配（双向）
          if (target.length >= 2 && candidate.length >= 2) {
            return candidate.includes(target) || target.includes(candidate);
          }

          return false;
        });
      });

      return user ? user.id : null;
    } catch (error) {
      console.error('查找用户失败:', error);
      return null;
    }
  }
}

export default ReadingReportParser;
