import { defineModule } from "../common/nest-module";
import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { databaseUrlFrom, type AppConfig } from "../config/configuration";
import { entities } from "./data-source";

export const DatabaseModule = defineModule("DatabaseModule", {
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const config = configService.getOrThrow<AppConfig>("app");
        return {
          type: "postgres" as const,
          url: databaseUrlFrom(config),
          ssl: config.DATABASE_SSL ? { rejectUnauthorized: false } : false,
          schema: "public",
          extra: { max: config.DATABASE_POOL_MAX },
          entities,
          synchronize: false,
          migrationsRun: false,
          logging: false,
        };
      },
    }),
  ],
});
