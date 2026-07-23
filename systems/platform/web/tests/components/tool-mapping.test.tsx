import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { TestToolDialog } from "@/components/mcp/test-tool-dialog";
import { ToolMappingForm } from "@/components/mcp/tool-mapping-form";
import { ToolTable } from "@/components/mcp/tool-table";

const skill = { id: "00000000-0000-4000-8000-000000000201", name: "Permohonan informasi" };
const tool = { id: "00000000-0000-4000-8000-000000000202", name: "create_test_application" };

describe("ToolMappingForm", () => {
  it("automatically requires confirmation for a mutation and cannot submit it otherwise", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<ToolMappingForm skills={[skill]} tools={[tool]} mappings={[]} onSubmit={onSubmit} />);

    await user.click(screen.getByRole("checkbox", { name: `Petakan ${tool.name} ke ${skill.name}` }));
    await user.click(screen.getByRole("checkbox", { name: `Mutasi ${tool.name} untuk ${skill.name}` }));

    const confirmation = screen.getByRole("checkbox", { name: `Wajib konfirmasi ${tool.name} untuk ${skill.name}` });
    expect(confirmation).toBeChecked();
    expect(confirmation).toHaveAttribute("aria-disabled", "true");

    await user.click(screen.getByRole("button", { name: "Simpan pemetaan" }));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith([{
      skillId: skill.id,
      toolId: tool.id,
      isRequired: false,
      isMutation: true,
      requiresConfirmation: true,
    }]);
  });

  it("does not resubmit an invisible mapping from an inactive discovery revision", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<ToolMappingForm
      skills={[skill]}
      tools={[tool]}
      mappings={[
        { skillId: skill.id, toolId: tool.id, isRequired: false, isMutation: false, requiresConfirmation: false },
        { skillId: skill.id, toolId: "00000000-0000-4000-8000-000000000299", isRequired: false, isMutation: false, requiresConfirmation: false },
      ]}
      onSubmit={onSubmit}
    />);

    await user.click(screen.getByRole("button", { name: "Simpan pemetaan" }));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith([expect.objectContaining({ toolId: tool.id })]);
  });

  it("shows an accessible error when mapping persistence fails", async () => {
    const user = userEvent.setup();
    render(<ToolMappingForm skills={[skill]} tools={[tool]} mappings={[]} onSubmit={vi.fn().mockRejectedValue(new Error("failed"))} />);
    await user.click(screen.getByRole("button", { name: "Simpan pemetaan" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Pemetaan tool tidak dapat disimpan.");
  });
});

describe("ToolTable authorization", () => {
  it("makes long JSON schemas keyboard-scrollable", () => {
    render(<ToolTable
      tools={[{ ...tool, description: "", inputSchema: { type: "object", properties: { reference: { type: "string" } } }, capabilityMetadata: {}, discoveryRevision: 1, active: true }]}
      skills={[]}
      mappings={[]}
      onTest={vi.fn()}
    />);

    expect(screen.getByLabelText(`Schema input ${tool.name}`)).toHaveAttribute("tabindex", "0");
  });

  it("labels a mapped inactive skill as denied", async () => {
    const user = userEvent.setup();
    render(<ToolTable
      tools={[{ ...tool, description: "", inputSchema: {}, capabilityMetadata: {}, discoveryRevision: 1, active: true }]}
      skills={[{ ...skill, agentName: "Agent PPID", active: false }]}
      mappings={[{ skillId: skill.id, toolId: tool.id, isRequired: false, isMutation: false, requiresConfirmation: false }]}
      onTest={vi.fn()}
    />);

    await user.click(screen.getByRole("button", { name: `Uji ${tool.name}` }));
    expect(screen.getByText("Ditolak")).toBeInTheDocument();
  });
});

describe("TestToolDialog", () => {
  it("provides accessible context, restores focus, and shows authorization text", async () => {
    const user = userEvent.setup();
    render(<TestToolDialog authorization="allowed" mutation={false} skillId={skill.id} tool={tool} onTest={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: `Uji ${tool.name}` });

    await user.click(trigger);
    expect(screen.getByRole("dialog", { name: `Uji tool ${tool.name}` })).toBeInTheDocument();
    expect(screen.getByText("Jalankan tool dengan JSON yang akan divalidasi sebelum dikirim.")).toBeInTheDocument();
    expect(screen.getByText("Diizinkan")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(trigger).toHaveFocus();

    render(<TestToolDialog authorization="denied" mutation={false} skillId={skill.id} tool={tool} onTest={vi.fn()} />);
    await user.click(screen.getAllByRole("button", { name: `Uji ${tool.name}` })[1]);
    expect(screen.getByText("Ditolak")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Jalankan pengujian" })).toBeDisabled();
  });

  it("validates JSON, redacts displayed input/output, reports latency, and dispatches only once", async () => {
    const user = userEvent.setup();
    const onTest = vi.fn().mockResolvedValue({
      status: "success" as const,
      result: { answer: "tersimpan", password: "rahasia-keluaran" },
      retryable: false,
    });
    render(<TestToolDialog authorization="allowed" mutation={false} skillId={skill.id} tool={tool} onTest={onTest} />);
    await user.click(screen.getByRole("button", { name: `Uji ${tool.name}` }));

    fireEvent.change(screen.getByLabelText("Input JSON"), { target: { value: "{" } });
    await user.click(screen.getByRole("button", { name: "Jalankan pengujian" }));
    expect(screen.getByRole("alert")).toHaveTextContent("JSON tidak valid.");
    expect(onTest).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Input JSON"), {
      target: { value: JSON.stringify({ query: "status", token: "rahasia-masukan" }) },
    });
    await user.click(screen.getByRole("button", { name: "Jalankan pengujian" }));

    expect(await screen.findByText("Status: success")).toBeInTheDocument();
    expect(screen.getByText(/Latensi: \d+(?:\.\d+)? ms/)).toBeInTheDocument();
    expect(screen.getAllByText(/\[REDACTED\]/).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/rahasia-masukan|rahasia-keluaran/)).not.toBeInTheDocument();
    await waitFor(() => {
      const runBtn = screen.queryByRole("button", { name: "Jalankan pengujian" });
      expect(runBtn).toBeDisabled();
    });
    expect(onTest).toHaveBeenCalledTimes(1);
  });

  it("requires mutation confirmation and keeps timeout unknown", async () => {
    const user = userEvent.setup();
    const onTest = vi.fn().mockResolvedValue({
      status: "unknown" as const,
      retryable: false,
      verificationHint: "Periksa sistem eksternal sebelum mencoba kembali.",
    });
    render(<TestToolDialog authorization="allowed" mutation skillId={skill.id} tool={tool} onTest={onTest} />);
    await user.click(screen.getByRole("button", { name: `Uji ${tool.name}` }));

    const run = screen.getByRole("button", { name: "Jalankan pengujian" });
    expect(run).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Saya mengonfirmasi pemanggilan tool mutasi" }));
    await user.click(run);

    expect(await screen.findByText("Status: unknown")).toBeInTheDocument();
    expect(screen.queryByText("Status: success")).not.toBeInTheDocument();
    expect(screen.getByText("Periksa sistem eksternal sebelum mencoba kembali.")).toBeInTheDocument();
    expect(onTest).toHaveBeenCalledTimes(1);
    expect(onTest).toHaveBeenCalledWith(expect.objectContaining({ confirmed: true }));
  });
});
