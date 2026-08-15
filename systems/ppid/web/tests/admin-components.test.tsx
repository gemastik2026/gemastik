import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { CollectionShell } from "@/components/admin/collection-shell"
import { MetadataCard } from "@/components/admin/metadata-card"
import { PageHeader } from "@/components/admin/page-header"
import { AdminStatusBadge } from "@/components/admin/status-badge"

describe("admin shell components", () => {
  it("renders an approved application as a semantic badge", () => {
    render(<AdminStatusBadge kind="application" status="approved" />)

    expect(screen.getByText("Disetujui")).toHaveAttribute("data-slot", "badge")
  })

  it("renders an objection response badge with semantic copy", () => {
    render(<AdminStatusBadge kind="objection" status="responded" />)

    expect(screen.getByText("Ditanggapi")).toHaveAttribute("data-slot", "badge")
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
})
