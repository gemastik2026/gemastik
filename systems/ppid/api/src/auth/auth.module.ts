import { defineModule } from "../common/nest-module";
import { TypeOrmModule } from "@nestjs/typeorm";
import { UserEntity } from "../users/user.entity";
import { AuthController } from "./auth.controller";
import { AuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";
import { OriginGuard } from "./origin.guard";

export const AuthModule = defineModule("AuthModule", {
  imports: [TypeOrmModule.forFeature([UserEntity])],
  controllers: [AuthController],
  providers: [AuthService, AuthGuard, OriginGuard],
  exports: [AuthService, AuthGuard, OriginGuard],
});
