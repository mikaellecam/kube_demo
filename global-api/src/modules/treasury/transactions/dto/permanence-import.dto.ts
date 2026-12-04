import { IsUUID } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class ImportPermanenceSessionDto {
  @ApiProperty({
    description:
      "Spending entity the takings are attributed to. Required rather than derived: a permanence event is usually left as a draft so it stays invisible to students, and only BDE approval creates an event's entity, so there is often none to inherit.",
  })
  @IsUUID()
  spendingEntityId!: string;
}
