import { defineModule } from "./common/nest-module";
import { ConfigModule } from "@nestjs/config";
import { ApplicationsModule } from "./applications/applications.module";
import { AuthModule } from "./auth/auth.module";
import { loadConfig } from "./config/configuration";
import { DatabaseModule } from "./database/database.module";
import { HealthController } from "./health/health.controller";

export const AppModule = defineModule("AppModule", {
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [() => ({ app: loadConfig(process.env) })],
    }),
    DatabaseModule,
    AuthModule,
    ApplicationsModule,
  ],
  controllers: [HealthController],
});
