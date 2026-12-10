import { IsIn, IsString, MaxLength, MinLength } from "class-validator";

export class LoginDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  username!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(72)
  password!: string;
}

export class AdminDecisionDto {
  @IsIn(["under_review", "approved", "rejected"])
  status!: "under_review" | "approved" | "rejected";

  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason!: string;
}
