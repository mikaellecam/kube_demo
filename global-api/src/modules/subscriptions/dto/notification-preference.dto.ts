import { ApiProperty } from "@nestjs/swagger";
import { IsBoolean, IsIn } from "class-validator";
import { notificationCategoryEnum } from "../entities/notification-preference.schema";

const CATEGORIES = notificationCategoryEnum.enumValues;

export class SetNotificationPreferenceDto {
  @ApiProperty({ enum: CATEGORIES })
  @IsIn(CATEGORIES)
  category!: (typeof CATEGORIES)[number];

  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;
}
