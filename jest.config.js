export default {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/backend/**/*.test.js', '<rootDir>/tests/backend/**/*.int.test.js'],
  setupFilesAfterEnv: ['<rootDir>/tests/setup/jest.setup.js'],
  transform: {},
  collectCoverageFrom: [
    'backend/**/*.js',
    'api/**/*.js',
    '!backend/services/whatsapp/**/*.js', // 暂时排除 WhatsApp 服务
    '!**/node_modules/**',
    '!**/tests/**',
    '!**/coverage/**'
  ],
  coverageThreshold: {
    global: { statements: 59, branches: 45, functions: 68, lines: 60 }
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1'
  }
};
