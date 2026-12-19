import { defineModule } from "./common/nest-module";
import { ConfigModule } from "@nestjs/config";
import { validateConfig } from "./config/configuration";
import { DatabaseModule } from "./database/database.module";
import { DocumentsModule } from "./documents/documents.module";
import { AuthModule } from "./auth/auth.module";
import { ApplicationsModule } from "./applications/applications.module";
import { IntegrationModule } from "./integration/integration.module";
import { HealthController } from "./health/health.controller";

export const AppModule = defineModule("AppModule", {
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [() => ({ app: validateConfig(process.env) })],
    }),
    DatabaseModule,
    DocumentsModule,
    AuthModule,
    ApplicationsModule,
    IntegrationModule,
  ],
  controllers: [HealthController],
});
