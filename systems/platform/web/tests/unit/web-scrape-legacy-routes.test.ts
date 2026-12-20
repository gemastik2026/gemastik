import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  redirect: vi.fn(),
  requireInstitutionAdmin: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/auth/access", () => ({ requireInstitutionAdmin: mocks.requireInstitutionAdmin }));

import NewConfigurationPage from "@/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/new/page";
import WebScrapingRunsPage from "@/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/runs/page";
import WebScrapingResultsPage from "@/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/results/page";
import RunDetailPage from "@/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/runs/[runId]/page";

const BASE_ROUTE = "/workspace/acme/knowledge/web-scraping";

afterEach(() => {
  mocks.redirect.mockClear();
  mocks.requireInstitutionAdmin.mockClear();
});

describe("legacy web scraping routes", () => {
  it("authorizes and redirects every legacy route to the base route", async () => {
    mocks.requireInstitutionAdmin.mockResolvedValue({
      actor: { id: "actor" },
      membership: { institutionId: "institution" },
    });

    await NewConfigurationPage({ params: Promise.resolve({ institutionSlug: "acme" }) });
    await WebScrapingRunsPage({ params: Promise.resolve({ institutionSlug: "acme" }) });
    await WebScrapingResultsPage({ params: Promise.resolve({ institutionSlug: "acme" }) });
    await RunDetailPage({ params: Promise.resolve({ institutionSlug: "acme", runId: "run-1" }) });

    expect(mocks.requireInstitutionAdmin).toHaveBeenCalledTimes(4);
    expect(mocks.requireInstitutionAdmin).toHaveBeenCalledWith("acme");
    expect(mocks.redirect).toHaveBeenCalledTimes(4);
    expect(mocks.redirect).toHaveBeenCalledWith(BASE_ROUTE);
  });

  it("authorizes before redirecting", async () => {
    mocks.requireInstitutionAdmin.mockResolvedValue({
      actor: { id: "actor" },
      membership: { institutionId: "institution" },
    });

    await RunDetailPage({ params: Promise.resolve({ institutionSlug: "acme", runId: "run-1" }) });

    expect(mocks.requireInstitutionAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      requiredValue(mocks.redirect.mock.invocationCallOrder[0]),
    );
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
