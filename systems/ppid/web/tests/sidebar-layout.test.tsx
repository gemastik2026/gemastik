import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ApiModule from "@/lib/api";
import { useQueueSummaryOptional } from "@/contexts/queue-summary-context";
import LayoutSidebar from "@/layouts/LayoutSidebar";

const { apiFetchMock, logoutMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  logoutMock: vi.fn(),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: 1, username: "admin" },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    logout: logoutMock,
  }),
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof ApiModule>("@/lib/api");

  return {
    ...actual,
    apiFetch: apiFetchMock,
  };
});

const summaryFixture = {
  total: 12,
  pending: 5,
  in_progress: 0,
  approved: 4,
  rejected: 3,
  objections_total: 6,
  objections_pending: 2,
  objections_in_progress: 0,
  objections_responded: 4,
};

let viewportWidth = 1024;
const mediaListeners = new Set<() => void>();
const originalInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");

function setViewportWidth(width: number) {
  viewportWidth = width;
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  mediaListeners.forEach((listener) => {
    listener();
  });
}

beforeAll(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: viewportWidth,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => {
      const max = /max-width:\s*(\d+)px/.exec(query);
      return {
        matches: max ? viewportWidth < Number(max[1]) : false,
        media: query,
        onchange: null,
        addEventListener: (_event: string, listener: () => void) => {
          mediaListeners.add(listener);
        },
        removeEventListener: (_event: string, listener: () => void) => {
          mediaListeners.delete(listener);
        },
        addListener: (listener: () => void) => {
          mediaListeners.add(listener);
        },
        removeListener: (listener: () => void) => {
          mediaListeners.delete(listener);
        },
        dispatchEvent: () => false,
      };
    }),
  });
});

afterAll(() => {
  mediaListeners.clear();
  if (originalInnerWidth) {
    Object.defineProperty(window, "innerWidth", originalInnerWidth);
  } else {
    Reflect.deleteProperty(window, "innerWidth");
  }
  if (originalMatchMedia) {
    Object.defineProperty(window, "matchMedia", originalMatchMedia);
  } else {
    Reflect.deleteProperty(window, "matchMedia");
  }
  document.cookie = "sidebar_state=; path=/; max-age=0";
});

