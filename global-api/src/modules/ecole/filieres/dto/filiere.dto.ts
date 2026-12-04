import { IsBoolean, IsEnum, IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { BooleanQuery } from "@common/dto/boolean-query";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";

export enum FiliereProgramType {
  FISE = "FISE",
  FISA = "FISA",
}

export class CreateFiliereDto {
  @ApiProperty({ description: "Display name, e.g. Informatique & Cybersécurité" })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({
    description: "Short code, e.g. ICy. Combined with programme for display.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  code?: string;

  @ApiProperty({ enum: FiliereProgramType })
  @IsEnum(FiliereProgramType)
  programType!: FiliereProgramType;
}

export class UpdateFiliereDto extends PartialType(CreateFiliereDto) {}

export class FiliereQueryDto {
  @ApiPropertyOptional({
    description: "Include archived filières in the response (default: false)",
    default: false,
  })
  @IsOptional()
  @BooleanQuery()
  @IsBoolean()
  includeArchived?: boolean = false;

  @ApiPropertyOptional({ enum: FiliereProgramType })
  @IsOptional()
  @IsEnum(FiliereProgramType)
  programType?: FiliereProgramType;
}
