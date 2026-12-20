import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function readGlobalStyles() {
  return fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
}

function getRuleDeclarations(stylesheet: string, selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return stylesheet.match(new RegExp(`${escapedSelector}\\s*\\{([^}]*)\\}`))?.[1];
}

describe("Next.js project contract", () => {
  it("keeps active platform model configuration on Gemma vision", () => {
    const repositoryRoot = path.resolve(process.cwd(), "../../..");
    const activeModelFiles = [
      ".env.example",
      "systems/platform/.env.example",
      "systems/platform/compose.yml",
      "systems/platform/compose.dev.yml",
      "systems/platform/web/tests/contract/ollama.test.ts",
    ];

    for (const relativePath of activeModelFiles) {
      const file = path.join(repositoryRoot, relativePath);
      expect(fs.existsSync(file), relativePath).toBe(true);
      expect(fs.readFileSync(file, "utf8"), relativePath).not.toContain("qwen3:14b");
    }
  });

  it("provides the public identity assets", () => {
    const root = process.cwd();

    for (const file of [
      "public/images/pemkab-logo.png",
      "public/images/bojonegoro-landmarks.png",
      "public/images/bg-header-original.png",
      "public/images/gov-agent-mascot.png",
      "public/images/gov-agent-avatar.png",
    ]) {
      expect(fs.existsSync(path.join(root, file)), file).toBe(true);
    }
  });

  it("uses the verified original artwork for the landing hero", () => {
    const root = process.cwd();
    const assetPath = path.join(root, "public/images/bg-header-original.png");

    expect(fs.existsSync(assetPath), assetPath).toBe(true);

    const asset = fs.readFileSync(assetPath);
    const stylesheet = fs.readFileSync(path.join(root, "app/globals.css"), "utf8");

    expect(crypto.createHash("sha256").update(asset).digest("hex")).toBe(
      "eb36416f27a87a112642e301d5b5ad52c48ba33dbe62ab4f438a058a129b0f60",
    );
    expect(stylesheet).toContain('background-image: url("/images/bg-header-original.png");');
  });

  it("keeps the landing hero full viewport height with the artwork pinned to the bottom", () => {
    const stylesheet = readGlobalStyles();
    const declarations = getRuleDeclarations(stylesheet, ".official-hero");

    expect(declarations).toContain("min-height: 100dvh;");
    expect(declarations).toContain("background-position: center bottom;");
    expect(stylesheet).not.toMatch(/\.official-hero\s*\{[^}]*min-height:\s*\d+px/);
  });

  it("keeps the floating avatar independent from the full-body mascot", () => {
    const stylesheet = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");

    expect(stylesheet).toContain(".floating-agent__button .floating-agent__mascot");
    expect(stylesheet).not.toContain("floating-agent-mascot-float");
    expect(stylesheet).not.toContain("scale(1.6)");
  });

  it("keeps citizen styles while adding management tokens", () => {
    const stylesheet = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
    expect(stylesheet).toContain(".official-hero");
    expect(stylesheet).toContain("--management-brand: #1868db;");
    expect(stylesheet).toContain("--management-card-radius: 20px;");
  });

  it("loads Tailwind utilities without leaking Preflight into citizen pages", () => {
    const stylesheet = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");

    expect(stylesheet).toContain('@import "tailwindcss/theme.css" layer(theme);');
    expect(stylesheet).toContain('@import "tailwindcss/utilities.css" layer(utilities);');
    expect(stylesheet).not.toContain('@import "tailwindcss";');
    expect(stylesheet).not.toContain("tailwindcss/preflight.css");
    expect(stylesheet).toContain(".official-hero");
  });

  it("makes management tokens and base styles available to body portals only", () => {
    const stylesheet = readGlobalStyles();
    const portalTokenScope = stylesheet.match(
      /\.management-theme,\s*body:has\(\.management-theme\)\s*\{([^}]*)\}/,
    )?.[1];
    const conditionalBodyBase = getRuleDeclarations(stylesheet, "body:has(.management-theme)");
    const conditionalPortalBase = getRuleDeclarations(
      stylesheet,
      "body:has(.management-theme) > :where([data-base-ui-portal], [data-sonner-toaster])",
    );
    const conditionalDescendantBase = getRuleDeclarations(
      stylesheet,
      "body:has(.management-theme) *",
    );

    expect(portalTokenScope).toBeDefined();
    expect(portalTokenScope).toContain("--background:");
    expect(portalTokenScope).toContain("--popover:");
    expect(portalTokenScope).toContain("--sidebar:");
    expect(portalTokenScope).not.toContain("--management-canvas:");
    expect(portalTokenScope).not.toContain("min-height:");
    expect(conditionalBodyBase).toContain("color: var(--foreground);");
    expect(conditionalBodyBase).toContain("font-family: var(--font-inter), Inter, sans-serif;");
    expect(conditionalPortalBase).toContain("color: inherit;");
    expect(conditionalPortalBase).toContain("font-family: inherit;");
    expect(conditionalDescendantBase).toContain("@apply border-border outline-ring/50;");
  });

  it("conditionally applies management typography to Base UI and Sonner portals", () => {
    const stylesheet = readGlobalStyles();
    const bodySelector = "body:has(.management-theme)";
    const portalSelector =
      "body:has(.management-theme) > :where([data-base-ui-portal], [data-sonner-toaster])";
    const bodyBase = getRuleDeclarations(stylesheet, bodySelector);
    const portalBase = getRuleDeclarations(stylesheet, portalSelector);
    const style = document.createElement("style");
    style.textContent = `
      [data-sonner-toaster] {
        color: rgb(9, 9, 9);
        font-family: system-ui;
      }
      ${bodyBase ? `${bodySelector} {${bodyBase}}` : ""}
      ${portalBase ? `${portalSelector} {${portalBase}}` : ""}
    `;
    const basePortal = document.createElement("div");
    basePortal.dataset["baseUiPortal"] = "";
    const sonnerPortal = document.createElement("section");
    sonnerPortal.dataset["sonnerToaster"] = "";
    const managementShell = document.createElement("div");
    managementShell.className = "management-theme";
    document.head.append(style);
    document.body.append(basePortal, sonnerPortal);

    try {
      expect(getComputedStyle(basePortal).fontFamily).not.toContain("Inter");
      expect(getComputedStyle(sonnerPortal).fontFamily).toBe("system-ui");

      document.body.append(managementShell);

      expect(getComputedStyle(basePortal).fontFamily).toContain("Inter");
      expect(getComputedStyle(sonnerPortal).fontFamily).toContain("Inter");
      expect(getComputedStyle(basePortal).color).toBe("var(--foreground)");
      expect(getComputedStyle(sonnerPortal).color).toBe("var(--foreground)");

      managementShell.remove();
      expect(getComputedStyle(sonnerPortal).fontFamily).toBe("system-ui");
      expect(getComputedStyle(sonnerPortal).color).toBe("rgb(9, 9, 9)");
    } finally {
      managementShell.remove();
      basePortal.remove();
      sonnerPortal.remove();
      style.remove();
    }
  });

  it("defines conditional management resets for lists, tables, and forms", () => {
    const stylesheet = readGlobalStyles();
    const listReset = getRuleDeclarations(
      stylesheet,
      "body:has(.management-theme) :where(ol, ul, menu)",
    );
    const tableReset = getRuleDeclarations(stylesheet, "body:has(.management-theme) :where(table)");
    const formReset = getRuleDeclarations(
      stylesheet,
      "body:has(.management-theme) :where(button, input, select, optgroup, textarea)",
    );

    expect(stylesheet).toContain("body:has(.management-theme) *::before");
    expect(stylesheet).toContain("box-sizing: border-box;");
    expect(stylesheet).toContain("border: 0 solid;");
    expect(listReset).toContain("margin: 0;");
    expect(listReset).toContain("padding: 0;");
    expect(listReset).toContain("list-style-type: none;");
    expect(tableReset).toContain("border-collapse: collapse;");
    expect(tableReset).toContain("border-color: inherit;");
    expect(formReset).toContain("margin: 0;");
    expect(formReset).toContain("padding: 0;");
    expect(formReset).toContain("font: inherit;");
    expect(formReset).toContain("background-color: transparent;");
  });

  it("activates primitive resets only while a management shell is mounted", () => {
    const stylesheet = readGlobalStyles();
    const selectors = [
      "body:has(.management-theme) :where(ol, ul, menu)",
      "body:has(.management-theme) :where(table)",
      "body:has(.management-theme) :where(button, input, select, optgroup, textarea)",
    ];
    const style = document.createElement("style");
    style.textContent = selectors
      .map((selector) => {
        const declarations = getRuleDeclarations(stylesheet, selector);
        return declarations ? `${selector} {${declarations}}` : "";
      })
      .join("\n");
    const fixture = document.createElement("section");
    fixture.innerHTML = `
      <ul data-testid="reset-list"><li>Instansi</li></ul>
      <table data-testid="reset-table"><tbody><tr><td>Aktif</td></tr></tbody></table>
      <input data-testid="reset-input" />
    `;
    const managementShell = document.createElement("div");
    managementShell.className = "management-theme";
    document.head.append(style);
    document.body.append(fixture);

    const list = fixture.querySelector("ul");
    const table = fixture.querySelector("table");
    const input = fixture.querySelector("input");
    expect(list).not.toBeNull();
    expect(table).not.toBeNull();
    expect(input).not.toBeNull();

    try {
      expect(getComputedStyle(requireElement(list)).listStyleType).toBe("disc");
      expect(getComputedStyle(requireElement(table)).borderCollapse).toBe("separate");
      expect(getComputedStyle(requireElement(input)).borderRadius).toBe("");

      document.body.append(managementShell);

      expect(getComputedStyle(requireElement(list)).listStyleType).toBe("none");
      expect(getComputedStyle(requireElement(table)).borderCollapse).toBe("collapse");
      expect(getComputedStyle(requireElement(input)).borderRadius).toBe("0px");

      managementShell.remove();
      expect(getComputedStyle(requireElement(list)).listStyleType).toBe("disc");
      expect(getComputedStyle(requireElement(table)).borderCollapse).toBe("separate");
    } finally {
      managementShell.remove();
      fixture.remove();
      style.remove();
    }
  });
});

