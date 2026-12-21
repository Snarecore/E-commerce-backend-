import { IsString, Length, MaxLength } from 'class-validator';

export class UpdatePolicyCmsDto {
    @IsString()
    @Length(1, 255)
    title: string;

    @IsString()
    @MaxLength(500000)
    description: string;
}
