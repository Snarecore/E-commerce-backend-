import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateRoleDto {
	@Transform(trim)
	@IsString()
	@MinLength(2)
	@MaxLength(60)
	name: string;

	@Transform(trim)
	@IsOptional()
	@IsString()
	@MaxLength(255)
	description?: string | null;

	/** Permission keys (`module:action`) from GET /admin-permissions/catalog. */
	@IsArray()
	@ArrayMaxSize(500)
	@IsString({ each: true })
	permissions: string[];
}
