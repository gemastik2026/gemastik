import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AdminUserEntity } from "../applications/admin-user.entity";
import { AdminAuthGuard } from "./admin-auth.guard";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { IntegrationTokenGuard } from "./integration-token.guard";
import { OriginGuard } from "./origin.guard";

@Module({
  imports: [TypeOrmModule.forFeature([AdminUserEntity])],
  controllers: [AuthController],
  providers: [AuthService, AdminAuthGuard, OriginGuard, IntegrationTokenGuard],
  exports: [AuthService, AdminAuthGuard, OriginGuard, IntegrationTokenGuard],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class AuthModule {}
