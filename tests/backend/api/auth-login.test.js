import { jest } from '@jest/globals';

// mock device-manager 避免文件 I/O
jest.unstable_mockModule('../../../backend/routes/device-manager.js', () => ({
    registerDevice: jest.fn(async () => ({ trusted: false, deviceId: 'test-device-id' }))
}));

// mock jwt
jest.unstable_mockModule('../../../backend/auth/jwt.js', () => ({
    signAccessToken: jest.fn(() => 'access-token'),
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
const { getAssistantPasswords } = await import('../../../backend/routes/auth-login.js');
const { checkPasswordStrength } = await import('../../../config/env-validator.js');

const makeRes = () => {
    const obj = {};
    obj.status = jest.fn().mockReturnValue(obj);
    obj.json = jest.fn().mockReturnValue(obj);
    obj.set = jest.fn().mockReturnValue(obj);
    return obj;
};

describe('resolveRoleByPassword', () => {
    beforeEach(() => {
        process.env.APP_PASSWORD = 'Admin@Pass123!';
        process.env.ADMIN_SECRET = 'Admin@Secret456!';
        process.env.ASSISTANT_PASSWORDS = 'assistant1@Pass!,assistant2@Pass!';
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

    it('ignores retired directory password variables', () => {
        process.env.DIRECTORY_FULL_PASSWORDS = 'full-directory@Pass!';
        process.env.DIRECTORY_PUBLIC_PASSWORDS = 'public-directory@Pass!';

        expect(resolveRoleByPassword('full-directory@Pass!')).toBeNull();
        expect(resolveRoleByPassword('public-directory@Pass!')).toBeNull();
    });

    it('returns null for unknown password', () => {
        expect(resolveRoleByPassword('wrong-password')).toBeNull();
    });

    it('returns null for empty/undefined input', () => {
        expect(resolveRoleByPassword('')).toBeNull();
        expect(resolveRoleByPassword(undefined)).toBeNull();
    });

    it('rejects weak assistant passwords when configured', () => {
        checkPasswordStrength.mockImplementation(password => !String(password).startsWith('weak'));
        process.env.ASSISTANT_PASSWORDS = 'weak-assistant';

        expect(() => getAssistantPasswords()).toThrow(/ASSISTANT_PASSWORDS/);
    });
});

describe('loginHandler', () => {
    beforeEach(() => {
        process.env.APP_PASSWORD = 'Admin@Pass123!';
        process.env.ADMIN_SECRET = 'Admin@Secret456!';
        process.env.ASSISTANT_PASSWORDS = 'assistant1@Pass!';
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
        expect(res.json.mock.calls[0][0]).not.toHaveProperty('refreshToken');
        expect(res.set).toHaveBeenCalledWith({
            'Cache-Control': 'no-store',
            Pragma: 'no-cache'
        });
    });

    it('returns 200 with tokens for valid assistant password', async () => {
        const res = makeRes();
        await loginHandler({ body: { password: 'assistant1@Pass!' }, headers: {}, ip: '127.0.0.1' }, res);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            valid: true,
            role: 'assistant'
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
        expect(res.json.mock.calls[0][0]).not.toHaveProperty('refreshToken');
    });
});
