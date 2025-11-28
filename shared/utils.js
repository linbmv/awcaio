// /api/_lib/utils.js - 工具函数

// ===== 校验常量 =====
const USERNAME_MIN_LENGTH = 2;
const USERNAME_MAX_LENGTH = 32;
const USERNAME_PATTERN = /^[\u4e00-\u9fa5a-zA-Z0-9_\- ]+$/;
const UNREAD_DAYS_MIN = 0;
const UNREAD_DAYS_MAX = 365;
const USER_ID_PATTERN = /^\d{13,}$/; // 时间戳ID格式

// ===== 校验错误类 =====
class ValidationError extends Error {
    constructor(message, field) {
        super(message);
        this.name = 'ValidationError';
        this.field = field;
    }
}

// ===== 基础校验函数 =====

/**
 * 校验用户名
 * @param {string} name - 用户名
 * @returns {{valid: boolean, error?: string}} - 校验结果
 */
function validateUsername(name) {
    if (typeof name !== 'string') {
        return { valid: false, error: '用户名必须是字符串' };
    }

    const trimmed = name.trim();
    if (trimmed.length < USERNAME_MIN_LENGTH) {
        return { valid: false, error: `用户名长度不能少于${USERNAME_MIN_LENGTH}个字符` };
    }
    if (trimmed.length > USERNAME_MAX_LENGTH) {
        return { valid: false, error: `用户名长度不能超过${USERNAME_MAX_LENGTH}个字符` };
    }
    if (!USERNAME_PATTERN.test(trimmed)) {
        return { valid: false, error: '用户名只能包含中文、英文、数字、下划线、连字符和空格' };
    }

    return { valid: true };
}

/**
 * 校验未读天数
 * @param {number} days - 未读天数
 * @returns {{valid: boolean, error?: string}} - 校验结果
 */
function validateUnreadDays(days) {
    const num = Number(days);
    if (!Number.isInteger(num)) {
        return { valid: false, error: '未读天数必须是整数' };
    }
    if (num < UNREAD_DAYS_MIN || num > UNREAD_DAYS_MAX) {
        return { valid: false, error: `未读天数必须在${UNREAD_DAYS_MIN}-${UNREAD_DAYS_MAX}之间` };
    }
    return { valid: true };
}

/**
 * 校验用户ID
 * @param {string} id - 用户ID
 * @returns {{valid: boolean, error?: string}} - 校验结果
 */
function validateUserId(id) {
    if (typeof id !== 'string') {
        return { valid: false, error: '用户ID必须是字符串' };
    }
    if (!USER_ID_PATTERN.test(id)) {
        return { valid: false, error: '用户ID格式无效（应为13位以上数字）' };
    }
    return { valid: true };
}

/**
 * 验证用户数据（兼容旧版本，返回布尔值）
 * @param {object} user - 用户对象
 * @returns {boolean} - 是否有效
 */
function validateUser(user) {
    if (!user || typeof user !== 'object') {
        return false;
    }

    // 校验用户名
    const nameResult = validateUsername(user.name);
    if (!nameResult.valid) {
        return false;
    }

    // 校验未读天数（如果存在）
    if (user.unreadDays !== undefined) {
        const daysResult = validateUnreadDays(user.unreadDays);
        if (!daysResult.valid) {
            return false;
        }
    }

    // 校验用户ID（如果存在）
    if (user.id !== undefined) {
        const idResult = validateUserId(user.id);
        if (!idResult.valid) {
            return false;
        }
    }

    return true;
}

/**
 * 验证用户数据（增强版，返回详细错误信息）
 * @param {object} user - 用户对象
 * @throws {ValidationError} - 校验失败时抛出错误
 */
function validateUserStrict(user) {
    if (!user || typeof user !== 'object') {
        throw new ValidationError('用户数据无效', 'user');
    }

    const nameResult = validateUsername(user.name);
    if (!nameResult.valid) {
        throw new ValidationError(nameResult.error, 'name');
    }

    if (user.unreadDays !== undefined) {
        const daysResult = validateUnreadDays(user.unreadDays);
        if (!daysResult.valid) {
            throw new ValidationError(daysResult.error, 'unreadDays');
        }
    }

    if (user.id !== undefined) {
        const idResult = validateUserId(user.id);
        if (!idResult.valid) {
            throw new ValidationError(idResult.error, 'id');
        }
    }
}

/**
 * 生成统计信息文本
 * @param {Array} users - 用户列表
 * @returns {string} - 格式化的统计文本
 */
function generateStatisticsText(users) {
    let stats = '📖 每日读经统计\n';
    const unreadGroups = {};

    users.forEach(user => {
        if (!user.isRead && !user.frozen && user.unreadDays > 0) {
            if (!unreadGroups[user.unreadDays]) {
                unreadGroups[user.unreadDays] = [];
            }
            unreadGroups[user.unreadDays].push(`@${user.name}`);
        }
    });

    // 按未读天数排序
    const sortedDays = Object.keys(unreadGroups).sort((a, b) => a - b);

    for (const days of sortedDays) {
        const names = unreadGroups[days].join(' ');
        stats += `${names} ${days}日未读\n`;
    }

    return stats.trim();
}

export {
    // 校验常量
    USERNAME_MIN_LENGTH,
    USERNAME_MAX_LENGTH,
    USERNAME_PATTERN,
    UNREAD_DAYS_MIN,
    UNREAD_DAYS_MAX,
    USER_ID_PATTERN,

    // 校验错误类
    ValidationError,

    // 校验函数
    validateUsername,
    validateUnreadDays,
    validateUserId,
    validateUser,
    validateUserStrict,

    // 工具函数
    generateStatisticsText
};
