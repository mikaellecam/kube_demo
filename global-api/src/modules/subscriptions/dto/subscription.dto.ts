import { ApiProperty } from "@nestjs/swagger";
import { ArrayUnique, IsArray, IsUUID } from "class-validator";

export class SubscribeDto {
  @ApiProperty({ format: "uuid", description: "A&C org to subscribe to" })
  @IsUUID()
  orgId!: string;
}

export class SetSubscriptionsDto {
  @ApiProperty({
    type: [String],
    format: "uuid",
    description: "Full replacement set of subscribed A&C org ids",
  })
  @IsArray()
  @ArrayUnique()
  @IsUUID("all", { each: true })
  orgIds!: string[];
}