beforeEach(() => {
  document.cookie = "sidebar_state=; path=/; max-age=0";
  setViewportWidth(1024);
  apiFetchMock.mockReset();
  apiFetchMock.mockResolvedValue(summaryFixture);
  logoutMock.mockReset();
  logoutMock.mockResolvedValue(undefined);
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location-probe">{`${location.pathname}${location.search}`}</output>;
}

function QueueProbe() {
  const queueSummary = useQueueSummaryOptional();
  return (
    <output data-testid="queue-probe">
      {queueSummary?.summary ? String(queueSummary.summary.total) : "kosong"}
    </output>
  );
}

function renderLayout(initialEntries: string[] = ["/admin"]) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <LocationProbe />
      <Routes>
        <Route element={<LayoutSidebar />}>
          <Route
            index
            path="/admin"
            element={
              <>
                <QueueProbe />
                <h1 data-slot="page-heading">Beranda</h1>
              </>
            }
          />
          <Route
            path="/admin/permohonan/antrian"
            element={<h1 data-slot="page-heading">Antrian Permohonan</h1>}
          />
          <Route
            path="/admin/keberatan/antrian"
            element={<h1 data-slot="page-heading">Antrian Keberatan</h1>}
          />
          <Route
            path="/admin/permohonan/:id"
            element={<h1 data-slot="page-heading">Detail Permohonan</h1>}
          />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

function sidebarContainer() {
  return document.querySelector('[data-slot="sidebar"][data-state]');
}

function openAccountMenu() {
  fireEvent.pointerDown(screen.getByRole("button", { name: "Menu akun" }), {
    button: 0,
    ctrlKey: false,
  });
}

describe("admin sidebar layout", () => {
  it("renders the header identity, three direct links, active marker, and queue counters", async () => {
    renderLayout(["/admin/permohonan/antrian?page=2&search=Siti"]);

    expect(screen.getByText("PPID Kabupaten Bojonegoro")).toBeInTheDocument();
    expect(screen.getByText("Sistem internal")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Menu akun" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Keluar Sesi" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Keluar Sesi" })).not.toBeInTheDocument();

    const permohonan = await screen.findByRole("link", { name: "Permohonan, 5 terbuka" });
    expect(permohonan).toHaveAttribute("href", "/admin/permohonan/antrian");
    expect(permohonan).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("link", { name: "Keberatan, 2 terbuka" })).toHaveAttribute(
      "href",
      "/admin/keberatan/antrian",
    );
    expect(screen.getByRole("link", { name: "Beranda" })).toHaveAttribute("href", "/admin");
    expect(permohonan).not.toHaveAttribute("aria-expanded");
  });

  it("keeps a single logout option inside the account menu and redirects to the login page", async () => {
    let finishLogout: (() => void) | undefined;
    logoutMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishLogout = resolve;
        }),
    );

    renderLayout();

    await waitFor(() => {
      expect(screen.getByTestId("queue-probe")).toHaveTextContent("12");
    });
    expect(screen.queryByRole("button", { name: "Keluar Sesi" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Keluar Sesi" })).not.toBeInTheDocument();

    openAccountMenu();

    const logoutOptions = await screen.findAllByRole("menuitem", { name: "Keluar Sesi" });
    expect(logoutOptions).toHaveLength(1);
    const logoutOption = logoutOptions[0];
    if (!logoutOption) throw new Error("Opsi keluar tidak tersedia");

    fireEvent.click(logoutOption);

    expect(logoutMock).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.getByTestId("queue-probe")).toHaveTextContent("kosong");
    });
    expect(screen.getByTestId("location-probe")).toHaveTextContent("/admin");

    finishLogout?.();

    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent("/admin/login");
    });
  });

  it("exposes the logout option only through the account menu on mobile too", async () => {
    setViewportWidth(360);
    renderLayout();

    expect(screen.queryByRole("button", { name: "Keluar Sesi" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Keluar Sesi" })).not.toBeInTheDocument();

    openAccountMenu();

    expect(await screen.findAllByRole("menuitem", { name: "Keluar Sesi" })).toHaveLength(1);
  });

  it("toggles the desktop sidebar between expanded and icon modes without touching the URL", () => {
    try {
      renderLayout(["/admin/permohonan/antrian?page=2&search=Siti"]);

      const toggle = screen.getByRole("button", { name: "Ciutkan sidebar" });
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(sidebarContainer()).toHaveAttribute("data-state", "expanded");

      fireEvent.click(toggle);

      expect(screen.getByRole("button", { name: "Perluas sidebar" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      expect(sidebarContainer()).toHaveAttribute("data-state", "collapsed");
      expect(sidebarContainer()).toHaveAttribute("data-collapsible", "icon");
      expect(document.cookie).toContain("sidebar_state=false");
      expect(screen.getByTestId("location-probe")).toHaveTextContent(
        "/admin/permohonan/antrian?page=2&search=Siti",
      );

      fireEvent.click(screen.getByRole("button", { name: "Perluas sidebar" }));
      expect(sidebarContainer()).toHaveAttribute("data-state", "expanded");
      expect(document.cookie).toContain("sidebar_state=true");
    } catch (__error) {
      return Promise.reject(
        __error instanceof Error
          ? __error
          : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
      );
    }
    return Promise.resolve();
  });

  it("keeps focus on the header toggle while the desktop sidebar collapses", () => {
    renderLayout();

    const toggle = screen.getByRole("button", { name: "Ciutkan sidebar" });
    toggle.focus();
    fireEvent.click(toggle);

    expect(screen.getByRole("button", { name: "Perluas sidebar" })).toBe(toggle);
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByRole("button", { name: "Menu akun" })).toBeInTheDocument();
  });

  it("supports the Ctrl+B shortcut and restores the saved collapsed state after reload", () => {
    try {
      const first = renderLayout();

      fireEvent.keyDown(window, { key: "b", ctrlKey: true });
      expect(sidebarContainer()).toHaveAttribute("data-state", "collapsed");
      first.unmount();

      renderLayout();
      expect(sidebarContainer()).toHaveAttribute("data-state", "collapsed");
      expect(screen.getByRole("button", { name: "Perluas sidebar" })).toBeInTheDocument();
    } catch (__error) {
      return Promise.reject(
        __error instanceof Error
          ? __error
          : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
      );
    }
    return Promise.resolve();
  });

  it("shows the menu name and queue counter through a tooltip when an icon receives focus", async () => {
    document.cookie = "sidebar_state=false; path=/";
    renderLayout();

    expect(sidebarContainer()).toHaveAttribute("data-state", "collapsed");

    const permohonan = await screen.findByRole("link", { name: "Permohonan, 5 terbuka" });
    fireEvent.focus(permohonan);

    expect(await screen.findByText("Permohonan · 5 terbuka")).toBeInTheDocument();
  });

  it("shows a zero queue counter when the API reports zero", async () => {
    apiFetchMock.mockResolvedValue({
      ...summaryFixture,
      pending: 0,
      objections_pending: 0,
    });
    renderLayout();

    expect(await screen.findByRole("link", { name: "Permohonan, 0 terbuka" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Keberatan, 0 terbuka" })).toBeInTheDocument();
  });

  it("keeps navigation usable without counters when the summary request fails", async () => {
    apiFetchMock.mockRejectedValue(new Error("Ringkasan gagal dimuat."));
    renderLayout(["/admin"]);

    expect(await screen.findByRole("link", { name: "Permohonan" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Permohonan, \d+ terbuka/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "Permohonan" }));

    expect(
      await screen.findByRole("heading", { name: "Antrian Permohonan", level: 1 }),
    ).toBeInTheDocument();
  });

  it("moves focus to the destination heading after a menu selection", async () => {
    renderLayout();

    fireEvent.click(screen.getByRole("link", { name: /keberatan/i }));

    const heading = await screen.findByRole("heading", { name: "Antrian Keberatan", level: 1 });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
  });

  it("opens the mobile drawer from the header, exposes full labels, and closes after selecting a page", async () => {
    setViewportWidth(360);
    renderLayout();

    const trigger = screen.getByRole("button", { name: "Perluas sidebar" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(within(dialog).getByText("Menu utama")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Tutup menu" })).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Beranda" })).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Permohonan, 5 terbuka" })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("link", { name: "Permohonan, 5 terbuka" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("location-probe")).toHaveTextContent("/admin/permohonan/antrian");
  });

  it("closes the mobile drawer with the close button and with Escape, returning focus to the trigger", async () => {
    setViewportWidth(360);
    renderLayout();

    const trigger = screen.getByRole("button", { name: "Perluas sidebar" });

    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("button", { name: "Tutup menu" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    trigger.focus();
    fireEvent.click(trigger);
    await screen.findByRole("dialog");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });

  it("closes the mobile drawer and keeps the desktop choice when crossing the breakpoint", async () => {
    setViewportWidth(360);
    renderLayout();

    fireEvent.click(screen.getByRole("button", { name: "Perluas sidebar" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    setViewportWidth(1024);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(sidebarContainer()).toHaveAttribute("data-state", "expanded");
  });

  it("shows the desktop sidebar on mobile widths only as a drawer", () => {
    try {
      setViewportWidth(767);
      renderLayout();

      expect(screen.getByRole("button", { name: "Perluas sidebar" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByText("PPID Kabupaten Bojonegoro")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Menu akun" })).toBeInTheDocument();
    } catch (__error) {
      return Promise.reject(
        __error instanceof Error
          ? __error
          : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
      );
    }
    return Promise.resolve();
  });
});
