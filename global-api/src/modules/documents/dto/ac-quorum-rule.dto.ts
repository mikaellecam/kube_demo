import { ApiProperty } from "@nestjs/swagger";
import { IsInt, Max, Min } from "class-validator";
import type { AssemblyKind } from "./ac-assembly.dto";

export class UpsertQuorumRuleDto {
  @ApiProperty({ example: 1, description: "Numerator of the fraction, e.g. 1 in 1/2." })
  @IsInt()
  @Min(1)
  @Max(1000)
  numerator!: number;

  @ApiProperty({ example: 2 })
  @IsInt()
  @Min(1)
  @Max(1000)
  denominator!: number;
}

export interface QuorumRuleDto {
  kind: AssemblyKind;
  numerator: number;
  denominator: number;
}
