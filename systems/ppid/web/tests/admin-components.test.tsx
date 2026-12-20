import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ApiModule from "@/lib/api";
import type {
  ApplicationDetail,
  ApplicationSummary,
  ObjectionDetail,
  ObjectionSummary,
} from "@/types/api";
import AdminApplicationDetailPage from "@/pages/admin/AdminApplicationDetailPage";
import AdminApplicationsPage from "@/pages/admin/AdminApplicationsPage";
import AdminDashboardPage from "@/pages/admin/AdminDashboardPage";
import AdminObjectionDetailPage from "@/pages/admin/AdminObjectionDetailPage";
import AdminObjectionsPage from "@/pages/admin/AdminObjectionsPage";
import LoginPage from "@/pages/loginPage";
import { CollectionShell } from "@/components/admin/collection-shell";
import LayoutSidebar from "@/layouts/LayoutSidebar";
import { QueueSummaryProvider } from "@/contexts/QueueSummaryContext";
import { MetadataCard } from "@/components/admin/metadata-card";
import { PageHeader } from "@/components/admin/page-header";
import { AdminStatusBadge } from "@/components/admin/status-badge";

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

const { apiFetchMock, downloadFileMock, authState, toastSuccessMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn<(path: string, ...options: unknown[]) => Promise<unknown>>(),
  downloadFileMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  authState: {
    isAuthenticated: true,
    isLoading: false,
  },
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: authState.isAuthenticated ? { username: "admin" } : null,
    isAuthenticated: authState.isAuthenticated,
    isLoading: authState.isLoading,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof ApiModule>("@/lib/api");

  return {
    ...actual,
    apiFetch: apiFetchMock,
    downloadFile: downloadFileMock,
  };
});

vi.mock("recharts", () => {
  const Container = ({ children }: { children?: React.ReactNode | undefined }) => (
    <div>{children}</div>
  );

  return {
    ResponsiveContainer: Container,
    AreaChart: Container,
    PieChart: Container,
    CartesianGrid: () => null,
    Tooltip: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Area: () => null,
    Pie: Container,
    Cell: () => null,
  };
});

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccessMock,
  },
}));

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: false,
      media: "",
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterAll(() => {
  if (originalMatchMedia) {
    Object.defineProperty(window, "matchMedia", originalMatchMedia);
  } else {
    Reflect.deleteProperty(window, "matchMedia");
  }
});

beforeEach(() => {
  apiFetchMock.mockReset();
  downloadFileMock.mockReset();
  toastSuccessMock.mockReset();
  apiFetchMock.mockImplementation((path: string) =>
    path.startsWith("/api/admin/dashboard/summary")
      ? Promise.resolve({
          total: 0,
          pending: 0,
          in_progress: 0,
          approved: 0,
          rejected: 0,
          objections_total: 0,
          objections_pending: 0,
          objections_in_progress: 0,
          objections_responded: 0,
        })
      : path.startsWith("/api/admin/dashboard/performance")
        ? Promise.resolve({
            days: 30,
            period: { start: "2026-08-01T00:00:00Z", end: "2026-08-30T00:00:00Z" },
            requests: {
              first_response: { average_seconds: null, count: 0 },
              resolution: { average_seconds: null, count: 0 },
            },
            objections: {
              first_response: { average_seconds: null, count: 0 },
              resolution: { average_seconds: null, count: 0 },
            },
          })
        : Promise.resolve([]),
  );
  authState.isAuthenticated = true;
  authState.isLoading = false;
});

