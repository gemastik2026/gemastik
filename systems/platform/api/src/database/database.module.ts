import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import type { AppConfig } from "../config/configuration";

@Module({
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
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class DatabaseModule {}
