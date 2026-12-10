import { render, screen } from "@testing-library/react";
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
}));

vi.mock("@/components/gov-agent/client", () => ({
  createConversation: vi.fn(async (dispatch: (action: ClientAction) => void) => {
    const conversation: ConversationView = {
      conversationId: "conv-1",
      version: 0,
      state: "active" as const,
      messages: [],
      prompt: null,
    };
    dispatch({ type: "connected", conversation });
  }),
  startNewConversation: vi.fn(),
  reloadConversation: vi.fn(
    async (_conversationId: string, _dispatch: (action: ClientAction) => void) => {
      /* noop */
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
      dispatch({ type: "done", messageId: "a-1", snapshotVersion: 1 });
      return "done";
    },
  ),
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

beforeEach(() => {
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

  it("keeps only the hero on the landing page and opens Gov-Agent from the attachment control", async () => {
    const user = userEvent.setup();
    render(<Home />);

    const hero = screen.getByTestId("official-hero");
    const title = screen.getByRole("heading", { name: "PEMKAB BOJONEGORO" });
    const chatInput = screen.getByRole("textbox", {
      name: "Tanyakan layanan publik",
    });

    expect(hero).toContainElement(chatInput);
    expect(
      title.compareDocumentPosition(chatInput) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    expect(screen.queryByText("Layanan Populer")).not.toBeInTheDocument();
    expect(screen.queryByText("Layanan publik dalam satu percakapan")).not.toBeInTheDocument();
    expect(screen.queryAllByTestId("popular-service")).toHaveLength(0);
    expect(screen.queryByText(/prototipe tidak menyimpan data pribadi/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Lampirkan berkas" }));
    expect(await screen.findByRole("dialog", { name: /gov-agent/i })).toBeVisible();
    expect(screen.getByRole("textbox", { name: /ketik pertanyaan/i })).toBeVisible();
  });
});
