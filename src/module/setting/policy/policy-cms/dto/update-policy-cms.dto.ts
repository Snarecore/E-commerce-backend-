import { PartialType } from '@nestjs/mapped-types';
import { IsNotEmpty } from 'class-validator';

export class BasePolicyCmsDto {
	@IsNotEmpty()
	title: string;

	@IsNotEmpty()
	description: string;
}

export class UpdatePolicyCmsDto extends PartialType(BasePolicyCmsDto) {}
