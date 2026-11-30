import { ArrayMaxSize, IsArray, IsString, ValidateIf } from 'class-validator';

export class UpdateAdminPermissionsDto {
    /** The admin's permission keys, or null to make the admin unrestricted. */
    @ValidateIf((_, value) => value !== null)
    @IsArray()
    @ArrayMaxSize(500)
    @IsString({ each: true })
    permissions: string[] | null;
}
