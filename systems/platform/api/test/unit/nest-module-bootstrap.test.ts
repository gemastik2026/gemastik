import { MODULE_METADATA } from "@nestjs/common/constants";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { ConfigModule } from "@nestjs/config";
import { validateConfig } from "../../src/config/configuration";
import { StorageModule } from "../../src/storage/storage.module";
import { StorageService } from "../../src/storage/storage.service";

describe("platform Nest module bootstrap", () => {
  it("mendeklarasikan metadata provider dan export pada modul standar", () => {
    expect(StorageModule.name).toBe("StorageModule");
    expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, StorageModule)).toEqual([StorageService]);
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, StorageModule)).toEqual([StorageService]);
  });
  it("resolves exported providers from a decorated module token", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          cache: true,
          load: [() => ({ app: validateConfig(process.env) })],
        }),
        StorageModule,
      ],
    }).compile();

    expect(StorageModule.name).toBe("StorageModule");
    expect(moduleRef.get(StorageService)).toBeInstanceOf(StorageService);
    await moduleRef.close();
  });
});
