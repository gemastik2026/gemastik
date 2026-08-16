import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SkillCollection } from "@/components/agents/skill-collection";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const baseId = "00000000-0000-4000-8000-0000000000";

function item(overrides: Partial<{
  id: string;
  name: string;
  description: string;
  publicationStatus: "published" | "unpublished";
  archivedAt: string | null;
  activePackageRevisionId: string;
  lockVersion: number;
  updatedAt: string;
  systemRole: "skill_creator_workflow" | null;
  owner: ResourceOwnerSummary;
}> = {}) {
  return {
    id: overrides.id ?? `${baseId}11`,
    name: overrides.name ?? "Layanan PPID",
    description: overrides.description ?? "Menjawab pertanyaan layanan PPID.",
    publicationStatus: overrides.publicationStatus ?? "unpublished",
    archivedAt: overrides.archivedAt ?? null,
    activePackageRevisionId: overrides.activePackageRevisionId ?? `${baseId}22`,
    lockVersion: overrides.lockVersion ?? 3,
    updatedAt: overrides.updatedAt ?? "2025-06-01T00:00:00.000Z",
    systemRole: overrides.systemRole ?? null,
    owner: overrides.owner,
  };
}

function published(...overrides: Parameters<typeof item>) {
  return item({ publicationStatus: "published", ...overrides[0] });
}

function unpublished(...overrides: Parameters<typeof item>) {
  return item({ publicationStatus: "unpublished", ...overrides[0] });
}

function archived(...overrides: Parameters<typeof item>) {
  return item({ publicationStatus: "unpublished", archivedAt: "2025-06-15T00:00:00.000Z", ...overrides[0] });
}

const sampleItems = [
  published({ id: `${baseId}01`, name: "Layanan PPID", description: "Menjawab pertanyaan layanan PPID" }),
  unpublished({ id: `${baseId}02`, name: "Pengaduan", description: "Menangani pengaduan masyarakat" }),
  published({ id: `${baseId}03`, name: "Informasi Publik", description: "Menyediakan informasi publik" }),
  archived({ id: `${baseId}04`, name: "Legacy Skill", description: "Skill lama yang sudah tidak dipakai" }),
  published({ id: `${baseId}05`, name: "Permohonan", description: "Memproses permohonan informasi" }),
  unpublished({ id: `${baseId}06`, name: "Draf Skill", description: "Skill dalam pengembangan" }),
];

const agentBase = "/workspace/test/skills";

async function openMenu(name: string) {
  const user = userEvent.setup();
  const btn = screen.getByRole("button", { name: `Buka tindakan ${name}` });
  await user.click(btn);
  return user;
}

async function clickMenuItem(name: string, itemName: string) {
  const user = await openMenu(name);
  const item = await screen.findByRole("menuitem", { name: itemName });
  await user.click(item);
  return user;
}

