import { defineModule } from "../common/nest-module";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AdminUser } from "../database/entities";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { OriginGuard } from "./guards";
import { SessionGuard } from "./session.guard";

export const AuthModule = defineModule("AuthModule", {
  imports: [TypeOrmModule.forFeature([AdminUser])],
  controllers: [AuthController],
  providers: [AuthService, OriginGuard, SessionGuard],
  exports: [AuthService, OriginGuard, SessionGuard],
});
