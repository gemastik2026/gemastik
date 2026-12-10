import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AdminUser, Application, ApplicationEvent } from "../database/entities";
import { DocumentsModule } from "../documents/documents.module";
import { AuthModule } from "../auth/auth.module";
import { ApplicationsService } from "./applications.service";
import { AdminController } from "./admin.controller";

@Module({
  imports: [
    TypeOrmModule.forFeature([Application, ApplicationEvent, AdminUser]),
    DocumentsModule,
    AuthModule,
  ],
  controllers: [AdminController],
  providers: [ApplicationsService],
  exports: [ApplicationsService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class ApplicationsModule {}
