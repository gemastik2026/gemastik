import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { databaseUrlFrom, type AppConfig } from "../config/configuration";
import { entities } from "./data-source";

@Module({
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
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class DatabaseModule {}
