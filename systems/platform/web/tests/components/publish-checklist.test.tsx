import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PublishChecklist } from "@/components/publication/publish-checklist";
import { RollbackDialog } from "@/components/publication/rollback-dialog";
import { VersionTable } from "@/components/publication/version-table";
import type { PublishCheck } from "@/lib/publication/types";

const passing: PublishCheck[] = [
  { code: "IDENTITY_COMPLETE", passed: true, message: "Identitas lengkap.", objectIds: [] },
  { code: "ACTIVE_SKILL", passed: true, message: "Skill aktif tersedia.", objectIds: [] },
];

describe("PublishChecklist", () => {
  it("shows passing and blocking results with text instead of color alone", () => {
    render(<PublishChecklist
      agentName="Agent PPID"
      checks={[passing[0], { code: "ACTIVE_SKILL", passed: false, message: "Aktifkan minimal satu skill.", objectIds: [] }]}
      onPublish={vi.fn()}
    />);
    expect(screen.getByText("Lulus — Identitas lengkap.")).toBeInTheDocument();
    expect(screen.getByText("Terblokir — Aktifkan minimal satu skill.")).toBeInTheDocument();
  });

  it("disables publishing and exposes a focusable explanation while blocked", () => {
    render(<PublishChecklist
      agentName="Agent PPID"
      checks={[{ code: "IDENTITY_COMPLETE", passed: false, message: "Lengkapi identitas agent.", objectIds: [] }]}
      onPublish={vi.fn()}
    />);
    expect(screen.getByRole("button", { name: "Publikasikan draft" })).toBeDisabled();
    const explanation = screen.getByRole("status", { name: "Publikasi diblokir" });
    expect(explanation).toHaveAttribute("tabindex", "0");
    expect(explanation).toHaveTextContent("Lengkapi identitas agent.");
    explanation.focus();
    expect(explanation).toHaveFocus();
  });

  it("uses one primary publish action and requires dialog confirmation", async () => {
    const user = userEvent.setup();
    const onPublish = vi.fn().mockResolvedValue(undefined);
    render(<PublishChecklist agentName="Agent PPID" checks={passing} onPublish={onPublish} />);
    const trigger = screen.getByRole("button", { name: "Publikasikan draft" });
    expect(screen.getAllByRole("button", { name: "Publikasikan draft" })).toHaveLength(1);
    await user.click(trigger);
    expect(screen.getByRole("dialog", { name: "Publikasikan Agent PPID?" })).toBeInTheDocument();
    expect(onPublish).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Konfirmasi publikasi" }));
    expect(onPublish).toHaveBeenCalledTimes(1);
  });

  it("keeps a publication failure visible and permits a retry", async () => {
    const user = userEvent.setup();
    const onPublish = vi.fn().mockRejectedValueOnce(new Error("failed")).mockResolvedValueOnce(undefined);
    render(<PublishChecklist agentName="Agent PPID" checks={passing} onPublish={onPublish} />);
    await user.click(screen.getByRole("button", { name: "Publikasikan draft" }));
    const confirm = screen.getByRole("button", { name: "Konfirmasi publikasi" });
    await user.click(confirm);
    expect(await screen.findByRole("alert")).toHaveTextContent("Draft tidak dapat dipublikasikan");
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(2));
  });
});

const versions = [
  {
    id: "00000000-0000-4000-8000-000000000102",
    number: 2,
    snapshot: { name: "Agent baru", skills: [], agentKnowledge: [], scenarios: [] },
    publisherId: "00000000-0000-4000-8000-000000000100",
    publisherName: "Admin PPID",
    publishedAt: "2026-07-19T10:02:00.000Z",
    active: true,
  },
  {
    id: "00000000-0000-4000-8000-000000000101",
    number: 1,
    snapshot: { name: "Agent lama", skills: [], agentKnowledge: [], scenarios: [] },
    publisherId: "00000000-0000-4000-8000-000000000100",
    publisherName: "Admin PPID",
    publishedAt: "2026-07-19T10:01:00.000Z",
    active: false,
  },
];

describe("VersionTable", () => {
  it("shows immutable version metadata, active status, and a two-version comparison", () => {
    render(<VersionTable versions={versions} onRollback={vi.fn()} />);
    expect(screen.getByRole("cell", { name: "Versi 2" })).toBeInTheDocument();
    expect(screen.getAllByText("Admin PPID")).toHaveLength(2);
    expect(screen.getByText("Aktif")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Versi awal" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Versi akhir" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "name" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Agent lama" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Agent baru" })).toBeInTheDocument();
  });
});

describe("RollbackDialog", () => {
  it("warns that newer versions remain and confirms a secondary rollback action", async () => {
    const user = userEvent.setup();
    const onRollback = vi.fn().mockResolvedValue(undefined);
    render(<RollbackDialog version={versions[1]} onRollback={onRollback} />);
    await user.click(screen.getByRole("button", { name: "Aktifkan kembali versi 1" }));
    expect(screen.getByRole("alertdialog", { name: "Aktifkan kembali versi 1?" })).toBeInTheDocument();
    expect(screen.getByText(/Versi yang lebih baru tetap tersimpan/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Konfirmasi rollback" }));
    expect(onRollback).toHaveBeenCalledWith(versions[1].id);
  });

  it("keeps rollback errors visible without claiming that the version changed", async () => {
    const user = userEvent.setup();
    render(<RollbackDialog version={versions[1]} onRollback={vi.fn().mockRejectedValue(new Error("failed"))} />);
    await user.click(screen.getByRole("button", { name: "Aktifkan kembali versi 1" }));
    await user.click(screen.getByRole("button", { name: "Konfirmasi rollback" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Rollback gagal");
    expect(screen.getByRole("alertdialog", { name: "Aktifkan kembali versi 1?" })).toBeInTheDocument();
  });
});