function renderAdminLayout(pathname = "/admin") {
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <Routes>
        <Route element={<LayoutSidebar />}>
          <Route path="/admin" element={<div>Isi halaman</div>} />
          <Route path="/admin/permohonan/antrian" element={<div>Isi halaman</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

function renderRoute(pathname: string, path: string, element: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <Routes>
        <Route path={path} element={element} />
      </Routes>
    </MemoryRouter>,
  );
}

function renderApplicationsPage(pathname: string, mode: "queue" | "history") {
  return renderRoute(pathname, "/admin/permohonan/:view", <AdminApplicationsPage mode={mode} />);
}

function renderObjectionsPage(pathname: string, mode: "queue" | "history") {
  return renderRoute(pathname, "/admin/keberatan/:view", <AdminObjectionsPage mode={mode} />);
}

function renderApplicationDetail(pathname: string) {
  return renderRoute(pathname, "/admin/permohonan/:id", <AdminApplicationDetailPage />);
}

function renderObjectionDetail(pathname: string) {
  return renderRoute(pathname, "/admin/keberatan/:id", <AdminObjectionDetailPage />);
}

const applicationSummaryFixture = {
  id: 7,
  ticket_number: "REQ-007",
  nama_lengkap: "Siti Aminah",
  rincian_informasi: "Rincian informasi pengadaan layanan digital.",
  status: "pending",
  created_at: "2026-08-10T08:00:00Z",
  first_responded_at: null,
  processed_at: null,
} satisfies ApplicationSummary;

const objectionSummaryFixture = {
  id: 9,
  ticket_number: "OBJ-009",
  nomor_permohonan: "REQ-007",
  nama_lengkap: "Siti Aminah",
  jenis_keberatan: "Informasi berkala belum diberikan.",
  status: "pending",
  created_at: "2026-08-12T09:30:00Z",
  first_responded_at: null,
  processed_at: null,
} satisfies ObjectionSummary;

const applicationDetailFixture = {
  ...applicationSummaryFixture,
  nik: "3171000101010001",
  alamat: "Jl. Melati No. 10",
  pekerjaan: "Wiraswasta",
  no_telpon: "081234567890",
  email: "siti@example.com",
  tujuan_penggunaan: "Bahan evaluasi layanan",
  cara_memperoleh: "melihat_membaca",
  cara_mendapatkan_salinan: "email",
  admin_response: null,
  rejection_reason: null,
  first_responded_by_user_id: null,
  processed_by_user_id: null,
  updated_at: "2026-08-10T08:00:00Z",
  server_now: "2026-08-10T08:00:00Z",
  berkas: [
    {
      id: 11,
      jenis_berkas: "ktp",
      nama_file_asli: "ktp-siti.pdf",
      tipe_mime: "application/pdf",
      ukuran_file: 32000,
      uploaded_at: "2026-08-10T08:05:00Z",
    },
    {
      id: 12,
      jenis_berkas: "tor",
      nama_file_asli: "tor-siti.pdf",
      tipe_mime: "application/pdf",
      ukuran_file: 56000,
      uploaded_at: "2026-08-10T08:06:00Z",
    },
    {
      id: 55,
      jenis_berkas: "result",
      nama_file_asli: "jawaban.pdf",
      tipe_mime: "application/pdf",
      ukuran_file: 125000,
      uploaded_at: "2026-08-10T10:00:00Z",
    },
  ],
} satisfies ApplicationDetail;

const performanceFixture = {
  days: 30,
  period: { start: "2026-08-01T00:00:00Z", end: "2026-08-30T00:00:00Z" },
  requests: {
    first_response: { average_seconds: 8_100, count: 42 },
    resolution: { average_seconds: 273_600, count: 38 },
  },
  objections: {
    first_response: { average_seconds: 15_000, count: 6 },
    resolution: { average_seconds: 432_000, count: 4 },
  },
};

const objectionDetailFixture = {
  ...objectionSummaryFixture,
  permohonan_id: 7,
  alamat: "Jl. Melati No. 10",
  no_telpon: "081234567890",
  email: "siti@example.com",
  alasan_keberatan: "Informasi belum diberikan lengkap.",
  kasus_posisi: "Pemohon telah menunggu lebih dari 10 hari kerja.",
  pernyataan_disetujui: true,
  admin_response: null,
  first_responded_by_user_id: null,
  processed_by_user_id: null,
  updated_at: "2026-08-12T09:30:00Z",
  server_now: "2026-08-12T09:30:00Z",
  berkas: {
    id: 87,
    nama_file_asli: "keberatan.pdf",
    tipe_mime: "application/pdf",
    ukuran_file: 98000,
    uploaded_at: "2026-08-12T09:30:00Z",
  },
} satisfies ObjectionDetail;

describe("admin shell components", () => {
  it("maps each admin status to the required semantic badge variant", () => {
    const cases = [
      { kind: "application", status: "pending", label: "Menunggu", variant: "outline" },
      {
        kind: "application",
        status: "in_progress",
        label: "Sedang Diproses",
        variant: "secondary",
      },
      { kind: "application", status: "approved", label: "Disetujui", variant: "default" },
      { kind: "application", status: "rejected", label: "Ditolak", variant: "destructive" },
      {
        kind: "objection",
        status: "in_progress",
        label: "Sedang Diproses",
        variant: "secondary",
      },
      { kind: "objection", status: "responded", label: "Ditanggapi", variant: "secondary" },
    ] as const;

    for (const item of cases) {
      const { unmount } = render(
        item.kind === "application" ? (
          <AdminStatusBadge kind="application" status={item.status} />
        ) : (
          <AdminStatusBadge kind="objection" status={item.status} />
        ),
      );

      const badge = screen.getByText(item.label);
      expect(badge).toHaveAttribute("data-slot", "badge");
      expect(badge).toHaveAttribute("data-variant", item.variant);

      unmount();
    }
  });

  it("uses semantic destructive styling for rejected badges", () => {
    render(<AdminStatusBadge kind="application" status="rejected" />);

    expect(screen.getByText("Ditolak")).not.toHaveClass("text-white");
  });

  it("renders the page header title as the page heading", () => {
    render(
      <PageHeader
        eyebrow="PPID Admin"
        title="Antrian Permohonan"
        description="Permohonan yang masih menunggu tindakan admin."
        actions={<button type="button">Tambah</button>}
      />,
    );

    expect(
      screen.getByRole("heading", { level: 1, name: "Antrian Permohonan" }),
    ).toBeInTheDocument();
    expect(screen.getByText("PPID Admin")).toBeInTheDocument();
    expect(screen.getByText("Permohonan yang masih menunggu tindakan admin.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tambah" })).toBeInTheDocument();
  });

  it("renders an empty state instead of the collection content", () => {
    render(
      <CollectionShell
        toolbar={<div>Toolbar</div>}
        loading={false}
        empty={<div>Belum ada data</div>}
        error={null}
        pagination={null}
      >
        <div>Rows</div>
      </CollectionShell>,
    );

    expect(screen.getByText("Belum ada data")).toBeInTheDocument();
    expect(screen.queryByText("Rows")).not.toBeInTheDocument();
  });

  it("renders the error state ahead of the empty state", () => {
    render(
      <CollectionShell
        toolbar={<div>Toolbar</div>}
        loading={false}
        empty={<div>Belum ada data</div>}
        error="Data gagal dimuat."
        pagination={null}
      >
        <div>Rows</div>
      </CollectionShell>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Data gagal dimuat.");
    expect(screen.queryByText("Belum ada data")).not.toBeInTheDocument();
    expect(screen.queryByText("Rows")).not.toBeInTheDocument();
  });

  it("uses full card composition for metadata sections", () => {
    render(
      <MetadataCard title="Data Pemohon" description="Informasi identitas dasar pemohon.">
        <div>Isi metadata</div>
      </MetadataCard>,
    );

    expect(screen.getByText("Data Pemohon")).toHaveAttribute("data-slot", "card-title");
    expect(screen.getByText("Informasi identitas dasar pemohon.")).toHaveAttribute(
      "data-slot",
      "card-description",
    );
    expect(screen.getByText("Isi metadata").closest('[data-slot="card-content"]')).toBeTruthy();
    expect(screen.getByText("Isi metadata").closest('[data-slot="card"]')).toHaveClass(
      "rounded-xl",
      "shadow-none",
    );
  });

  it("keeps the sidebar control and PPID identity area free of divider lines", () => {
    renderAdminLayout();

    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
    expect(screen.getByText("PPID Kabupaten Bojonegoro")).toBeInTheDocument();
    expect(screen.getByText("Sistem internal")).toBeInTheDocument();
    const sidebarHeader = document.querySelector('[data-slot="sidebar-header"]');
    if (sidebarHeader) expect(sidebarHeader).not.toHaveClass("border-b");
  });

  it("uses the full available shell width with responsive gutters", () => {
    renderAdminLayout();

    const contentWrapper = screen.getByText("Isi halaman").parentElement;
    expect(contentWrapper).toHaveClass("min-w-0", "flex-1", "px-4", "md:px-6");
    expect(contentWrapper).not.toHaveClass("max-w-[1280px]");

    const headerWrapper = screen.getByRole("banner").firstElementChild;
    expect(headerWrapper).toHaveClass("w-full", "px-4", "md:px-6");
    expect(headerWrapper).not.toHaveClass("max-w-[1280px]");
  });

  it("uses control-radius sizing for sidebar interactive elements", () => {
    renderAdminLayout("/admin");

    const berandaLink = screen
      .getAllByRole("link", { name: /beranda/i })
      .find((item) => item.getAttribute("href") === "/admin");

    expect(berandaLink).toHaveClass("rounded-md");
    expect(berandaLink).not.toHaveClass("rounded-lg");
    expect(screen.getByRole("button", { name: "Menu akun" })).toHaveClass("rounded-md");
    expect(screen.getByRole("button", { name: "Menu akun" })).not.toHaveClass("rounded-xl");
  });

  it("keeps the redesigned login shell at 16px mobile and 24px desktop gutters", async () => {
    authState.isAuthenticated = false;

    const { container } = render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    await screen.findByRole("heading", { name: /masuk ke dashboard ppid/i });

    expect(container.querySelector('[data-slot="app-header"]')).toBeInTheDocument();
    const contentWrapper = screen
      .getByRole("heading", { name: /masuk ke dashboard ppid/i })
      .closest("div.flex-1");
    expect(contentWrapper).toHaveClass("px-4", "md:px-6");
    expect(contentWrapper).not.toHaveClass("lg:px-8");
  });

  it("avoids duplicating horizontal gutters inside the dashboard page surface", async () => {
    apiFetchMock.mockImplementation(() => new Promise(() => {}));

    const { container } = render(
      <MemoryRouter>
        <AdminDashboardPage />
      </MemoryRouter>,
    );

    await screen.findByRole("heading", { name: "Dashboard PPID" });

    expect(container.firstElementChild).toHaveClass("py-1", "md:py-2");
    expect(container.firstElementChild).not.toHaveClass("p-4");
    expect(container.firstElementChild).not.toHaveClass("sm:p-6");
    expect(container.firstElementChild).not.toHaveClass("lg:p-8");
  });

  it("shows dashboard skeletons while summary data is still loading", async () => {
    apiFetchMock.mockImplementation(() => new Promise(() => {}));

    const { container } = render(
      <MemoryRouter>
        <AdminDashboardPage />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "Dashboard PPID" })).toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(screen.getByText("Memuat statistik dashboard")).toBeInTheDocument();
    expect(screen.getByText("Memuat grafik aktivitas")).toBeInTheDocument();
    expect(screen.queryByText("Memuat data...")).not.toBeInTheDocument();
  });

  it("renders an empty state when there are no recent applications", async () => {
    apiFetchMock.mockImplementation((path: string) => {
      if (path === "/api/admin/dashboard/summary") {
        return Promise.resolve({
          total: 0,
          pending: 0,
          in_progress: 0,
          approved: 0,
          rejected: 0,
          objections_total: 0,
          objections_pending: 0,
          objections_in_progress: 0,
          objections_responded: 0,
        });
      }
      if (path.startsWith("/api/admin/dashboard/performance")) {
        return Promise.resolve(performanceFixture);
      }
      if (path.startsWith("/api/admin/dashboard/activity")) {
        return Promise.resolve([{ date: "2026-08-14", requests: 2, objections: 1 }]);
      }
      return Promise.resolve([]);
    });

    const { container } = render(
      <MemoryRouter>
        <AdminDashboardPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Belum ada permohonan.")).toBeInTheDocument();
    expect(container.querySelector('[data-slot="empty"]')).toBeTruthy();
    expect(screen.getByRole("status")).toHaveTextContent("Belum ada permohonan.");
    expect(
      screen.getByText("Data aktivitas permohonan dan keberatan 30 hari terakhir"),
    ).toBeInTheDocument();
  });

  it("renders a retryable alert when dashboard loading fails", async () => {
    let summaryAttempts = 0;
    apiFetchMock.mockImplementation((path: string) => {
      if (path === "/api/admin/dashboard/summary") {
        summaryAttempts += 1;
        if (summaryAttempts === 1) {
          return Promise.reject(new Error("Dashboard gagal dimuat."));
        }
        return Promise.resolve({
          total: 1,
          pending: 1,
          in_progress: 0,
          approved: 0,
          rejected: 0,
          objections_total: 0,
          objections_pending: 0,
          objections_in_progress: 0,
          objections_responded: 0,
        });
      }
      if (path.startsWith("/api/admin/dashboard/performance")) {
        return Promise.resolve(performanceFixture);
      }
      return Promise.resolve([]);
    });

    render(
      <MemoryRouter>
        <AdminDashboardPage />
      </MemoryRouter>,
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Dashboard gagal dimuat.");

    fireEvent.click(screen.getByRole("button", { name: /coba lagi/i }));

    await waitFor(() => {
      expect(summaryAttempts).toBe(2);
      expect(apiFetchMock).toHaveBeenCalledWith(
        "/api/admin/dashboard/summary",
        expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
      );
    });
  });

  it("shows service performance averages, sample counts, and refetches on period change", async () => {
    apiFetchMock.mockImplementation((path: string) => {
      if (path === "/api/admin/dashboard/summary") {
        return Promise.resolve({
          total: 0,
          pending: 0,
          in_progress: 0,
          approved: 0,
          rejected: 0,
          objections_total: 0,
          objections_pending: 0,
          objections_in_progress: 0,
          objections_responded: 0,
        });
      }
      if (path.startsWith("/api/admin/dashboard/performance")) {
        return Promise.resolve(performanceFixture);
      }
      return Promise.resolve([]);
    });

    render(
      <MemoryRouter>
        <AdminDashboardPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("2 jam 15 menit · 42 tiket")).toBeInTheDocument();
    expect(screen.getByText("3 hari 4 jam · 38 tiket")).toBeInTheDocument();
    expect(screen.getByText("4 jam 10 menit · 6 tiket")).toBeInTheDocument();
    expect(screen.getByText("5 hari · 4 tiket")).toBeInTheDocument();
    expect(
      screen.getByText("Berdasarkan tanggal respons pertama atau penyelesaian."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "7 hari terakhir" }));

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        "/api/admin/dashboard/performance?days=7",
        expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
      );
    });
  });

  it("distinguishes an empty performance report from a failed one and retries", async () => {
    let performanceAttempts = 0;
    apiFetchMock.mockImplementation((path: string) => {
      if (path === "/api/admin/dashboard/summary") {
        return Promise.resolve({
          total: 0,
          pending: 0,
          in_progress: 0,
          approved: 0,
          rejected: 0,
          objections_total: 0,
          objections_pending: 0,
          objections_in_progress: 0,
          objections_responded: 0,
        });
      }
      if (path.startsWith("/api/admin/dashboard/performance")) {
        performanceAttempts += 1;
        if (performanceAttempts === 1) {
          return Promise.reject(new Error("Laporan kinerja gagal dimuat."));
        }
        return Promise.resolve({
          ...performanceFixture,
          requests: {
            first_response: { average_seconds: null, count: 0 },
            resolution: { average_seconds: null, count: 0 },
          },
          objections: {
            first_response: { average_seconds: null, count: 0 },
            resolution: { average_seconds: null, count: 0 },
          },
        });
      }
      return Promise.resolve([]);
    });

    render(
      <MemoryRouter>
        <AdminDashboardPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Statistik kinerja gagal dimuat")).toBeInTheDocument();
    expect(screen.getByText("Laporan kinerja gagal dimuat.")).toBeInTheDocument();
    expect(screen.queryByText("Belum ada data")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /coba lagi/i }));

    expect(await screen.findAllByText("Belum ada data")).toHaveLength(4);
    expect(performanceAttempts).toBe(2);
  });

  it("announces collection loading with responsive skeleton structures", () => {
    const { container } = render(
      <CollectionShell loading toolbar={<div>Toolbar</div>}>
        <div>Rows</div>
      </CollectionShell>,
    );

    const status = screen.getByRole("status", { name: "Memuat data" });
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(container.querySelector('[data-loading-view="desktop"]')).toBeTruthy();
    expect(container.querySelector('[data-loading-view="mobile"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(4);
  });

  it("announces the empty async state as a status", () => {
    render(
      <CollectionShell
        toolbar={<div>Toolbar</div>}
        loading={false}
        empty={<div>Belum ada data</div>}
        error={null}
        pagination={null}
      >
        <div>Rows</div>
      </CollectionShell>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Belum ada data");
  });
});

describe("admin request workflows", () => {
  it("keeps the queue application query parameters intact", async () => {
    apiFetchMock.mockResolvedValueOnce({ items: [applicationSummaryFixture], total: 1 });

    renderApplicationsPage("/admin/permohonan/antrian?page=2&search=Siti", "queue");

    await screen.findByRole("heading", { name: "Antrian Permohonan" });

    expect(apiFetchMock).toHaveBeenCalledWith(
      "/api/admin/permohonan?status=pending&sort=oldest&page=2&page_size=10&search=Siti",
      expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
    );
  });

  it("updates application pagination through previous and next controls", async () => {
    apiFetchMock.mockResolvedValue({ items: [applicationSummaryFixture], total: 21 });

    renderApplicationsPage("/admin/permohonan/antrian?page=2", "queue");

    await screen.findByRole("heading", { name: "Antrian Permohonan" });
    fireEvent.click(screen.getByRole("button", { name: "Berikutnya" }));

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenNthCalledWith(
        2,
        "/api/admin/permohonan?status=pending&sort=oldest&page=3&page_size=10",
        expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Sebelumnya" }));

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenNthCalledWith(
        3,
        "/api/admin/permohonan?status=pending&sort=oldest&page=2&page_size=10",
        expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
      );
    });
  });

  it("keeps the history application status filter and resets search submissions to page one", async () => {
    apiFetchMock
      .mockResolvedValueOnce({ items: [applicationSummaryFixture], total: 1 })
      .mockResolvedValueOnce({ items: [applicationSummaryFixture], total: 1 });

    renderApplicationsPage("/admin/permohonan/riwayat?page=3&search=lama", "history");

    await screen.findByRole("heading", { name: "Riwayat Permohonan" });
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/admin/permohonan?status=approved%2Crejected&sort=newest&page=3&page_size=10&search=lama",
      expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
    );

    fireEvent.change(screen.getByLabelText("Cari permohonan"), {
      target: { value: "  baru  " },
    });
    fireEvent.submit(screen.getByRole("search"));

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenNthCalledWith(
        2,
        "/api/admin/permohonan?status=approved%2Crejected&sort=newest&page=1&page_size=10&search=baru",
        expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
      );
    });
  });

  it("renders both the application table and the mobile card list with detail links", async () => {
    apiFetchMock.mockResolvedValueOnce({ items: [applicationSummaryFixture], total: 1 });

    renderApplicationsPage("/admin/permohonan/antrian", "queue");

    expect(await screen.findAllByText("REQ-007")).toHaveLength(2);

    expect(screen.getByRole("table")).toBeInTheDocument();
    const mobileList = screen.getByRole("list", { name: "Daftar permohonan mobile" });
    expect(within(mobileList).getByText("REQ-007")).toBeInTheDocument();
    expect(within(mobileList).getByRole("link", { name: /detail/i })).toHaveAttribute(
      "href",
      "/admin/permohonan/7",
    );
    expect(screen.getAllByText("REQ-007")[0]).toHaveClass("rounded-full");
  });

  it("keeps the objection queue query intact and renders mobile cards", async () => {
    apiFetchMock.mockResolvedValueOnce({ items: [objectionSummaryFixture], total: 1 });

    renderObjectionsPage("/admin/keberatan/antrian?search=Aminah", "queue");

    await screen.findByRole("heading", { name: "Antrian Keberatan" });

    expect(apiFetchMock).toHaveBeenCalledWith(
      "/api/admin/keberatan?status=pending&sort=oldest&page=1&page_size=10&search=Aminah",
      expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
    );
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Daftar keberatan mobile" })).toBeInTheDocument();
  });

  it("updates objection pagination through previous and next controls", async () => {
    apiFetchMock.mockResolvedValue({ items: [objectionSummaryFixture], total: 21 });

    renderObjectionsPage("/admin/keberatan/antrian?page=2", "queue");

    await screen.findByRole("heading", { name: "Antrian Keberatan" });
    fireEvent.click(screen.getByRole("button", { name: "Berikutnya" }));

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenNthCalledWith(
        2,
        "/api/admin/keberatan?status=pending&sort=oldest&page=3&page_size=10",
        expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Sebelumnya" }));

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenNthCalledWith(
        3,
        "/api/admin/keberatan?status=pending&sort=oldest&page=2&page_size=10",
        expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
      );
    });
  });

  it("keeps the objection history status filter and resets search to page one", async () => {
    apiFetchMock
      .mockResolvedValueOnce({ items: [objectionSummaryFixture], total: 1 })
      .mockResolvedValueOnce({ items: [objectionSummaryFixture], total: 1 });

    renderObjectionsPage("/admin/keberatan/riwayat?page=4&search=lama", "history");

    await screen.findByRole("heading", { name: "Riwayat Keberatan" });
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/admin/keberatan?status=responded&sort=newest&page=4&page_size=10&search=lama",
      expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
    );

    fireEvent.change(screen.getByLabelText("Cari keberatan"), {
      target: { value: "  baru  " },
    });
    fireEvent.submit(screen.getByRole("search"));

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenNthCalledWith(
        2,
        "/api/admin/keberatan?status=responded&sort=newest&page=1&page_size=10&search=baru",
        expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
      );
    });
  });

  it("returns from a detail page to the previous list page, tab, and keyword", async () => {
    apiFetchMock.mockImplementation((path: string) => {
      if (path.startsWith("/api/admin/permohonan?")) {
        return Promise.resolve({ items: [applicationSummaryFixture], total: 21 });
      }
      if (path === "/api/admin/permohonan/7") {
        return Promise.resolve(applicationDetailFixture);
      }
      return Promise.resolve([]);
    });

    function LocationProbe() {
      const location = useLocation();
      return (
        <output data-testid="location-probe">{`${location.pathname}${location.search}`}</output>
      );
    }

    render(
      <MemoryRouter initialEntries={["/admin/permohonan/antrian?page=2&search=Siti"]}>
        <LocationProbe />
        <Routes>
          <Route
            path="/admin/permohonan/antrian"
            element={<AdminApplicationsPage mode="queue" />}
          />
          <Route path="/admin/permohonan/:id" element={<AdminApplicationDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole("heading", { name: "Antrian Permohonan" });
    const detailLinks = await screen.findAllByRole("link", { name: /detail/i });
    const firstDetailLink = detailLinks[0];
    if (!firstDetailLink) throw new Error("Detail link tidak tersedia");
    fireEvent.click(firstDetailLink);

    await screen.findByRole("heading", { name: "Detail Permohonan" });
    fireEvent.click(screen.getByRole("link", { name: /kembali/i }));

    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent(
        "/admin/permohonan/antrian?page=2&search=Siti",
      );
    });
    expect(await screen.findByRole("heading", { name: "Antrian Permohonan" })).toBeInTheDocument();
    expect(screen.getByLabelText("Cari permohonan")).toHaveValue("Siti");
    expect(screen.getByRole("link", { name: "Antrean" })).toHaveAttribute("aria-current", "page");
  });

  it("shows waiting and processing badges with both durations in the queue", async () => {
    apiFetchMock.mockResolvedValue({
      items: [
        {
          ...applicationSummaryFixture,
          status: "in_progress",
          first_responded_at: "2026-08-10T09:00:00Z",
        },
      ],
      total: 1,
      server_now: "2026-08-10T10:00:00Z",
    });

    const queue = renderApplicationsPage("/admin/permohonan/antrian", "queue");

    await screen.findByRole("heading", { name: "Antrian Permohonan" });
    expect(
      screen.getByText("Permohonan yang menunggu atau sedang diproses admin."),
    ).toBeInTheDocument();
    expect((await screen.findAllByText("Sedang Diproses")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("1 jam").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Berjalan/).length).toBeGreaterThan(0);
    queue.unmount();

    apiFetchMock.mockResolvedValue({
      items: [{ ...applicationSummaryFixture, status: "approved" }],
      total: 1,
      server_now: "2026-08-10T10:00:00Z",
    });

    renderApplicationsPage("/admin/permohonan/riwayat", "history");

    expect(await screen.findAllByText("Disetujui")).toHaveLength(2);
    expect(screen.queryByText("Menunggu")).not.toBeInTheDocument();
  });

  it("shows the shared queue counter in tabs and separates search results from the total", async () => {
    apiFetchMock.mockImplementation((path: string) => {
      if (path === "/api/admin/dashboard/summary") {
        return Promise.resolve({
          total: 30,
          pending: 21,
          in_progress: 0,
          approved: 5,
          rejected: 4,
          objections_total: 3,
          objections_pending: 2,
          objections_in_progress: 0,
          objections_responded: 1,
        });
      }
      if (path.startsWith("/api/admin/permohonan?")) {
        return Promise.resolve({ items: [applicationSummaryFixture], total: 4 });
      }
      return Promise.resolve([]);
    });

    render(
      <QueueSummaryProvider>
        <MemoryRouter initialEntries={["/admin/permohonan/antrian?search=Siti&page=1"]}>
          <Routes>
            <Route
              path="/admin/permohonan/:view"
              element={<AdminApplicationsPage mode="queue" />}
            />
          </Routes>
        </MemoryRouter>
      </QueueSummaryProvider>,
    );

    await screen.findByRole("heading", { name: "Antrian Permohonan" });
    expect((await screen.findAllByText("21")).length).toBeGreaterThan(0);
    expect(await screen.findByText("4 hasil pencarian dari 21 permohonan")).toBeInTheDocument();
  });

  it("reuses the layout summary for dashboard statistics without refetching it", async () => {
    apiFetchMock.mockImplementation((path: string) => {
      if (path === "/api/admin/dashboard/summary") {
        return Promise.resolve({
          total: 9,
          pending: 5,
          in_progress: 1,
          approved: 2,
          rejected: 2,
          objections_total: 3,
          objections_pending: 2,
          objections_in_progress: 0,
          objections_responded: 1,
        });
      }
      if (path.startsWith("/api/admin/dashboard/performance")) {
        return Promise.resolve(performanceFixture);
      }
      return Promise.resolve([]);
    });

    render(
      <QueueSummaryProvider>
        <MemoryRouter>
          <AdminDashboardPage />
        </MemoryRouter>
      </QueueSummaryProvider>,
    );

    await screen.findByRole("heading", { name: "Dashboard PPID" });
    expect(await screen.findByText("9")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /5 Permohonan menunggu/i })).toHaveAttribute(
      "href",
      "/admin/permohonan/antrian?status=pending&sort=oldest",
    );
    expect(screen.getByRole("link", { name: /1 Permohonan sedang diproses/i })).toHaveAttribute(
      "href",
      "/admin/permohonan/antrian?status=in_progress&sort=oldest",
    );
    expect(screen.getByRole("link", { name: /2 Keberatan menunggu/i })).toHaveAttribute(
      "href",
      "/admin/keberatan/antrian?status=pending&sort=oldest",
    );
    expect(screen.getByRole("link", { name: /0 Keberatan sedang diproses/i })).toHaveAttribute(
      "href",
      "/admin/keberatan/antrian?status=in_progress&sort=oldest",
    );

    const summaryCalls = apiFetchMock.mock.calls.filter(
      (call) => call[0] === "/api/admin/dashboard/summary",
    );
    expect(summaryCalls).toHaveLength(1);
  });
});

