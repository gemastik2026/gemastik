import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const TS_PATTERN = /\.(?:ts|tsx|mts|cts)$/i;

export interface AnyFinding {
  file: string;
  line: number;
  column: number;
  message: string;
  text: string;
}

export interface AnyCheckResult {
  files: number;
  findings: AnyFinding[];
  ok: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isObjectType(type: ts.Type): type is ts.ObjectType {
  return (type.flags & ts.TypeFlags.Object) !== 0;
}

function isTypeReference(type: ts.Type): type is ts.TypeReference {
  return isObjectType(type) && (type.objectFlags & ts.ObjectFlags.Reference) !== 0;
}

function memberTypeNode(member: ts.TypeElement): ts.TypeNode | undefined {
  if (
    ts.isPropertySignature(member) ||
    ts.isMethodSignature(member) ||
    ts.isGetAccessorDeclaration(member) ||
    ts.isSetAccessorDeclaration(member) ||
    ts.isCallSignatureDeclaration(member) ||
    ts.isConstructSignatureDeclaration(member) ||
    ts.isIndexSignatureDeclaration(member)
  ) {
    return member.type;
  }
  return undefined;
}

function git(root: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
}

function normalize(root: string, file: string): string {
  return path
    .resolve(file)
    .slice(path.resolve(root).length + 1)
    .replace(/\\/g, "/");
}

function trackedFiles(root: string): string[] {
  return git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((file) => file && TS_PATTERN.test(file) && existsSync(path.join(root, file)));
}

function parseJsonConfig(root: string, file: string): Record<string, unknown> {
  const raw = readFileSync(path.join(root, file), "utf8");
  const parsed = ts.parseConfigFileTextToJson(file, raw);
  const config: unknown = parsed.config;
  return isRecord(config) ? config : {};
}

function configOrder(file: string): number {
  const base = path.posix.basename(file);
  if (base === "tsconfig.json") return 0;
  if (base === "tsconfig.app.json" || base === "tsconfig.node.json") return 1;
  if (base === "tsconfig.build.json") return 4;
  return 2;
}

function parseConfig(root: string, config: string): ts.ParsedCommandLine | null {
  try {
    return (
      ts.getParsedCommandLineOfConfigFile(
        path.resolve(root, config),
        {},
        {
          ...ts.sys,
          onUnRecoverableConfigFileDiagnostic() {},
        },
      ) ?? null
    );
  } catch {
    return null;
  }
}

function makeFallbackProgram(root: string, files: string[]): ts.Program {
  const baseConfig = existsSync(path.join(root, "tsconfig.base.json"))
    ? parseJsonConfig(root, "tsconfig.base.json")
    : {};
  const rawCompilerOptions = baseConfig["compilerOptions"];
  const baseCompilerOptions: Record<string, unknown> = isRecord(rawCompilerOptions)
    ? rawCompilerOptions
    : {};
  const options = ts.convertCompilerOptionsFromJson(
    {
      ...baseCompilerOptions,
      noEmit: true,
      module: "esnext",
      moduleResolution: "bundler",
      target: "es2022",
      lib: ["es2022", "dom", "dom.iterable"],
      jsx: "react-jsx",
      allowJs: false,
      resolveJsonModule: true,
      esModuleInterop: true,
      skipLibCheck: false,
      allowImportingTsExtensions: true,
      types: ["node"],
    },
    root,
  ).options;
  return ts.createProgram({
    rootNames: files.map((file) => path.resolve(root, file)),
    options,
  });
}

export function checkRepositoryForAny(root = process.cwd()): AnyCheckResult {
  const files = trackedFiles(root);
  const tracked = new Set(files);
  const findings: AnyFinding[] = [];
  const seenFindings = new Set<string>();
  const checked = new Set<string>();

  const report = (node: ts.Node, sourceFile: ts.SourceFile, message: string): void => {
    const relative = normalize(root, sourceFile.fileName);
    const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    const relativeLine = String(pos.line + 1);
    const relativeColumn = String(pos.character + 1);
    const key = `${relative}:${relativeLine}:${relativeColumn}:${message}`;
    if (seenFindings.has(key)) return;
    seenFindings.add(key);
    findings.push({
      file: relative,
      line: pos.line + 1,
      column: pos.character + 1,
      message,
      text: node.getText(sourceFile).slice(0, 160),
    });
  };

  const inspectProgram = (program: ts.Program): void => {
    const checker = program.getTypeChecker();
    const inspectType = (
      type: ts.Type | undefined,
      node: ts.Node,
      sourceFile: ts.SourceFile,
      location: ts.Node | undefined,
      seen: Set<ts.Type> = new Set(),
    ): void => {
      if (!type) return;
      if (type.flags & ts.TypeFlags.Any) {
        report(location ?? node, sourceFile, "Tipe any pada nilai atau kontrak repo");
        return;
      }
      if (seen.has(type)) return;
      seen.add(type);
      const symbol = type.getSymbol();
      const declarations = symbol?.getDeclarations() ?? [];
      const repoDeclared = declarations.some((declaration) =>
        tracked.has(normalize(root, declaration.getSourceFile().fileName)),
      );
      const external = declarations.length > 0 && !repoDeclared;
      if (isTypeReference(type)) {
        const reference = type;
        const parameters = reference.target.typeParameters ?? [];
        for (const [index, argument] of checker.getTypeArguments(reference).entries()) {
          const parameter = parameters[index];
          const vendorDefault =
            external && parameter ? checker.getDefaultFromTypeParameter(parameter) : undefined;
          if (vendorDefault === argument) continue;
          inspectType(argument, node, sourceFile, location, seen);
        }
      }
      if (external) return;
      if (type.isUnionOrIntersection()) {
        for (const part of type.types) {
          inspectType(part, node, sourceFile, location, seen);
        }
        return;
      }
      if (type.flags & ts.TypeFlags.TypeParameter) {
        const constraint = checker.getBaseConstraintOfType(type);
        if (constraint) inspectType(constraint, node, sourceFile, location, seen);
        return;
      }
      if (!isObjectType(type)) return;
      const anonymous = Boolean(type.objectFlags & ts.ObjectFlags.Anonymous);
      if (!anonymous) return;
      if (!repoDeclared && symbol && declarations.length > 0) return;
      for (const property of checker.getPropertiesOfType(type)) {
        const propertyDeclaration = property.valueDeclaration ?? property.declarations?.[0];
        if (
          propertyDeclaration &&
          !tracked.has(normalize(root, propertyDeclaration.getSourceFile().fileName))
        ) {
          continue;
        }
        const propertyType = checker.getTypeOfSymbolAtLocation(property, location ?? node);
        inspectType(propertyType, node, sourceFile, location, seen);
      }
      const callSignatures = type.getCallSignatures();
      for (const signature of callSignatures) {
        const signatureDeclaration = signature.getDeclaration();
        if (!tracked.has(normalize(root, signatureDeclaration.getSourceFile().fileName))) {
          continue;
        }
        inspectType(signature.getReturnType(), node, sourceFile, location, seen);
        for (const parameter of signature.getParameters()) {
          const parameterType = checker.getTypeOfSymbolAtLocation(parameter, location ?? node);
          inspectType(parameterType, node, sourceFile, location, seen);
        }
      }
    };
    for (const sourceFile of program.getSourceFiles()) {
      const relative = normalize(root, sourceFile.fileName);
      if (!tracked.has(relative) || checked.has(relative)) continue;
      checked.add(relative);
      const inspectedTypes = new Map<ts.Type, Set<number>>();
      const inspectOnce = (type: ts.Type | undefined, node: ts.Node, location?: ts.Node): void => {
        if (!type) return;
        const cacheKey = location?.pos ?? node.pos;
        let positions = inspectedTypes.get(type);
        if (!positions) {
          positions = new Set();
          inspectedTypes.set(type, positions);
        }
        if (positions.has(cacheKey)) return;
        positions.add(cacheKey);
        inspectType(type, node, sourceFile, location);
      };
      const visit = (node: ts.Node): void => {
        if (node.kind === ts.SyntaxKind.AnyKeyword) {
          report(node, sourceFile, "Sintaks any eksplisit tidak diizinkan");
          return;
        }
        if (ts.isVariableDeclaration(node)) {
          if (ts.isIdentifier(node.name)) {
            inspectOnce(checker.getTypeAtLocation(node.name), node);
          } else if (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) {
            for (const element of node.name.elements) {
              if (ts.isBindingElement(element) && ts.isIdentifier(element.name)) {
                inspectOnce(checker.getTypeAtLocation(element.name), element);
              }
            }
          }
        }
        if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.name.text !== "this") {
          inspectOnce(checker.getTypeAtLocation(node.name), node);
        }
        if (
          ts.isFunctionDeclaration(node) ||
          ts.isFunctionExpression(node) ||
          ts.isArrowFunction(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node)
        ) {
          const signature = checker.getSignatureFromDeclaration(node);
          if (signature) inspectOnce(signature.getReturnType(), node);
        }
        if (
          ts.isPropertyDeclaration(node) ||
          ts.isPropertySignature(node) ||
          ts.isMethodSignature(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isCallSignatureDeclaration(node) ||
          ts.isConstructSignatureDeclaration(node)
        ) {
          if (node.type) {
            inspectOnce(checker.getTypeFromTypeNode(node.type), node);
          } else if (
            (ts.isPropertyDeclaration(node) || ts.isPropertySignature(node)) &&
            ts.isIdentifier(node.name)
          ) {
            const symbol = checker.getSymbolAtLocation(node.name);
            if (symbol) inspectOnce(checker.getTypeOfSymbolAtLocation(symbol, node), node);
          }
        }
        if (ts.isTypeAliasDeclaration(node)) {
          inspectOnce(checker.getTypeFromTypeNode(node.type), node);
        }
        if (ts.isInterfaceDeclaration(node)) {
          for (const member of node.members) {
            const memberType = memberTypeNode(member);
            if (memberType) {
              inspectOnce(checker.getTypeFromTypeNode(memberType), member);
            }
          }
        }
        if (ts.isTypeAssertionExpression(node) || ts.isAsExpression(node)) {
          inspectOnce(checker.getTypeFromTypeNode(node.type), node);
        }
        if (
          (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
          node.typeArguments &&
          node.typeArguments.length > 0
        ) {
          for (const argument of node.typeArguments) {
            inspectOnce(checker.getTypeFromTypeNode(argument), argument);
          }
        }
        if (ts.isTypeReferenceNode(node)) {
          inspectOnce(checker.getTypeFromTypeNode(node), node);
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
  };

  const all = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((file) => file && existsSync(path.join(root, file)));
  const configFiles = all
    .filter((file) => /(?:^|\/)tsconfig[^/]*\.json$/.test(file))
    .sort((a, b) => configOrder(a) - configOrder(b) || a.localeCompare(b));
  for (const config of configFiles) {
    const parsed = parseConfig(root, config);
    if (!parsed || parsed.fileNames.length === 0) continue;
    const relevant = parsed.fileNames
      .map((file) => normalize(root, file))
      .filter((file) => tracked.has(file));
    if (relevant.length === 0) continue;
    if (relevant.every((file) => checked.has(file))) continue;
    const program = ts.createProgram({
      rootNames: parsed.fileNames.filter((file) => existsSync(file)),
      options: { ...parsed.options, noEmit: true },
    });
    inspectProgram(program);
  }
  const fallbackFiles = files.filter((file) => !checked.has(file));
  if (fallbackFiles.length > 0) {
    const program = makeFallbackProgram(root, fallbackFiles);
    inspectProgram(program);
  }
  return {
    files: files.length,
    findings,
    ok: findings.length === 0,
  };
}

function main(): void {
  const root = path.resolve(import.meta.dirname, "../..");
  const args = process.argv.slice(2);
  const result = checkRepositoryForAny(root);
  if (args.includes("--json")) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    for (const finding of result.findings) {
      console.error(
        `${finding.file}:${String(finding.line)}:${String(finding.column)} ${finding.message} -> ${finding.text}`,
      );
    }
    console.log(
      `${String(result.files)} file TypeScript diperiksa, ${String(result.findings.length)} temuan any.`,
    );
  }
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
