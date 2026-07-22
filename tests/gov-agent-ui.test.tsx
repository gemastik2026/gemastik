import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CitizenTurnResult } from "@/lib/runtime/types";

vi.mock("@/lib/gov-agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gov-agent")>();
  return {
    ...actual,
    processTurn: vi.fn().mockImplementation(
      async (message: string): Promise<CitizenTurnResult> => {
        await new Promise((r) => setTimeout(r, 100));
        return {
          revision: 1,
          state: "discovering",
          agent: { id: "agent", name: "Gov-Agent", institutionId: "inst", institutionName: "Kabupaten Bojonegoro" },
          skill: { id: "skill", name: "Informasi" },
          message: actual.getSimulatedReply(message).text,
          citations: [],
          prompt: null,
          caseReference: null,
          error: null,
        };
      },
    ),
  };
});

import { GovAgent } from "@/components/gov-agent";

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
      {({ openAgent, heroChatRef }) => (
        <>
          <button
            ref={heroChatRef}
            type="button"
            onClick={(event) => openAgent(event.currentTarget)}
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
  vi.stubGlobal("IntersectionObserver", IntersectionObserverStub);
});

afterEach(() => {
  document.body.style.overflow = "";
  vi.unstubAllGlobals();
});

describe("Gov-Agent UI", () => {
  it("opens from the inline chat and restores focus after Escape", async () => {
    const user = userEvent.setup();
    renderAgent();
    const trigger = screen.getByRole("button", {
      name: /ceritakan kebutuhan/i,
    });

    await user.click(trigger);

    expect(
      screen.getByRole("dialog", { name: /gov-agent/i }),
    ).toBeInTheDocument();
    const dialogMascot = screen.getByAltText(/mascot gov-agent/i);
    expect(dialogMascot).toHaveAttribute("width", "1254");
    expect(dialogMascot).toHaveAttribute("height", "1254");
    expect(dialogMascot.parentElement).toHaveClass(
      "gov-agent-welcome__mascot-viewport",
    );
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
    await user.click(
      screen.getByRole("button", { name: /ceritakan kebutuhan/i }),
    );

    await user.click(
      screen.getByRole("button", { name: /persyaratan ktp/i }),
    );

    expect(
      screen.getByText("Apa saja persyaratan untuk membuat KTP?"),
    ).toBeInTheDocument();
    expect(screen.getByText(/sedang menyiapkan jawaban/i)).toBeInTheDocument();
    expect(await screen.findByText(/layanan Dukcapil/i)).toBeInTheDocument();
  });

  it("sends manual text, rejects whitespace, and enforces 500 characters", async () => {
    const user = userEvent.setup();
    renderAgent();
    await user.click(
      screen.getByRole("button", { name: /ceritakan kebutuhan/i }),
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
    expect(await screen.findByText(/pajak daerah atau PBB/i)).toBeInTheDocument();
  });

  it("groups the initial content and omits the security footer", async () => {
    const user = userEvent.setup();
    renderAgent();
    await user.click(
      screen.getByRole("button", { name: /ceritakan kebutuhan/i }),
    );

    const dialog = screen.getByRole("dialog", { name: /gov-agent/i });
    const body = dialog.querySelector(".gov-agent-dialog__body");
    const intro = dialog.querySelector(".gov-agent-dialog__intro");

    expect(intro).toContainElement(
      screen.getByRole("heading", { name: "Halo!" }).closest("section"),
    );
    expect(intro).toContainElement(
      screen
        .getByRole("heading", { name: /coba tanyakan tentang/i })
        .closest("section"),
    );
    expect(body).not.toHaveClass("gov-agent-dialog__body--conversation");
    expect(
      screen.queryByText(/percakapan aman dan data anda dilindungi/i),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /persyaratan ktp/i }));
    expect(body).toHaveClass("gov-agent-dialog__body--conversation");
  });

  it("closes from the close button and backdrop", async () => {
    const user = userEvent.setup();
    renderAgent();
    const trigger = screen.getByRole("button", {
      name: /ceritakan kebutuhan/i,
    });

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: /tutup gov-agent/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(trigger);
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
    expect(floatingTrigger.querySelector("img")).toHaveClass(
      "floating-agent__mascot",
    );
    expect(floatingTrigger.querySelector("img")).toHaveAttribute(
      "src",
      expect.stringContaining("gov-agent-avatar"),
    );
    expect(floatingTrigger.querySelector("img")).toHaveAttribute(
      "width",
      "137",
    );
    expect(floatingTrigger.querySelector("img")).toHaveAttribute(
      "height",
      "171",
    );

    const tooltip = screen.getByText("Butuh bantuan layanan?").closest(
      ".floating-agent__tooltip",
    );
    expect(tooltip).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "Tutup pemberitahuan Gov-Agent",
      }),
    );

    expect(
      screen.queryByText("Butuh bantuan layanan?"),
    ).not.toBeInTheDocument();
    expect(floatingTrigger).toBeInTheDocument();

    await user.click(floatingTrigger);
    expect(screen.getByRole("dialog", { name: /gov-agent/i })).toBeVisible();
    await waitFor(() => expect(floatingTrigger).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /tutup gov-agent/i }));

    expect(
      await screen.findByRole("button", { name: /buka bantuan gov-agent/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Butuh bantuan layanan?"),
    ).not.toBeInTheDocument();
  });
});
