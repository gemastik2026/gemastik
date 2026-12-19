import { defineModule } from "../common/nest-module";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuthModule } from "../auth/auth.module";
import { InformationRequestEntity } from "../information-requests/information-request.entity";
import { UploadsModule } from "../uploads/uploads.module";
import { AdminObjectionsController, PublicObjectionsController } from "./objections.controllers";
import { ObjectionDocumentEntity, ObjectionEntity } from "./objection.entity";
import { ObjectionsService } from "./objections.service";

export const ObjectionsModule = defineModule("ObjectionsModule", {
  imports: [
    TypeOrmModule.forFeature([ObjectionEntity, ObjectionDocumentEntity, InformationRequestEntity]),
    AuthModule,
    UploadsModule,
  ],
  controllers: [PublicObjectionsController, AdminObjectionsController],
  providers: [ObjectionsService],
  exports: [ObjectionsService],
});
