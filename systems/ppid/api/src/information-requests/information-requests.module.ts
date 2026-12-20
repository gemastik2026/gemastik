import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuthModule } from "../auth/auth.module";
import { ReportingModule } from "../reporting/reporting.module";
import { UploadsModule } from "../uploads/uploads.module";
import {
  InformationRequestDocumentEntity,
  InformationRequestEntity,
} from "./information-request.entity";
import {
  AdminInformationRequestsController,
  PublicInformationRequestsController,
} from "./information-requests.controllers";
import { InformationRequestsService } from "./information-requests.service";

@Module({
  imports: [
    TypeOrmModule.forFeature([InformationRequestEntity, InformationRequestDocumentEntity]),
    AuthModule,
    UploadsModule,
    ReportingModule,
  ],
  controllers: [PublicInformationRequestsController, AdminInformationRequestsController],
  providers: [InformationRequestsService],
  exports: [InformationRequestsService],
})
export class InformationRequestsModule {}
