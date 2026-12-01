import { UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { Role } from '../../enums/role.enum';
import { COOKIE_NAMES } from '../../utils/cookie-config';

// firebase-admin pulls in ESM-only `jose`, which Jest cannot load. These flows never touch it.
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('../../utils/firebase-admin.util', () => ({ ensureFirebaseAdmin: jest.fn() }));

const ADMIN = { id: 'admin-1', name: 'Admin', email: 'a@example.com', role: Role.ADMIN, isDeleted: false };
const CUSTOMER = { id: 'cust-1', name: 'Customer', email: 'c@example.com', role: Role.CUSTOMER, isDeleted: false };
const TOKENS = { accessToken: 'new-access', refreshToken: 'new-refresh' };

function setup(user: typeof ADMIN | typeof CUSTOMER) {
    const userRepository = { findOneByQuery: jest.fn().mockResolvedValue(user) };
    const authSessionService = {
        createSession: jest.fn().mockResolvedValue(TOKENS),
        // Mirrors the real service: the user loader runs before the session is looked up or rotated.
        rotateSession: jest.fn(async (_raw: string, loadUser: (id: string) => Promise<unknown>) => {
            const loaded = await loadUser(user.id);
            if (!loaded) throw new UnauthorizedException('User not found for refresh token.');
            return { kind: 'rotated', userId: user.id, tokens: TOKENS };
        }),
    };
    const service = new AuthService(
        userRepository as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        { createAsyncLog: jest.fn() } as any,
        authSessionService as any,
        {} as any
    );
    const res = { cookie: jest.fn(), clearCookie: jest.fn() };
    return { service, res, authSessionService };
}

const req = (parts: { cookies?: Record<string, string>; body?: Record<string, string>; headers?: Record<string, string> }) =>
    ({ cookies: {}, body: {}, headers: {}, socket: {}, ...parts }) as any;

describe('AuthService session tokens in response bodies', () => {
    it('admin login sets the cookies but returns no token in the body', async () => {
        const { service, res } = setup(ADMIN);
        jest.spyOn(service, 'validateUser').mockResolvedValue(ADMIN as any);

        const out: any = await service.login({ email: ADMIN.email, password: 'x' } as any, res as any, req({}));

        expect(out.data.user).toMatchObject({ id: ADMIN.id, role: Role.ADMIN });
        expect(out.data).not.toHaveProperty('accessToken');
        expect(out.data).not.toHaveProperty('refreshToken');
        expect(res.cookie).toHaveBeenCalledWith(COOKIE_NAMES.ADMIN_ACCESS, 'new-access', expect.anything());
        expect(res.cookie).toHaveBeenCalledWith(COOKIE_NAMES.ADMIN_REFRESH, 'new-refresh', expect.anything());
    });

    it('customer login still returns tokens in the body (cookie-blocking browsers)', async () => {
        const { service, res } = setup(CUSTOMER);
        jest.spyOn(service, 'validateUser').mockResolvedValue(CUSTOMER as any);

        const out: any = await service.login({ email: CUSTOMER.email, password: 'x' } as any, res as any, req({}));

        expect(out.data).toMatchObject({ accessToken: 'new-access', refreshToken: 'new-refresh' });
    });

    it('admin refresh from the cookie works and returns no token in the body', async () => {
        const { service, res } = setup(ADMIN);

        const out: any = await service.refreshToken(req({ cookies: { [COOKIE_NAMES.ADMIN_REFRESH]: 'old' } }), res as any);

        expect(out.data).not.toHaveProperty('accessToken');
        expect(out.data).not.toHaveProperty('refreshToken');
        expect(res.cookie).toHaveBeenCalledWith(COOKIE_NAMES.ADMIN_ACCESS, 'new-access', expect.anything());
    });

    it.each([
        ['body', { body: { refreshToken: 'stolen' } }],
        ['header', { headers: { 'x-refresh-token': 'stolen' } }],
    ])('refuses an admin refresh token sent in the %s, without rotating or setting cookies', async (_where, parts) => {
        const { service, res } = setup(ADMIN);

        await expect(service.refreshToken(req(parts), res as any)).rejects.toBeInstanceOf(UnauthorizedException);
        expect(res.cookie).not.toHaveBeenCalled();
    });

    it('customer refresh from the body still works and returns tokens', async () => {
        const { service, res } = setup(CUSTOMER);

        const out: any = await service.refreshToken(req({ body: { refreshToken: 'old' } }), res as any);

        expect(out.data).toMatchObject({ accessToken: 'new-access', refreshToken: 'new-refresh' });
    });
});
