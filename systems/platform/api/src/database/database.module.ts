import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { defineModule } from "../common/nest-module";
import type { AppConfig } from "../config/configuration";

export const DatabaseModule = defineModule("DatabaseModule", {
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const config = configService.getOrThrow<AppConfig>("app");
        return {
          type: "postgres" as const,
          url: config.DATABASE_URL,
          ssl: config.DATABASE_SSL ? { rejectUnauthorized: false } : false,
          extra: { max: config.DATABASE_POOL_MAX },
          entities: [],
          synchronize: false,
          migrationsRun: false,
          logging: false,
        };
      },
    }),
  ],
});
