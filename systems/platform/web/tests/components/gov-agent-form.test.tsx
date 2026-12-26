import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FormPanel } from "@/components/gov-agent/form-panel";
import { GovAgentDialog } from "@/components/gov-agent/dialog";
import { INITIAL_STATE } from "@/components/gov-agent/reducer";
import type { FormDraftView } from "@/components/gov-agent/form-types";
import type { FormRuntime } from "@/components/gov-agent/use-form-draft";

const appResourceHtml = "<!doctype html><html><body>Formulir</body></html>";

vi.mock("@modelcontextprotocol/ext-apps/app-bridge", () => ({
  AppBridge: class {
    oncalltool = undefined;
    onupdatemodelcontext = undefined;
    addEventListener() {}
    connect() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
    sendToolInput() {
      return Promise.resolve();
    }
    sendToolResult() {
      return Promise.resolve();
    }
    callTool() {
      return Promise.resolve({ isError: false, content: [] });
    }
  },
  PostMessageTransport: class {
    readonly kind = "transport";
  },
}));

vi.mock("@modelcontextprotocol/client", () => ({
  Client: class {
    connect() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
    listTools() {
      return Promise.resolve({
        tools: [
          { name: "read_form_draft", _meta: { ui: { visibility: ["app"] } } },
          { name: "save_form_draft", _meta: { ui: { visibility: ["app"] } } },
        ],
      });
    }
    listResources() {
      return Promise.resolve({
        resources: [
          {
            uri: "ui://ppid/permohonan-informasi.html",
            name: "Formulir",
            mimeType: "text/html;profile=mcp-app",
          },
        ],
      });
    }
    readResource() {
      return Promise.resolve({
        contents: [
          {
            uri: "ui://ppid/permohonan-informasi.html",
            mimeType: "text/html;profile=mcp-app",
            text: appResourceHtml,
          },
        ],
      });
    }
    callTool() {
      return Promise.resolve({
        isError: false,
        content: [],
        structuredContent: { form: {} },
      });
    }
  },
  StreamableHTTPClientTransport: class {
    readonly kind = "transport";
    close() {
      return Promise.resolve();
    }
  },
}));

const draftId = "00000000-0000-4000-8000-000000000301";

function view(overrides: Partial<FormDraftView> = {}): FormDraftView {
  return {
    draftId,
    revision: 3,
    status: "active",
    operation: "ppid.create_information_request",
    service: {
      skillId: "00000000-0000-4000-8000-000000000302",
      revisionId: "00000000-0000-4000-8000-000000000302",
      activationVersion: 1,
    },
    definition: {
      schemaVersion: 1,
      serviceName: "Permohonan informasi",
      action: "Kirim permohonan",
      aiHelp: true,
      uiResource: "ui://ppid/permohonan-informasi.html",
      groups: [
        { id: "identitas", label: "Identitas pemohon", description: null },
        { id: "informasi", label: "Detail informasi", description: null },
        { id: "dokumen", label: "Dokumen", description: null },
      ],
      fields: [
        {
          path: "nama_lengkap",
          label: "Nama lengkap",
          group: "identitas",
          control: "text",
          required: true,
          options: [],
          hint: null,
          maxLength: 255,
          aiHelp: ["draft", "explain"],
          aiWritable: true,
          secret: true,
          readOnly: false,
        },
        {
          path: "nik",
          label: "NIK",
          group: "identitas",
          control: "text",
          required: true,
          options: [],
          hint: "16 digit",
          maxLength: 16,
          aiHelp: ["explain"],
          aiWritable: true,
          secret: true,
          readOnly: false,
        },
        {
          path: "tujuan_penggunaan",
          label: "Tujuan penggunaan",
          group: "informasi",
          control: "textarea",
          required: true,
          options: [],
          hint: "Jelaskan untuk apa informasi akan digunakan.",
          maxLength: 20_000,
          aiHelp: ["formalize", "shorten"],
          aiWritable: true,
          secret: false,
          readOnly: false,
        },
      ],
      documents: [
        {
          fieldKey: "ktp",
          label: "Identitas pemohon",
          group: "dokumen",
          required: true,
          formats: ["pdf", "jpeg", "png"],
          maxBytes: 5_242_880,
          hint: null,
          aiRead: true,
        },
      ],
    },
    values: {
      nama_lengkap: "Budi",
      nik: "3520010101010001",
      tujuan_penggunaan: "Untuk skripsi",
    },
    documents: {},
    switches: { form: true, aiHelp: true, mcpApps: true },
    frozen: false,
    updatedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  };
}

