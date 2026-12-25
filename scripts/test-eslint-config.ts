import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ESLint } from "eslint";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
import reactPlugin from "eslint-plugin-react";

const nextVitalsConfigs: unknown = nextVitals;
const nextTypescriptConfigs: unknown = nextTypescript;
assert.ok(Array.isArray(nextVitalsConfigs) && nextVitalsConfigs.length > 0);
assert.ok(Array.isArray(nextTypescriptConfigs) && nextTypescriptConfigs.length > 0);
assert.ok(typeof reactPlugin.rules["jsx-key"] === "object");

const workspace = path.resolve(import.meta.dirname, "../systems/platform/api");
const probe = path.join(workspace, "src", "__eslint_probe__.ts");
const moduleProbe = path.join(workspace, "src", "__eslint_probe__.module.ts");

async function lint(file: string, code: string, relative: string) {
  writeFileSync(file, code, "utf8");
  const eslint = new ESLint({ cwd: workspace });
  const [result] = await eslint.lintFiles([relative]);
  assert.ok(result);
  return result.messages;
}

try {
  const valid = await lint(
    moduleProbe,
    'import { Module } from "@nestjs/common";\n@Module({})\nexport class GoodModule {}\n',
    "src/__eslint_probe__.module.ts",
  );
  assert.equal(
    valid.filter((message) => message.ruleId === "@typescript-eslint/no-extraneous-class").length,
    0,
    JSON.stringify(valid),
  );
  assert.equal(
    valid.filter((message) => message.ruleId === "local/require-nest-module-decorator").length,
    0,
    JSON.stringify(valid),
  );
  const invalidCases: Array<[string, boolean]> = [
    [
      'import { Module as Alias } from "@nestjs/common"; @Alias({}) export class GoodModule {}',
      false,
    ],
    [
      'import { Module } from "@nestjs/common"; const obj = { Module }; @obj.Module({}) export class WrongModule {}',
      true,
    ],
    [
      'import { Module } from "@nestjs/common"; function factory(Module: Function) { @Module({}) class Shadowed {} return Shadowed; }',
      true,
    ],
  ];
  for (const [code, invalid] of invalidCases) {
    const messages = await lint(moduleProbe, code, "src/__eslint_probe__.module.ts");
    assert.equal(
      messages.some((message) => message.fatal),
      false,
      JSON.stringify(messages),
    );
    assert.equal(
      messages.some((message) => message.ruleId === "local/require-nest-module-decorator"),
      invalid,
      JSON.stringify(messages),
    );
  }
  const plain = await lint(
    moduleProbe,
    "export class EmptyModule {}\n",
    "src/__eslint_probe__.module.ts",
  );
  assert.ok(
    plain.some((message) => message.ruleId === "local/require-nest-module-decorator"),
    JSON.stringify(plain),
  );
  const otherDecorator = await lint(
    moduleProbe,
    "function Other(): ClassDecorator { return () => undefined; }\n@Other()\nexport class OtherModule {}\n",
    "src/__eslint_probe__.module.ts",
  );
  assert.ok(
    otherDecorator.some((message) => message.ruleId === "local/require-nest-module-decorator"),
    JSON.stringify(otherDecorator),
  );
  const wrongImport = await lint(
    moduleProbe,
    'import { Module } from "../common/nest-module";\n@Module({})\nexport class WrongModule {}\n',
    "src/__eslint_probe__.module.ts",
  );
  assert.ok(
    wrongImport.some((message) => message.ruleId === "local/require-nest-module-decorator"),
    JSON.stringify(wrongImport),
  );
  const nonModule = await lint(
    probe,
    "function Other(): ClassDecorator { return () => undefined; }\n@Other()\nexport class PlainClass {}\n",
    "src/__eslint_probe__.ts",
  );
  assert.ok(
    nonModule.some((message) => message.ruleId === "@typescript-eslint/no-extraneous-class"),
    JSON.stringify(nonModule),
  );

  const webWorkspace = path.resolve(import.meta.dirname, "../systems/platform/web");
  const webEslint = new ESLint({ cwd: webWorkspace });
  const webConfig = await webEslint.calculateConfigForFile("app/page.tsx");
  const severity = (rule: string): unknown => {
    const value = webConfig?.rules?.[rule];
    return Array.isArray(value) ? value[0] : value;
  };
  assert.equal(severity("react/jsx-key"), 2);
  assert.equal(severity("react-hooks/rules-of-hooks"), 2);
  assert.equal(severity("import/no-anonymous-default-export"), 1);
  assert.equal(severity("jsx-a11y/alt-text"), 1);
  assert.equal(severity("@next/next/no-img-element"), 1);
  console.log(
    "Konfigurasi ESLint NestJS menolak kelas kosong biasa dan dekorator lain; konfigurasi Next memuat aturan React, impor, aksesibilitas, dan Next",
  );
} finally {
  rmSync(probe, { force: true });
  rmSync(moduleProbe, { force: true });
}
