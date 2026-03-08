// backend/middleware/validation.js
// 轻量级输入校验中间件，复用已有 ValidationError 类
import { ValidationError } from '../observability/errors/error-types.js';

// 基础校验器
export const validators = {
  required: (v, name) => {
    if (v === undefined || v === null || v === '') {
      throw new ValidationError(`${name} 必填`, name);
    }
  },
  optional: (rule) => (v, name) => {
    if (v === undefined || v === null || v === '') return;
    return rule(v, name);
  },
  string: (v, name) => {
    if (typeof v !== 'string') {
      throw new ValidationError(`${name} 必须是字符串`, name);
    }
  },
  number: (v, name) => {
    if (typeof v !== 'number' || Number.isNaN(v)) {
      throw new ValidationError(`${name} 必须是数字`, name);
    }
  },
  boolean: (v, name) => {
    if (typeof v !== 'boolean') {
      throw new ValidationError(`${name} 必须是布尔值`, name);
    }
  },
  array: (v, name) => {
    if (!Array.isArray(v)) {
      throw new ValidationError(`${name} 必须是数组`, name);
    }
  },
  jid: (v, name) => {
    validators.string(v, name);
    if (!/@s\.whatsapp\.net$/.test(v) && !/@g\.us$/.test(v)) {
      throw new ValidationError(`${name} 必须是有效 JID`, name);
    }
  },
  dateISO: (v, name) => {
    validators.string(v, name);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(new Date(v).getTime())) {
      throw new ValidationError(`${name} 必须是 YYYY-MM-DD 格式`, name);
    }
  },
  timeHHMM: (v, name) => {
    validators.string(v, name);
    if (!/^\d{2}:\d{2}$/.test(v)) {
      throw new ValidationError(`${name} 必须是 HH:MM 格式`, name);
    }
  },
  idLike: (v, name) => {
    validators.string(v, name);
    if (v.length < 3) {
      throw new ValidationError(`${name} 长度过短`, name);
    }
  }
};

// 通用 schema 驱动校验（单错误模式）
export function validateBody(schema) {
  return (req, res, next) => {
    try {
      Object.entries(schema).forEach(([key, rules]) => {
        const value = req.body?.[key];
        rules.forEach(fn => fn(value, key));
      });
      next();
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(400).json({
          error: '输入校验失败',
          details: [err.message]
        });
      }
      next(err);
    }
  };
}

// 统一收集多个错误的版本（推荐）
export function validateBodyCollect(schema) {
  return (req, res, next) => {
    const errors = [];
    Object.entries(schema).forEach(([key, rules]) => {
      const value = req.body?.[key];
      rules.forEach(fn => {
        try {
          fn(value, key);
        } catch (e) {
          if (e instanceof ValidationError) {
            errors.push(e.message);
          } else {
            throw e;
          }
        }
      });
    });
    if (errors.length) {
      return res.status(400).json({
        error: '输入校验失败',
        details: errors
      });
    }
    next();
  };
}

// Query 参数校验
export function validateQuery(schema) {
  return (req, res, next) => {
    const errors = [];
    Object.entries(schema).forEach(([key, rules]) => {
      const value = req.query?.[key];
      rules.forEach(fn => {
        try {
          fn(value, key);
        } catch (e) {
          if (e instanceof ValidationError) {
            errors.push(e.message);
          } else {
            throw e;
          }
        }
      });
    });
    if (errors.length) {
      return res.status(400).json({
        error: '输入校验失败',
        details: errors
      });
    }
    next();
  };
}
