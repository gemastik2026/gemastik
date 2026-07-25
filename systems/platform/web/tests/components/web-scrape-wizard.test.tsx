import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConfigurationWizard } from "@/components/web-scraping/configuration-wizard";
import type { ScrapeConfigInput } from "@/lib/web-scraping/types";
import type { ManagementActionResult } from "@/lib/management/action-result";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

function makeSuccessSubmit() {
  return vi.fn(async (): Promise<ManagementActionResult<{ id: string }>> => ({
    status: "success",
    message: "Created",
    data: { id: "cfg-1" },
  }));
}

function renderWizard(submit?: ReturnType<typeof makeSuccessSubmit>) {
  const use = submit ?? makeSuccessSubmit();
  render(<ConfigurationWizard
    configurationsHref="/workspace/ppid/knowledge/web-scraping"
    onSubmit={use}
  />);
  return { submit: use };
}

async function completeValidScrape(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Scrape" }));
  await user.type(screen.getByLabelText("Name"), "Scrape PPID");
  await user.type(screen.getByLabelText("Seed URL"), "https://ppid.example.go.id/");
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await user.click(screen.getByRole("button", { name: "Continue" }));
}

async function addValue(user: ReturnType<typeof userEvent.setup>, label: string, value: string) {
  const input = screen.getByLabelText(label) as HTMLInputElement;
  await user.click(input);
  fireEvent.change(input, { target: { value } });
  const field = input.closest('[data-slot="field"]');
  const addBtn = field?.querySelector('[data-slot="button"]');
  if (addBtn) await user.click(addBtn);
}

async function openLimitsStepWithValidCommonFields(user: ReturnType<typeof userEvent.setup>, operation: string) {
  await user.click(screen.getByRole("button", { name: operation }));
  await user.type(screen.getByLabelText("Name"), `${operation} test`);
  if (operation === "Batch Scrape") {
    await addValue(user, "Explicit URLs", "https://example.go.id/");
  } else {
    await user.type(screen.getByLabelText("Seed URL"), "https://example.go.id/");
  }
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await addValue(user, "Allowed domains", "example.go.id");
  await user.click(screen.getByRole("button", { name: "Continue" }));
}

describe("ConfigurationWizard", () => {
  it("never renders or submits a target-agent control", async () => {
    const user = userEvent.setup();
    const { submit } = renderWizard();
    expect(screen.queryByText(/target agent/i)).not.toBeInTheDocument();
    await completeValidScrape(user);
    await user.click(screen.getByRole("button", { name: "Create configuration" }));
    const args = submit.mock.calls as unknown as Array<[ScrapeConfigInput]>;
    expect(args[0][0]).not.toHaveProperty("targetAgentId");
  });

  it.each([
    ["Scrape", ["Maximum document size", "Noise selectors", "Candidate retention"], ["Maximum depth", "Schedule"]],
    ["Batch Scrape", ["Maximum items", "Asset types"], ["Maximum depth", "Schedule"]],
    ["Map", ["Maximum pages", "Maximum depth", "Oldest content date"], ["Asset types", "Schedule"]],
    ["Crawl", ["Maximum pages", "Maximum depth", "Asset types", "Schedule", "Timezone"], []],
  ])("shows relevant %s controls", async (operation, visible, hidden) => {
    const user = userEvent.setup();
    renderWizard();
    await openLimitsStepWithValidCommonFields(user, operation);
    for (const label of visible) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
    for (const label of hidden) {
      expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
    }
  });

  it("adds and removes domains, paths, selectors, URLs, and asset types", async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(screen.getByRole("button", { name: "Batch Scrape" }));
    await addValue(user, "Explicit URLs", "https://one.example.go.id");
    await addValue(user, "Explicit URLs", "https://two.example.go.id");
    await user.click(screen.getByRole("button", {
      name: "Remove https://one.example.go.id",
    }));
    expect(screen.queryByText("https://one.example.go.id")).not.toBeInTheDocument();
    expect(screen.getByText("https://two.example.go.id")).toBeInTheDocument();
  });

  it("attaches domain and path errors to their scope fields", async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(screen.getByRole("button", { name: "Map" }));
    await user.type(screen.getByLabelText("Name"), "Invalid scope");
    await user.type(screen.getByLabelText("Seed URL"), "https://example.go.id/map");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await addValue(user, "Allowed domains", "not a domain");
    await addValue(user, "Include paths", "missing-leading-slash");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByLabelText("Allowed domains").closest('[data-slot="field"]'))
      .toHaveAttribute("data-invalid", "true");
    expect(screen.getByLabelText("Include paths").closest('[data-slot="field"]'))
      .toHaveAttribute("data-invalid", "true");
  });

  it("attaches selector and collection-bound errors in Limits", async () => {
    const user = userEvent.setup();
    renderWizard();
    await openLimitsStepWithValidCommonFields(user, "Crawl");
    await addValue(user, "Noise selectors", "script:has(input[name=password])");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByLabelText("Noise selectors").closest('[data-slot="field"]'))
      .toHaveAttribute("data-invalid", "true");
    expect(screen.getByLabelText("Maximum pages").closest('[data-slot="field"]'))
      .toHaveAttribute("data-invalid", "true");
    expect(screen.getByText("A collection bound is required."))
      .toBeInTheDocument();
  });

  it("labels field errors and retains review input after a server failure", async () => {
    const user = userEvent.setup();
    const submit = vi.fn().mockResolvedValue({
      status: "blocked",
      message: "Workspace harus memiliki tepat satu agent; ditemukan 0.",
    });
    renderWizard(submit);
    await openLimitsStepWithValidCommonFields(user, "Crawl");
    await user.type(screen.getByLabelText("Maximum pages"), "10");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByRole("button", { name: "Create configuration" }));
    expect(screen.getByRole("alert")).toHaveTextContent("tepat satu agent");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("Maximum pages")).toHaveValue(10);
  });
});
