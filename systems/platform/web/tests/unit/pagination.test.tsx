import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import {
  pageMeta,
  pageNumbers,
  paginationHref,
  parsePageParam,
  slicePage,
} from "@/lib/management/pagination";

describe("numbered pagination helpers", () => {
  it("shows every number for seven pages or fewer", () => {
    expect(pageNumbers(1, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(pageNumbers(4, 0)).toEqual([]);
  });

  it("keeps the first, last, active, and one neighbour with ellipses", () => {
    expect(pageNumbers(1, 12)).toEqual([1, 2, "ellipsis", 12]);
    expect(pageNumbers(6, 12)).toEqual([1, "ellipsis", 5, 6, 7, "ellipsis", 12]);
    expect(pageNumbers(12, 12)).toEqual([1, "ellipsis", 11, 12]);
    expect(pageNumbers(2, 8)).toEqual([1, 2, 3, "ellipsis", 8]);
  });

  it("treats invalid page input as the first page and clamps past the end", () => {
    expect(parsePageParam("0")).toBe(1);
    expect(parsePageParam("abc")).toBe(1);
    expect(parsePageParam("4")).toBe(4);
    expect(pageMeta(99, 25, 60).page).toBe(3);
    expect(pageMeta(1, 25, 0)).toMatchObject({ page: 1, totalPages: 0 });
  });

  it("slices fully-loaded detail collections on the server helper", () => {
    const page = slicePage(
      Array.from({ length: 30 }, (_, index) => index),
      2,
      25,
    );
    expect(page.page).toBe(2);
    expect(page.items).toEqual([25, 26, 27, 28, 29]);
    expect(page.totalItems).toBe(30);
  });

  it("preserves filters and drops legacy cursors when changing page", () => {
    expect(
      paginationHref(
        "/platform/audit",
        {
          action: "institution.created",
          owner: "platform",
          cursor: "legacy",
          page: "2",
        },
        "page",
        1,
      ),
    ).toBe("/platform/audit?action=institution.created&owner=platform");
  });
});

describe("NumberedPagination", () => {
  it("hides controls for zero or one page", () => {
    const { container, rerender } = render(
      <NumberedPagination page={1} pageSize={25} totalItems={0} hrefForPage={() => "#"} />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(<NumberedPagination page={1} pageSize={25} totalItems={25} hrefForPage={() => "#"} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps a single page visible with disabled previous and next controls when requested", () => {
    render(
      <NumberedPagination
        page={1}
        pageSize={10}
        totalItems={10}
        hrefForPage={(page) => `/items?page=${String(page)}`}
        showSinglePage
      />,
    );

    expect(screen.getByRole("navigation", { name: "Navigasi halaman" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Halaman 1" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Halaman sebelumnya" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Halaman berikutnya" })).toBeDisabled();
    expect(screen.queryByText("…")).not.toBeInTheDocument();
  });

  it("still hides controls for an empty collection when single-page controls are requested", () => {
    const { container } = render(
      <NumberedPagination
        page={1}
        pageSize={10}
        totalItems={0}
        hrefForPage={() => "#"}
        showSinglePage
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("marks the active page and keeps previous/next links keyboard reachable", () => {
    render(
      <NumberedPagination
        page={5}
        pageSize={25}
        totalItems={500}
        hrefForPage={(page) => `/items?page=${String(page)}`}
      />,
    );
    expect(screen.getByRole("navigation", { name: "Navigasi halaman" })).toBeInTheDocument();
    const active = screen.getByRole("link", { name: "Halaman 5" });
    expect(active).toHaveAttribute("aria-current", "page");
    expect(active).toHaveAttribute("href", "/items?page=5");
    expect(screen.getByRole("link", { name: "Halaman sebelumnya" })).toHaveAttribute(
      "href",
      "/items?page=4",
    );
    expect(screen.getByRole("link", { name: "Halaman berikutnya" })).toHaveAttribute(
      "href",
      "/items?page=6",
    );
    expect(screen.getAllByText("…")).toHaveLength(2);
  });
});
