import { SetMetadata } from '@nestjs/common';
import { PermissionAction } from '../common/permissions/permission-catalog';

export const PERMISSION_MODULE_KEY = 'permissionModule';
export const REQUIRED_PERMISSIONS_KEY = 'requiredPermissions';
export const SKIP_PERMISSION_KEY = 'skipPermission';

export type HttpMethodActionMap = Partial<
    Record<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', PermissionAction>
>;

export interface PermissionModuleMetadata {
    module: string;
    /** Overrides the default HTTP method → action mapping, e.g. `{ POST: 'update' }` for upsert endpoints. */
    methodMap?: HttpMethodActionMap;
}

/**
 * Class-level: every admin route in the controller needs `<module>:<action>`, where the
 * action comes from the HTTP method (GET read, POST create, PUT/PATCH update, DELETE delete).
 */
export const PermissionModule = (module: string, methodMap?: HttpMethodActionMap) =>
    SetMetadata(PERMISSION_MODULE_KEY, { module, methodMap } satisfies PermissionModuleMetadata);

/** Route-level: the caller needs at least one of these keys. Takes precedence over @PermissionModule. */
export const RequirePermission = (...keys: string[]) => SetMetadata(REQUIRED_PERMISSIONS_KEY, keys);

/** Any admin may call this route regardless of their permission set (own profile, notifications, branding). */
export const SkipPermission = () => SetMetadata(SKIP_PERMISSION_KEY, true);
