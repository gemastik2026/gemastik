import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function readGlobalStyles() {
  return fs.readFileSync(
    path.join(process.cwd(), "app/globals.css"),
    "utf8",
  );
}

function getRuleDeclarations(stylesheet: string, selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return stylesheet.match(
    new RegExp(`${escapedSelector}\\s*\\{([^}]*)\\}`),
  )?.[1];
}

describe("Next.js project contract", () => {
  it("keeps active platform model configuration on Gemma vision", () => {
    const repositoryRoot = path.resolve(process.cwd(), "../../..");
    const activeModelFiles = [
      ".env.example",
      "systems/platform/.env.example",
      "systems/platform/compose.yml",
      "systems/platform/compose.dev.yml",
      "scripts/verify-compose-paths.mjs",
      "systems/platform/web/playwright.config.ts",
      "systems/platform/web/tests/contract/ollama.test.ts",
      "systems/platform/web/tests/e2e/helpers/creator-model-server.ts",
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
    expect(stylesheet).toContain(
      'background-image: url("/images/bg-header-original.png");',
    );
  });

  it("keeps the floating avatar independent from the full-body mascot", () => {
    const stylesheet = fs.readFileSync(
      path.join(process.cwd(), "app/globals.css"),
      "utf8",
    );

    expect(stylesheet).toContain(
      ".floating-agent__button .floating-agent__mascot",
    );
    expect(stylesheet).not.toContain("floating-agent-mascot-float");
    expect(stylesheet).not.toContain("scale(1.6)");
  });

  it("keeps citizen styles while adding management tokens", () => {
    const stylesheet = fs.readFileSync(
      path.join(process.cwd(), "app/globals.css"),
      "utf8",
    );
    expect(stylesheet).toContain(".official-hero");
    expect(stylesheet).toContain("--management-brand: #1868db;");
    expect(stylesheet).toContain("--management-card-radius: 20px;");
  });

  it("loads Tailwind utilities without leaking Preflight into citizen pages", () => {
    const stylesheet = fs.readFileSync(
      path.join(process.cwd(), "app/globals.css"),
      "utf8",
    );

    expect(stylesheet).toContain(
      '@import "tailwindcss/theme.css" layer(theme);',
    );
    expect(stylesheet).toContain(
      '@import "tailwindcss/utilities.css" layer(utilities);',
    );
    expect(stylesheet).not.toContain('@import "tailwindcss";');
    expect(stylesheet).not.toContain("tailwindcss/preflight.css");
    expect(stylesheet).toContain(".official-hero");
  });

  it("makes management tokens and base styles available to body portals only", () => {
    const stylesheet = readGlobalStyles();
    const portalTokenScope = stylesheet.match(
      /\.management-theme,\s*body:has\(\.management-theme\)\s*\{([^}]*)\}/,
    )?.[1];
    const conditionalBodyBase = getRuleDeclarations(
      stylesheet,
      "body:has(.management-theme)",
    );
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
    expect(conditionalBodyBase).toContain(
      "font-family: var(--font-inter), Inter, sans-serif;",
    );
    expect(conditionalPortalBase).toContain("color: inherit;");
    expect(conditionalPortalBase).toContain("font-family: inherit;");
    expect(conditionalDescendantBase).toContain(
      "@apply border-border outline-ring/50;",
    );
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
    basePortal.dataset.baseUiPortal = "";
    const sonnerPortal = document.createElement("section");
    sonnerPortal.dataset.sonnerToaster = "";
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
    const tableReset = getRuleDeclarations(
      stylesheet,
      "body:has(.management-theme) :where(table)",
    );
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
      expect(getComputedStyle(list!).listStyleType).toBe("disc");
      expect(getComputedStyle(table!).borderCollapse).toBe("separate");
      expect(getComputedStyle(input!).borderRadius).toBe("");

      document.body.append(managementShell);

      expect(getComputedStyle(list!).listStyleType).toBe("none");
      expect(getComputedStyle(table!).borderCollapse).toBe("collapse");
      expect(getComputedStyle(input!).borderRadius).toBe("0px");

      managementShell.remove();
      expect(getComputedStyle(list!).listStyleType).toBe("disc");
      expect(getComputedStyle(table!).borderCollapse).toBe("separate");
    } finally {
      managementShell.remove();
      fixture.remove();
      style.remove();
    }
  });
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
  ]) expect(stylesheet).toContain(declaration);
  expect(stylesheet).toContain("@media (max-width: 767px)");
  expect(stylesheet).toContain("min-height: 44px;");
  expect(stylesheet).toContain("@media (prefers-reduced-motion: reduce)");
});

