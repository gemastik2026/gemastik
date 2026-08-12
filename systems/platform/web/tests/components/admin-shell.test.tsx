import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ pathname: "/platform/health" }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/lib/auth/actions", () => ({ logout: vi.fn() }));

import { AdminShell } from "@/components/admin/admin-shell";
import { KnowledgePortalFrame } from "@/components/knowledge/knowledge-portal-frame";

describe("AdminShell", () => {
  it("marks only the current route and keeps platform navigation tenant-free", () => {
    render(<AdminShell
      scope="platform"
      actor={{ name: "Admin Platform", email: "platform@example.go.id" }}
    ><h1>Kesehatan</h1></AdminShell>);
    const navLinks = screen.getAllByRole("link", { name: "Kesehatan" });
    expect(navLinks[0]).toHaveAttribute("aria-current", "page");
    const instansiLinks = screen.getAllByRole("link", { name: "Instansi" });
    expect(instansiLinks[0]).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "Knowledge" })).toHaveAttribute("href", "/platform/knowledge");
    expect(document.querySelector(".management-institution-mark--platform")).toBeInTheDocument();
  });

  it("shows breadcrumbs, help, account, logout, and a skip link", async () => {
    const user = userEvent.setup();
    render(<AdminShell
      scope="platform"
      actor={{ name: "Admin Platform", email: "platform@example.go.id" }}
    ><h1>Kesehatan</h1></AdminShell>);
    expect(screen.getByRole("link", { name: "Lewati ke konten utama" })).toHaveAttribute("href", "#management-content");
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Kesehatan");
    await user.click(screen.getByRole("button", { name: "Bantuan" }));
    expect(screen.getByRole("dialog", { name: "Bantuan manajemen" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Menu akun Admin Platform" }));
    expect(await screen.findByText("platform@example.go.id")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Keluar" })).toBeInTheDocument();
  });

  it("omits Versi from the workspace navigation", () => {
    navigation.pathname = "/workspace/ppid/skills";
    render(<AdminShell
      scope="workspace"
      actor={{ name: "Admin", email: "admin@example.go.id" }}
      institution={{ slug: "ppid", name: "PPID", logoUrl: "https://cdn.example.go.id/ppid.png" }}
    ><h1>Skills</h1></AdminShell>);
    expect(screen.queryByRole("link", { name: "Versi" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sandbox" })).not.toBeInTheDocument();
    const skillsLinks = screen.getAllByRole("link", { name: "Skills" });
    expect(skillsLinks[0]).toHaveAttribute("href", "/workspace/ppid/skills");
    expect(screen.queryByRole("link", { name: "Agent" })).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Logo PPID" })).toHaveAttribute("src", "https://cdn.example.go.id/ppid.png");
  });

  it("exposes Web Scraping below the Knowledge area", () => {
    navigation.pathname = "/workspace/ppid/knowledge/web-scraping";
    render(<AdminShell
      scope="workspace"
      actor={{ name: "Admin", email: "admin@example.go.id" }}
      institution={{ slug: "ppid", name: "PPID" }}
    ><h1>Web Scraping</h1></AdminShell>);
    const knowledgeLinks = screen.getAllByRole("link", { name: "Knowledge" });
    expect(knowledgeLinks[0]).toHaveAttribute("aria-current", "page");
  });

  it("renders Knowledge tabs only once when the shell contains the portal frame", () => {
    navigation.pathname = "/workspace/ppid/knowledge";
    render(<AdminShell
      scope="workspace"
      actor={{ name: "Admin", email: "admin@example.go.id" }}
      institution={{ slug: "ppid", name: "PPID" }}
    >
      <KnowledgePortalFrame context={{
        portal: "workspace",
        basePath: "/workspace/ppid/knowledge",
        apiBasePath: "/api/workspaces/ppid/knowledge",
        institutionSlug: "ppid",
      }}>
        <h1>Knowledge</h1>
      </KnowledgePortalFrame>
    </AdminShell>);

    expect(screen.getAllByRole("navigation", { name: "Navigasi Knowledge" })).toHaveLength(1);
  });

  it("shows a workspace switcher only for multiple active memberships", () => {
    navigation.pathname = "/workspace/ppid/knowledge";
    const workspaces = [
      { slug: "ppid", name: "PPID Kabupaten Bojonegoro" },
      { slug: "dinkes", name: "Dinas Kesehatan" },
    ];
    const { rerender } = render(<AdminShell
      scope="workspace"
      actor={{ name: "Admin", email: "admin@example.go.id" }}
      institution={workspaces[0]}
      workspaces={workspaces}
    ><h1>Knowledge</h1></AdminShell>);
    expect(screen.getByRole("combobox", { name: "Pilih workspace" })).toBeInTheDocument();
    const navLinks = screen.getAllByRole("link", { name: "Knowledge" });
    expect(navLinks[0]).toHaveAttribute("aria-current", "page");

    rerender(<AdminShell
      scope="workspace"
      actor={{ name: "Admin", email: "admin@example.go.id" }}
      institution={workspaces[0]}
      workspaces={[workspaces[0]]}
    ><h1>Knowledge</h1></AdminShell>);
    expect(screen.queryByRole("combobox", { name: "Pilih workspace" })).not.toBeInTheDocument();
  });
});
