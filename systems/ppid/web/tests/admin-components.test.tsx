import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import AdminDashboardPage from "@/pages/admin/AdminDashboardPage"
import LoginPage from "@/pages/loginPage"
import { CollectionShell } from "@/components/admin/collection-shell"
import LayoutSidebar from "@/layouts/LayoutSidebar"
import { MetadataCard } from "@/components/admin/metadata-card"
import { PageHeader } from "@/components/admin/page-header"
import { AdminStatusBadge } from "@/components/admin/status-badge"

const { apiFetchMock, authState } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  authState: {
    isAuthenticated: true,
    isLoading: false,
  },
}))

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: authState.isAuthenticated ? { username: "admin" } : null,
    isAuthenticated: authState.isAuthenticated,
    isLoading: authState.isLoading,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}))

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api")

  return {
    ...actual,
    apiFetch: apiFetchMock,
  }
})

vi.mock("recharts", () => {
  const Container = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>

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
  }
})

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
  })
})

beforeEach(() => {
  apiFetchMock.mockReset()
  authState.isAuthenticated = true
  authState.isLoading = false
})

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
  )
}

describe("admin shell components", () => {
  it("maps each admin status to the required semantic badge variant", () => {
    const cases = [
      { kind: "application", status: "pending", label: "Menunggu", variant: "outline" },
      { kind: "application", status: "approved", label: "Disetujui", variant: "default" },
      { kind: "application", status: "rejected", label: "Ditolak", variant: "destructive" },
      { kind: "objection", status: "responded", label: "Ditanggapi", variant: "secondary" },
    ] as const

    for (const item of cases) {
      const { unmount } = render(
        <AdminStatusBadge kind={item.kind} status={item.status} />,
      )

      const badge = screen.getByText(item.label)
      expect(badge).toHaveAttribute("data-slot", "badge")
      expect(badge).toHaveAttribute("data-variant", item.variant)

      unmount()
    }
  })

  it("uses semantic destructive styling for rejected badges", () => {
    render(<AdminStatusBadge kind="application" status="rejected" />)

    expect(screen.getByText("Ditolak")).not.toHaveClass("text-white")
  })

  it("renders the page header title as the page heading", () => {
    render(
      <PageHeader
        eyebrow="PPID Admin"
        title="Antrian Permohonan"
        description="Permohonan yang masih menunggu tindakan admin."
        actions={<button type="button">Tambah</button>}
      />,
    )

    expect(
      screen.getByRole("heading", { level: 1, name: "Antrian Permohonan" }),
    ).toBeInTheDocument()
    expect(screen.getByText("PPID Admin")).toBeInTheDocument()
    expect(
      screen.getByText("Permohonan yang masih menunggu tindakan admin."),
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Tambah" })).toBeInTheDocument()
  })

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
    )

    expect(screen.getByText("Belum ada data")).toBeInTheDocument()
    expect(screen.queryByText("Rows")).not.toBeInTheDocument()
  })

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
    )

    expect(screen.getByRole("alert")).toHaveTextContent("Data gagal dimuat.")
    expect(screen.queryByText("Belum ada data")).not.toBeInTheDocument()
    expect(screen.queryByText("Rows")).not.toBeInTheDocument()
  })

  it("uses full card composition for metadata sections", () => {
    render(
      <MetadataCard
        title="Data Pemohon"
        description="Informasi identitas dasar pemohon."
      >
        <div>Isi metadata</div>
      </MetadataCard>,
    )

    expect(screen.getByText("Data Pemohon")).toHaveAttribute(
      "data-slot",
      "card-title",
    )
    expect(screen.getByText("Informasi identitas dasar pemohon.")).toHaveAttribute(
      "data-slot",
      "card-description",
    )
    expect(screen.getByText("Isi metadata").closest('[data-slot="card-content"]')).toBeTruthy()
  })

  it("keeps the shared shell content wrapper gutters around the 1280px layout", () => {
    renderAdminLayout()

    expect(screen.getByText("Isi halaman").parentElement).toHaveClass(
      "max-w-[1280px]",
      "px-4",
      "md:px-6",
    )
  })

  it("uses control-radius sizing for sidebar interactive elements", () => {
    renderAdminLayout("/admin")

    const berandaLink = screen
      .getAllByRole("link", { name: /beranda/i })
      .find((item) => item.getAttribute("href") === "/admin")

    expect(berandaLink).toHaveClass("rounded-md")
    expect(berandaLink).not.toHaveClass("rounded-lg")
    expect(screen.getByText("Administrator PPID").closest("button")).toHaveClass("rounded-md")
    expect(screen.getByText("Administrator PPID").closest("button")).not.toHaveClass("rounded-xl")
  })

  it("keeps the redesigned login shell at 16px mobile and 24px desktop gutters", async () => {
    authState.isAuthenticated = false

    const { container } = render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    )

    await screen.findByRole("heading", { name: /masuk ke dashboard ppid/i })

    expect(container.firstElementChild).toHaveClass("px-4", "md:px-6")
    expect(container.firstElementChild).not.toHaveClass("lg:px-8")
  })

  it("avoids duplicating horizontal gutters inside the dashboard page surface", async () => {
    apiFetchMock.mockImplementation(() => new Promise(() => {}))

    const { container } = render(
      <MemoryRouter>
        <AdminDashboardPage />
      </MemoryRouter>,
    )

    await screen.findByRole("heading", { name: "Dashboard PPID" })

    expect(container.firstElementChild).toHaveClass("py-4", "md:py-6", "lg:py-8")
    expect(container.firstElementChild).not.toHaveClass("p-4")
    expect(container.firstElementChild).not.toHaveClass("sm:p-6")
    expect(container.firstElementChild).not.toHaveClass("lg:p-8")
  })

  it("shows dashboard skeletons while summary data is still loading", async () => {
    apiFetchMock.mockImplementation(() => new Promise(() => {}))

    const { container } = render(
      <MemoryRouter>
        <AdminDashboardPage />
      </MemoryRouter>,
    )

    expect(await screen.findByRole("heading", { name: "Dashboard PPID" })).toBeInTheDocument()
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0)
    expect(screen.queryByText("Memuat data...")).not.toBeInTheDocument()
  })

  it("renders an empty state when there are no recent applications", async () => {
    apiFetchMock
      .mockResolvedValueOnce({
        total: 0,
        pending: 0,
        approved: 0,
        rejected: 0,
        objections_total: 0,
        objections_pending: 0,
        objections_responded: 0,
      })
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])

    const { container } = render(
      <MemoryRouter>
        <AdminDashboardPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText("Belum ada permohonan.")).toBeInTheDocument()
    expect(container.querySelector('[data-slot="empty"]')).toBeTruthy()
  })

  it("renders a retryable alert when dashboard loading fails", async () => {
    apiFetchMock.mockRejectedValueOnce(new Error("Dashboard gagal dimuat."))

    render(
      <MemoryRouter>
        <AdminDashboardPage />
      </MemoryRouter>,
    )

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent("Dashboard gagal dimuat.")

    apiFetchMock.mockReset()
    apiFetchMock
      .mockResolvedValueOnce({
        total: 1,
        pending: 1,
        approved: 0,
        rejected: 0,
        objections_total: 0,
        objections_pending: 0,
        objections_responded: 0,
      })
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])

    fireEvent.click(screen.getByRole("button", { name: /coba lagi/i }))

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        "/api/admin/dashboard/summary",
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      )
    })
  })
})
