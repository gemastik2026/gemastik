import { defineModule } from "../common/nest-module";
import { AuthController } from "./auth.controller";
import { AuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";
import { OriginGuard } from "./origin.guard";

export const AuthModule = defineModule("AuthModule", {
  controllers: [AuthController],
  providers: [AuthService, AuthGuard, OriginGuard],
  exports: [AuthService],
});