describe("SkillCollection", () => {
  it("separates the manual editor and Skill Creator navigation", async () => {
    render(
      <SkillCollection
        items={[sampleItems[0]!]}
        skillsBasePath="/platform/skills"
        creatorEnabled
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Tambah Skill" })).toHaveAttribute("href", "/platform/skills/new");
    expect(screen.getByRole("button", { name: "Skill Creator" })).toHaveAttribute("href", "/platform/skills/creator/new");

    await openMenu("Layanan PPID");
    expect(await screen.findByRole("menuitem", { name: "Buka" })).toBeInTheDocument();
    expect(await screen.findByRole("menuitem", { name: "Buka di Skill Creator" })).toBeInTheDocument();
  });

  it("hides Creator links when the feature is disabled", async () => {
    render(
      <SkillCollection
        items={[sampleItems[0]!]}
        skillsBasePath="/platform/skills"
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Skill Creator" })).not.toBeInTheDocument();
    await openMenu("Layanan PPID");
    expect(screen.queryByRole("menuitem", { name: "Buka di Skill Creator" })).not.toBeInTheDocument();
  });

  it("shows Platform and inactive institution owner labels", () => {
    render(
      <SkillCollection
        items={[
          item({
            id: `${baseId}31`,
            owner: {
              ownerScope: "platform",
              institutionId: null,
              institutionSlug: null,
              institutionName: null,
              institutionStatus: null,
            },
          }),
          item({
            id: `${baseId}32`,
            name: "Arsip Kota",
            owner: {
              ownerScope: "institution",
              institutionId: `${baseId}41`,
              institutionSlug: "kota",
              institutionName: "PPID Kota",
              institutionStatus: "inactive",
            },
          }),
        ]}
        skillsBasePath="/platform/skills"
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    expect(screen.getByText("Platform")).toBeInTheDocument();
    expect(screen.getByText("PPID Kota · Tidak aktif")).toBeInTheDocument();
  });

  it("renders the Platform-only owner filter with All/Platform/institution options", () => {
    render(
      <SkillCollection
        items={sampleItems}
        skillsBasePath="/platform/skills"
        ownerFilter={`${baseId}41`}
        ownerOptions={[
          { value: `${baseId}41`, label: "PPID Kota · Aktif" },
          { value: `${baseId}42`, label: "Arsip Daerah · Tidak aktif" },
        ]}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    const filter = screen.getByLabelText("Pemilik") as HTMLSelectElement;
    expect(filter).toHaveValue(`${baseId}41`);
    const options = Array.from(filter.options).map((option) => option.textContent);
    expect(options).toEqual(["Semua", "Platform", "PPID Kota · Aktif", "Arsip Daerah · Tidak aktif"]);
  });

  it("does not render an owner filter without owner options (workspace Skills portal)", () => {
    render(
      <SkillCollection
        items={sampleItems}
        skillsBasePath="/workspace/dinas/skills"
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    expect(screen.queryByLabelText("Pemilik")).not.toBeInTheDocument();
  });

  it("search filters by name", async () => {
    const user = userEvent.setup();
    render(
      <SkillCollection
        items={sampleItems}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    expect(screen.getByText("Layanan PPID")).toBeInTheDocument();
    expect(screen.getByText("Pengaduan")).toBeInTheDocument();
    expect(screen.getByText("Legacy Skill")).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText("Cari Skill..."), "Layanan");
    await waitFor(() => {
      expect(screen.queryByText("Pengaduan")).not.toBeInTheDocument();
    });
    expect(screen.queryByText("Legacy Skill")).not.toBeInTheDocument();
    expect(screen.getByText("Layanan PPID")).toBeInTheDocument();
  });

  it("tab filters show correct subsets", async () => {
    const user = userEvent.setup();
    render(
      <SkillCollection
        items={sampleItems}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    expect(screen.getAllByRole("row")).toHaveLength(7);

    await user.click(screen.getByRole("tab", { name: "Published" }));
    expect(screen.getByText("Layanan PPID")).toBeInTheDocument();
    expect(screen.getByText("Informasi Publik")).toBeInTheDocument();
    expect(screen.getByText("Permohonan")).toBeInTheDocument();
    expect(screen.queryByText("Pengaduan")).not.toBeInTheDocument();
    expect(screen.queryByText("Legacy Skill")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Unpublished" }));
    expect(screen.getByText("Pengaduan")).toBeInTheDocument();
    expect(screen.getByText("Draf Skill")).toBeInTheDocument();
    expect(screen.queryByText("Layanan PPID")).not.toBeInTheDocument();
    expect(screen.queryByText("Legacy Skill")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Archived" }));
    expect(screen.getByText("Legacy Skill")).toBeInTheDocument();
    expect(screen.queryByText("Layanan PPID")).not.toBeInTheDocument();
    expect(screen.queryByText("Pengaduan")).not.toBeInTheDocument();
  });

  it("All tab shows everything", async () => {
    const user = userEvent.setup();
    render(
      <SkillCollection
        items={sampleItems}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    expect(screen.getAllByRole("row")).toHaveLength(7);

    await user.click(screen.getByRole("tab", { name: "Archived" }));
    await user.click(screen.getByRole("tab", { name: "All" }));
    expect(screen.getAllByRole("row")).toHaveLength(7);
  });

  it("archived rows not in published or unpublished tabs", async () => {
    const user = userEvent.setup();
    render(
      <SkillCollection
        items={sampleItems}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "Published" }));
    expect(screen.queryByText("Legacy Skill")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Unpublished" }));
    expect(screen.queryByText("Legacy Skill")).not.toBeInTheDocument();
  });

  it("create button links to /skills/new", () => {
    render(
      <SkillCollection
        items={sampleItems}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    const createBtn = screen.getByRole("button", { name: "Tambah Skill" });
    expect(createBtn.closest("a")).toHaveAttribute("href", `${agentBase}/skills/new`);
  });

  it("Open invokes router.push", async () => {
    push.mockReset();

    render(
      <SkillCollection
        items={[published()]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    await clickMenuItem("Layanan PPID", "Buka");
    expect(push).toHaveBeenCalledWith(`${agentBase}/skills/${baseId}11`);
  });

  it("Publish calls onPublish", async () => {
    const onPublish = vi.fn().mockResolvedValue(undefined);
    render(
      <SkillCollection
        items={[unpublished()]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={onPublish}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    await clickMenuItem("Layanan PPID", "Publikasikan");
    expect(onPublish).toHaveBeenCalledWith(`${baseId}11`, 3);
  });

  it("Unpublish calls onUnpublish", async () => {
    const onUnpublish = vi.fn().mockResolvedValue(undefined);
    render(
      <SkillCollection
        items={[published()]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={onUnpublish}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    await clickMenuItem("Layanan PPID", "Turunkan publikasi");
    expect(onUnpublish).toHaveBeenCalledWith(`${baseId}11`, 3);
  });

  it("Duplicate calls onDuplicate", async () => {
    const onDuplicate = vi.fn().mockResolvedValue(undefined);
    render(
      <SkillCollection
        items={[published()]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={onDuplicate}
      />,
    );

    await clickMenuItem("Layanan PPID", "Duplikasi");
    expect(onDuplicate).toHaveBeenCalledWith(`${baseId}11`, 3);
  });

  it("Archive calls onArchive", async () => {
    const onArchive = vi.fn().mockResolvedValue(undefined);
    render(
      <SkillCollection
        items={[unpublished()]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={onArchive}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    await clickMenuItem("Layanan PPID", "Arsipkan");
    expect(onArchive).toHaveBeenCalledWith(`${baseId}11`, 3);
  });

  it("Restore calls onRestore for archived items", async () => {
    const onRestore = vi.fn().mockResolvedValue(undefined);
    const restoreId = `${baseId}99`;
    render(
      <SkillCollection
        items={[archived({ id: restoreId, name: "Arsip Skill" })]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={onRestore}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    await clickMenuItem("Arsip Skill", "Pulihkan");
    expect(onRestore).toHaveBeenCalledWith(restoreId, 3);
  });

  it("Hard Delete shows dialog with correct warning text", async () => {
    render(
      <SkillCollection
        items={[published()]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    await clickMenuItem("Layanan PPID", "Hapus permanen");

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("Tindakan ini permanen");
    expect(dialog).toHaveTextContent("Histori paket Skill akan dihapus");
    expect(dialog).toHaveTextContent("Perubahan runtime berlaku langsung");
  });

  it("Hard Delete calls onHardDelete on confirm", async () => {
    const onHardDelete = vi.fn().mockResolvedValue(undefined);
    render(
      <SkillCollection
        items={[published()]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={onHardDelete}
        onDuplicate={vi.fn()}
      />,
    );

    await clickMenuItem("Layanan PPID", "Hapus permanen");
    await userEvent.click(screen.getByRole("button", { name: "Konfirmasi hapus permanen" }));

    expect(onHardDelete).toHaveBeenCalledWith(`${baseId}11`, 3);
  });

  it("Hard Delete dialog cancel closes dialog", async () => {
    render(
      <SkillCollection
        items={[published()]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    await clickMenuItem("Layanan PPID", "Hapus permanen");
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Batal" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("hard delete available from published (no forced unpublish)", async () => {
    render(
      <SkillCollection
        items={[published()]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    await openMenu("Layanan PPID");
    expect(await screen.findByRole("menuitem", { name: "Hapus permanen" })).toBeInTheDocument();
  });

  it("lifecycle conflicts preserve dialog and offer refresh", async () => {
    const onPublish = vi.fn().mockResolvedValue({ status: "conflict" });
    const onReloadCollection = vi.fn();

    render(
      <SkillCollection
        items={[unpublished()]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={onPublish}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
        onReloadCollection={onReloadCollection}
      />,
    );

    await clickMenuItem("Layanan PPID", "Publikasikan");

    await waitFor(() => {
      expect(screen.getByRole("alertdialog")).toHaveTextContent("Skill telah berubah");
    });
    expect(screen.getByRole("button", { name: "Muat ulang data" })).toBeInTheDocument();
  });

  it("cleanup-pending hard delete shows pending message", async () => {
    const onHardDelete = vi.fn().mockResolvedValue({
      status: "cleanup_pending",
      message: "Pembersihan penyimpanan sedang berlangsung.",
    });

    render(
      <SkillCollection
        items={[published()]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={onHardDelete}
        onDuplicate={vi.fn()}
      />,
    );

    await clickMenuItem("Layanan PPID", "Hapus permanen");
    await userEvent.click(screen.getByRole("button", { name: "Konfirmasi hapus permanen" }));

    expect(await screen.findByText("Pembersihan penyimpanan sedang berlangsung.")).toBeInTheDocument();
  });

  it("status badges show correct labels", () => {
    render(
      <SkillCollection
        items={[
          published({ name: "Published Skill" }),
          unpublished({ name: "Unpublished Skill" }),
          archived({ name: "Archived Skill" }),
        ]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    const cells = screen.getAllByRole("cell");
    const statusCellTexts = cells.map((c) => c.textContent).filter(Boolean);
    expect(statusCellTexts).toEqual(
      expect.arrayContaining(["Published", "Unpublished", "Archived"]),
    );
  });

  it("accessible names on dropdown trigger and table", () => {
    render(
      <SkillCollection
        items={[published()]}
        skillsBasePath={`${agentBase}/skills`}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Buka tindakan Layanan PPID" })).toBeInTheDocument();
  });

  it("renders System workflow badge only on system-role rows", () => {
    render(
      <SkillCollection
        items={[
          published({ name: "Workflow Skill", systemRole: "skill_creator_workflow" }),
          published({ name: "Normal Skill" }),
        ]}
        skillsBasePath={agentBase}
        onPublish={vi.fn()}
        onUnpublish={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onHardDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    const workflowRow = screen.getByText("Workflow Skill").closest("tr");
    expect(workflowRow).not.toBeNull();
    expect(workflowRow).toHaveTextContent("System workflow");
    const normalRow = screen.getByText("Normal Skill").closest("tr");
    expect(normalRow).not.toBeNull();
    expect(normalRow).not.toHaveTextContent("System workflow");
  });
});