it("applies the Atlassian workspace tokens without changing the platform console", () => {
  const stylesheet = readGlobalStyles();
  const workspacePortalScope = stylesheet.match(
    /\.management-theme--workspace,\s*body:has\(\.management-theme--workspace\)\s*\{([^}]*)\}/,
  )?.[1];
  const workspaceTokens = getRuleDeclarations(stylesheet, ".management-theme--workspace");

  expect(workspacePortalScope).toBeDefined();
  expect(workspacePortalScope).toContain("--background: #ffffff;");
  expect(workspacePortalScope).toContain("--foreground: #101214;");
  expect(workspacePortalScope).toContain("--primary: #1868db;");
  expect(workspacePortalScope).toContain("--border: #dddee1;");
  expect(workspacePortalScope).toContain("--input: #b7b9be;");
  expect(workspacePortalScope).toContain("--muted-foreground: #505258;");

  expect(workspaceTokens).toContain("--management-brand: #1868db;");
  expect(workspaceTokens).toContain("--management-brand-hover: #1558bc;");
  expect(workspaceTokens).toContain("--management-canvas: #ffffff;");
  expect(workspaceTokens).toContain("--management-hairline: #dddee1;");
  expect(workspaceTokens).toContain("--management-input: #b7b9be;");
  expect(workspaceTokens).toContain("--management-card-radius: 20px;");
  expect(workspaceTokens).toContain("--management-control-radius: 3px;");
  expect(workspaceTokens).toContain("--management-card-gap: 24px;");
  expect(workspaceTokens).toContain("--management-content-padding: 32px;");
  expect(workspaceTokens).toContain('"Charlie Display"');
  expect(workspaceTokens).toContain('"Charlie Text"');

  expect(stylesheet).toContain(".management-theme--workspace .management-tab");
  expect(stylesheet).toContain(".management-theme--workspace .management-tab--selected");
  expect(stylesheet).toContain("border-radius: 10000px;");
  expect(stylesheet).toContain("min-height: 72px;");
  expect(stylesheet).toContain("font-size: 32px;");
  expect(stylesheet).not.toContain("#010102");
  expect(stylesheet).not.toContain("#5e6ad2");
});

