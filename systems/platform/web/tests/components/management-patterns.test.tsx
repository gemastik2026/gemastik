import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CollectionToolbar } from "@/components/admin/collection-toolbar";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { StatusBadge } from "@/components/admin/status-badge";

describe("management page patterns", () => {
  it("renders one named page heading and one primary action slot", () => {
    render(
      <PageHeader
        title="Agent & Skill"
        description="Kelola agent."
        action={<button>Buat agent</button>}
      />,
    );
    const heading = screen.getByRole("heading", { level: 1, name: "Agent & Skill" });
    expect(heading).toBeInTheDocument();
    expect(heading).toHaveClass("text-2xl");
    expect(heading).not.toHaveClass("md:text-3xl");
    expect(heading.closest("header")).not.toHaveClass("management-frame");
    expect(screen.getAllByRole("button", { name: "Buat agent" })).toHaveLength(1);
  });

  it("submits search explicitly and keeps filters inside one toolbar", () => {
    render(
      <CollectionToolbar
        search="layanan"
        searchLabel="Cari agent"
        filters={
          <select aria-label="Status">
            <option>Draft</option>
          </select>
        }
      />,
    );
    expect(screen.getByRole("search")).toHaveAttribute("method", "get");
    expect(screen.getByLabelText("Cari agent")).toHaveValue("layanan");
    expect(screen.getAllByRole("button", { name: "Terapkan" })).toHaveLength(1);
  });

  it("exposes desktop and mobile representations with one accessible label", () => {
    render(
      <ResponsiveCollection
        label="Daftar agent"
        table={
          <table>
            <tbody>
              <tr>
                <td>Desktop</td>
              </tr>
            </tbody>
          </table>
        }
        cards={<article>Mobile</article>}
      />,
    );
    expect(screen.getByLabelText("Daftar agent")).toBeInTheDocument();
    expect(screen.getByText("Desktop")).toBeInTheDocument();
    expect(screen.getByText("Mobile")).toBeInTheDocument();
  });

  it("shows text and icon semantics instead of color alone", () => {
    render(<StatusBadge status="unknown" />);
    expect(screen.getByText("Tidak pasti")).toBeInTheDocument();
    expect(screen.getByTestId("status-icon")).toHaveAttribute("aria-hidden", "true");
  });

  it("renders bidirectional cursor links and distinct empty/error states", () => {
    render(
      <>
        <CursorPagination previousHref="?cursor=prev" nextHref="?cursor=next" />
        <PageState
          kind="filtered-empty"
          title="Tidak ada hasil"
          description="Ubah filter untuk melihat item lain."
        />
      </>,
    );
    expect(screen.getByRole("button", { name: "Halaman sebelumnya" })).toHaveAttribute(
      "href",
      "?cursor=prev",
    );
    expect(screen.getByRole("button", { name: "Halaman berikutnya" })).toHaveAttribute(
      "href",
      "?cursor=next",
    );
    expect(screen.getByRole("status")).toHaveTextContent("Tidak ada hasil");
  });
});