function runtime(overrides: Partial<FormRuntime> = {}): FormRuntime {
  return {
    status: "ready",
    view: view(),
    values: {
      nama_lengkap: "Budi",
      nik: "3520010101010001",
      tujuan_penggunaan: "Untuk skripsi",
    },
    saveStatus: "saved",
    saveError: null,
    conflict: null,
    uploads: [],
    fieldErrors: {},
    submitStatus: "idle",
    submitMessage: null,
    receipt: null,
    open: vi.fn(() => Promise.resolve(undefined)),
    refresh: vi.fn(() => Promise.resolve(undefined)),
    reset: vi.fn(),
    setField: vi.fn(),
    flush: vi.fn(() => Promise.resolve(true)),
    retrySave: vi.fn(() => Promise.resolve(undefined)),
    resolveConflict: vi.fn(() => Promise.resolve(undefined)),
    uploadDocument: vi.fn(() => Promise.resolve(undefined)),
    cancelUpload: vi.fn(),
    retryUpload: vi.fn(() => Promise.resolve(undefined)),
    removeDocument: vi.fn(() => Promise.resolve(undefined)),
    consentDocument: vi.fn(() => Promise.resolve(false)),
    submit: vi.fn(() => Promise.resolve(undefined)),
    nextDraft: vi.fn(() => Promise.resolve(undefined)),
    dismissReceipt: vi.fn(),
    ...overrides,
  };
}

function renderPanel(input: {
  form?: Partial<FormRuntime> | undefined;
  onSaveAppField?: ((fieldKey: string, value: string) => Promise<boolean>) | undefined;
}) {
  return render(
    <FormPanel
      form={runtime(input.form)}
      conversationId="00000000-0000-4000-8000-000000000102"
      onSaveAppField={input.onSaveAppField ?? vi.fn(() => Promise.resolve(true))}
      onAppContext={vi.fn()}
      onShowChat={vi.fn()}
    />,
  );
}

async function waitForFormAppLoaded() {
  await waitFor(() => {
    expect(screen.getByTitle("Aplikasi formulir layanan")).toHaveAttribute(
      "srcdoc",
      expect.stringContaining(appResourceHtml),
    );
  });
}

