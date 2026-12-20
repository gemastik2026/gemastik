import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationView } from "@/lib/gov-agent/contracts";
import type { ClientAction } from "@/components/gov-agent/reducer";
import type { PendingTurn } from "@/lib/gov-agent/errors";

const testVars = vi.hoisted(() => ({
  sendTurnCalls: [] as Array<{
    conversationId: string;
    pending: PendingTurn;
  }>,
  createCalls: 0,
  failCreateOnce: false,
  createGate: null as Promise<void> | null,
  releaseCreate: null as (() => void) | null,
  uploadIntents: [] as Array<{
    conversationId: string;
    fileName: string;
  }>,
}));

vi.mock("@/components/gov-agent/client", () => ({
  createConversation: vi.fn(async (dispatch: (action: ClientAction) => void) => {
    testVars.createCalls += 1;
    if (testVars.createGate) {
      await testVars.createGate;
    }
    if (testVars.failCreateOnce) {
      testVars.failCreateOnce = false;
      dispatch({ type: "error", code: "CREATE_FAILED", retryable: true });
      return;
    }
    const conversation: ConversationView = {
      conversationId: "conv-1",
      version: 0,
      state: "active" as const,
      messages: [],
      prompt: null,
      activeService: null,
      mcpApp: null,
    };
    dispatch({ type: "connected", conversation });
  }),
  startNewConversation: vi.fn(),
  reloadConversation: vi.fn(
    (_conversationId: string, _dispatch: (action: ClientAction) => void) => {
      try {
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
      return Promise.resolve();
    },
  ),
  sendTurn: vi.fn(
    async (
      conversationId: string,
      pending: PendingTurn,
      dispatch: (action: ClientAction) => void,
    ): Promise<"done" | "reload" | "failed"> => {
      testVars.sendTurnCalls.push({ conversationId, pending });
      dispatch({ type: "session_started" });
      await new Promise((r) => setTimeout(r, 50));
      dispatch({ type: "token", delta: "Berdasarkan informasi dari layanan Dukcapil" });
      dispatch({ type: "done", messageId: "a-1", snapshotVersion: 1, finalState: "active" });
      return "done";
    },
  ),
}));

vi.mock("@/components/gov-agent/attachment-client", () => ({
  createUploadIntent: vi.fn((conversationId: string, file: File) => {
    try {
      testVars.uploadIntents.push({ conversationId, fileName: file.name });
      return Promise.resolve({
        attachmentId: "00000000-0000-4000-8000-0000000000a1",
        uploadUrl: "https://upload.test/attachment",
      });
    } catch (__error) {
      return Promise.reject(
        __error instanceof Error
          ? __error
          : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
      );
    }
  }),
  uploadFile: vi.fn((_uploadUrl: string, _file: File, onProgress?: (pct: number) => void) => {
    try {
      onProgress?.(100);
    } catch (__error) {
      return Promise.reject(
        __error instanceof Error
          ? __error
          : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
      );
    }
    return Promise.resolve();
  }),
  finalizeUpload: vi.fn(() =>
    Promise.resolve({
      transportState: "ready",
      contextState: "ready",
      failureCode: null,
    }),
  ),
  waitUntilContextSettled: vi.fn(),
  deleteAttachment: vi.fn(),
  retryAttachmentProcessing: vi.fn(),
}));

import Home from "@/app/page";

class IntersectionObserverStub implements IntersectionObserver {
  readonly scrollMargin = "0px";
  readonly root = null;
  readonly rootMargin = "0px";
  readonly thresholds = [0];
  disconnect() {}
  observe() {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  unobserve() {}
}

function makeDocx() {
  return new File(["document"], "surat-permohonan.docx", {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}

beforeEach(() => {
  testVars.sendTurnCalls.length = 0;
  testVars.createCalls = 0;
  testVars.failCreateOnce = false;
  testVars.createGate = null;
  testVars.releaseCreate = null;
  testVars.uploadIntents.length = 0;
  vi.stubGlobal("IntersectionObserver", IntersectionObserverStub);
});

describe("Pemkab Bojonegoro homepage", () => {
  it("renders the institutional identity and original navigation", () => {
    render(<Home />);

    expect(screen.getAllByText("PEMKAB BOJONEGORO").length).toBeGreaterThan(0);
    expect(screen.getByText("SELAMAT DATANG DI SITUS RESMI")).toBeInTheDocument();
    for (const label of [
      "Beranda",
      "Berita",
      "Profil",
      "Informasi",
      "Agenda",
      "Regulasi",
      "Media Center",
      "Web GIS City",
      "ID/EN",
    ]) {
      expect(screen.getByRole("link", { name: label })).toBeInTheDocument();
    }
  });

  it("sends from the hero with Enter and preserves Shift+Enter", async () => {
    const user = userEvent.setup();
    render(<Home />);
    const heroInput = screen.getByRole("textbox", { name: "Tanyakan layanan publik" });
    await user.type(heroInput, "Apa syarat KTP?{enter}");
    expect(await screen.findByRole("dialog", { name: /gov-agent/i })).toBeVisible();
    expect(await screen.findByText("Apa syarat KTP?")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Halo!" })).not.toBeInTheDocument();
    await user.type(
      screen.getByRole("textbox", { name: /ketik pertanyaan/i }),
      "baris 1{shift>}{enter}{/shift}baris 2",
    );
    expect(screen.getByRole("textbox", { name: /ketik pertanyaan/i })).toHaveValue(
      "baris 1\nbaris 2",
    );
  });

  it("opens Gov-Agent from the hero message button and restores focus when closed", async () => {
    const user = userEvent.setup();
    render(<Home />);

    const messageButton = screen.getByRole("button", {
      name: "Buka percakapan Gov-Agent",
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(messageButton);

    expect(await screen.findByRole("dialog", { name: /gov-agent/i })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Halo!" })).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: /ketik pertanyaan/i })).toHaveFocus(),
    );

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(messageButton).toHaveFocus();
  });

  it("opens the hero file picker and stays on the homepage when selection is cancelled", async () => {
    const user = userEvent.setup();
    render(<Home />);

    const hero = screen.getByTestId("official-hero");
    const title = screen.getByRole("heading", { name: "PEMKAB BOJONEGORO" });
    const chatInput = screen.getByRole("textbox", {
      name: "Tanyakan layanan publik",
    });
    const fileInput = screen.getByTestId("hero-attachment-input");

    expect(hero).toContainElement(chatInput);
    expect(
      title.compareDocumentPosition(chatInput) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    expect(screen.queryByText("Layanan Populer")).not.toBeInTheDocument();
    expect(screen.queryByText("Layanan publik dalam satu percakapan")).not.toBeInTheDocument();
    expect(screen.queryAllByTestId("popular-service")).toHaveLength(0);
    expect(screen.queryByText(/prototipe tidak menyimpan data pribadi/i)).not.toBeInTheDocument();

    expect(fileInput).toHaveAttribute("multiple");
    expect(fileInput).toHaveAttribute(
      "accept",
      ".pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.html,.png,.jpg,.jpeg",
    );
    const pickerClick = vi.spyOn(fileInput, "click").mockImplementation(() => {});

    await user.click(screen.getByRole("button", { name: "Lampirkan berkas" }));

    expect(pickerClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("uploads a home-selected .docx once after a delayed connection and sends it on demand", async () => {
    const user = userEvent.setup();
    testVars.createGate = new Promise((resolve) => {
      testVars.releaseCreate = resolve;
    });
    render(<Home />);

    await user.upload(screen.getByTestId("hero-attachment-input"), makeDocx());

    expect(await screen.findByRole("dialog", { name: /gov-agent/i })).toBeVisible();
    expect(testVars.uploadIntents).toHaveLength(0);

    await act(() => {
      try {
        testVars.releaseCreate?.();
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
      return Promise.resolve();
    });

    await waitFor(() => {
      expect(testVars.uploadIntents).toHaveLength(1);
    });
    expect(testVars.uploadIntents[0]).toEqual({
      conversationId: "conv-1",
      fileName: "surat-permohonan.docx",
    });
    expect(await screen.findByText("Siap")).toBeInTheDocument();
    expect(screen.getByText("surat-permohonan.docx")).toBeInTheDocument();
    expect(testVars.sendTurnCalls).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: /kirim pesan/i }));

    await waitFor(() => {
      expect(testVars.sendTurnCalls).toHaveLength(1);
    });
    expect(requiredValue(testVars.sendTurnCalls[0]).pending.input).toEqual({
      type: "message",
      text: "Berikan ringkasan singkat dari lampiran yang dikirim.",
      attachmentIds: ["00000000-0000-4000-8000-0000000000a1"],
    });
    expect(testVars.uploadIntents).toHaveLength(1);
  });

  it("keeps the home-selected file and retries once after a failed connection", async () => {
    const user = userEvent.setup();
    testVars.failCreateOnce = true;
    render(<Home />);

    await user.upload(screen.getByTestId("hero-attachment-input"), makeDocx());

    expect(await screen.findByRole("dialog", { name: /gov-agent/i })).toBeVisible();
    const retry = await screen.findByRole("button", { name: /coba lagi/i });
    expect(testVars.uploadIntents).toHaveLength(0);
    expect(testVars.createCalls).toBe(1);

    await user.click(retry);

    await waitFor(() => {
      expect(testVars.createCalls).toBe(2);
    });
    await waitFor(() => {
      expect(testVars.uploadIntents).toHaveLength(1);
    });
    expect(await screen.findByText("Siap")).toBeInTheDocument();
    expect(screen.getByText("surat-permohonan.docx")).toBeInTheDocument();
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
