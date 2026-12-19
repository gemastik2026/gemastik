import { defineModule } from "../common/nest-module";
import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import type { AppConfig } from "../config/configuration";
import { sqlitePath } from "../config/configuration";
import { entities } from "./data-source";
import { migrations } from "./migrations/migrations";

export const DatabaseModule = defineModule("DatabaseModule", {
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const config = configService.getOrThrow<AppConfig>("app");
        return {
          type: "better-sqlite3" as const,
          database: sqlitePath(config.DUKCAPIL_DATABASE_URL),
          entities,
          migrations,
          migrationsTableName: "dukcapil_migrations",
          migrationsRun: true,
          synchronize: false,
          logging: false,
          prepareDatabase: (database: { pragma: (value: string) => unknown }) => {
            database.pragma("journal_mode = WAL");
            database.pragma("foreign_keys = ON");
          },
        };
      },
    }),
  ],
});
