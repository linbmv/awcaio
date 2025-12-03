// config/env-validator.js
// 启动阶段的环境变量与口令强度校验，防止弱口令旁路

const REQUIRED_VARS = ['APP_PASSWORD', 'ADMIN_SECRET', 'JWT_SECRET'];
const STRONG_PWD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,}$/;

export function checkPasswordStrength(password) {
  if (!password) return false;
  return STRONG_PWD_REGEX.test(password);
}

function assertRequired(varName) {
  const value = process.env[varName];
  if (!value) {
    throw new Error(`缺少必需环境变量: ${varName}`);
  }
  // JWT_SECRET 不需要强度校验（可以是任意字符串）
  if (varName !== 'JWT_SECRET' && !checkPasswordStrength(value)) {
    throw new Error(`环境变量 ${varName} 未满足强度要求（至少12位，含大小写、数字、特殊字符）`);
  }
  return value;
}

export function validateEnvOrExit() {
  try {
    REQUIRED_VARS.forEach(assertRequired);
  } catch (error) {
    console.error('❌ 环境变量校验失败:', error.message);
    console.error('提示：请在 .env 文件中设置强密码（至少12位，含大小写、数字、特殊字符）');
    process.exit(1);
  }
}
