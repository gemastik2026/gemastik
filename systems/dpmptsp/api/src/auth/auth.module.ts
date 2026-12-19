import { defineModule } from "../common/nest-module";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AdminUserEntity } from "../applications/admin-user.entity";
import { AdminAuthGuard } from "./admin-auth.guard";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { IntegrationTokenGuard } from "./integration-token.guard";
import { OriginGuard } from "./origin.guard";

export const AuthModule = defineModule("AuthModule", {
  imports: [TypeOrmModule.forFeature([AdminUserEntity])],
  controllers: [AuthController],
  providers: [AuthService, AdminAuthGuard, OriginGuard, IntegrationTokenGuard],
  exports: [AuthService, AdminAuthGuard, OriginGuard, IntegrationTokenGuard],
});