it("uses Atlassian blue underline tabs instead of dark ink pills in the workspace", () => {
  const stylesheet = readGlobalStyles();
  const selectedTab = stylesheet.match(
    /\.management-theme--workspace \.management-tab--selected,\s*\.management-theme--workspace \.management-tab\[aria-current="page"\]\s*\{([^}]*)\}/,
  )?.[1];

  expect(selectedTab).toBeDefined();
  expect(selectedTab).toContain("color: var(--management-brand);");
  expect(selectedTab).toContain("background: transparent;");
  expect(stylesheet).toContain(".management-theme--workspace .management-tab--selected::after");
  expect(stylesheet).toContain('.management-theme--workspace [data-slot="tabs-trigger"]::after');
});

it("locks the complete management semantic token and geometry contract", () => {
  const stylesheet = readGlobalStyles();
  for (const declaration of [
    "--management-brand: #1868db;",
    "--management-brand-hover: #1558bc;",
    "--management-brand-boldest: #1c2b42;",
    "--management-ink: #101214;",
    "--management-ink-subtle: #505258;",
    "--management-ink-subtlest: #63666b;",
    "--management-canvas: #ffffff;",
    "--management-hairline: #dddee1;",
    "--management-input: #b7b9be;",
    "--management-selected: #e9f2fe;",
    "--management-success: #22a06b;",
    "--management-warning: #c75300;",
    "--management-danger: #ae2e24;",
    "--management-detail-width: 1168px;",
    "--management-card-radius: 20px;",
    "--management-control-radius: 4px;",
    "--management-section-rhythm: 64px;",
    "--management-card-gap: 24px;",
    "--management-content-padding: 32px;",
  ])
    expect(stylesheet).toContain(declaration);
  expect(stylesheet).toContain("@media (max-width: 767px)");
  expect(stylesheet).toContain("min-height: 44px;");
  expect(stylesheet).toContain("@media (prefers-reduced-motion: reduce)");
});

