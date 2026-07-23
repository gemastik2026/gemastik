import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Home from "@/app/page";

class IntersectionObserverStub implements IntersectionObserver {
  readonly scrollMargin = "0px";
  readonly root = null;
  readonly rootMargin = "0px";
  readonly thresholds = [0];
  constructor() {}
  disconnect() {}
  observe() {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  unobserve() {}
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", IntersectionObserverStub);
});

describe("Pemkab Bojonegoro homepage", () => {
  it("renders the institutional identity and original navigation", () => {
    render(<Home />);

    expect(screen.getAllByText("PEMKAB BOJONEGORO").length).toBeGreaterThan(0);
    expect(screen.getByText("SELAMAT DATANG DI SITUS RESMI")).toBeInTheDocument();
    for (const label of [
      "Beranda",
      "Berita",
      "Profil",
      "Informasi",
      "Agenda",
      "Regulasi",
      "Media Center",
      "Web GIS City",
      "ID/EN",
    ]) {
      expect(screen.getByRole("link", { name: label })).toBeInTheDocument();
    }
  });

  it("places the Gov-Agent entry inside the hero after the title and shows six services", () => {
    render(<Home />);

    const hero = screen.getByTestId("official-hero");
    const title = screen.getByRole("heading", { name: "PEMKAB BOJONEGORO" });
    const chat = screen.getByRole("button", {
      name: /ceritakan kebutuhan anda/i,
    });

    expect(hero).toContainElement(chat);
    expect(
      title.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    expect(screen.getAllByTestId("popular-service")).toHaveLength(6);
    expect(
      screen.getByText(/prototipe tidak menyimpan data pribadi/i),
    ).toBeInTheDocument();
  });
});
