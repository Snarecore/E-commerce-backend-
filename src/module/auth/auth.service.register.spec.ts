import { AuthService } from './auth.service';
import { Role } from '../../enums/role.enum';
import { User } from '../user/entities/user.entity';

// firebase-admin pulls in ESM-only `jose`, which Jest cannot load. Registration never touches it.
jest.mock('firebase-admin/auth', () => ({ getAuth: jest.fn() }));
jest.mock('../../utils/firebase-admin.util', () => ({ ensureFirebaseAdmin: jest.fn() }));

function setup() {
    const created: Record<string, unknown>[] = [];
    const manager = {
        create: jest.fn((entity: unknown, data: Record<string, unknown>) => {
            if (entity === User) created.push(data);
            return { ...data };
        }),
        save: jest.fn((_entity: unknown, data: Record<string, unknown>) => Promise.resolve({ id: 'new-id', ...data })),
    };
    const queryRunner = {
        connect: jest.fn(),
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        rollbackTransaction: jest.fn(),
        release: jest.fn(),
        manager,
    };
    const dataSource = { createQueryRunner: jest.fn(() => queryRunner) };
    const userRepository = { findOneByQueryIncludingDeleted: jest.fn().mockResolvedValue(null) };
    const auditLogService = { createAsyncLog: jest.fn() };
    const service = new AuthService(
        userRepository as any,
        {} as any,
        dataSource as any,
        {} as any,
        {} as any,
        {} as any,
        auditLogService as any,
        {} as any,
        {} as any
    );
    return { service, created };
}

const dto = (role?: Role) => ({
    name: 'New Person',
    email: 'new@example.com',
    phone: '01700000000',
    password: 'Secret#123',
    confirmPassword: 'Secret#123',
    role,
});

describe('AuthService.register — admin access', () => {
    it('creates a new admin with no access when none was granted (never super admin by default)', async () => {
        const { service, created } = setup();
        await service.register(dto(Role.ADMIN) as any, undefined, true);

        expect(created).toHaveLength(1);
        expect(created[0]).toMatchObject({ role: Role.ADMIN, isSuperAdmin: false, adminRoleId: null });
    });

    it('stores the access the controller validated against the creator', async () => {
        const { service, created } = setup();
        await service.register(dto(Role.ADMIN) as any, undefined, true, { isSuperAdmin: false, adminRoleId: 'role-1' });

        expect(created[0]).toMatchObject({ isSuperAdmin: false, adminRoleId: 'role-1' });
    });

    it('never gives a customer admin access, even if access is passed', async () => {
        const { service, created } = setup();
        await service.register(dto() as any, undefined, true, { isSuperAdmin: true, adminRoleId: 'role-1' });

        expect(created[0]).toMatchObject({ role: Role.CUSTOMER, isSuperAdmin: false, adminRoleId: null });
    });

    it('ignores a role in the public sign-up body, so nobody self-registers as admin', async () => {
        const { service, created } = setup();
        await service.register(dto(Role.ADMIN) as any);

        expect(created[0]).toMatchObject({ role: Role.CUSTOMER, isSuperAdmin: false, adminRoleId: null });
    });
});
