import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { AppConfig } from "../config/configuration";
import { LightRagClient } from "./lightrag.client";

export const LIGHTRAG_CLIENT = Symbol("LIGHTRAG_CLIENT");

@Module({
  providers: [
    {
      provide: LIGHTRAG_CLIENT,
      inject: [ConfigService],
      useFactory: (configService: ConfigService): LightRagClient => {
        const config = configService.getOrThrow<AppConfig>("app");
        if (!config.LIGHTRAG_ADAPTER_URL || !config.LIGHTRAG_SERVICE_TOKEN) {
          throw new Error("LIGHTRAG_ADAPTER_URL and LIGHTRAG_SERVICE_TOKEN are required");
        }
        if (!config.LIGHTRAG_SIGNING_SECRET) {
          throw new Error("LIGHTRAG_SIGNING_SECRET is required");
        }
        return new LightRagClient({
          baseUrl: config.LIGHTRAG_ADAPTER_URL.replace(/\/+$/, ""),
          token: config.LIGHTRAG_SERVICE_TOKEN,
          signingSecret: config.LIGHTRAG_SIGNING_SECRET,
          timeoutMs: config.LIGHTRAG_QUERY_TIMEOUT_MS,
        });
      },
    },
  ],
  exports: [LIGHTRAG_CLIENT],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class LightRagModule {}
