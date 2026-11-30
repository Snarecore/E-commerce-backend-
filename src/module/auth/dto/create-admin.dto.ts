import { IsBoolean, IsOptional, IsUUID } from 'class-validator';
import { RegisterDto } from './register.dto';

/**
 * Admin-created account. When `role` is admin, access is set at creation:
 * `superAdmin: true` (super admins only), a `roleId`, or neither for an admin with no access.
 */
export class CreateAdminDto extends RegisterDto {
    @IsOptional()
    @IsBoolean()
    superAdmin?: boolean;

    @IsOptional()
    @IsUUID()
    roleId?: string;
}
