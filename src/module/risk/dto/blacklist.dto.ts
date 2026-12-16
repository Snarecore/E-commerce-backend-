import { Type } from 'class-transformer';
import { IsDate, IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import {
    BlacklistSeverityEnum,
    BlacklistStatusEnum,
    BlacklistSubjectTypeEnum,
    ReasonCodeEnum,
} from '../entity/blacklist.entity';

export class CreateBlacklistDto {
    @IsEnum(BlacklistSubjectTypeEnum)
    subjectType: BlacklistSubjectTypeEnum;

    @IsOptional()
    @IsString()
    @MaxLength(128)
    valueHash?: string;

    @IsOptional()
    @IsString()
    @MaxLength(255)
    displayValue?: string;

    @IsOptional()
    @IsString()
    @MaxLength(64)
    ipAddress?: string;

    @IsOptional()
    @IsString()
    @MaxLength(64)
    networkAddress?: string;

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(0)
    @Max(128)
    prefixLength?: number;

    @IsEnum(BlacklistSeverityEnum)
    severity: BlacklistSeverityEnum;

    @IsEnum(ReasonCodeEnum)
    reasonCode: ReasonCodeEnum;

    @IsOptional()
    @IsString()
    @MaxLength(1000)
    note?: string;

    @IsOptional()
    @Type(() => Date)
    @IsDate()
    expiresAt?: Date | null;
}

export class RevokeBlacklistDto {
    @IsOptional()
    @IsString()
    @MaxLength(500)
    reason?: string;
}

export class BlacklistListQueryDto {
    @IsOptional()
    @IsEnum(BlacklistStatusEnum)
    status?: BlacklistStatusEnum;

    @IsOptional()
    @IsEnum(BlacklistSubjectTypeEnum)
    type?: BlacklistSubjectTypeEnum;
}

export class EvaluateRiskQueryDto {
    @IsOptional()
    @IsString()
    @MaxLength(30)
    phone?: string;

    @IsOptional()
    @IsString()
    @MaxLength(255)
    email?: string;

    @IsOptional()
    @IsString()
    @MaxLength(64)
    ip?: string;
}
