import 'reflect-metadata';
import { readdirSync } from 'fs';
import { join } from 'path';
import { RequestMethod } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { ROLE_HIERARCHY } from './role.guard';
import {
    ALL_PERMISSION_KEYS,
    buildPermissionKey,
    PermissionAction,
} from '../common/permissions/permission-catalog';
import {
    PERMISSION_MODULE_KEY,
    PermissionModuleMetadata,
    REQUIRED_PERMISSIONS_KEY,
    SKIP_PERMISSION_KEY,
} from '../decorators/permission.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ROLES_KEY } from '../decorators/role.decorator';

const DEFAULT: Record<string, PermissionAction> = {
    GET: 'read',
    POST: 'create',
    PUT: 'update',
    PATCH: 'update',
    DELETE: 'delete',
};

/**
 * Every admin-only route must resolve to catalog permissions (or be explicitly skipped).
 * Fails when someone adds an admin endpoint without a @PermissionModule / @RequirePermission,
 * or maps it to a key the catalog does not define.
 */
describe('permission coverage of admin routes', () => {
    const root = join(__dirname, '../module');
    const files = (readdirSync(root, { recursive: true }) as string[])
        .filter((f) => f.endsWith('.controller.ts'))
        .map((f) => join(root, f));
    const problems: string[] = [];
    let adminRoutes = 0;

    for (const file of files) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const exported = require(file) as Record<string, unknown>;
        for (const ctrl of Object.values(exported)) {
            if (
                typeof ctrl !== 'function' ||
                Reflect.getMetadata(PATH_METADATA, ctrl) === undefined
            )
                continue;
            const proto = (ctrl as { prototype: Record<string, unknown> }).prototype;
            for (const name of Object.getOwnPropertyNames(proto)) {
                const handler = proto[name];
                if (name === 'constructor' || typeof handler !== 'function') continue;
                const methodEnum = Reflect.getMetadata(METHOD_METADATA, handler);
                if (methodEnum === undefined) continue;

                const meta = (key: string) =>
                    Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, ctrl);
                if (meta(IS_PUBLIC_KEY)) continue;
                const roles: string[] | undefined = meta(ROLES_KEY);
                if (!roles?.length) continue;
                if (Math.min(...roles.map((r) => ROLE_HIERARCHY[r] ?? 999)) < ROLE_HIERARCHY.admin)
                    continue;
                adminRoutes++;
                if (meta(SKIP_PERMISSION_KEY)) continue;

                const where = `${(ctrl as { name: string }).name}.${name}`;
                let keys: string[] = Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler) ?? [];
                if (!keys.length) {
                    const mod: PermissionModuleMetadata | undefined = Reflect.getMetadata(
                        PERMISSION_MODULE_KEY,
                        ctrl
                    );
                    const verb = RequestMethod[methodEnum];
                    const action = mod
                        ? (mod.methodMap?.[verb as 'GET'] ?? DEFAULT[verb])
                        : undefined;
                    if (mod && action) keys = [buildPermissionKey(mod.module, action)];
                }
                if (!keys.length) problems.push(`${where}: no permission mapping`);
                for (const k of keys)
                    if (!ALL_PERMISSION_KEYS.has(k))
                        problems.push(`${where}: unknown permission "${k}"`);
            }
        }
    }

    it('finds admin routes to check', () => {
        expect(adminRoutes).toBeGreaterThan(50);
    });

    it('maps every admin route to catalog permissions', () => {
        expect(problems).toEqual([]);
    });
});
