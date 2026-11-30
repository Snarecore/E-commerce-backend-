import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from './permission.guard';
import {
    PERMISSION_MODULE_KEY,
    REQUIRED_PERMISSIONS_KEY,
    SKIP_PERMISSION_KEY,
} from '../decorators/permission.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ROLES_KEY } from '../decorators/role.decorator';
import { Role } from '../enums/role.enum';
import { AdminPermissionService } from '../module/admin-permission/admin-permission.service';

interface Meta {
    handler?: Record<string, unknown>;
    cls?: Record<string, unknown>;
}

function contextFor(
    meta: Meta,
    method: string,
    user?: { id: string; role: string }
): ExecutionContext {
    const handler = () => undefined;
    class Ctrl {}
    for (const [k, v] of Object.entries(meta.handler ?? {})) Reflect.defineMetadata(k, v, handler);
    for (const [k, v] of Object.entries(meta.cls ?? {})) Reflect.defineMetadata(k, v, Ctrl);
    return {
        getHandler: () => handler,
        getClass: () => Ctrl,
        switchToHttp: () => ({ getRequest: () => ({ user, method }) }),
    } as unknown as ExecutionContext;
}

const admin = { id: 'a1', role: 'admin' };
const adminRoute = { [ROLES_KEY]: [Role.ADMIN] };

describe('PermissionsGuard', () => {
    let granted: ReadonlySet<string> | null;
    const service = {
        getPermissions: jest.fn(async () => granted),
    } as unknown as AdminPermissionService;
    const guard = new PermissionsGuard(new Reflector(), service);

    beforeEach(() => {
        granted = new Set();
        jest.clearAllMocks();
    });

    it('ignores public routes', async () => {
        await expect(
            guard.canActivate(contextFor({ handler: { [IS_PUBLIC_KEY]: true } }, 'GET'))
        ).resolves.toBe(true);
    });

    it('ignores customer-level routes even for a restricted admin', async () => {
        const ctx = contextFor({ handler: { [ROLES_KEY]: [Role.CUSTOMER] } }, 'GET', admin);
        await expect(guard.canActivate(ctx)).resolves.toBe(true);
        expect(service.getPermissions).not.toHaveBeenCalled();
    });

    it('lets an unrestricted admin (null permissions) through', async () => {
        granted = null;
        const ctx = contextFor(
            { handler: adminRoute, cls: { [PERMISSION_MODULE_KEY]: { module: 'product' } } },
            'DELETE',
            admin
        );
        await expect(guard.canActivate(ctx)).resolves.toBe(true);
    });

    it('maps the HTTP method to an action on the class module', async () => {
        granted = new Set(['product:read']);
        const cls = { [PERMISSION_MODULE_KEY]: { module: 'product' } };
        await expect(
            guard.canActivate(contextFor({ handler: adminRoute, cls }, 'GET', admin))
        ).resolves.toBe(true);
        await expect(
            guard.canActivate(contextFor({ handler: adminRoute, cls }, 'DELETE', admin))
        ).rejects.toThrow(ForbiddenException);
    });

    it('honours a per-controller method map (upsert POST = update)', async () => {
        granted = new Set(['home_cms:update']);
        const cls = {
            [PERMISSION_MODULE_KEY]: { module: 'home_cms', methodMap: { POST: 'update' } },
        };
        await expect(
            guard.canActivate(contextFor({ handler: adminRoute, cls }, 'POST', admin))
        ).resolves.toBe(true);
    });

    it('route-level keys override the module and accept any one of them', async () => {
        granted = new Set(['orders:read']);
        const handler = {
            ...adminRoute,
            [REQUIRED_PERMISSIONS_KEY]: ['blacklist:read', 'orders:read'],
        };
        const cls = { [PERMISSION_MODULE_KEY]: { module: 'blacklist' } };
        await expect(guard.canActivate(contextFor({ handler, cls }, 'GET', admin))).resolves.toBe(
            true
        );
    });

    it('denies a restricted admin on an admin route with no mapping', async () => {
        granted = new Set(['product:read']);
        await expect(
            guard.canActivate(contextFor({ handler: adminRoute }, 'GET', admin))
        ).rejects.toThrow(ForbiddenException);
    });

    it('lets any admin through @SkipPermission routes', async () => {
        const ctx = contextFor(
            { handler: { ...adminRoute, [SKIP_PERMISSION_KEY]: true } },
            'GET',
            admin
        );
        await expect(guard.canActivate(ctx)).resolves.toBe(true);
    });

    it('refuses a non-admin on an admin route', async () => {
        const ctx = contextFor(
            { handler: adminRoute, cls: { [PERMISSION_MODULE_KEY]: { module: 'product' } } },
            'GET',
            { id: 'c1', role: 'customer' }
        );
        await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
    });
});
