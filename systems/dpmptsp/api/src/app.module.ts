import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ApplicationsModule } from "./applications/applications.module";
import { AuthModule } from "./auth/auth.module";
import { loadConfig } from "./config/configuration";
import { DatabaseModule } from "./database/database.module";
import { HealthController } from "./health/health.controller";

@Module({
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
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class AppModule {}
