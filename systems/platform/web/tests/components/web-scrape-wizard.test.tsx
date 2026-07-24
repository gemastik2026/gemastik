import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConfigurationWizard } from "@/components/web-scraping/configuration-wizard";

const IDS = { agent: "00000000-0000-4000-8000-000000000001" };

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

describe("ConfigurationWizard", () => {
  it("requires bounds and shows a review before creation", async () => {
    const user = userEvent.setup();
    const submit = vi.fn(async () => ({ ok: true as const }));
    render(<ConfigurationWizard agents={[{ id: IDS.agent, name: "PPID Agent" }]} onSubmit={submit} />);
    await user.click(screen.getByRole("button", { name: "Crawl" }));
    await user.type(screen.getByLabelText("Name"), "Berita PPID");
    await user.type(screen.getByLabelText("Seed URL"), "https://ppid.example.go.id/berita");
    await user.click(screen.getByRole("button", { name: "PPID Agent" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("A collection bound is required.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Maximum pages"), "50");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByRole("button", { name: "Review" }));
    expect(screen.getByRole("heading", { name: "Review configuration" })).toBeInTheDocument();
    expect(screen.getByText("Public pages only")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create configuration" }));
    expect(submit).toHaveBeenCalledOnce();
  });
});
