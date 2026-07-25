import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SandboxConsole } from "@/components/sandbox/sandbox-console";
import type { SandboxSelection } from "@/lib/sandbox/view-model";
import type { SandboxRunResult, SandboxToolTrace } from "@/lib/sandbox/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const runId = "00000000-0000-4000-8000-000000000401";
const initialSelection: SandboxSelection = { agentId: "00000000-0000-4000-8000-000000000402" };
const agents = [{
  id: "00000000-0000-4000-8000-000000000402",
  name: "PPID",
  scenarios: [{ id: "00000000-0000-4000-8000-000000000404", name: "Prosedur", input: "Bagaimana prosedurnya?" }],
}];

const baseResult = {
  runId,
  target: "live" as const,
  response: "Ikuti SOP resmi.",
  citations: [],
  retrievalTrace: [],
  toolTrace: [],
  latencyMs: 500,
  status: "completed" as const,
  error: null,
  assertions: null,
};

describe("sandbox console", () => {
  it("runs a live agent sandbox", async () => {
    const user = userEvent.setup();
    const onRun = vi.fn().mockResolvedValue(baseResult);
    render(<SandboxConsole agents={agents} initialSelection={initialSelection} onRun={onRun} onConfirm={vi.fn()} />);

    await user.type(screen.getByLabelText("Pertanyaan atau instruksi"), "Bagaimana prosedurnya?");
    await user.click(screen.getByRole("button", { name: "Jalankan sandbox" }));
    expect(onRun).toHaveBeenCalledWith(expect.objectContaining({
      target: "live",
      input: "Bagaimana prosedurnya?",
    }));
  });

  it("pre-fills the input from a stored scenario", async () => {
    const user = userEvent.setup();
    render(<SandboxConsole agents={agents} initialSelection={initialSelection} onRun={vi.fn()} onConfirm={vi.fn()} />);

    await user.click(screen.getByRole("combobox", { name: "Skenario tersimpan" }));
    await user.click(await screen.findByRole("option", { name: "Prosedur" }));
    expect(screen.getByLabelText("Pertanyaan atau instruksi")).toHaveValue("Bagaimana prosedurnya?");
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
    let resolveRun!: (value: SandboxRunResult) => void;
    const onRun = vi.fn().mockImplementation(() => new Promise<SandboxRunResult>((resolve) => { resolveRun = resolve; }));
    render(<SandboxConsole agents={agents} initialSelection={initialSelection} onRun={onRun} onConfirm={vi.fn()} />);
    await user.type(screen.getByLabelText("Pertanyaan atau instruksi"), "Tes trace");
    await user.click(screen.getByRole("button", { name: "Jalankan sandbox" }));
    expect(screen.getByRole("status", { name: "Memuat hasil" })).toBeInTheDocument();

    const traceResult: SandboxRunResult = {
      runId,
      target: "live",
      response: "Ikuti SOP resmi.",
      citations: [],
      retrievalTrace: [],
      toolTrace: [{
        toolId: "tool",
        name: "validate",
        decision: "called",
        input: { value: "", message: "Bearer ui-secret-value and safe diagnostic" },
        output: { valid: true },
        status: "success",
      }],
      latencyMs: 500,
      status: "completed",
      error: null,
      assertions: null,
    };
    resolveRun(traceResult);
    await waitFor(() => expect(screen.queryByRole("status", { name: "Memuat hasil" })).not.toBeInTheDocument());
    await user.click(screen.getByRole("tab", { name: "Tools" }));
    expect(screen.queryByText(/ui-secret-value/)).not.toBeInTheDocument();
    expect(screen.getByText(/safe diagnostic/)).toBeInTheDocument();
  });
});
