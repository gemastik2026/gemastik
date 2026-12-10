import { IsString, Length } from "class-validator";

export class LoginDto {
  @IsString()
  @Length(1, 100)
  username!: string;

  @IsString()
  @Length(1, 72)
  password!: string;
}

export class AdminReadDto {
  id!: string;
  username!: string;
}
