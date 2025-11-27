process.env.NODE_ENV = 'test';
process.env.ADMIN_SECRET = 'test-secret';
process.env.APP_PASSWORD = 'test-password';
process.env.DATA_DIR = './tests/data';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';