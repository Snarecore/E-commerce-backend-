import { IsBoolean, IsOptional, IsUUID, ValidateIf } from 'class-validator';

/**
 * New access for an admin. Exactly one of:
 * - `{ superAdmin: true }`              full access (super admins only);
 * - `{ roleId: "<uuid>" }`              the permissions of that role;
 * - `{ roleId: null }`                  no access.
 */
export class UpdateAdminAccessDto {
    @IsOptional()
    @IsBoolean()
    superAdmin?: boolean;

    @ValidateIf((o: UpdateAdminAccessDto) => o.superAdmin !== true && o.roleId !== null)
    @IsUUID()
    roleId?: string | null;
}
