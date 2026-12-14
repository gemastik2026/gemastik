import { render, screen } from "@testing-library/react";
import Link from "next/link";
import { describe, expect, it } from "vitest";
import { PageState } from "@/components/admin/page-state";
import { McpCollection } from "@/components/mcp/mcp-collection";
import type { McpCollectionPage } from "@/lib/mcp/queries";

const filteredEmpty: McpCollectionPage = {
  items: [],
  nextCursor: null,
  previousCursor: null,
  totalCount: 4,
  filtered: true,
  page: 1,
  pageSize: 25,
  totalItems: 4,
  totalPages: 1,
};

describe("McpCollection empty results", () => {
  it("keeps the search and filter controls visible when a search matches nothing", () => {
    render(
      <McpCollection
        page={filteredEmpty}
        basePath="/workspace/dukcapil/mcp"
        search="PPID"
        health={undefined}
        empty={
          <PageState
            kind="filtered-empty"
            title="Pencarian tidak cocok"
            description="Ubah kata kunci pencarian atau atur ulang filter untuk melihat seluruh koneksi."
            action={<Link href="/workspace/dukcapil/mcp">Atur ulang filter</Link>}
          />
        }
      />,
    );

    const searchField = screen.getByRole("textbox", { name: "Cari koneksi" });
    expect(searchField).toHaveValue("PPID");
    expect(screen.getByRole("combobox", { name: "Status" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Terapkan" })).toBeInTheDocument();
    expect(screen.getByText("Menampilkan 0 dari 4 koneksi.")).toBeInTheDocument();
    expect(screen.getByText("Pencarian tidak cocok")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Atur ulang filter" })).toHaveAttribute(
      "href",
      "/workspace/dukcapil/mcp",
    );
  });

  it("does not render an empty table when there are no matches", () => {
    render(
      <McpCollection
        page={filteredEmpty}
        basePath="/workspace/dukcapil/mcp"
        search="PPID"
        empty={<PageState kind="filtered-empty" title="Pencarian tidak cocok" description="—" />}
      />,
    );

    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
