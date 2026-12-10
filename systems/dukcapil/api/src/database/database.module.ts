import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import type { AppConfig } from "../config/configuration";
import { sqlitePath } from "../config/configuration";
import { entities } from "./data-source";
import { migrations } from "./migrations/migrations";

@Module({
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
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class DatabaseModule {}
