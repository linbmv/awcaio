import fs from 'fs/promises';
import path from 'path';
import logger from '../backend/observability/logger/enhanced.js';
import { registry } from '../backend/service-registry.js';
import { DEFAULT_CHECKIN_KEYWORDS } from '../backend/domain/checkin/default-keywords.js';

const configPath = path.join(process.cwd(), 'data', 'reading-report-config.json');
const DEFAULT_KEYWORDS = DEFAULT_CHECKIN_KEYWORDS;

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

// 读取配置
async function loadConfig() {
  const defaultGroups = getDefaultMonitoredGroups();
  try {
    const content = await fs.readFile(configPath, 'utf8');
    const config = JSON.parse(content);
    const merged = [...new Set([...DEFAULT_KEYWORDS, ...(config.keywords || [])])];
    const monitoredGroups = config.monitoredGroups?.length > 0 ? config.monitoredGroups : defaultGroups;
    return { ...config, keywords: merged, monitoredGroups };
  } catch (error) {
    return {
      enabled: false,
      monitoredGroups: defaultGroups,
      keywords: [...DEFAULT_KEYWORDS]
    };
  }
}

// 保存配置
async function saveConfig(config) {
  await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8');
}

export default async (req, res) => {
  const { method } = req;

  try {
    // GET - 获取配置
    if (method === 'GET') {
      const config = await loadConfig();
      return res.json(config);
    }

    // PUT - 更新配置
    if (method === 'PUT') {
      const newConfig = req.body;
      await saveConfig(newConfig);

      // 重新加载解析器配置
      if (registry.get('readingReportParser')) {
        await registry.get('readingReportParser').loadConfig();
      }

      return res.json({ success: true, config: newConfig });
    }

    return res.status(405).json({ error: '方法不允许' });
  } catch (error) {
    logger.error('API 错误:', { error: error.message });
    return res.status(500).json({ error: error.message });
  }
};