describe("admin detail workflows", () => {
  it("keeps the application back link logic and download endpoint", async () => {
    apiFetchMock.mockResolvedValueOnce(applicationDetailFixture);
    downloadFileMock.mockResolvedValueOnce(undefined);

    renderApplicationDetail("/admin/permohonan/7");

    expect(await screen.findByRole("link", { name: /kembali/i })).toHaveAttribute(
      "href",
      "/admin/permohonan/antrian",
    );

    fireEvent.click(screen.getByRole("button", { name: /unduh hasil jawaban\.pdf/i }));

    await waitFor(() => {
      expect(downloadFileMock).toHaveBeenCalledWith("/api/admin/berkas/55/download", "jawaban.pdf");
    });
  });

  it("submits application approvals as multipart form data", async () => {
    apiFetchMock
      .mockResolvedValueOnce(applicationDetailFixture)
      .mockResolvedValueOnce({
        ...applicationDetailFixture,
        status: "in_progress",
        first_responded_at: "2026-08-10T08:30:00Z",
        first_responded_by_user_id: 1,
      })
      .mockResolvedValueOnce({
        ...applicationDetailFixture,
        status: "approved",
        admin_response: "Jawaban final",
        first_responded_at: "2026-08-10T08:30:00Z",
        processed_at: "2026-08-10T10:00:00Z",
      });

    renderApplicationDetail("/admin/permohonan/7");

    expect(screen.queryByRole("button", { name: /setujui/i })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /mulai proses/i }));

    await screen.findByRole("button", { name: /setujui/i });

    fireEvent.click(screen.getByRole("button", { name: /setujui/i }));
    fireEvent.change(screen.getByLabelText(/jawaban admin/i), {
      target: { value: "Jawaban final" },
    });
    const resultFile = new File(["hasil"], "hasil.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText(/berkas hasil/i), {
      target: { files: [resultFile] },
    });
    fireEvent.click(screen.getByRole("button", { name: /konfirmasi persetujuan/i }));

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        "/api/admin/permohonan/7/approve",
        expect.objectContaining({
          method: "POST",
          body: expect.any(FormData) as unknown,
        }),
      );
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Permohonan disetujui.");

    const lastCall: unknown = apiFetchMock.mock.calls.at(-1);
    const requestInit =
      isUnknownArray(lastCall) && lastCall.length > 1 && typeof lastCall[1] === "object"
        ? lastCall[1]
        : null;
    const requestBody = requestInit && "body" in requestInit ? requestInit["body"] : undefined;
    expect(requestBody).toBeInstanceOf(FormData);
    if (!(requestBody instanceof FormData)) throw new Error("FormData request missing");
    expect(requestBody.get("admin_response")).toBe("Jawaban final");
    const uploadedResult = requestBody.get("result");
    expect(uploadedResult).toBeInstanceOf(File);
    expect(uploadedResult instanceof File ? uploadedResult.name : "").toBe("hasil.pdf");
  });

  it("disables the start button while saving and reloads the ticket after a failed start", async () => {
    let detailCalls = 0;
    let resolveStart: (() => void) | undefined;
    apiFetchMock.mockImplementation((path: string) => {
      if (path === "/api/admin/permohonan/7") {
        detailCalls += 1;
        return Promise.resolve(
          detailCalls === 1
            ? applicationDetailFixture
            : {
                ...applicationDetailFixture,
                status: "in_progress",
                first_responded_at: "2026-08-10T08:30:00Z",
                first_responded_by_user_id: 1,
              },
        );
      }
      if (path === "/api/admin/permohonan/7/start") {
        return new Promise((_resolve, reject) => {
          resolveStart = () => {
            reject(new Error("Permohonan sudah selesai diproses"));
          };
        });
      }
      return Promise.resolve([]);
    });

    renderApplicationDetail("/admin/permohonan/7");

    const start = await screen.findByRole("button", { name: /mulai proses/i });
    fireEvent.click(start);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /memulai/i })).toBeDisabled();
    });

    resolveStart?.();

    expect(await screen.findByText("Permohonan sudah selesai diproses")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /setujui/i })).toBeInTheDocument();
    expect(detailCalls).toBe(2);
  });

  it("marks the result file field invalid for unsupported uploads without changing the approval payload contract", async () => {
    apiFetchMock.mockResolvedValueOnce(applicationDetailFixture).mockResolvedValueOnce({
      ...applicationDetailFixture,
      status: "in_progress",
      first_responded_at: "2026-08-10T08:30:00Z",
      first_responded_by_user_id: 1,
    });

    renderApplicationDetail("/admin/permohonan/7");

    fireEvent.click(await screen.findByRole("button", { name: /mulai proses/i }));

    await screen.findByRole("button", { name: /setujui/i });

    fireEvent.click(screen.getByRole("button", { name: /setujui/i }));
    const invalidFile = new File(["bad"], "hasil.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText(/berkas hasil/i), {
      target: { files: [invalidFile] },
    });
    fireEvent.click(screen.getByRole("button", { name: /konfirmasi persetujuan/i }));

    expect(
      await screen.findByText(/berkas hasil harus pdf, doc, docx, xls, atau xlsx/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/berkas hasil/i)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/berkas hasil/i).closest('[data-slot="field"]')).toHaveAttribute(
      "data-invalid",
      "true",
    );
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
  });

  it("marks the rejection field invalid before posting and keeps the payload unchanged", async () => {
    apiFetchMock
      .mockResolvedValueOnce(applicationDetailFixture)
      .mockResolvedValueOnce({
        ...applicationDetailFixture,
        status: "in_progress",
        first_responded_at: "2026-08-10T08:30:00Z",
        first_responded_by_user_id: 1,
      })
      .mockResolvedValueOnce({
        ...applicationDetailFixture,
        status: "rejected",
        rejection_reason: "Dokumen pendukung belum memadai.",
        first_responded_at: "2026-08-10T08:30:00Z",
        processed_at: "2026-08-10T10:00:00Z",
      });

    renderApplicationDetail("/admin/permohonan/7");

    fireEvent.click(await screen.findByRole("button", { name: /mulai proses/i }));

    await screen.findByRole("button", { name: /tolak/i });

    fireEvent.click(screen.getByRole("button", { name: /tolak/i }));
    fireEvent.click(screen.getByRole("button", { name: /konfirmasi penolakan/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Alasan penolakan wajib diisi.");
    expect(screen.getByLabelText(/alasan penolakan/i)).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(screen.getByLabelText(/alasan penolakan/i), {
      target: { value: "Dokumen pendukung belum memadai." },
    });
    fireEvent.click(screen.getByRole("button", { name: /konfirmasi penolakan/i }));

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        "/api/admin/permohonan/7/reject",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ rejection_reason: "Dokumen pendukung belum memadai." }),
        }),
      );
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Permohonan ditolak.");
  });

  it("shows Tidak tercatat for a completed legacy ticket without a first response", async () => {
    apiFetchMock.mockResolvedValueOnce({
      ...applicationDetailFixture,
      status: "approved",
      first_responded_at: null,
      processed_at: "2026-08-10T16:00:00Z",
      admin_response: "Jawaban lama.",
    });

    renderApplicationDetail("/admin/permohonan/7");

    expect((await screen.findAllByText("Tidak tercatat")).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("8 jam")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /mulai proses/i })).not.toBeInTheDocument();
  });

  it("shows KTP and TOR labels for applicant documents", async () => {
    apiFetchMock.mockResolvedValueOnce(applicationDetailFixture);

    renderApplicationDetail("/admin/permohonan/7");

    await screen.findByText(/KTP · ktp-siti\.pdf/i);
    expect(screen.getByText(/TOR · tor-siti\.pdf/i)).toBeInTheDocument();
  });

  it("keeps the objection back link, download endpoint, and response payload", async () => {
    apiFetchMock
      .mockResolvedValueOnce(objectionDetailFixture)
      .mockResolvedValueOnce({
        ...objectionDetailFixture,
        status: "in_progress",
        first_responded_at: "2026-08-12T10:00:00Z",
        first_responded_by_user_id: 1,
      })
      .mockResolvedValueOnce({
        ...objectionDetailFixture,
        status: "responded",
        admin_response: "Keberatan diterima sebagian.",
        first_responded_at: "2026-08-12T10:00:00Z",
        processed_at: "2026-08-12T12:00:00Z",
      });
    downloadFileMock.mockResolvedValueOnce(undefined);

    renderObjectionDetail("/admin/keberatan/9");

    expect(await screen.findByRole("link", { name: /kembali/i })).toHaveAttribute(
      "href",
      "/admin/keberatan/antrian",
    );

    fireEvent.click(screen.getByRole("button", { name: /^unduh$/i }));

    await waitFor(() => {
      expect(downloadFileMock).toHaveBeenCalledWith(
        "/api/admin/keberatan/9/berkas/download?jenis_berkas=dokumen_pendukung",
        "keberatan.pdf",
      );
    });

    fireEvent.click(await screen.findByRole("button", { name: /mulai proses/i }));
    fireEvent.click(await screen.findByRole("button", { name: /berikan tanggapan/i }));
    fireEvent.click(screen.getByRole("button", { name: /konfirmasi tanggapan/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Tanggapan tertulis wajib diisi.");
    expect(screen.getByLabelText(/tanggapan tertulis/i)).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(screen.getByLabelText(/tanggapan tertulis/i), {
      target: { value: "Keberatan diterima sebagian." },
    });
    fireEvent.click(screen.getByRole("button", { name: /konfirmasi tanggapan/i }));

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        "/api/admin/keberatan/9/respond",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ admin_response: "Keberatan diterima sebagian." }),
        }),
      );
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Tanggapan keberatan tersimpan.");
  });
});
