import { defineModule } from "../common/nest-module";
import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AdminUserEntity } from "../applications/admin-user.entity";
import { ApplicationEventEntity } from "../applications/application-event.entity";
import { ApplicationEntity } from "../applications/application.entity";
import type { AppConfig } from "../config/configuration";
import { migrations } from "./data-source";

export const DatabaseModule = defineModule("DatabaseModule", {
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const config = configService.getOrThrow<AppConfig>("app");
        return {
          type: "better-sqlite3" as const,
          database: config.databaseUrl,
          entities: [ApplicationEntity, ApplicationEventEntity, AdminUserEntity],
          migrations,
          migrationsTableName: "dpmptsp_migrations",
          migrationsRun: true,
          migrationsTransactionMode: "each" as const,
          synchronize: false,
          logging: false,
        };
      },
    }),
  ],
});
