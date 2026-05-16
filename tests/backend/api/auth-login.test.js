import { jest } from '@jest/globals';

// mock device-manager 避免文件 I/O
jest.unstable_mockModule('../../../backend/routes/device-manager.js', () => ({
    registerDevice: jest.fn(async () => ({ trusted: false, deviceId: 'test-device-id' }))
}));

// mock jwt
jest.unstable_mockModule('../../../backend/auth/jwt.js', () => ({
    signTokens: jest.fn(() => ({ accessToken: 'access-token', refreshToken: 'refresh-token' })),
    verifyAccessToken: jest.fn(() => ({ role: 'admin', tokenType: 'access' })),
    verifyRefreshToken: jest.fn(() => ({ role: 'admin', tokenType: 'refresh' })),
    TOKEN_TYPES: Object.freeze({ ACCESS: 'access', REFRESH: 'refresh' })
}));

// mock env-validator 避免副作用
jest.unstable_mockModule('../../../config/env-validator.js', () => ({
    validateEnvOrExit: jest.fn(),
    checkPasswordStrength: jest.fn(() => true)
}));

const { resolveRoleByPassword, loginHandler } = await import('../../../backend/routes/auth-login.js');
const {
    getAssistantPasswords,
    getDirectoryFullPasswords,
    getDirectoryPublicPasswords,
} = await import('../../../backend/routes/auth-login.js');
const { checkPasswordStrength } = await import('../../../config/env-validator.js');
const { signTokens } = await import('../../../backend/auth/jwt.js');

const makeRes = () => {
    const obj = {};
    obj.status = jest.fn().mockReturnValue(obj);
    obj.json = jest.fn().mockReturnValue(obj);
    return obj;
};

describe('resolveRoleByPassword', () => {
    beforeEach(() => {
        process.env.APP_PASSWORD = 'Admin@Pass123!';
        process.env.ADMIN_SECRET = 'Admin@Secret456!';
        process.env.ASSISTANT_PASSWORDS = 'assistant1@Pass!,assistant2@Pass!';
        process.env.DIRECTORY_FULL_PASSWORDS = 'full-directory@Pass!';
        process.env.DIRECTORY_PUBLIC_PASSWORDS = 'public-directory@Pass!';
    });

    it('returns admin for APP_PASSWORD', () => {
        expect(resolveRoleByPassword('Admin@Pass123!')).toBe('admin');
    });

    it('returns admin for ADMIN_SECRET', () => {
        expect(resolveRoleByPassword('Admin@Secret456!')).toBe('admin');
    });

    it('returns assistant for ASSISTANT_PASSWORDS entry', () => {
        expect(resolveRoleByPassword('assistant1@Pass!')).toBe('assistant');
    });

    it('returns directory_full for DIRECTORY_FULL_PASSWORDS entry', () => {
        expect(resolveRoleByPassword('full-directory@Pass!')).toBe('directory_full');
    });

    it('returns directory_public for DIRECTORY_PUBLIC_PASSWORDS entry', () => {
        expect(resolveRoleByPassword('public-directory@Pass!')).toBe('directory_public');
    });

    it('returns null for unknown password', () => {
        expect(resolveRoleByPassword('wrong-password')).toBeNull();
    });

    it('returns null for empty/undefined input', () => {
        expect(resolveRoleByPassword('')).toBeNull();
        expect(resolveRoleByPassword(undefined)).toBeNull();
    });

    it('rejects weak assistant and directory passwords when configured', () => {
        checkPasswordStrength.mockImplementation(password => !String(password).startsWith('weak'));
        process.env.ASSISTANT_PASSWORDS = 'weak-assistant';
        process.env.DIRECTORY_FULL_PASSWORDS = 'weak-full';
        process.env.DIRECTORY_PUBLIC_PASSWORDS = 'weak-public';

        expect(() => getAssistantPasswords()).toThrow(/ASSISTANT_PASSWORDS/);
        expect(() => getDirectoryFullPasswords()).toThrow(/DIRECTORY_FULL_PASSWORDS/);
        expect(() => getDirectoryPublicPasswords()).toThrow(/DIRECTORY_PUBLIC_PASSWORDS/);
    });
});

describe('loginHandler', () => {
    beforeEach(() => {
        process.env.APP_PASSWORD = 'Admin@Pass123!';
        process.env.ADMIN_SECRET = 'Admin@Secret456!';
        process.env.ASSISTANT_PASSWORDS = 'assistant1@Pass!';
        process.env.DIRECTORY_FULL_PASSWORDS = 'full-directory@Pass!';
        process.env.DIRECTORY_PUBLIC_PASSWORDS = 'public-directory@Pass!';
        process.env.DIRECTORY_JWT_ACCESS_TTL = '';
        process.env.DIRECTORY_JWT_REFRESH_TTL = '';
        jest.clearAllMocks();
        checkPasswordStrength.mockReturnValue(true);
    });

    it('returns 401 for wrong password', async () => {
        const res = makeRes();
        await loginHandler({ body: { password: 'wrongpass' } }, res);
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ valid: false }));
    });

    it('returns 200 with tokens for valid admin password', async () => {
        const res = makeRes();
        await loginHandler({ body: { password: 'Admin@Pass123!' }, headers: {}, ip: '127.0.0.1' }, res);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            valid: true,
            role: 'admin',
            accessToken: 'access-token'
        }));
    });

    it('returns 200 with tokens for valid assistant password', async () => {
        const res = makeRes();
        await loginHandler({ body: { password: 'assistant1@Pass!' }, headers: {}, ip: '127.0.0.1' }, res);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            valid: true,
            role: 'assistant'
        }));
    });

    it('returns 200 with tokens for valid directory password', async () => {
        process.env.DIRECTORY_JWT_ACCESS_TTL = '10m';
        process.env.DIRECTORY_JWT_REFRESH_TTL = '2h';
        const res = makeRes();
        await loginHandler({ body: { password: 'full-directory@Pass!' }, headers: {}, ip: '127.0.0.1' }, res);
        expect(signTokens).toHaveBeenCalledWith(expect.objectContaining({
            role: 'directory_full',
            method: 'directory_full-password'
        }), {
            accessTtl: '10m',
            refreshTtl: '2h'
        });
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            valid: true,
            role: 'directory_full',
            expiresIn: '10m'
        }));
    });

    it('returns trusted device token when device is trusted', async () => {
        const { registerDevice } = await import('../../../backend/routes/device-manager.js');
        registerDevice.mockResolvedValueOnce({ trusted: true, longTermToken: 'long-term-token' });

        const res = makeRes();
        await loginHandler({ body: { password: 'Admin@Pass123!' }, headers: {}, ip: '127.0.0.1' }, res);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            valid: true,
            accessToken: 'long-term-token',
            deviceTrusted: true
        }));
    });
});
