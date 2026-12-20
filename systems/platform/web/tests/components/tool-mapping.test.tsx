import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { TestToolDialog } from "@/components/mcp/test-tool-dialog";
import { ToolTable } from "@/components/mcp/tool-table";

const tool = {
  id: "00000000-0000-4000-8000-000000000202",
  name: "create_test_application",
  qualifiedName: "dukcapil.create_test_application",
};
const connectionId = "00000000-0000-4000-8000-000000000203";

describe("ToolTable", () => {
  it("makes long JSON schemas keyboard-scrollable", () => {
    render(
      <ToolTable
        tools={[
          {
            ...tool,
            description: "",
            inputSchema: { type: "object", properties: { reference: { type: "string" } } },
            capabilityMetadata: {},
            discoveryRevision: 1,
            active: true,
          },
        ]}
        connectionId={connectionId}
        onTest={vi.fn()}
      />,
    );

    expect(screen.getByLabelText(`Schema input ${tool.name}`)).toHaveAttribute("tabindex", "0");
  });
});

describe("TestToolDialog", () => {
  it("provides accessible context and restores focus", async () => {
    const user = userEvent.setup();
    render(<TestToolDialog tool={tool} connectionId={connectionId} onTest={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: `Uji ${tool.name}` });

    await user.click(trigger);
    expect(screen.getByRole("dialog", { name: `Uji tool ${tool.name}` })).toBeInTheDocument();
    expect(
      screen.getByText("Jalankan tool dengan JSON yang akan divalidasi sebelum dikirim."),
    ).toBeInTheDocument();
    expect(screen.getByText("Diizinkan")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(trigger).toHaveFocus();
  });

  it("validates JSON, redacts displayed input/output, reports latency, and dispatches only once", async () => {
    const user = userEvent.setup();
    const onTest = vi.fn().mockResolvedValue({
      ok: true,
      call: {
        status: "success" as const,
        result: { answer: "tersimpan", password: "rahasia-keluaran" },
        retryable: false,
      },
    });
    render(<TestToolDialog tool={tool} connectionId={connectionId} onTest={onTest} />);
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

  it("disables testing for an inactive tool instead of offering an allowed call", () => {
    render(
      <TestToolDialog tool={tool} connectionId={connectionId} onTest={vi.fn()} active={false} />,
    );

    expect(screen.getByRole("button", { name: `Uji ${tool.name}` })).toBeDisabled();
  });

  it("explains a rejected call instead of reporting an opaque failure", async () => {
    const user = userEvent.setup();
    const onTest = vi
      .fn()
      .mockResolvedValue({ ok: false, message: "Tool MCP sedang tidak aktif." });
    render(<TestToolDialog tool={tool} connectionId={connectionId} onTest={onTest} />);
    await user.click(screen.getByRole("button", { name: `Uji ${tool.name}` }));
    await user.click(screen.getByRole("button", { name: "Jalankan pengujian" }));

    expect(await screen.findByText("Tool MCP sedang tidak aktif.")).toBeInTheDocument();
    expect(screen.queryByText(/Status:/)).not.toBeInTheDocument();
  });
});
