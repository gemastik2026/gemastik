import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { ConfigModule } from "@nestjs/config";
import { validateConfig } from "../../src/config/configuration";
import { StorageModule } from "../../src/storage/storage.module";
import { StorageService } from "../../src/storage/storage.service";
import { isConstructable } from "../../src/common/nest-module";

describe("platform Nest module bootstrap", () => {
  it("checks runtime constructability rather than just checking for a prototype", () => {
    expect(isConstructable(function token() {})).toBe(true);
    expect(isConstructable(() => undefined)).toBe(false);
    expect(
      isConstructable(function* generator() {
        yield 1;
      }),
    ).toBe(false);
    expect(isConstructable(null)).toBe(false);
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
