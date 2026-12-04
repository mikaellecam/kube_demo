import { IsIBAN, IsString, MaxLength, MinLength } from "class-validator";
import { Transform } from "class-transformer";
import { ApiProperty } from "@nestjs/swagger";

export class UpsertReimbursementProfileDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  claimantFirstName!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  claimantLastName!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  address!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  postalCode!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  city!: string;

  @ApiProperty()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.replace(/\s+/g, "").toUpperCase() : value,
  )
  @IsIBAN()
  iban!: string;
}
