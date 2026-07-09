// config/env-validator.js
// 启动阶段的环境变量与口令强度校验，防止弱口令旁路

const REQUIRED_VARS = ['APP_PASSWORD', 'ADMIN_SECRET', 'JWT_SECRET'];
const STRONG_PWD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,}$/;
// JWT 签名密钥的最小长度：整个认证体系（access token + 设备/API token 签发）安全性系于此。
// 密钥长度是对抗离线暴力破解的关键，短密钥可被枚举后伪造任意 admin token。
const JWT_SECRET_MIN_LENGTH = 32;

export function checkPasswordStrength(password) {
  if (!password) return false;
  return STRONG_PWD_REGEX.test(password);
}

function assertRequired(varName) {
  const value = process.env[varName];
  if (!value) {
    throw new Error(`缺少必需环境变量: ${varName}`);
  }
  // JWT_SECRET 走长度校验（签名密钥无需字符类要求，但必须足够长以抵御暴力破解）
  if (varName === 'JWT_SECRET') {
    if (value.length < JWT_SECRET_MIN_LENGTH) {
      throw new Error(`环境变量 JWT_SECRET 长度不足（至少 ${JWT_SECRET_MIN_LENGTH} 字符，当前 ${value.length}）`);
    }
    return value;
  }
  if (!checkPasswordStrength(value)) {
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
