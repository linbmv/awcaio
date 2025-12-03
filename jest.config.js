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
    global: { statements: 80, branches: 75, functions: 80, lines: 80 }
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1'
  }
};