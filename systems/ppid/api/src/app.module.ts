import { defineModule } from "./common/nest-module";
import { ConfigModule } from "@nestjs/config";
import { validateConfig } from "./config/configuration";
import { DatabaseModule } from "./database/database.module";
import { AuthModule } from "./auth/auth.module";
import { UploadsModule } from "./uploads/uploads.module";
import { InformationRequestsModule } from "./information-requests/information-requests.module";
import { ObjectionsModule } from "./objections/objections.module";
import { ReportingModule } from "./reporting/reporting.module";
import { IntegrationModule } from "./integration/integration.module";
import { HealthController, RootController } from "./health/health.controller";

export const AppModule = defineModule("AppModule", {
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [() => ({ app: validateConfig(process.env) })],
    }),
    DatabaseModule,
    AuthModule,
    UploadsModule,
    ReportingModule,
    InformationRequestsModule,
    ObjectionsModule,
    IntegrationModule,
  ],
  controllers: [HealthController, RootController],
});