describe("platform database migrations", () => {
  it("keeps the TypeORM SQL baseline as the only executable schema source", () => {
    const apiRoot = path.join(process.cwd(), "..", "api");
    expect(fs.existsSync(path.join(apiRoot, "src/database/sql/0001-baseline.sql"))).toBe(true);
    expect(fs.existsSync(path.join(apiRoot, "src/database/migrations/migrations.ts"))).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), "supabase"))).toBe(false);
  });
});

describe("MCP Skill catalogue source contract", () => {
  it("provides the read-only catalogue pages", () => {
    const root = process.cwd();
    for (const file of [
      "app/(management)/platform/skills/page.tsx",
      "app/(management)/platform/skills/[skillId]/page.tsx",
      "app/(management)/workspace/[institutionSlug]/skills/page.tsx",
      "app/(management)/workspace/[institutionSlug]/skills/[skillId]/page.tsx",
      "components/mcp/skill-catalog.tsx",
      "components/mcp/skill-detail.tsx",
      "lib/mcp/catalog.ts",
    ]) {
      expect(fs.existsSync(path.join(root, file)), file).toBe(true);
    }
    expect(
      fs.existsSync(path.join(root, "app/(management)/workspace/[institutionSlug]/agent")),
    ).toBe(false);
  });
});

describe("Local Skill management retirement contract", () => {
  const root = process.cwd();

  it("removes the Skill editor, import/export helpers, and write actions", () => {
    for (const relative of [
      "app/(management)/platform/skills/actions.ts",
      "app/(management)/platform/skills/[skillId]/download",
      "app/(management)/platform/skills/[skillId]/files",
      "app/(management)/workspace/[institutionSlug]/skills/actions.ts",
      "app/(management)/workspace/[institutionSlug]/skills/studio-actions.ts",
      "app/(management)/workspace/[institutionSlug]/skills/[skillId]/download",
      "app/(management)/workspace/[institutionSlug]/skills/[skillId]/files",
      "components/skill-studio",
      "components/agents/skill-collection.tsx",
      "lib/skills",
      "app/(management)/platform/skills/creator",
      "app/(management)/workspace/[institutionSlug]/skills/creator",
      "app/api/skill-creator",
      "components/skill-creator",
      "lib/skill-creator",
      "creator-runtime",
      "scripts/verify-skill-creator.mjs",
    ]) {
      expect(fs.existsSync(path.join(root, relative)), relative).toBe(false);
    }
  });

  it("redirects the old create route to the catalogue", () => {
    const source = fs.readFileSync(
      path.join(root, "app/(management)/platform/skills/new/page.tsx"),
      "utf8",
    );
    expect(source).toContain('redirect("/platform/skills")');
  });
});

describe("Firecrawl AI-server documentation contract", () => {
  it("documents the AI-plane Compose file, tunnel URL, and direct outbound mode", () => {
    const rootReadme = fs.readFileSync(path.resolve(process.cwd(), "../../../README.md"), "utf8");
    const platformReadme = fs.readFileSync(path.resolve(process.cwd(), "../README.md"), "utf8");

    expect(rootReadme).toContain("systems/ai-plane/compose.firecrawl.yml");
    expect(platformReadme).toContain("http://host.docker.internal:13002");
    expect(platformReadme).toContain("direct outbound");
    expect(`${rootReadme}\n${platformReadme}`).not.toContain("firecrawl-egress-proxy");
  });
});

function requireElement(value: Element | null): Element {
  if (value === null) throw new Error("Elemen tidak tersedia");
  return value;
}
