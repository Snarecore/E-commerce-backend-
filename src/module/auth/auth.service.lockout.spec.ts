import { HttpException, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { Role } from '../../enums/role.enum';
import { verifyPassword } from '../../utils/bcrypt.utils';

jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('../../utils/firebase-admin.util', () => ({ ensureFirebaseAdmin: jest.fn() }));
jest.mock('../../utils/bcrypt.utils', () => ({ verifyPassword: jest.fn(), hashPassword: jest.fn() }));

const verify = verifyPassword as jest.Mock;

function setup(stored: { failedLoginAttempts?: number; lockedUntil?: Date | null }, afterFailure?: { lockedUntil: Date | null }) {
    const user = { id: 'u1', name: 'Admin', email: 'a@example.com', password: 'hash', role: Role.ADMIN, failedLoginAttempts: 0, lockedUntil: null, ...stored };
    const execute = jest.fn().mockResolvedValue({ affected: 1 });
    const qb: any = {
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        setParameters: jest.fn().mockReturnThis(),
        execute,
    };
    const userRepository = {
        findOneByQueryRelation: jest
            .fn()
            .mockResolvedValueOnce(user)
            .mockResolvedValue({ id: user.id, lockedUntil: afterFailure?.lockedUntil ?? null }),
        createQueryBuilder: jest.fn(() => qb),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const service = new AuthService(
        userRepository as any, {} as any, {} as any, {} as any, {} as any, {} as any,
        { createAsyncLog: jest.fn() } as any, {} as any, {} as any
    );
    return { service, userRepository, qb };
}

const login = (service: AuthService) => service.validateUser({ email: 'a@example.com', password: 'guess' } as any);

describe('AuthService login lockout', () => {
    beforeEach(() => verify.mockReset());

    it('refuses a locked account with 429 ACCOUNT_LOCKED without checking the password', async () => {
        const { service } = setup({ lockedUntil: new Date(Date.now() + 10 * 60 * 1000) });

        const err = await login(service).catch((e) => e);

        expect(err).toBeInstanceOf(HttpException);
        expect(err.getStatus()).toBe(429);
        expect(err.getResponse()).toMatchObject({ code: 'ACCOUNT_LOCKED' });
        expect(verify).not.toHaveBeenCalled();
    });

    it('counts a wrong password atomically and answers with the generic 401 while below the limit', async () => {
        verify.mockResolvedValue(false);
        const { service, qb } = setup({ failedLoginAttempts: 1 });

        await expect(login(service)).rejects.toBeInstanceOf(UnauthorizedException);
        expect(qb.execute).toHaveBeenCalledTimes(1);
        expect(qb.setParameters).toHaveBeenCalledWith(expect.objectContaining({ max: 5 }));
    });

    it('answers 429 on the failure that reaches the limit', async () => {
        verify.mockResolvedValue(false);
        const { service } = setup({ failedLoginAttempts: 4 }, { lockedUntil: new Date(Date.now() + 15 * 60 * 1000) });

        const err = await login(service).catch((e) => e);

        expect(err.getStatus()).toBe(429);
    });

    it('lets an expired lock through and clears the counter on success', async () => {
        verify.mockResolvedValue(true);
        const { service, userRepository } = setup({ failedLoginAttempts: 3, lockedUntil: new Date(Date.now() - 1000) });

        await expect(login(service)).resolves.toMatchObject({ id: 'u1' });
        expect(userRepository.update).toHaveBeenCalledWith('u1', { failedLoginAttempts: 0, lockedUntil: null });
    });

    it('does not write anything on a clean successful login', async () => {
        verify.mockResolvedValue(true);
        const { service, userRepository } = setup({});

        await login(service);
        expect(userRepository.update).not.toHaveBeenCalled();
    });
});
