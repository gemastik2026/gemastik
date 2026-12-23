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
        return new LightRagClient({
          baseUrl: (config.LIGHTRAG_ADAPTER_URL ?? "http://127.0.0.1:1").replace(/\/+$/, ""),
          token: config.LIGHTRAG_SERVICE_TOKEN ?? "",
          signingSecret: config.LIGHTRAG_SIGNING_SECRET ?? "",
          timeoutMs: config.LIGHTRAG_QUERY_TIMEOUT_MS,
        });
      },
    },
  ],
  exports: [LIGHTRAG_CLIENT],
})
export class LightRagModule {}
