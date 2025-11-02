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

  // 读取读经计划
  async getBibleReadingPlan(date) {
    try {
      console.log('正在获取读经计划，日期:', date);

      // 首先尝试从本地缓存文件读取
      const year = new Date(date).getFullYear();
      const tempDir = path.join(__dirname, '..', 'temp');
      const filePath = path.join(tempDir, `reading-plans-${year}.json`);

      if (fsSync.existsSync(filePath)) {
        console.log(`从本地缓存文件读取${year}年数据`);
        const content = await fs.readFile(filePath, 'utf8');
        const plans = JSON.parse(content);
        // 查找特定日期的计划
        const plan = plans.find(p => p.date === date || p.id === date);
        if (plan) {
          console.log('从本地缓存文件找到读经计划');

          // 对于今天的日期，启动后台更新但不等待结果
          const today = new Date();
          const todayStr = today.toISOString().split('T')[0];

          if (date === todayStr) {
            // 在后台异步更新数据，不阻塞当前请求
            this._updateTodaysPlanInBackground(date).catch(err => {
              console.log('后台更新今日计划失败:', err.message);
            });
          }

          return plan;
        }
      }

      // 如果本地缓存没有找到，尝试从网站获取
      console.log('本地缓存未找到，从官网获取数据');
      const planFromWebsite = await getBibleReadingPlanFromWebsite(date);
      if (planFromWebsite) {
        console.log('成功从官网获取读经计划');
        return planFromWebsite;
      }

      // 如果从网站获取失败，返回生成的示例数据
      console.log('未找到数据，返回示例数据');
      return this._generateSampleReadingPlan(date);
    } catch (error) {
      console.error('获取读经计划失败:', error);
      return this._generateSampleReadingPlan(date);
    }
  },

  // 后台更新今日计划的辅助方法
  async _updateTodaysPlanInBackground(date) {
    try {
      console.log('正在后台更新今日计划...');
      const planFromWebsite = await getBibleReadingPlanFromWebsite(date);
      if (planFromWebsite) {
        console.log('从官网获取到更新的数据，准备保存');

        // 读取当前年份的计划文件
        const year = new Date(date).getFullYear();
        const tempDir = path.join(__dirname, '..', 'temp');
        const filePath = path.join(tempDir, `reading-plans-${year}.json`);

        let plans = [];
        if (fsSync.existsSync(filePath)) {
          const content = await fs.readFile(filePath, 'utf8');
          plans = JSON.parse(content);
        }

        // 更新或添加今天的计划
        const existingIndex = plans.findIndex(p => p.date === date || p.id === date);
        if (existingIndex !== -1) {
          plans[existingIndex] = planFromWebsite;
        } else {
          plans.push(planFromWebsite);
        }

        // 保存回文件
        await fs.writeFile(filePath, JSON.stringify(plans, null, 2), 'utf8');
        console.log('今日计划已更新并保存到本地文件');
      }
    } catch (error) {
      console.error('后台更新今日计划失败:', error);
    }
  },

  // 读取圣徒日历 - 只从本地缓存读取，不从网站获取
  async getSaintCalendar(date) {
    try {
      console.log('正在从本地缓存获取圣徒日历，日期:', date);

      // 只从本地缓存文件读取
      const year = new Date(date).getFullYear();
      const tempDir = path.join(__dirname, '..', 'temp');
      const filePath = path.join(tempDir, `saint-calendar-${year}.json`);

      if (fsSync.existsSync(filePath)) {
        console.log(`从本地缓存文件读取${year}年圣徒日历数据`);
        const content = await fs.readFile(filePath, 'utf8');
        const calendars = JSON.parse(content);
        // 查找特定日期的日历
        const calendar = calendars.find(c => c.date === date || c.id === date);
        if (calendar) {
          console.log('从本地缓存文件找到圣徒日历');
          return calendar;
        }
      }

      console.log('未在本地缓存中找到圣徒日历数据，尝试从官网获取');
      // 如果本地缓存没有找到，尝试从网站获取
      const { getSaintCalendarFromWebsite } = require('./scraper');
      try {
        const calendarFromWebsite = await getSaintCalendarFromWebsite(date);
        if (calendarFromWebsite) {
          console.log('成功从官网获取圣徒日历');
          // 保存到本地缓存
          await this.saveSaintCalendar([calendarFromWebsite]);
          return calendarFromWebsite;
        }
      } catch (err) {
        console.error('从官网获取圣徒日历失败:', err);
      }

      // 返回null表示没有找到数据
      return null;
    } catch (error) {
      console.error('从本地缓存获取圣徒日历失败:', error);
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

  // 批量保存一年的读经计划
  async saveBibleReadingPlans(plans) {
    try {
      console.log('接收到的计划数据:', plans.length, '条');
      // 简化实现：写入临时目录
      const tempDir = path.join(__dirname, '..', 'temp');
      if (!fsSync.existsSync(tempDir)) {
        fsSync.mkdirSync(tempDir, { recursive: true });
      }

      // 如果传入的是包装对象，则提取 data 数组
      let plansArray = plans;
      if (plans.data && Array.isArray(plans.data)) {
        plansArray = plans.data;
      }

      // 如果数据数组不为空，根据第一条记录的年份来确定文件名
      let fileName = 'reading-plans.json';
      if (plansArray && plansArray.length > 0 && plansArray[0].date) {
        const year = new Date(plansArray[0].date).getFullYear();
        fileName = `reading-plans-${year}.json`;
      }

      console.log('保存计划数据:', plansArray.length, '条 到文件:', fileName);
      await fs.writeFile(
        path.join(tempDir, fileName),
        JSON.stringify(plansArray, null, 2),
        'utf8'
      );
      return { success: true, count: plansArray.length };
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
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    const weekday = weekdays[d.getDay()];

    return {
      id: date,
      date: date,
      content: `❤️2025读经计划❤️\n${month}月${day}日 (${weekday})\n创世记1-2章\n马太福音1章`,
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