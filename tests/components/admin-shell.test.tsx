import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminShell } from "@/components/admin/admin-shell";

function mockMobileViewport(matches: boolean) {
  vi.mocked(window.matchMedia).mockImplementation((query: string) =>
    ({
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }) as MediaQueryList,
  );
}

describe("AdminShell", () => {
  afterEach(() => mockMobileViewport(false));

  it("separates platform navigation from institution navigation", () => {
    const { rerender } = render(
      <AdminShell scope="platform" actorName="Admin Platform">
        <h1>Daftar instansi</h1>
      </AdminShell>,
    );

    expect(screen.getByRole("navigation", { name: "Navigasi platform" }))
      .toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Instansi" }))
      .toHaveAttribute("href", "/platform");
    expect(screen.queryByRole("link", { name: "Knowledge" }))
      .not.toBeInTheDocument();

    rerender(
      <AdminShell
        scope="workspace"
        institutionSlug="ppid-bojonegoro"
        actorName="Admin PPID"
      >
        <h1>Ringkasan</h1>
      </AdminShell>,
    );

    expect(screen.getByRole("navigation", { name: "Navigasi workspace" }))
      .toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Knowledge" }))
      .toHaveAttribute("href", "/workspace/ppid-bojonegoro/knowledge");
  });

  it("exposes a named mobile navigation control", () => {
    render(
      <AdminShell scope="platform" actorName="Admin Platform">
        <h1>Kesehatan sistem</h1>
      </AdminShell>,
    );
    expect(screen.getByRole("button", { name: "Buka navigasi" }))
      .toBeInTheDocument();
  });

  it("renders one main landmark", () => {
    render(
      <AdminShell scope="platform" actorName="Admin Platform">
        <h1>Kesehatan sistem</h1>
      </AdminShell>,
    );

    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("dismisses mobile navigation and restores focus to its trigger", async () => {
    mockMobileViewport(true);
    const user = userEvent.setup();
    render(
      <AdminShell scope="platform" actorName="Admin Platform">
        <h1>Kesehatan sistem</h1>
      </AdminShell>,
    );

    const trigger = screen.getByRole("button", { name: "Buka navigasi" });
    await user.click(trigger);

    const dismiss = await screen.findByRole("button", {
      name: "Tutup navigasi",
    });
    expect(dismiss).toBeVisible();

    await user.click(dismiss);
    await waitFor(() => expect(dismiss).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });
});
