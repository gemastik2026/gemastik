import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SandboxConsole } from "@/components/sandbox/sandbox-console";
import type { SandboxSelection } from "@/lib/sandbox/view-model";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const runId = "00000000-0000-4000-8000-000000000401";
const initialSelection: SandboxSelection = { agentId: "00000000-0000-4000-8000-000000000402", target: "draft" };
const agents = [{
  id: "00000000-0000-4000-8000-000000000402",
  name: "PPID",
  activeVersionId: "00000000-0000-4000-8000-000000000403",
  scenarios: [{ id: "00000000-0000-4000-8000-000000000404", name: "Prosedur", input: "Bagaimana prosedurnya?" }],
  activeVersionScenarios: [{ id: "00000000-0000-4000-8000-000000000405", name: "Snapshot only", input: "Pertanyaan snapshot" }],
}];
const baseResult = {
  status: "completed" as const,
  runId,
  target: "draft" as const,
  response: "Ikuti SOP.",
  citations: [{ sourceId: "source", title: "SOP PPID", location: { page: 2 } }],
  retrievalTrace: [{ chunkId: "chunk", sourceId: "source", title: "SOP PPID", location: { page: 2 }, similarity: 0.91, content: "Langkah resmi" }],
  toolTrace: [{ toolId: "tool", name: "validate", decision: "called" as const, input: { value: "x", message: "" }, output: { valid: true }, status: "success" as const }],
  latencyMs: 42,
  error: null,
  assertions: { passed: true, checks: [{ name: "citation_presence", passed: true, message: "Sitasi tersedia." }] },
};

describe("SandboxConsole", () => {
  it("runs ad hoc and saved scenarios and exposes result, knowledge, tool, and check tabs", async () => {
    const user = userEvent.setup();
    const onRun = vi.fn().mockResolvedValue(baseResult);
    render(<SandboxConsole agents={agents} initialSelection={initialSelection} onRun={onRun} onConfirm={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Draft" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("combobox", { name: "Skenario tersimpan" }));
    await user.click(await screen.findByRole("option", { name: "Prosedur" }));
    expect(screen.getByLabelText("Pertanyaan atau instruksi")).toHaveValue("Bagaimana prosedurnya?");
    await user.click(screen.getByRole("button", { name: "Jalankan sandbox" }));

    expect(await screen.findByText("Ikuti SOP.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Jawaban agent" })).toBeInTheDocument();
    expect(screen.getByText("42 ms")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Hasil" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Knowledge" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Tools" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Checks" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Knowledge" }));
    expect(screen.getByText("91.0%")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Tools" }));
    expect(screen.getByText("validate")).toBeInTheDocument();
    expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ scenarioId: agents[0].scenarios[0].id, target: "draft" }));
  });

  it("requires an accessible confirmation dialog for mutation and restores trigger focus", async () => {
    const user = userEvent.setup();
    const pending = { ...baseResult, status: "confirmation_required" as const, response: "Konfirmasi diperlukan.", citations: [], retrievalTrace: [], toolTrace: [{ toolId: "tool", name: "create", decision: "pending" as const, input: {}, output: null }] };
    const onRun = vi.fn().mockResolvedValue(pending);
    const onConfirm = vi.fn().mockResolvedValue({ ...baseResult, toolTrace: [{ toolId: "tool", name: "create", decision: "called" as const, input: {}, output: { ok: true }, status: "success" as const }] });
    render(<SandboxConsole agents={agents} initialSelection={initialSelection} onRun={onRun} onConfirm={onConfirm} />);

    await user.type(screen.getByLabelText("Pertanyaan atau instruksi"), "Buat permohonan");
    const runButton = screen.getByRole("button", { name: "Jalankan sandbox" });
    await user.click(runButton);
    expect(await screen.findByRole("alertdialog", { name: "Konfirmasi mutasi" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Batalkan" }));
    expect(runButton).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Konfirmasi mutasi" }));
    expect(await screen.findByRole("alertdialog", { name: "Konfirmasi mutasi" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Konfirmasi mutasi" }));
    expect(await screen.findByText("Ikuti SOP.")).toBeInTheDocument();
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ runId }));
  });

  it("selects scenarios from the immutable active snapshot instead of the live draft", async () => {
    const user = userEvent.setup();
    const onRun = vi.fn().mockResolvedValue({ ...baseResult, target: "active_version" as const });
    render(<SandboxConsole agents={agents} initialSelection={{ agentId: agents[0].id, target: "active_version" }} onRun={onRun} onConfirm={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Versi aktif" }));
    await user.click(screen.getByRole("combobox", { name: "Skenario tersimpan" }));
    expect(screen.queryByRole("option", { name: "Prosedur" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("option", { name: "Snapshot only" }));
    expect(screen.getByLabelText("Pertanyaan atau instruksi")).toHaveValue("Pertanyaan snapshot");
    await user.click(screen.getByRole("button", { name: "Jalankan sandbox" }));
    expect(onRun).toHaveBeenCalledWith(expect.objectContaining({
      target: "active_version",
      versionId: agents[0].activeVersionId,
      scenarioId: agents[0].activeVersionScenarios[0].id,
    }));
  });

  it("renders classified failures as alerts with explicit subsystem errors", async () => {
    const user = userEvent.setup();
    const onRun = vi.fn().mockResolvedValue({ ...baseResult, status: "failed", response: "", citations: [], retrievalTrace: [], toolTrace: [], error: { code: "OLLAMA_UNAVAILABLE", message: "Ollama tidak tersedia.", subsystem: "ollama" } });
    render(<SandboxConsole agents={agents} initialSelection={initialSelection} onRun={onRun} onConfirm={vi.fn()} />);
    await user.type(screen.getByLabelText("Pertanyaan atau instruksi"), "Tes");
    await user.click(screen.getByRole("button", { name: "Jalankan sandbox" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Ollama tidak tersedia.");
  });

  it("announces loading status and redacts secret-like values before rendering tool traces", async () => {
    const user = userEvent.setup();
    let resolveRun!: (value: typeof baseResult) => void;
    const onRun = vi.fn().mockImplementation(() => new Promise<typeof baseResult>((resolve) => { resolveRun = resolve; }));
    render(<SandboxConsole agents={agents} initialSelection={initialSelection} onRun={onRun} onConfirm={vi.fn()} />);
    await user.type(screen.getByLabelText("Pertanyaan atau instruksi"), "Tes trace");
    await user.click(screen.getByRole("button", { name: "Jalankan sandbox" }));
    expect(screen.getByRole("status", { name: "Memuat hasil" })).toBeInTheDocument();

    resolveRun({
      ...baseResult,
      toolTrace: [{
        toolId: "tool",
        name: "validate",
        decision: "called",
        input: { value: "", message: "Bearer ui-secret-value and safe diagnostic" },
        output: { valid: true },
        status: "success",
      }],
    });
    await waitFor(() => expect(screen.queryByRole("status", { name: "Memuat hasil" })).not.toBeInTheDocument());
    await user.click(screen.getByRole("tab", { name: "Tools" }));
    expect(screen.queryByText(/ui-secret-value/)).not.toBeInTheDocument();
    expect(screen.getByText(/safe diagnostic/)).toBeInTheDocument();
  });
});
