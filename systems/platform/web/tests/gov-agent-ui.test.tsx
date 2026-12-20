import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationView } from "@/lib/gov-agent/contracts";
import type { ClientAction } from "@/components/gov-agent/reducer";
import type { PendingTurn } from "@/lib/gov-agent/errors";

const testVars = vi.hoisted(() => ({
  sendTurnCalls: [] as Array<{
    conversationId: string;
    pending: PendingTurn;
  }>,
  failCount: 0,
  newConversationCalls: 0,
  reloadCalls: 0,
  initialConversation: null as ConversationView | null,
  reloadedConversation: null as ConversationView | null,
  streamingDelay: 50,
}));

vi.mock("@/components/gov-agent/client", () => ({
  buildRetryPendingTurn: (
    pending: PendingTurn,
    errorCode: string | undefined,
    currentVersion: number,
  ) =>
    errorCode === "OLLAMA_UNAVAILABLE"
      ? { ...pending, expectedVersion: currentVersion, idempotencyKey: crypto.randomUUID() }
      : pending,
  createConversation: vi.fn((dispatch: (action: ClientAction) => void) => {
    const conversation: ConversationView = testVars.initialConversation ?? {
      conversationId: "conv-1",
      version: 0,
      state: "active" as const,
      messages: [],
      prompt: null,
      activeService: null,
      mcpApp: null,
    };
    setTimeout(() => {
      dispatch({ type: "connected", conversation: structuredClone(conversation) });
    }, 0);
  }),
  startNewConversation: vi.fn((dispatch: (action: ClientAction) => void) => {
    testVars.newConversationCalls += 1;
    dispatch({
      type: "connected",
      conversation: {
        conversationId: `conv-new-${testVars.newConversationCalls}`,
        version: 0,
        state: "active" as const,
        messages: [],
        prompt: null,
        activeService: null,
        mcpApp: null,
      },
    });
  }),
  reloadConversation: vi.fn((_conversationId: string, dispatch: (action: ClientAction) => void) => {
    try {
      testVars.reloadCalls += 1;
      if (!testVars.reloadedConversation) return Promise.resolve();
      dispatch({
        type: "conversation_loaded",
        conversation: structuredClone(testVars.reloadedConversation),
      });
    } catch (__error) {
      return Promise.reject(
        __error instanceof Error
          ? __error
          : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
      );
    }
    return Promise.resolve();
  }),
  sendTurn: vi.fn(
    async (
      conversationId: string,
      pending: PendingTurn,
      dispatch: (action: ClientAction) => void,
    ): Promise<"done" | "reload" | "failed"> => {
      testVars.sendTurnCalls.push({ conversationId, pending });
      if (testVars.failCount > 0) {
        testVars.failCount--;
        dispatch({ type: "error", code: "STREAM_ERROR", retryable: true });
        await new Promise((r) => setTimeout(r, 10));
        return "failed";
      }
      dispatch({ type: "session_started" });
      await new Promise((r) => setTimeout(r, testVars.streamingDelay));
      dispatch({ type: "token", delta: "Berdasarkan informasi dari layanan Dukcapil" });
      dispatch({ type: "done", messageId: "a-1", snapshotVersion: 1, finalState: "active" });
      return "done";
    },
  ),
}));

import { GovAgent } from "@/components/gov-agent";
import { Hero } from "@/components/hero";
import { Message } from "@/components/gov-agent/message";

let observerCallback: IntersectionObserverCallback | undefined;

class IntersectionObserverStub implements IntersectionObserver {
  readonly scrollMargin = "0px";
  readonly root = null;
  readonly rootMargin = "0px";
  readonly thresholds = [0];

  constructor(callback: IntersectionObserverCallback) {
    observerCallback = callback;
  }

