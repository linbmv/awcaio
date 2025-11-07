// /backend/local-db.js - 本地开发环境数据存储逻辑
const fs = require('fs').promises;
const path = require('path');
const fsSync = require('fs'); // 同步版本用于检查目录是否存在
const { getBibleReadingPlanFromWebsite } = require('./scraper');

// 数据文件路径
const DATA_FILE = path.join(__dirname, '..', 'data', 'local-data.json');

// 确保数据目录存在
const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fsSync.existsSync(DATA_DIR)) {
  fsSync.mkdirSync(DATA_DIR, { recursive: true });
}

// 读取数据的辅助函数
async function readData() {
  try {
    const data = await fs.readFile(DATA_FILE, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    // 如果文件不存在或解析失败，返回默认数据
    return {
      users: [],
      config: { resetHour: 4, timezone: 'Asia/Shanghai', maxUnreadDays: 7, lastReset: null }
    };
  }
}

// 写入数据的辅助函数
async function writeData(users, config) {
  try {
    const data = { users, config };
    await fs.writeFile(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (error) {
    console.error('写入数据失败:', error);
    throw error;
  }
}

const db = {
  async getUsers() {
    try {
      const data = await readData();
      return data.users || [];
    } catch (error) {
      console.error('获取用户列表失败:', error);
      return [];
    }
  },

  async addUser(userData) {
    try {
      const data = await readData();
      const newUser = {
        id: Date.now().toString(), // 使用时间戳作为ID
        ...userData,
      };
      data.users.push(newUser);
      await writeData(data.users, data.config);
      return newUser;
    } catch (error) {
      console.error('添加用户失败:', error);
      throw error;
    }
  },

  async getUserById(userId) {
    try {
      const data = await readData();
      return data.users.find(u => u.id == userId) || null;
    } catch (error) {
      console.error('获取用户失败:', error);
      return null;
    }
  },

  async updateUser(userId, updates) {
    try {
      const data = await readData();
      const userIndex = data.users.findIndex(u => u.id == userId);

      if (userIndex === -1) {
        return null;
      }

      data.users[userIndex] = { ...data.users[userIndex], ...updates };
      await writeData(data.users, data.config);
      return data.users[userIndex];
    } catch (error) {
      console.error('更新用户失败:', error);
      throw error;
    }
  },

  async deleteUser(userId) {
    try {
      const data = await readData();
      const initialLength = data.users.length;
      const filteredUsers = data.users.filter(u => u.id != userId);

      if (filteredUsers.length === initialLength) {
        return null; // 用户未找到
      }

      await writeData(filteredUsers, data.config);
      return { success: true };
    } catch (error) {
      console.error('删除用户失败:', error);
      throw error;
    }
  },

  async getConfig() {
    try {
      const data = await readData();
      return data.config;
    } catch (error) {
      console.error('获取配置失败:', error);
      return { resetHour: 4, timezone: 'Asia/Shanghai', maxUnreadDays: 7, lastReset: null };
    }
  },

  async updateLastResetTime() {
    try {
      const data = await readData();
      if (!data.config) {
        data.config = {};
      }
      data.config.lastReset = new Date().toISOString();
      await writeData(data.users, data.config);
    } catch (error) {
      console.error('更新重置时间失败:', error);
      throw error;
    }
  },

  // 读取读经计划 - 直接从数据库读取，去掉缓存机制
  async getBibleReadingPlan(date) {
    try {
      console.log('正在从数据库获取读经计划，日期:', date);

      // 直接从数据库文件读取，不使用缓存
      // 检查日期格式，如果是 MM-DD 格式，使用当前年份
      let year;
      if (date.includes('-') && date.split('-').length === 2) {
        // MM-DD 格式，使用当前年份
        year = new Date().getFullYear();
      } else {
        // 完整日期格式 YYYY-MM-DD
        year = new Date(date).getFullYear();
      }
      const tempDir = path.join(__dirname, '..', 'temp');
      const filePath = path.join(tempDir, `reading-plans-${year}.json`);

      if (fsSync.existsSync(filePath)) {
        console.log(`从数据库文件读取${year}年数据`);
        const content = await fs.readFile(filePath, 'utf8');
        const plans = JSON.parse(content);
        // 查找特定日期的计划 - 处理不同格式的日期匹配
        const plan = plans.find(p => {
          // 检查是否为相同格式的匹配
          if (p.date === date || p.id === date) return true;

          // 处理 YYYY-MM-DD 与 MM-DD 格式的匹配
          if (date.includes('-') && date.split('-').length === 3) {
            // date是YYYY-MM-DD格式，p.date可能是MM-DD格式
            const [year, month, day] = date.split('-');
            const expectedDate = `${parseInt(month)}-${parseInt(day)}`; // 去除前导零
            return p.date === expectedDate || p.id === expectedDate;
          } else if (date.includes('-') && date.split('-').length === 2) {
            // date是MM-DD格式，p.date可能是YYYY-MM-DD格式
            const [month, day] = date.split('-');
            const expectedDate = `${new Date().getFullYear()}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
            return p.date === expectedDate || p.id === expectedDate;
          }

          return false;
        });
        if (plan) {
          console.log('从数据库找到读经计划');
          return plan;
        }
      }

      // 如果数据库中没有找到，只返回生成的示例数据（不访问外部网站）
      // 数据应通过定时任务或其他管理接口预先获取
      console.log('数据库中未找到读经计划，返回示例数据');
      return this._generateSampleReadingPlan(date);
    } catch (error) {
      console.error('获取读经计划失败:', error);
      return this._generateSampleReadingPlan(date);
    }
  },

  // 读取圣徒日历 - 直接从数据库读取，去掉缓存机制
  async getSaintCalendar(date) {
    try {
      console.log('正在从数据库获取圣徒日历，日期:', date);

      // 直接从数据库文件读取
      // 检查日期格式，如果是 MM-DD 格式，使用当前年份
      let year;
      if (date.includes('-') && date.split('-').length === 2) {
        // MM-DD 格式，使用当前年份
        year = new Date().getFullYear();
      } else {
        // 完整日期格式 YYYY-MM-DD
        year = new Date(date).getFullYear();
      }
      const tempDir = path.join(__dirname, '..', 'temp');
      const filePath = path.join(tempDir, `saint-calendar-${year}.json`);

      if (fsSync.existsSync(filePath)) {
        console.log(`从数据库文件读取${year}年圣徒日历数据`);
        const content = await fs.readFile(filePath, 'utf8');
        const calendars = JSON.parse(content);
        // 查找特定日期的日历 - 处理不同格式的日期匹配
        const calendar = calendars.find(c => {
          // 检查是否为相同格式的匹配
          if (c.date === date || c.id === date) return true;

          // 处理 YYYY-MM-DD 与 MM-DD 格式的匹配
          if (date.includes('-') && date.split('-').length === 3) {
            // date是YYYY-MM-DD格式，c.date可能是MM-DD格式
            const [year, month, day] = date.split('-');
            const expectedDate = `${parseInt(month)}-${parseInt(day)}`; // 去除前导零
            return c.date === expectedDate || c.id === expectedDate;
          } else if (date.includes('-') && date.split('-').length === 2) {
            // date是MM-DD格式，c.date可能是YYYY-MM-DD格式
            const [month, day] = date.split('-');
            const expectedDate = `${new Date().getFullYear()}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
            return c.date === expectedDate || c.id === expectedDate;
          }

          return false;
        });
        if (calendar) {
          console.log('从数据库找到圣徒日历');
          return calendar;
        }
      }

      // 如果数据库中没有找到，返回null（不访问外部网站）
      // 数据应通过定时任务或其他管理接口预先获取
      console.log('数据库中未找到圣徒日历');
      return null;
    } catch (error) {
      console.error('从数据库获取圣徒日历失败:', error);
      return null;
    }
  },

  // 更新用户读经状态
  async updateUserReadingStatus(userId, date, status) {
    try {
      // 简化实现：将状态保存到内存或本地存储
      // 替换冒号为下划线以避免Windows文件系统问题
      const key = `reading-status_${userId}_${date}`;
      await this._writeToFile(key, JSON.stringify(status));
      return status;
    } catch (error) {
      console.error('更新用户读经状态失败:', error);
      return null;
    }
  },

  // 获取用户读经状态
  async getUserReadingStatus(userId, date) {
    try {
      // 简化实现：从内存或本地存储读取状态
      // 替换冒号为下划线以避免Windows文件系统问题
      const key = `reading-status_${userId}_${date}`;
      try {
        const content = await this._readFromFile(key);
        return content ? JSON.parse(content) : null;
      } catch (fileError) {
        // 文件不存在或读取失败，返回默认值
        return null;
      }
    } catch (error) {
      console.error('获取用户读经状态失败:', error);
      return null;
    }
  },

  // 批量保存一年的读经计划 - 合并新数据而不是覆盖
  async saveBibleReadingPlans(plans) {
    try {
      console.log('接收到的计划数据:', plans.length, '条');

      // 如果传入的是包装对象，则提取 data 数组
      let plansArray = plans;
      if (plans.data && Array.isArray(plans.data)) {
        plansArray = plans.data;
      }

      // 如果数据数组不为空，根据第一条记录的年份来确定文件名
      let fileName = 'reading-plans.json';
      if (plansArray && plansArray.length > 0 && plansArray[0].date) {
        let year;
        // 检查日期格式，如果是 MM-DD 格式，使用当前年份
        if (plansArray[0].date.includes('-') && plansArray[0].date.split('-').length === 2) {
          // MM-DD 格式，使用当前年份
          year = new Date().getFullYear();
        } else {
          // 完整日期格式 YYYY-MM-DD
          year = new Date(plansArray[0].date).getFullYear();
        }
        fileName = `reading-plans-${year}.json`;
      }

      const tempDir = path.join(__dirname, '..', 'temp');
      const filePath = path.join(tempDir, fileName);

      // 读取现有数据
      let existingPlans = [];
      if (fsSync.existsSync(filePath)) {
        const content = await fs.readFile(filePath, 'utf8');
        existingPlans = JSON.parse(content);
        console.log('读取现有数据:', existingPlans.length, '条');
      }

      // 合并数据，避免重复
      const mergedPlans = [...existingPlans];
      for (const newPlan of plansArray) {
        const existingIndex = mergedPlans.findIndex(p => p.date === newPlan.date);
        if (existingIndex !== -1) {
          // 更新现有记录
          mergedPlans[existingIndex] = newPlan;
          console.log('更新已有记录:', newPlan.date);
        } else {
          // 添加新记录
          mergedPlans.push(newPlan);
          console.log('添加新记录:', newPlan.date);
        }
      }

      console.log('保存合并后的计划数据:', mergedPlans.length, '条 到文件:', fileName);
      await fs.writeFile(filePath, JSON.stringify(mergedPlans, null, 2), 'utf8');
      return { success: true, count: mergedPlans.length };
    } catch (error) {
      console.error('保存读经计划失败:', error);
      throw error;
    }
  },

  // 批量保存一年的圣徒日历
  async saveSaintCalendar(calendar) {
    try {
      console.log('接收到的日历数据:', calendar.length, '条');
      // 简化实现：写入临时目录
      const tempDir = path.join(__dirname, '..', 'temp');
      if (!fsSync.existsSync(tempDir)) {
        fsSync.mkdirSync(tempDir, { recursive: true });
      }

      // 如果传入的是包装对象，则提取 data 数组
      let calendarArray = calendar;
      if (calendar.data && Array.isArray(calendar.data)) {
        calendarArray = calendar.data;
      }

      // 如果数据数组不为空，根据第一条记录的年份来确定文件名
      let fileName = 'saint-calendar.json';
      if (calendarArray && calendarArray.length > 0 && calendarArray[0].date) {
        const year = new Date(calendarArray[0].date).getFullYear();
        fileName = `saint-calendar-${year}.json`;
      }

      console.log('保存日历数据:', calendarArray.length, '条 到文件:', fileName);
      await fs.writeFile(
        path.join(tempDir, fileName),
        JSON.stringify(calendarArray, null, 2),
        'utf8'
      );
      return { success: true, count: calendarArray.length };
    } catch (error) {
      console.error('保存圣徒日历失败:', error);
      throw error;
    }
  },

  // 内部辅助函数
  _generateSampleReadingPlan(date) {
    const d = new Date(date);
    const year = d.getFullYear();
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    const weekday = weekdays[d.getDay()];

    const chapters = ['以西结书 24-26章', '彼得前书 2章'];
    const content = `❤️${year}读经计划❤️\n${month.toString().padStart(2, '0')}月${day.toString().padStart(2, '0')}日 (${weekday})\n${chapters.join('\n')}`;

    return {
      id: date,
      date: date,
      year: year,
      month: month,
      day: day,
      weekday: weekday,
      chapters: chapters,
      content: content,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
  },

  _generateSampleSaintCalendar(date) {
    const d = new Date(date);
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    const weekday = weekdays[d.getDay()];

    return {
      id: date,
      date: date,
      verse: '「只是在你们中间，不可这样；你们中间谁愿为大，就必作你们的用人；」（太二十26）',
      content: `🌹圣徒日历 ${month}.${day}🌹\n\n「只是在你们中间，不可这样；你们中间谁愿为大，就必作你们的用人；」（太二十26）\n\n基督徒的服事不是基于一时的冲动，而是建立在稳固的根基上。我们的服事有永恒的价值，因为是在主里面进行的。`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
  },

  async _writeToFile(key, content) {
    try {
      const tempDir = path.join(__dirname, '..', 'temp');
      console.log('创建temp目录:', tempDir);
      if (!fsSync.existsSync(tempDir)) {
        console.log('目录不存在，正在创建...');
        fsSync.mkdirSync(tempDir, { recursive: true, mode: 0o777 });
        console.log('目录创建成功');
      } else {
        console.log('目录已存在');
      }
      const filePath = path.join(tempDir, `${key}.json`);
      console.log('写入文件路径:', filePath);
      await fs.writeFile(filePath, content, 'utf8');
      console.log('文件写入成功');
    } catch (error) {
      console.error('写入文件失败:', error);
      throw error;
    }
  },

  async _readFromFile(key) {
    try {
      const tempDir = path.join(__dirname, '..', 'temp');
      console.log('读取文件目录:', tempDir);
      if (!fsSync.existsSync(tempDir)) {
        console.log('目录不存在，返回null');
        return null;
      }
      const filePath = path.join(tempDir, `${key}.json`);
      console.log('读取文件路径:', filePath);
      const content = await fs.readFile(filePath, 'utf8');
      console.log('文件读取成功');
      return content;
    } catch (error) {
      console.error('读取文件失败:', error);
      // 不抛出错误，而是返回null，表示文件不存在
      return null;
    }
  }
};

module.exports = { db };