import { defineModule } from "../common/nest-module";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuthModule } from "../auth/auth.module";
import { AdminUserEntity } from "./admin-user.entity";
import { AdminController } from "./admin.controller";
import { ApplicationEntity } from "./application.entity";
import { ApplicationEventEntity } from "./application-event.entity";
import { ApplicationsService } from "./applications.service";
import { DocumentsService } from "./documents.service";
import { IntegrationController } from "./integration.controller";

export const ApplicationsModule = defineModule("ApplicationsModule", {
  imports: [
    AuthModule,
    TypeOrmModule.forFeature([ApplicationEntity, ApplicationEventEntity, AdminUserEntity]),
  ],
  controllers: [AdminController, IntegrationController],
  providers: [ApplicationsService, DocumentsService],
});
