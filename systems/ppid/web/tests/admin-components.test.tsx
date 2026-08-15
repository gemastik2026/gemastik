import { render, screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeAll, describe, expect, it, vi } from "vitest"
import { CollectionShell } from "@/components/admin/collection-shell"
import LayoutSidebar from "@/layouts/LayoutSidebar"
import { MetadataCard } from "@/components/admin/metadata-card"
import { PageHeader } from "@/components/admin/page-header"
import { AdminStatusBadge } from "@/components/admin/status-badge"

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { username: "admin" },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}))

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
})