describe("interactive service form", () => {
  it("keeps the dialog chat-only when the selected service has no MCP App", () => {
    const formRuntime = runtime({
      view: view({
        definition: { ...requiredValue(view().definition), uiResource: null },
        switches: { form: false, aiHelp: false, mcpApps: false },
      }),
    });
    render(
      <GovAgentDialog
        state={INITIAL_STATE}
        form={formRuntime}
        attachments={[]}
        onClose={vi.fn()}
        onSend={vi.fn()}
        onSaveAppField={vi.fn(() => Promise.resolve(true))}
        onAppContext={vi.fn()}
        onClearFormFocus={vi.fn()}
      />,
    );
    expect(screen.getByRole("dialog", { name: "Gov-Agent" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Formulir" })).not.toBeInTheDocument();
    expect(screen.queryByTitle("Aplikasi formulir layanan")).not.toBeInTheDocument();
  });

  it("keeps unsent chat text when switching between Chat and Formulir", async () => {
    const user = userEvent.setup();
    const formRuntime = runtime();
    render(
      <GovAgentDialog
        state={{
          ...INITIAL_STATE,
          conversation: {
            conversationId: "00000000-0000-4000-8000-000000000102",
            version: 2,
            state: "active",
            messages: [
              {
                id: "00000000-0000-4000-8000-000000000103",
                role: "assistant",
                content: "Silakan lengkapi formulir.",
                status: "committed",
                citations: [],
                attachments: [],
              },
            ],
            prompt: null,
            activeService: null,
            mcpApp: null,
          },
        }}
        form={formRuntime}
        attachments={[]}
        onClose={vi.fn()}
        onSend={vi.fn()}
        onSaveAppField={vi.fn(() => Promise.resolve(true))}
        onAppContext={vi.fn()}
        onClearFormFocus={vi.fn()}
      />,
    );

    const composer = screen.getByLabelText("Ketik pertanyaan Anda");
    await user.type(composer, "Pesan yang belum dikirim");
    await user.click(screen.getByRole("tab", { name: /Formulir/ }));
    expect(screen.getByRole("heading", { name: "Permohonan informasi" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /Chat/ }));
    expect(screen.getByLabelText("Ketik pertanyaan Anda")).toHaveValue("Pesan yang belum dikirim");
  });

  it("opens the sandboxed app automatically alongside document inputs", async () => {
    renderPanel({});
    await waitForFormAppLoaded();
    expect(screen.getByTitle("Aplikasi formulir layanan")).toHaveAttribute(
      "sandbox",
      "allow-scripts",
    );
    expect(document.getElementById("form-doc-ktp")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /Nama lengkap/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Buka tampilan khusus/ })).not.toBeInTheDocument();
  });

  it("shows document validation at the input without a separate summary", async () => {
    renderPanel({ form: { fieldErrors: { ktp: ["Unggah KTP."] } } });
    await waitForFormAppLoaded();
    expect(screen.getAllByText("Unggah KTP.")).toHaveLength(1);
    expect(screen.queryByText("Periksa kolom berikut:")).not.toBeInTheDocument();
  });

  it("shows a field-level conflict with explicit choices", async () => {
    const user = userEvent.setup();
    const resolveConflict = vi.fn(() => Promise.resolve(undefined));
    renderPanel({
      form: {
        conflict: {
          fieldKey: "tujuan_penggunaan",
          localValue: "Versi saya",
          serverValue: "Versi tab lain",
        },
        resolveConflict,
      },
    });
    expect(screen.getByText(/juga diubah di tab lain/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Gunakan versi tab lain" }));
    expect(resolveConflict).toHaveBeenCalledWith("server");
  });

  it("offers one Kirim button and waits for the app before submitting", async () => {
    const user = userEvent.setup();
    const submit = vi.fn(() => Promise.resolve(undefined));
    renderPanel({ form: { submit } });
    await user.click(screen.getByRole("button", { name: "Kirim" }));
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Isian belum tersimpan");
  });

  it("shows an accessible receipt, copies the exact ticket, and keeps the dialog open", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve(undefined));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const dismissReceipt = vi.fn();
    const nextDraft = vi.fn(() => Promise.resolve(undefined));
    renderPanel({
      form: {
        receipt: { ticketNumber: "035/PPID/XII/2026" },
        dismissReceipt,
        nextDraft,
      },
    });
    const dialog = screen.getByRole("dialog", { name: "Pengiriman berhasil" });
    expect(dialog).toHaveTextContent("035/PPID/XII/2026");
    await user.click(screen.getByRole("button", { name: "Salin nomor tiket" }));
    expect(writeText).toHaveBeenCalledWith("035/PPID/XII/2026");
    expect(screen.getByText("Nomor tiket disalin")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Pengiriman berhasil" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "OK" }));
    expect(dismissReceipt).toHaveBeenCalledTimes(1);
    expect(nextDraft).toHaveBeenCalledTimes(1);
  });

  it("keeps the ticket selectable when copying fails", async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(() => Promise.resolve(Promise.reject(new Error("denied")))) },
    });
    renderPanel({ form: { receipt: { ticketNumber: "036/PPID/XII/2026" } } });
    await user.click(screen.getByRole("button", { name: "Salin nomor tiket" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Pilih dan salin");
    expect(screen.getByText("036/PPID/XII/2026")).toBeInTheDocument();
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
