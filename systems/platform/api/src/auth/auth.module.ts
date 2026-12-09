import { Module } from "@nestjs/common";
import { AuthController } from "./auth.controller";
import { AuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";
import { OriginGuard } from "./origin.guard";

@Module({
  controllers: [AuthController],
  providers: [AuthService, AuthGuard, OriginGuard],
  exports: [AuthService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class AuthModule {}
