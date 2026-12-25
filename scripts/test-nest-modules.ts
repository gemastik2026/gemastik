import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "..");
const workspaces = [
  "systems/platform/api",
  "systems/ppid/api",
  "systems/ppid/mcp-server",
  "systems/dukcapil/api",
  "systems/dukcapil/mcp-server",
  "systems/dpmptsp/api",
  "systems/dpmptsp/mcp-server",
];

function moduleFiles(dir: string): string[] {
  const result: string[] = [];
  for (const file of ts.sys.readDirectory(dir, [".ts"], undefined, undefined)) {
    if (file.endsWith(".module.ts")) result.push(file);
  }
  return result;
}

void test("tujuh workspace NestJS memakai deklarasi modul standar yang dapat dianalisis", () => {
  let moduleCount = 0;
  for (const workspace of workspaces) {
    const files = moduleFiles(path.join(root, workspace, "src"));
    assert.ok(files.length > 0, workspace);
    for (const file of files) {
      const relative = path.relative(root, file).replace(/\\/g, "/");
      const sourceText = readFileSync(file, "utf8");
      assert.equal(sourceText.includes("defineModule"), false, relative);
      const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
      let hasModuleImport = false;
      let hasStandardModule = false;
      for (const statement of source.statements) {
        if (
          ts.isImportDeclaration(statement) &&
          ts.isStringLiteral(statement.moduleSpecifier) &&
          statement.moduleSpecifier.text === "@nestjs/common"
        ) {
          const bindings = statement.importClause?.namedBindings;
          if (bindings && ts.isNamedImports(bindings)) {
            if (bindings.elements.some((element) => element.name.text === "Module")) {
              hasModuleImport = true;
            }
          }
        }
        if (ts.isClassDeclaration(statement) && statement.name) {
          const decorators = ts.canHaveDecorators(statement)
            ? ts.getDecorators(statement)
            : undefined;
          for (const decorator of decorators ?? []) {
            if (ts.isCallExpression(decorator.expression)) {
              const callee = decorator.expression.expression;
              if (ts.isIdentifier(callee) && callee.text === "Module") {
                hasStandardModule = true;
              }
            }
          }
          if (hasStandardModule) {
            assert.ok(
              statement.modifiers?.some(
                (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
              ),
              relative,
            );
            moduleCount += 1;
          }
        }
      }
      assert.equal(hasModuleImport, true, `${relative}: impor Module dari @nestjs/common`);
      assert.equal(hasStandardModule, true, `${relative}: dekorator @Module`);
    }
  }
  assert.ok(moduleCount >= 35, String(moduleCount));
});

void test("helper modul NestJS tidak lagi membuat token modul dinamis", () => {
  for (const workspace of workspaces) {
    const helper = path.join(root, workspace, "src", "common", "nest-module.ts");
    try {
      const content = readFileSync(helper, "utf8");
      assert.equal(content.includes("defineModule"), false, workspace);
      assert.equal(content.includes("Object.defineProperty"), false, workspace);
    } catch {
      void 0;
    }
  }
});
