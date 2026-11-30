import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLE_HIERARCHY } from './role.guard';
import { PermissionAction, buildPermissionKey } from '../common/permissions/permission-catalog';
import {
    PERMISSION_MODULE_KEY,
    PermissionModuleMetadata,
    REQUIRED_PERMISSIONS_KEY,
    SKIP_PERMISSION_KEY,
} from '../decorators/permission.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ROLES_KEY } from '../decorators/role.decorator';
import { Role } from '../enums/role.enum';
import { AdminPermissionService } from '../module/admin-permission/admin-permission.service';

const DEFAULT_METHOD_ACTION: Record<string, PermissionAction> = {
    GET: 'read',
    POST: 'create',
    PUT: 'update',
    PATCH: 'update',
    DELETE: 'delete',
};

/**
 * Module-level access control for admins. Runs after JwtAuthGuard and RolesGuard.
 *
 * - Only routes whose minimum role is admin are checked; customer routes stay as they are.
 * - An admin whose permission set is null is unrestricted (every admin that existed before
 *   this feature), so rolling this out does not lock anyone out.
 * - For a restricted admin it denies by default: an admin route with no permission mapping
 *   is refused rather than left open.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
    constructor(
        private readonly reflector: Reflector,
        private readonly adminPermissionService: AdminPermissionService
    ) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const targets = [context.getHandler(), context.getClass()];

        if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

        const requiredRoles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, targets);
        if (!requiredRoles || requiredRoles.length === 0) return true; // RolesGuard already refuses these
        const minLevel = Math.min(
            ...requiredRoles.map((r) => ROLE_HIERARCHY[String(r).toLowerCase()] ?? 999)
        );
        if (minLevel < ROLE_HIERARCHY[Role.ADMIN]) return true;

        if (this.reflector.getAllAndOverride<boolean>(SKIP_PERMISSION_KEY, targets)) return true;

        const request = context
            .switchToHttp()
            .getRequest<{ user?: { id?: string; role?: string }; method: string }>();
        const user = request.user;
        if (!user?.id) throw new ForbiddenException('User not found in request.');
        if (user.role !== Role.ADMIN) throw new ForbiddenException('Access denied.');

        const granted = await this.adminPermissionService.getPermissions(user.id);
        if (granted === null) return true;

        const required = this.resolveRequired(context, request.method);
        if (required.length === 0) {
            throw new ForbiddenException('Access denied. This route has no permission mapping.');
        }
        if (required.some((key) => granted.has(key))) return true;

        throw new ForbiddenException(`Access denied. Missing permission: ${required.join(' or ')}`);
    }

    private resolveRequired(context: ExecutionContext, method: string): string[] {
        const routeKeys = this.reflector.get<string[]>(
            REQUIRED_PERMISSIONS_KEY,
            context.getHandler()
        );
        if (routeKeys?.length) return routeKeys;

        const meta = this.reflector.get<PermissionModuleMetadata>(
            PERMISSION_MODULE_KEY,
            context.getClass()
        );
        if (!meta) return [];
        const verb = String(method || '').toUpperCase() as keyof NonNullable<
            PermissionModuleMetadata['methodMap']
        >;
        const action = meta.methodMap?.[verb] ?? DEFAULT_METHOD_ACTION[verb];
        return action ? [buildPermissionKey(meta.module, action)] : [];
    }
}
