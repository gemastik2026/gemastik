import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuthModule } from "../auth/auth.module";
import { InformationRequestEntity } from "../information-requests/information-request.entity";
import { UploadsModule } from "../uploads/uploads.module";
import { AdminObjectionsController, PublicObjectionsController } from "./objections.controllers";
import { ObjectionDocumentEntity, ObjectionEntity } from "./objection.entity";
import { ObjectionsService } from "./objections.service";

@Module({
  imports: [
    TypeOrmModule.forFeature([ObjectionEntity, ObjectionDocumentEntity, InformationRequestEntity]),
    AuthModule,
    UploadsModule,
  ],
  controllers: [PublicObjectionsController, AdminObjectionsController],
  providers: [ObjectionsService],
  exports: [ObjectionsService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class ObjectionsModule {}
