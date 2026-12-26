import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import postcss from "postcss";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import * as RouteHelpers from "@/components/RouteHelpers";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TableHead, TableHeader } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

type JsxElementNode = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
type ClassTarget = {
  scope: string | undefined;
  className: string | undefined;
  hasClassNameAttribute: boolean;
};

const DARK_VARIANT = /(^|:)dark:/;
const SPACE_UTILITY = /(^|:)space-[xy]-/;

function read(relativePath: string) {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

function readCssVariables(relativePath: string): Map<string, string> {
  const variables = new Map<string, string>();
  postcss.parse(read(relativePath)).walkDecls((declaration) => {
    if (!declaration.prop.startsWith("--")) return;
    variables.set(declaration.prop, declaration.value.trim().replace(/\s+/g, " "));
  });
  return variables;
}

function parseTsx(relativePath: string): ts.SourceFile {
  const filePath = path.join(process.cwd(), relativePath);
  return ts.createSourceFile(
    filePath,
    readFileSync(filePath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
}

function jsxElements(node: ts.Node): JsxElementNode[] {
  const elements: JsxElementNode[] = [];
  const visit = (current: ts.Node): void => {
    if (ts.isJsxOpeningElement(current) || ts.isJsxSelfClosingElement(current)) {
      elements.push(current);
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return elements;
}

function findJsxAttribute(element: JsxElementNode, name: string): ts.JsxAttribute | undefined {
  for (const property of element.attributes.properties) {
    if (
      ts.isJsxAttribute(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === name
    ) {
      return property;
    }
  }
  return undefined;
}

function jsxStringAttribute(element: JsxElementNode, name: string): string | undefined {
  const attribute = findJsxAttribute(element, name);
  if (!attribute?.initializer) return undefined;
  if (ts.isStringLiteral(attribute.initializer)) return attribute.initializer.text;
  if (!ts.isJsxExpression(attribute.initializer)) return undefined;
  const expression = attribute.initializer.expression;
  if (!expression) return undefined;
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    return expression.text;
  }
  return undefined;
}

function jsxTagName(element: JsxElementNode): string | undefined {
  return ts.isIdentifier(element.tagName) ? element.tagName.text : undefined;
}

function containingFunctionName(node: ts.Node): string | undefined {
  let current = node.parent;
  while (!ts.isSourceFile(current)) {
    if (ts.isFunctionDeclaration(current) && current.name) return current.name.text;
    if (ts.isMethodDeclaration(current) && ts.isIdentifier(current.name)) return current.name.text;
    if (ts.isFunctionExpression(current) && current.name) return current.name.text;
    if (
      (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) &&
      ts.isVariableDeclaration(current.parent) &&
      ts.isIdentifier(current.parent.name)
    ) {
      return current.parent.name.text;
    }
    current = current.parent;
  }
  return undefined;
}

function jsxClassTargets(source: ts.SourceFile, tagName: string): ClassTarget[] {
  return jsxElements(source)
    .filter((element) => jsxTagName(element) === tagName)
    .map((element) => ({
      scope: containingFunctionName(element),
      className: jsxStringAttribute(element, "className"),
      hasClassNameAttribute: findJsxAttribute(element, "className") !== undefined,
    }));
}

function tokenizeClasses(className: string): string[] {
  return className.split(/\s+/).filter(Boolean);
}

function elementClassTokens(element: Element): string[] {
  return Array.from(element.classList);
}

function requireElement(root: ParentNode, selector: string): HTMLElement {
  const element = root.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`Elemen ${selector} tidak ditemukan`);
  return element;
}

function darkVariantClasses(container: ParentNode): string[] {
  return Array.from(container.querySelectorAll("[class]")).flatMap((element) =>
    elementClassTokens(element).filter((token) => DARK_VARIANT.test(token)),
  );
}

function spaceUtilityClasses(container: ParentNode): string[] {
  return Array.from(container.querySelectorAll("[class]")).flatMap((element) =>
    elementClassTokens(element).filter((token) => SPACE_UTILITY.test(token)),
  );
}

function roundedTokensForTargets(
  targets: ClassTarget[],
  allowMetricException: boolean,
): { allowedMetricTargets: ClassTarget[]; unexpected: string[] } {
  const allowedMetricTargets = allowMetricException
    ? targets.filter((target) => target.scope === "DashboardMetricGrid")
    : [];
  const unexpected: string[] = [];
  for (const target of targets) {
    if (target.hasClassNameAttribute && target.className === undefined) {
      unexpected.push(`${target.scope ?? "unknown"}: nonliteral className`);
      continue;
    }
    const roundedTokens = tokenizeClasses(target.className ?? "").filter((token) =>
      /^rounded(?:-|$)/.test(token),
    );
    const allowed = allowedMetricTargets.includes(target);
    if (allowed) {
      if (roundedTokens.join(" ") !== "rounded-lg") {
        unexpected.push(`${target.scope ?? "unknown"}: ${roundedTokens.join(",") || "missing"}`);
      }
      continue;
    }
    if (roundedTokens.length > 0) {
      unexpected.push(`${target.scope ?? "unknown"}: ${roundedTokens.join(",")}`);
    }
  }
  return { allowedMetricTargets, unexpected };
}

describe("PPID design audit contracts", () => {
  it("maps control and surface radii through the shared theme tokens", () => {
    const tokens = readCssVariables("src/index.css");

    expect(tokens.get("--radius-md")).toBe("var(--radius)");
    expect(tokens.get("--radius-lg")).toBe("calc(var(--radius) * 2)");
    expect(tokens.get("--radius-xl")).toBe("calc(var(--radius) * 2)");
  });

  it("keeps PPID tonal colors distinct in semantic tokens", () => {
    const tokens = readCssVariables("src/index.css");

    expect(tokens.get("--background")).toBe("#f8f9fa");
    expect(tokens.get("--secondary")).toBe("#555f70");
    expect(tokens.get("--muted")).toBe("#edeeef");
    expect(tokens.get("--accent")).toBe("#d6e0f4");
    expect(tokens.get("--card")).toBe("#ffffff");
  });

  it("keeps active shadcn primitives light-only and gap-based", () => {
    const buttonVariantsList = [
      "default",
      "destructive",
      "outline",
      "secondary",
      "ghost",
      "link",
    ] as const;
    const buttonSizes = ["default", "sm", "lg", "icon", "icon-sm", "icon-lg"] as const;
    for (const variant of buttonVariantsList) {
      for (const size of buttonSizes) {
        expect(
          tokenizeClasses(buttonVariants({ variant, size })).filter((token) =>
            DARK_VARIANT.test(token),
          ),
          `button ${variant}/${size}`,
        ).toEqual([]);
      }
    }

    const primitiveRenders = [
      { label: "button", element: createElement(Button, null, "Simpan") },
      { label: "input", element: createElement(Input, { "aria-label": "Nama" }) },
      { label: "textarea", element: createElement(Textarea, { "aria-label": "Catatan" }) },
      {
        label: "checkbox",
        element: createElement(Checkbox, {
          "aria-label": "Setuju",
          checked: true,
          onCheckedChange: () => undefined,
        }),
      },
    ];
    for (const { label, element } of primitiveRenders) {
      const { container, unmount } = render(element);
      expect(darkVariantClasses(container), label).toEqual([]);
      unmount();
    }

    const { baseElement } = render(
      createElement(
        Dialog,
        { open: true },
        createElement(
          DialogContent,
          null,
          createElement(
            DialogHeader,
            null,
            createElement(DialogTitle, null, "Judul"),
            createElement(DialogDescription, null, "Deskripsi"),
          ),
          createElement(DialogFooter, null, "Aksi"),
        ),
      ),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(darkVariantClasses(baseElement)).toEqual([]);
    expect(spaceUtilityClasses(baseElement)).toEqual([]);
    const dialogHeader = screen.getByRole("heading", { name: "Judul" }).parentElement;
    if (!dialogHeader) throw new Error("DialogHeader tidak ditemukan");
    expect(elementClassTokens(dialogHeader)).toContain("gap-1.5");
    expect(elementClassTokens(screen.getByText("Aksi"))).toContain("gap-2");
  });

  it("removes the dead not-found helper and page-level card radius overrides", () => {
    const loginPage = parseTsx("src/pages/loginPage.tsx");
    const dashboard = parseTsx("src/pages/admin/AdminDashboardPage.tsx");

    expect(RouteHelpers).not.toHaveProperty("NotFoundPage");
    expect(RouteHelpers.LegacyApplicationDetailRedirect).toBeTypeOf("function");

    const loginCards = jsxClassTargets(loginPage, "Card");
    const dashboardCards = jsxClassTargets(dashboard, "Card");
    expect(loginCards.length).toBeGreaterThan(0);
    expect(dashboardCards.length).toBeGreaterThanOrEqual(5);
    const dashboardScopes = new Set(dashboardCards.map((card) => card.scope));
    expect(dashboardScopes.has("DashboardMetricGrid")).toBe(true);
    expect(dashboardScopes.has("PerformanceSection")).toBe(true);
    expect(dashboardScopes.has("AdminDashboardPage")).toBe(true);

    const loginAudit = roundedTokensForTargets(loginCards, false);
    const dashboardAudit = roundedTokensForTargets(dashboardCards, true);
    expect(loginAudit.unexpected).toEqual([]);
    expect(dashboardAudit.unexpected).toEqual([]);
    expect(dashboardAudit.allowedMetricTargets).toHaveLength(1);

    const ticketBadge = jsxClassTargets(dashboard, "Badge")
      .filter((target) => target.className !== undefined)
      .map((target) => tokenizeClasses(target.className ?? ""))
      .find((tokens) => tokens.includes("font-mono"));
    expect(ticketBadge).toBeDefined();
    expect(ticketBadge).toEqual(
      expect.arrayContaining(["rounded-full", "px-2.5", "py-1", "font-mono"]),
    );
    expect(ticketBadge).not.toContain("rounded-md");
  });

  it("contracts async dashboard feedback, collection headers, and light toaster", () => {
    const dashboard = parseTsx("src/pages/admin/AdminDashboardPage.tsx");

    const hasPoliteStatus = jsxElements(dashboard).some(
      (element) =>
        jsxStringAttribute(element, "role") === "status" &&
        jsxStringAttribute(element, "aria-live") === "polite",
    );
    expect(hasPoliteStatus).toBe(true);

    let activityTable: ts.FunctionDeclaration | undefined;
    const visitDashboard = (node: ts.Node): void => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === "ActivityAccessibleTable") {
        activityTable = node;
      }
      ts.forEachChild(node, visitDashboard);
    };
    visitDashboard(dashboard);
    expect(activityTable).toBeDefined();
    const tableElements = activityTable ? jsxElements(activityTable) : [];
    expect(tableElements.some((element) => jsxTagName(element) === "table")).toBe(true);
    expect(tableElements.some((element) => jsxTagName(element) === "caption")).toBe(true);
    const tableHeaders = tableElements.filter((element) => jsxTagName(element) === "th");
    expect(tableHeaders.length).toBeGreaterThan(0);
    expect(tableHeaders.every((element) => jsxStringAttribute(element, "scope") === "col")).toBe(
      true,
    );

    const { container, unmount } = render(
      createElement(
        "table",
        null,
        createElement(
          TableHeader,
          null,
          createElement("tr", null, createElement(TableHead, null, "Tanggal")),
        ),
      ),
    );
    const tableHeader = requireElement(container, '[data-slot="table-header"]');
    const tableHead = requireElement(container, '[data-slot="table-head"]');
    expect(elementClassTokens(tableHeader)).toContain("bg-muted/50");
    expect(elementClassTokens(tableHead)).toEqual(
      expect.arrayContaining(["text-xs", "leading-4", "font-semibold"]),
    );
    unmount();

    const sonner = parseTsx("src/components/ui/sonner.tsx");
    const themeValues: string[] = [];
    const visitSonner = (node: ts.Node): void => {
      if (
        ts.isPropertyAssignment(node) &&
        ((ts.isIdentifier(node.name) && node.name.text === "theme") ||
          (ts.isStringLiteral(node.name) && node.name.text === "theme")) &&
        ts.isStringLiteral(node.initializer)
      ) {
        themeValues.push(node.initializer.text);
      }
      ts.forEachChild(node, visitSonner);
    };
    visitSonner(sonner);
    expect(themeValues).toEqual(["light"]);
  });
});
