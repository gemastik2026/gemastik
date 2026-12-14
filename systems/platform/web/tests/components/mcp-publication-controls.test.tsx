import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PublicationControls } from "@/components/mcp/publication-controls";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const actions = () => ({
  onPublish: vi.fn().mockResolvedValue({ ok: true }),
  onUnpublish: vi.fn().mockResolvedValue({ ok: true }),
});

describe("PublicationControls", () => {
  it("offers publish and withdraw together when a newer draft is waiting", async () => {
    const user = userEvent.setup();
    const callbacks = actions();
    render(
      <PublicationControls
        isPublished
        publishedRevision={1}
        discoveryRevision={2}
        hasActiveTools
        {...callbacks}
      />,
    );

    const publish = screen.getByRole("button", { name: "Publikasikan revisi 2" });
    expect(publish).toBeEnabled();
    expect(screen.getByRole("button", { name: "Tarik publikasi" })).toBeInTheDocument();

    await user.click(publish);
    expect(callbacks.onPublish).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: "Tarik publikasi" })).toBeInTheDocument();
  });

  it("only offers withdrawal when the published revision is current", () => {
    render(
      <PublicationControls
        isPublished
        publishedRevision={2}
        discoveryRevision={2}
        hasActiveTools
        {...actions()}
      />,
    );

    expect(screen.getByRole("button", { name: "Tarik publikasi" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Publikasikan revisi/ })).not.toBeInTheDocument();
  });

  it("offers publication for a draft connection and blocks it without active tools", () => {
    render(
      <PublicationControls
        isPublished={false}
        publishedRevision={null}
        discoveryRevision={1}
        hasActiveTools={false}
        {...actions()}
      />,
    );

    expect(screen.getByRole("button", { name: "Publikasikan revisi 1" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Tarik publikasi" })).not.toBeInTheDocument();
  });

  it("reports a stale revision conflict inline without leaving the page", async () => {
    const user = userEvent.setup();
    const callbacks = actions();
    callbacks.onPublish.mockResolvedValue({
      ok: false,
      message: "Revisi discovery sudah berubah di tab lain. Muat ulang sebelum memublikasikan.",
    });
    render(
      <PublicationControls
        isPublished
        publishedRevision={1}
        discoveryRevision={2}
        hasActiveTools
        {...callbacks}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Publikasikan revisi 2" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Revisi discovery sudah berubah di tab lain.");
    expect(screen.getByRole("button", { name: "Muat ulang data" })).toBeInTheDocument();
  });

  it("clears the stale conflict alert when the admin reloads the latest data", async () => {
    const user = userEvent.setup();
    const callbacks = actions();
    callbacks.onUnpublish.mockResolvedValue({
      ok: false,
      message: "Revisi publikasi sudah berubah di tab lain. Muat ulang data sebelum melanjutkan.",
    });
    render(
      <PublicationControls
        isPublished
        publishedRevision={1}
        discoveryRevision={2}
        hasActiveTools
        {...callbacks}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Tarik publikasi" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Revisi publikasi sudah berubah");
    await user.click(screen.getByRole("button", { name: "Muat ulang data" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });
});