  disconnect() {}
  observe() {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  unobserve() {}
}

function renderAgent(children?: ReactNode) {
  return render(
    <GovAgent>
      {({ openAgent, heroEntryRef }) => (
        <>
          <button
            ref={heroEntryRef as unknown as React.RefObject<HTMLButtonElement | null>}
            type="button"
            onClick={(event) => {
              openAgent(event.currentTarget);
            }}
          >
            Ceritakan kebutuhan Anda
          </button>
          {children}
        </>
      )}
    </GovAgent>,
  );
}

beforeEach(() => {
  observerCallback = undefined;
  testVars.sendTurnCalls.length = 0;
  testVars.failCount = 0;
  testVars.newConversationCalls = 0;
  testVars.reloadCalls = 0;
  testVars.initialConversation = null;
  testVars.reloadedConversation = null;
  testVars.streamingDelay = 50;
  vi.stubGlobal("IntersectionObserver", IntersectionObserverStub);
});

afterEach(() => {
  document.body.style.overflow = "";
  vi.unstubAllGlobals();
});

describe("Gov-Agent UI", () => {
  it("renders verified source, document, and image citation links", () => {
    render(
      <Message
        message={{
          id: crypto.randomUUID(),
          role: "assistant",
          content: "Jawaban berdasarkan sumber resmi [1].",
          status: "committed",
          citations: [
            {
              sourceId: crypto.randomUUID(),
              title: "Permohonan Informasi",
              location: {
                type: "url",
                url: "https://ppid.bojonegorokab.go.id/permohonan",
              },
              links: [
                "https://ppid.bojonegorokab.go.id/formulir.pdf",
                "https://ppid.bojonegorokab.go.id/panduan.pdf",
              ],
              images: [
                "https://ppid.bojonegorokab.go.id/images/alur.png",
                "https://ppid.bojonegorokab.go.id/images/diagram.png",
              ],
            },
          ],
          attachments: [],
        }}
        error={null}
      />,
    );

    const pageLink = screen.getByRole("link", { name: "Permohonan Informasi" });
    const documentLink = screen.getByRole("link", {
      name: "https://ppid.bojonegorokab.go.id/formulir.pdf",
    });
    const imageLink = screen.getByRole("link", {
      name: "https://ppid.bojonegorokab.go.id/images/alur.png",
    });
    const documentUrls = screen.getByTestId("citation-links");
    const imageUrls = screen.getByTestId("citation-images");

    expect(screen.getByText("Sumber")).toBeInTheDocument();
    expect(screen.getByTestId("message-citations").querySelector("li")).toHaveAttribute(
      "id",
      expect.stringMatching(/^citation-1$/),
    );
    expect(pageLink).toHaveAttribute("href", "https://ppid.bojonegorokab.go.id/permohonan");
    expect(documentLink).toHaveAttribute("href", "https://ppid.bojonegorokab.go.id/formulir.pdf");
    expect(imageLink).toHaveAttribute("href", "https://ppid.bojonegorokab.go.id/images/alur.png");
    expect(documentUrls.querySelectorAll(":scope > a")).toHaveLength(2);
    expect(imageUrls.querySelectorAll(":scope > a")).toHaveLength(2);
    for (const link of [pageLink, documentLink, imageLink]) {
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noreferrer");
    }
  });

  it("uses distinct landing chat control treatments", async () => {
    const user = userEvent.setup();
    const openAgent = vi.fn();
    const submitHeroAttachments = vi.fn();
    render(
      <Hero
        submitHeroMessage={vi.fn()}
        openAgent={openAgent}
        submitHeroAttachments={submitHeroAttachments}
        heroEntryRef={{ current: null }}
      />,
    );

    const messageButton = screen.getByRole("button", {
      name: "Buka percakapan Gov-Agent",
    });
    const attachmentButton = screen.getByRole("button", { name: "Lampirkan berkas" });
    expect(attachmentButton).toHaveClass("agent-entry__attachment--outlined");
    expect(screen.getByRole("button", { name: "Kirim pertanyaan" })).toHaveClass(
      "agent-entry__send--primary",
    );
    expect(screen.getByTestId("hero-attachment-input")).toHaveAttribute("multiple");

    await user.click(messageButton);
    expect(openAgent).toHaveBeenCalledTimes(1);

    await user.click(attachmentButton);
    expect(submitHeroAttachments).not.toHaveBeenCalled();
  });

  it("opens from the inline chat and restores focus after Escape", async () => {
    const user = userEvent.setup();
    renderAgent();
    const trigger = screen.getByRole("button", {
      name: /ceritakan kebutuhan/i,
    });

    await user.click(trigger);

    await screen.findByRole("dialog", { name: /gov-agent/i });
    const dialogMascot = screen.getByAltText(/mascot gov-agent/i);
    expect(dialogMascot).toHaveAttribute("width", "1254");
    expect(dialogMascot).toHaveAttribute("height", "1254");
    expect(dialogMascot.parentElement).toHaveClass("gov-agent-welcome__mascot-viewport");
    expect(document.body).toHaveStyle({ overflow: "hidden" });
    expect(screen.getByRole("textbox")).toHaveFocus();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(document.body).not.toHaveStyle({ overflow: "hidden" });
  });

  it("adds a quick topic and its simulated reply", async () => {
    const user = userEvent.setup();
    renderAgent();
    await user.click(screen.getByRole("button", { name: /ceritakan kebutuhan/i }));

    await vi.waitFor(
      () => {
        expect(screen.queryByRole("dialog")).toBeInTheDocument();
      },
      { timeout: 2000 },
    );

    await user.click(screen.getByRole("button", { name: /persyaratan ktp/i }));

    expect(screen.getByText("Apa saja persyaratan untuk membuat KTP?")).toBeInTheDocument();

    await vi.waitFor(
      () => {
        expect(
          screen.getByText(/Berdasarkan informasi dari layanan Dukcapil/i),
        ).toBeInTheDocument();
      },
      { timeout: 2000 },
    );
  });

  it("sends manual text, rejects whitespace, and enforces 500 characters", async () => {
    const user = userEvent.setup();
    renderAgent();
    await user.click(screen.getByRole("button", { name: /ceritakan kebutuhan/i }));

    await vi.waitFor(
      () => {
        expect(screen.queryByRole("dialog")).toBeInTheDocument();
      },
      { timeout: 2000 },
    );

    const textbox = screen.getByRole("textbox");
    const send = screen.getByRole("button", { name: /kirim pesan/i });

    expect(textbox).toHaveAttribute("maxlength", "500");
    await user.type(textbox, "   ");
    expect(send).toBeDisabled();

    await user.clear(textbox);
    await user.type(textbox, "Bagaimana membayar PBB?");
    expect(screen.getByText("23/500")).toBeInTheDocument();
    await user.click(send);

    expect(screen.getByText("Bagaimana membayar PBB?")).toBeInTheDocument();
    await vi.waitFor(
      () => {
        expect(
          screen.getByText(/Berdasarkan informasi dari layanan Dukcapil/i),
        ).toBeInTheDocument();
      },
      { timeout: 2000 },
    );
  });

  it("groups the initial content and omits the security footer", async () => {
    const user = userEvent.setup();
    renderAgent();
    await user.click(screen.getByRole("button", { name: /ceritakan kebutuhan/i }));

    await vi.waitFor(
      () => {
        expect(screen.queryByRole("dialog")).toBeInTheDocument();
      },
      { timeout: 2000 },
    );

    const dialog = screen.getByRole("dialog", { name: /gov-agent/i });
    const body = dialog.querySelector(".gov-agent-dialog__body");
    const intro = dialog.querySelector(".gov-agent-dialog__intro");

    expect(intro).toContainElement(
      screen.getByRole("heading", { name: "Halo!" }).closest("section"),
    );
    expect(intro).toContainElement(
      screen.getByRole("heading", { name: /coba tanyakan tentang/i }).closest("section"),
    );
    expect(body).not.toHaveClass("gov-agent-dialog__body--conversation");
    expect(screen.queryByText(/percakapan aman dan data anda dilindungi/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /persyaratan ktp/i }));
    await vi.waitFor(
      () => {
        expect(body).toHaveClass("gov-agent-dialog__body--conversation");
      },
      { timeout: 2000 },
    );
  });

  it("closes from the close button and backdrop", async () => {
    const user = userEvent.setup();
    renderAgent();
    const trigger = screen.getByRole("button", {
      name: /ceritakan kebutuhan/i,
    });

    await user.click(trigger);
    await vi.waitFor(
      () => {
        expect(screen.queryByRole("dialog")).toBeInTheDocument();
      },
      { timeout: 2000 },
    );
    await user.click(screen.getByRole("button", { name: /tutup gov-agent/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(trigger);
    await vi.waitFor(
      () => {
        expect(screen.queryByRole("dialog")).toBeInTheDocument();
      },
      { timeout: 2000 },
    );
    await user.click(screen.getByTestId("gov-agent-backdrop"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows the consistent mascot trigger only after the inline chat is passed", async () => {
    const user = userEvent.setup();
    renderAgent();

    expect(
      screen.queryByRole("button", { name: /buka bantuan gov-agent/i }),
    ).not.toBeInTheDocument();

    act(() => {
      observerCallback?.(
        [
          {
            isIntersecting: false,
            boundingClientRect: { bottom: -12 },
          } as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
    });

    const floatingTrigger = await screen.findByRole("button", {
      name: /buka bantuan gov-agent/i,
    });
    expect(floatingTrigger.querySelector("img")).toHaveClass("floating-agent__mascot");
    expect(floatingTrigger.querySelector("img")).toHaveAttribute(
      "src",
      expect.stringContaining("gov-agent-avatar"),
    );
    expect(floatingTrigger.querySelector("img")).toHaveAttribute("width", "137");
    expect(floatingTrigger.querySelector("img")).toHaveAttribute("height", "171");

    const tooltip = screen.getByText("Butuh bantuan layanan?").closest(".floating-agent__tooltip");
    expect(tooltip).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "Tutup pemberitahuan Gov-Agent",
      }),
    );

    expect(screen.queryByText("Butuh bantuan layanan?")).not.toBeInTheDocument();
    expect(floatingTrigger).toBeInTheDocument();

    await user.click(floatingTrigger);
    expect(screen.getByRole("dialog", { name: /gov-agent/i })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Halo!" })).toBeVisible();
    expect(screen.getByText(/coba tanyakan tentang/i)).toBeVisible();
    await waitFor(() => expect(floatingTrigger).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /tutup gov-agent/i }));

    expect(
      await screen.findByRole("button", { name: /buka bantuan gov-agent/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Butuh bantuan layanan?")).not.toBeInTheDocument();
  });

  async function openConversationWithMessage() {
    const user = userEvent.setup();
    renderAgent();
    await user.click(screen.getByRole("button", { name: /ceritakan kebutuhan/i }));
    await vi.waitFor(
      () => {
        expect(screen.queryByRole("dialog")).toBeInTheDocument();
      },
      { timeout: 2000 },
    );
    await user.click(screen.getByRole("button", { name: /persyaratan ktp/i }));
    await vi.waitFor(
      () => {
        expect(
          screen.getByText(/Berdasarkan informasi dari layanan Dukcapil/i),
        ).toBeInTheDocument();
      },
      { timeout: 2000 },
    );
    return user;
  }

  it("confirms and starts a new empty conversation", async () => {
    const user = await openConversationWithMessage();
    const newConversationButton = screen.getByRole("button", {
      name: "Buat chat baru",
    });
    const closeButton = screen.getByRole("button", { name: "Tutup Gov-Agent" });
    const headerActions = closeButton.parentElement;

    expect(headerActions).toContainElement(newConversationButton);
    expect(
      newConversationButton.compareDocumentPosition(closeButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(newConversationButton);
    const confirmationDialog = screen.getByRole("alertdialog");
    expect(confirmationDialog).toHaveClass("z-[110]");
    expect(confirmationDialog).toHaveClass("gov-agent-confirmation");
    expect(confirmationDialog).toHaveTextContent(/menghapus pesan/i);
    expect(screen.getByRole("button", { name: "Batal" })).toHaveClass(
      "gov-agent-confirmation__cancel",
    );
    expect(screen.getByRole("button", { name: "Hapus dan mulai baru" })).toHaveClass(
      "gov-agent-confirmation__action",
    );
    await user.click(screen.getByRole("button", { name: "Hapus dan mulai baru" }));
    expect(await screen.findByText(/coba tanyakan tentang/i)).toBeVisible();
    expect(screen.getByTestId("conversation-id")).toHaveAttribute("data-value", "conv-new-1");
    expect(testVars.newConversationCalls).toBe(1);
  });

  it("retries with the same idempotency key and payload", async () => {
    const user = userEvent.setup();
    testVars.sendTurnCalls.length = 0;
    testVars.failCount = 1;

    renderAgent();
    await user.click(screen.getByRole("button", { name: /ceritakan kebutuhan/i }));

    await vi.waitFor(
      () => {
        expect(screen.queryByRole("dialog")).toBeInTheDocument();
      },
      { timeout: 2000 },
    );

    await user.click(screen.getByRole("button", { name: /persyaratan ktp/i }));

    await vi.waitFor(
      () => {
        expect(screen.getByTestId("turn-error")).toBeInTheDocument();
      },
      { timeout: 2000 },
    );

    await user.click(screen.getByRole("button", { name: /coba lagi/i }));

    await vi.waitFor(
      () => {
        expect(testVars.sendTurnCalls.length).toBe(2);
      },
      { timeout: 2000 },
    );

    const firstCall = testVars.sendTurnCalls[0];
    if (!firstCall) throw new Error("Missing firstCall");
    const secondCall = testVars.sendTurnCalls[1];
    if (!secondCall) throw new Error("Missing secondCall");

    expect(secondCall.pending.idempotencyKey).toBe(firstCall.pending.idempotencyKey);
    expect(secondCall.pending.input).toEqual(firstCall.pending.input);
    expect(secondCall.pending.expectedVersion).toBe(firstCall.pending.expectedVersion);
  });

  function activeService(
    suffix: string,
    name = "Permohonan Informasi",
    institution = "PPID",
  ): NonNullable<ConversationView["activeService"]> {
    return {
      skillId: `00000000-0000-4000-8000-00000000010${suffix}`,
      name,
      institution,
      activationVersion: 1,
    };
  }

  function conversation(overrides: Partial<ConversationView> = {}): ConversationView {
    return {
      conversationId: "conv-1",
      version: 0,
      state: "active",
      messages: [],
      prompt: null,
      activeService: null,
      mcpApp: null,
      ...overrides,
    };
  }

  function offerPrompt(serviceName: string): NonNullable<ConversationView["prompt"]> {
    return {
      kind: "service_offer",
      offerId: "00000000-0000-4000-8000-000000000201",
      serviceId: "00000000-0000-4000-8000-000000000202",
      serviceName,
      connectionName: "Koneksi Uji",
      institution: "DPMPTSP",
      summary: "Ringkasan layanan pengganti.",
      switchingFrom: "Permohonan Informasi",
      createdAt: "2026-12-16T11:45:00.000Z",
      expiresAt: "2099-12-16T12:00:00.000Z",
    };
  }

  function stubFormFetch() {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        try {
          return Promise.resolve(
            new Response(JSON.stringify({ error: "FORM_NOT_FOUND" }), {
              status: 404,
              headers: { "content-type": "application/json" },
            }),
          );
        } catch (__error) {
          return Promise.reject(
            __error instanceof Error
              ? __error
              : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
          );
        }
      }),
    );
  }

  async function openAgentDialog() {
    const user = userEvent.setup();
    renderAgent();
    await user.click(screen.getByRole("button", { name: /ceritakan kebutuhan/i }));
    await screen.findByRole("dialog", { name: /gov-agent/i });
    return user;
  }

  it("omits the header service badge on a new chat and never renders Akhiri layanan", async () => {
    testVars.initialConversation = conversation();
    await openAgentDialog();

    expect(screen.queryByTestId("active-service")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Akhiri layanan" })).not.toBeInTheDocument();
    expect(screen.queryByText("Akhiri layanan")).not.toBeInTheDocument();
  });

  it("shows one accessible active-service badge without the end button, including while streaming", async () => {
    stubFormFetch();
    testVars.initialConversation = conversation({
      activeService: activeService("1", "Permohonan Informasi", "PPID"),
    });
    testVars.streamingDelay = 80;
    const user = await openAgentDialog();

    const badge = await screen.findByTestId("active-service");
    expect(screen.getAllByTestId("active-service")).toHaveLength(1);
    expect(badge).toHaveTextContent(/Permohonan Informasi\s*·\s*PPID/);
    expect(badge.querySelector(".gov-agent-brand__service-dot")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(badge.querySelector(".gov-agent-brand__service-separator")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(badge.querySelector(".gov-agent-brand__service-dot")?.textContent).toBe("");
    expect(badge.querySelector(".gov-agent-brand__service-name")?.textContent).toBe(
      "Permohonan Informasi",
    );
    expect(badge.querySelector(".gov-agent-brand__service-institution")?.textContent).toBe("PPID");
    expect(badge.textContent?.indexOf("Permohonan Informasi")).toBeLessThan(
      badge.textContent?.indexOf("PPID") ?? -1,
    );
    expect(badge).not.toHaveAttribute("tabindex");
    expect(badge.closest("button")).toBeNull();
    expect(screen.queryByRole("button", { name: "Akhiri layanan" })).not.toBeInTheDocument();
    expect(screen.queryByText("Akhiri layanan")).not.toBeInTheDocument();

    const newChat = screen.getByRole("button", { name: "Buat chat baru" });
    const close = screen.getByRole("button", { name: "Tutup Gov-Agent" });
    expect(newChat).toBeEnabled();
    expect(close).toBeEnabled();
    expect(newChat.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /persyaratan ktp/i }));
    expect(screen.getByText("Apa saja persyaratan untuk membuat KTP?")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Akhiri layanan" })).not.toBeInTheDocument();
    expect(screen.queryByText("Akhiri layanan")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("active-service")).toHaveLength(1);

    await waitFor(
      () => {
        expect(
          screen.getByText(/Berdasarkan informasi dari layanan Dukcapil/i),
        ).toBeInTheDocument();
      },
      { timeout: 2000 },
    );

    await user.click(newChat);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Batal" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await user.click(close);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the previous badge while a replacement offer is pending or rejected", async () => {
    stubFormFetch();
    testVars.initialConversation = conversation({
      activeService: activeService("1", "Permohonan Informasi", "PPID"),
      prompt: offerPrompt("Rekomendasi Penelitian"),
    });
    testVars.reloadedConversation = conversation({
      activeService: activeService("1", "Permohonan Informasi", "PPID"),
      messages: [
        {
          id: "00000000-0000-4000-8000-000000000301",
          role: "assistant",
          content:
            "Tawaran Rekomendasi Penelitian ditutup. Layanan Permohonan Informasi tetap aktif.",
          status: "committed",
          citations: [],
          attachments: [],
        },
      ],
    });
    const user = await openAgentDialog();

    expect(await screen.findByTestId("active-service")).toHaveTextContent(
      /Permohonan Informasi\s*·\s*PPID/,
    );
    expect(screen.getAllByTestId("active-service")).toHaveLength(1);
    expect(screen.getByTestId("review-card")).toHaveTextContent("Rekomendasi Penelitian");

    await user.click(screen.getByRole("button", { name: "Tolak" }));
    await waitFor(() => {
      expect(screen.getByText(/Tawaran Rekomendasi Penelitian ditutup/)).toBeInTheDocument();
    });
    expect(screen.getAllByTestId("active-service")).toHaveLength(1);
    expect(screen.getByTestId("active-service")).toHaveTextContent(
      /Permohonan Informasi\s*·\s*PPID/,
    );
  });

  it("keeps the previous badge when activation of a replacement fails", async () => {
    stubFormFetch();
    testVars.initialConversation = conversation({
      activeService: activeService("1", "Permohonan Informasi", "PPID"),
    });
    testVars.reloadedConversation = conversation({
      activeService: activeService("1", "Permohonan Informasi", "PPID"),
      messages: [
        {
          id: "00000000-0000-4000-8000-000000000302",
          role: "assistant",
          content:
            "Aktivasi Rekomendasi Penelitian belum berhasil. Layanan Permohonan Informasi tetap aktif.",
          status: "committed",
          citations: [],
          attachments: [],
        },
      ],
    });
    const user = await openAgentDialog();

    expect(await screen.findByTestId("active-service")).toHaveTextContent(
      /Permohonan Informasi\s*·\s*PPID/,
    );
    await user.click(screen.getByRole("button", { name: /persyaratan ktp/i }));
    await screen.findByText(/Aktivasi Rekomendasi Penelitian belum berhasil/);
    expect(screen.getAllByTestId("active-service")).toHaveLength(1);
    expect(screen.getByTestId("active-service")).toHaveTextContent(
      /Permohonan Informasi\s*·\s*PPID/,
    );
  });

  it("replaces the badge content in place after a successful service switch", async () => {
    stubFormFetch();
    testVars.initialConversation = conversation({
      activeService: activeService("1", "Permohonan Informasi", "PPID"),
    });
    testVars.reloadedConversation = conversation({
      activeService: activeService("2", "Rekomendasi Penelitian", "DPMPTSP"),
    });
    const user = await openAgentDialog();

    expect(await screen.findByTestId("active-service")).toHaveTextContent(
      /Permohonan Informasi\s*·\s*PPID/,
    );
    await user.click(screen.getByRole("button", { name: /persyaratan ktp/i }));
    await waitFor(() => {
      expect(screen.getByTestId("active-service")).toHaveTextContent(
        /Rekomendasi Penelitian\s*·\s*DPMPTSP/,
      );
    });
    expect(screen.getAllByTestId("active-service")).toHaveLength(1);
    expect(screen.getByTestId("active-service")).not.toHaveTextContent("Permohonan Informasi");
  });

  it("removes the badge when the agent ends the active service while preserving chat history", async () => {
    stubFormFetch();
    const earlierMessages: ConversationView["messages"] = [
      {
        id: "00000000-0000-4000-8000-000000000311",
        role: "user",
        content: "Saya ingin mengurus permohonan informasi.",
        status: "committed",
        citations: [],
        attachments: [],
      },
      {
        id: "00000000-0000-4000-8000-000000000312",
        role: "assistant",
        content: "Layanan Permohonan Informasi dari PPID sudah aktif.",
        status: "committed",
        citations: [],
        attachments: [],
      },
    ];
    testVars.initialConversation = conversation({
      activeService: activeService("1", "Permohonan Informasi", "PPID"),
      messages: earlierMessages,
    });
    testVars.reloadedConversation = conversation({
      activeService: null,
      messages: [
        ...earlierMessages,
        {
          id: "00000000-0000-4000-8000-000000000313",
          role: "user",
          content: "Tolong akhiri layanan ini.",
          status: "committed",
          citations: [],
          attachments: [],
        },
        {
          id: "00000000-0000-4000-8000-000000000314",
          role: "assistant",
          content:
            "Layanan Permohonan Informasi dari PPID sudah saya akhiri. Anda bisa mencari layanan lain di chat ini.",
          status: "committed",
          citations: [],
          attachments: [],
        },
      ],
    });
    const user = await openAgentDialog();

    expect(await screen.findByTestId("active-service")).toHaveTextContent(
      /Permohonan Informasi\s*·\s*PPID/,
    );
    await user.type(screen.getByRole("textbox"), "Tolong akhiri layanan ini.");
    await user.click(screen.getByRole("button", { name: "Kirim pesan" }));

    await screen.findByText(/sudah saya akhiri/);
    expect(screen.queryByTestId("active-service")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Akhiri layanan" })).not.toBeInTheDocument();
    expect(screen.getByText("Saya ingin mengurus permohonan informasi.")).toBeInTheDocument();
    expect(
      screen.getByText("Layanan Permohonan Informasi dari PPID sudah aktif."),
    ).toBeInTheDocument();
  });

  it("keeps the badge and pending card when ending the service fails and the service stays active", async () => {
    stubFormFetch();
    testVars.initialConversation = conversation({
      activeService: activeService("1", "Permohonan Informasi", "PPID"),
      prompt: offerPrompt("Rekomendasi Penelitian"),
    });
    testVars.reloadedConversation = conversation({
      activeService: activeService("1", "Permohonan Informasi", "PPID"),
      prompt: offerPrompt("Rekomendasi Penelitian"),
      messages: [
        {
          id: "00000000-0000-4000-8000-000000000320",
          role: "assistant",
          content:
            "Layanan Permohonan Informasi dari PPID masih aktif karena penutupan belum berhasil. Silakan coba lagi.",
          status: "committed",
          citations: [],
          attachments: [],
        },
      ],
    });
    const user = await openAgentDialog();

    expect(await screen.findByTestId("active-service")).toHaveTextContent(
      /Permohonan Informasi\s*·\s*PPID/,
    );
    await user.type(screen.getByRole("textbox"), "Tolong akhiri layanan ini.");
    await user.click(screen.getByRole("button", { name: "Kirim pesan" }));
    await screen.findByText(/masih aktif karena penutupan belum berhasil/);
    expect(screen.getAllByTestId("active-service")).toHaveLength(1);
    expect(screen.getByTestId("active-service")).toHaveTextContent(
      /Permohonan Informasi\s*·\s*PPID/,
    );
    expect(screen.getByTestId("review-card")).toBeInTheDocument();
  });

  it("keeps a long service badge readable and rendered from conversation data after remount", async () => {
    stubFormFetch();
    const longName = "Permohonan Informasi Publik dan Salinan Dokumen Anggaran Pembangunan";
    testVars.initialConversation = conversation({
      activeService: activeService("1", longName, "Pejabat Pengelola Informasi dan Dokumentasi"),
    });
    const firstRender = renderAgent();
    const firstUser = userEvent.setup();
    await firstUser.click(screen.getByRole("button", { name: /ceritakan kebutuhan/i }));
    await screen.findByRole("dialog", { name: /gov-agent/i });
    const badge = await screen.findByTestId("active-service");
    expect(badge).toHaveTextContent(longName);
    expect(badge).toHaveTextContent("Pejabat Pengelola Informasi dan Dokumentasi");
    expect(badge.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
    expect(badge.querySelector("button")).toBeNull();
    expect(badge).not.toHaveAttribute("tabindex");
    firstRender.unmount();

    const secondUser = userEvent.setup();
    renderAgent();
    await secondUser.click(screen.getByRole("button", { name: /ceritakan kebutuhan/i }));
    await screen.findByRole("dialog", { name: /gov-agent/i });
    expect(await screen.findByTestId("active-service")).toHaveTextContent(longName);
    expect(screen.getAllByTestId("active-service")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Akhiri layanan" })).not.toBeInTheDocument();
  });
});
