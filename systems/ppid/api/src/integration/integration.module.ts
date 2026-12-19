import { defineModule } from "../common/nest-module";
import { TypeOrmModule } from "@nestjs/typeorm";
import { InformationRequestsModule } from "../information-requests/information-requests.module";
import { ObjectionsModule } from "../objections/objections.module";
import { ReportingModule } from "../reporting/reporting.module";
import { UploadsModule } from "../uploads/uploads.module";
import { IntegrationController } from "./integration.controller";
import { IntegrationAuthGuard, IntegrationRateLimitGuard } from "./integration.guards";
import { IntegrationService } from "./integration.service";
import { IntegrationIdempotencyEntity } from "./idempotency.entity";

export const IntegrationModule = defineModule("IntegrationModule", {
  imports: [
    TypeOrmModule.forFeature([IntegrationIdempotencyEntity]),
    InformationRequestsModule,
    ObjectionsModule,
    ReportingModule,
    UploadsModule,
  ],
  controllers: [IntegrationController],
  providers: [IntegrationService, IntegrationAuthGuard, IntegrationRateLimitGuard],
});