describe("supabase config", () => {
  it("every seed sql_paths file exists when seed is enabled", () => {
    const configPath = path.join(process.cwd(), "supabase/config.toml");
    const config = fs.readFileSync(configPath, "utf8");
    const lines = config.split("\n");

    let inSeedSection = false;
    let seedEnabled = false;
    const sqlPaths: string[] = [];

    for (const line of lines) {
      if (line.startsWith("[db.seed]")) {
        inSeedSection = true;
        continue;
      }
      if (inSeedSection && line.startsWith("[") && !line.startsWith("[db.seed]")) {
        inSeedSection = false;
      }
      if (inSeedSection) {
        const enabledMatch = line.match(/enabled\s*=\s*true/);
        if (enabledMatch) {
          seedEnabled = true;
        }
        const pathsMatch = line.match(/sql_paths\s*=\s*\[(.*)\]/);
        if (pathsMatch) {
          const parsed = pathsMatch[1].split(",").map((p) =>
            p.trim().replace(/['"]/g, ""),
          );
          sqlPaths.push(...parsed);
        }
      }
    }

    if (!seedEnabled) {
      return;
    }

    for (const sqlPath of sqlPaths) {
      if (sqlPath) {
        const fullPath = path.join(process.cwd(), "supabase", sqlPath);
        expect(fs.existsSync(fullPath), `Seed file not found: ${fullPath}`).toBe(true);
      }
    }
  });
});

describe("Agent Skill Studio source contract", () => {
  it("provides the Skill Studio pages", () => {
    const root = process.cwd();
    for (const file of [
      "app/(management)/workspace/[institutionSlug]/skills/new/page.tsx",
      "app/(management)/workspace/[institutionSlug]/skills/[skillId]/page.tsx",
      "components/skill-studio/skill-studio.tsx",
      "lib/skills/exporter.ts",
      "lib/skills/archive.ts",
      "lib/skills/proposal.ts",
      "lib/skills/validator.ts",
      "lib/skills/skill-md.ts",
      "lib/skills/cleanup.ts",
    ]) {
      expect(fs.existsSync(path.join(root, file)), file).toBe(true);
    }
    expect(fs.existsSync(path.join(root, "app/(management)/workspace/[institutionSlug]/agent"))).toBe(false);
  });

  it("has a cleanup:skills npm script", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"));
    expect(pkg.scripts).toHaveProperty("cleanup:skills");
    expect(pkg.scripts["cleanup:skills"]).toContain("cleanup-skill-packages");
  });
});

describe("Skill Creator E2E contract", () => {
  const configPath = path.join(process.cwd(), "playwright.config.ts");

  it("provides the deterministic Creator fixture servers", () => {
    const root = process.cwd();
    for (const file of [
      "tests/e2e/helpers/creator-model-server.ts",
      "tests/e2e/helpers/evaluation-mcp-server.ts",
    ]) {
      expect(fs.existsSync(path.join(root, file)), file).toBe(true);
    }
    for (const retired of [
      "tests/e2e/helpers/skill-generator-server.ts",
      "tests/e2e/helpers/skill-evaluator-server.ts",
    ]) {
      expect(fs.existsSync(path.join(root, retired)), `Retired fixture ${retired} must be removed`).toBe(false);
    }
  });

  it("runs the Creator model and MCP fixtures as Playwright web servers", () => {
    const config = fs.readFileSync(configPath, "utf8");
    const modelFixture = fs.readFileSync(path.join(process.cwd(), "tests/e2e/helpers/creator-model-server.ts"), "utf8");
    const mcpFixture = fs.readFileSync(path.join(process.cwd(), "tests/e2e/helpers/evaluation-mcp-server.ts"), "utf8");
    expect(config).toContain("creator-model-server.ts");
    expect(config).toContain("evaluation-mcp-server.ts");
    expect(config).toContain("CREATOR_MODEL_READY");
    expect(config).toContain("EVALUATION_MCP_READY");
    expect(modelFixture).toContain("CREATOR_MODEL_READY");
    expect(mcpFixture).toContain("EVALUATION_MCP_READY");
    expect(config).not.toContain("skill-generator-server");
    expect(config).not.toContain("skill-evaluator-server");
  });

  it("enables the Creator feature flag and model fixture for the E2E application command", () => {
    const config = fs.readFileSync(configPath, "utf8");
    expect(config).toContain('SKILL_CREATOR_ENABLED: "true"');
    expect(config).toContain("OLLAMA_BASE_URL");
    expect(config).toContain("11435");
    expect(config).toContain("11436");
  });

  it("discovers the Creator journeys on the desktop and mobile projects", () => {
    const root = process.cwd();
    for (const file of [
      "tests/e2e/skill-creator-workspace.spec.ts",
      "tests/e2e/skill-creator-recovery.spec.ts",
      "tests/e2e/agent-skill-studio.spec.ts",
      "tests/e2e/management-accessibility.spec.ts",
    ]) {
      expect(fs.existsSync(path.join(root, file)), file).toBe(true);
    }
    const config = fs.readFileSync(configPath, "utf8");
    expect(config).toContain('testDir: "./tests/e2e"');
    expect(config).toContain('name: "desktop-chromium"');
    expect(config).toContain('name: "mobile-chromium"');
  });
});

function readAllOperationalDocs(): string {
  const root = path.resolve(process.cwd(), "../../..");
  const files = [
    "README.md",
    "systems/platform/README.md",
    "docs/operations/firecrawl-admin-scraping.md",
    "docs/operations/lightrag-ai-plane.md",
    "docs/operations/monorepo-compose.md",
    "docs/quality/firecrawl-admin-scraping-acceptance.md",
  ];
  return files
    .map((f) => fs.readFileSync(path.join(root, f), "utf8"))
    .join("\n");
}

describe("Firecrawl AI-server migration runbook", () => {
  const allOperationalDocs = readAllOperationalDocs();

  it("documents the AI-plane Compose file and tunnel URL", () => {
    for (const token of [
      "systems/ai-plane/compose.firecrawl.yml",
      "http://ai-plane-tunnel:3002",
    ]) {
      expect(allOperationalDocs).toContain(token);
    }
  });

  it("documents the harness command and direct outbound mode", () => {
    for (const token of [
      "node dist/src/harness.js --start-docker",
      "direct outbound",
    ]) {
      expect(allOperationalDocs).toContain(token);
    }
  });

  it("documents URL validation, blocklist, resource limits, and migration scripts", () => {
    for (const token of [
      "URL validation",
      "Firecrawl blocklist",
      "20 GiB",
      "10%",
      "scripts/ai-plane-release rollback",
      "scripts/verify-firecrawl-migration",
    ]) {
      expect(allOperationalDocs).toContain(token);
    }
  });

  it("does not reference the old egress proxy architecture", () => {
    expect(allOperationalDocs).not.toContain("firecrawl-egress-proxy");
  });
});
