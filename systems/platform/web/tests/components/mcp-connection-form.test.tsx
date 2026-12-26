import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ConnectionForm } from "@/components/mcp/connection-form";

vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

const savedConnection = {
  id: "00000000-0000-4000-8000-000000000101",
  name: "Layanan PPID",
  endpoint: "https://mcp.example.test/mcp",
  authType: "bearer_token" as const,
  credentialStored: true,
  referenceAdapter: false,
};

describe("ConnectionForm", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps a stored bearer credential write-only while editing", () => {
    render(<ConnectionForm connection={savedConnection} onSubmit={vi.fn()} />);

    expect(screen.getByLabelText("Bearer token")).toHaveValue("");
    expect(screen.getByLabelText("Bearer token")).toHaveAttribute("autocomplete", "new-password");
    expect(screen.getByText("Token tersimpan. Isi hanya untuk mengganti.")).toBeInTheDocument();
    expect(screen.getByLabelText("Bearer token")).not.toHaveAttribute("value");
  });

  it("offers only none and bearer_token authentication", async () => {
    const user = userEvent.setup();
    render(<ConnectionForm onSubmit={vi.fn()} />);

    await user.click(screen.getByRole("combobox", { name: "Autentikasi" }));
    const options = await screen.findAllByRole("option");
    expect(
      options.map((option) => option.getAttribute("data-value") ?? option.textContent),
    ).toEqual(["none", "bearer_token"]);
  });

  it("omits bearerToken when the edit input remains empty", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<ConnectionForm connection={savedConnection} onSubmit={onSubmit} />);

    await user.click(screen.getByRole("button", { name: "Simpan koneksi" }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit).toHaveBeenCalledWith({
      id: savedConnection.id,
      name: savedConnection.name,
      endpoint: savedConnection.endpoint,
      authType: "bearer_token",
      referenceAdapter: false,
    });
  });

  it("submits bearerToken only after the admin types a replacement", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<ConnectionForm connection={savedConnection} onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText("Bearer token"), "token-baru");
    await user.click(screen.getByRole("button", { name: "Simpan koneksi" }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ bearerToken: "token-baru" }));
  });

  it("shows the action failure inline and does not announce success", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue({
      ok: false,
      message: "Endpoint MCP harus HTTPS dan tidak boleh mengarah ke loopback.",
    });
    render(<ConnectionForm onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText("Nama koneksi"), "QA-1409-X7-A");
    await user.type(screen.getByLabelText("Endpoint"), "http://example.com/bukan-mcp");
    await user.click(screen.getByRole("button", { name: "Simpan koneksi" }));

    expect(
      await screen.findByText("Endpoint MCP harus HTTPS dan tidak boleh mengarah ke loopback."),
    ).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("reports success only after an asynchronous save completes", async () => {
    const user = userEvent.setup();
    let finishSave: (() => void) | undefined;
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishSave = resolve;
        }),
    );
    render(<ConnectionForm connection={savedConnection} onSubmit={onSubmit} />);

    await user.click(screen.getByRole("button", { name: "Simpan koneksi" }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    const resolveSave = finishSave;
    expect(resolveSave).toBeTypeOf("function");
    if (!resolveSave) throw new Error("Expected onSubmit to be pending");
    await act(async () => {
      resolveSave();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Koneksi MCP berhasil diperbarui.");
    });
  });
});
