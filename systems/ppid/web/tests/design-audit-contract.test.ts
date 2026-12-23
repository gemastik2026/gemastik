import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function read(relativePath: string) {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

describe("PPID design audit contracts", () => {
  it("maps control and surface radii through the shared theme tokens", () => {
    const css = read("src/index.css");

    expect(css).toContain("--radius-md: var(--radius);");
    expect(css).toContain("--radius-lg: calc(var(--radius) * 2);");
    expect(css).toContain("--radius-xl: calc(var(--radius) * 2);");
    expect(css).not.toContain("--radius-md: calc(var(--radius) - 2px);");
    expect(css).not.toContain("--radius-lg: var(--radius);");
  });

  it("keeps PPID tonal colors distinct in semantic tokens", () => {
    const css = read("src/index.css");

    expect(css).toContain("--background: #f8f9fa;");
    expect(css).toContain("--secondary: #555f70;");
    expect(css).toContain("--muted: #edeeef;");
    expect(css).toContain("--accent: #d6e0f4;");
    expect(css).toContain("--card: #ffffff;");
  });

  it("keeps active shadcn primitives light-only and gap-based", () => {
    const button = read("src/components/ui/button.tsx");
    const input = read("src/components/ui/input.tsx");
    const textarea = read("src/components/ui/textarea.tsx");
    const checkbox = read("src/components/ui/checkbox.tsx");
    const dialog = read("src/components/ui/dialog.tsx");

    expect(button).not.toContain("dark:");
    expect(input).not.toContain("dark:");
    expect(textarea).not.toContain("dark:");
    expect(checkbox).not.toContain("dark:");
    expect(dialog).not.toContain("space-y-");
    expect(dialog).not.toContain("space-x-");
    expect(dialog).toContain("gap-1.5");
    expect(dialog).toContain("gap-2");
  });

  it("removes the dead not-found helper and page-level card radius overrides", () => {
    const routeHelpers = read("src/components/RouteHelpers.tsx");
    const loginPage = read("src/pages/loginPage.tsx");
    const dashboard = read("src/pages/admin/AdminDashboardPage.tsx");

    expect(routeHelpers).not.toContain("NotFoundPage");
    expect(routeHelpers).not.toContain("import { Link,");
    expect(loginPage).not.toContain('Card className="w-full max-w-lg rounded-lg');
    expect(dashboard).not.toContain('Card className="rounded-lg');
    expect(dashboard).toContain("rounded-full px-2.5 py-1 font-mono");
    expect(dashboard).not.toContain("rounded-md px-2.5 py-1 font-mono");
  });

  it("contracts async dashboard feedback, success toasts, and collection headers", () => {
    const dashboard = read("src/pages/admin/AdminDashboardPage.tsx");
    const applicationDetail = read("src/pages/admin/AdminApplicationDetailPage.tsx");
    const objectionDetail = read("src/pages/admin/AdminObjectionDetailPage.tsx");
    const table = read("src/components/ui/table.tsx");
    const sonner = read("src/components/ui/sonner.tsx");

    expect(dashboard).toContain('role="status" aria-live="polite"');
    expect(dashboard).toContain("ActivityAccessibleTable");
    expect(applicationDetail).toContain('toast.success("Permohonan disetujui.")');
    expect(applicationDetail).toContain('toast.success("Permohonan ditolak.")');
    expect(objectionDetail).toContain('toast.success("Tanggapan keberatan tersimpan.")');
    expect(table).toContain("bg-muted/50");
    expect(table).toContain("text-xs leading-4 font-semibold");
    expect(sonner).toContain('theme: "light"');
  });
});
