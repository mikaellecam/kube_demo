import { IsIn, IsString, MaxLength, MinLength } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

const PLATFORMS = ["IOS", "ANDROID"] as const;

export class RegisterPushTokenDto {
  @ApiProperty({ example: "ExponentPushToken[xxxxxxxx]" })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  token!: string;

  @ApiProperty({ enum: PLATFORMS })
  @IsIn(PLATFORMS)
  platform!: (typeof PLATFORMS)[number];
}

export class RemovePushTokenDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  token!: string;
}
