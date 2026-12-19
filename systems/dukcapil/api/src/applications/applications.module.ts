import { defineModule } from "../common/nest-module";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AdminUser, Application, ApplicationEvent } from "../database/entities";
import { DocumentsModule } from "../documents/documents.module";
import { AuthModule } from "../auth/auth.module";
import { ApplicationsService } from "./applications.service";
import { AdminController } from "./admin.controller";

export const ApplicationsModule = defineModule("ApplicationsModule", {
  imports: [
    TypeOrmModule.forFeature([Application, ApplicationEvent, AdminUser]),
    DocumentsModule,
    AuthModule,
  ],
  controllers: [AdminController],
  providers: [ApplicationsService],
  exports: [ApplicationsService],
});
