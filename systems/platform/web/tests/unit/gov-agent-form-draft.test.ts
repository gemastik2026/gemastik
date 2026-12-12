import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FormDraftView } from "@/components/gov-agent/form-types";

const openForm = vi.fn();
const getForm = vi.fn();
const patchForm = vi.fn();
const submitForm = vi.fn();
const consentFormDocument = vi.fn();

vi.mock("@/components/gov-agent/form-client", () => ({
  openForm,
  getForm,
  patchForm,
  submitForm,
  consentFormDocument,
}));

const { useFormDraft } = await import("@/components/gov-agent/use-form-draft");

function view(overrides: Partial<FormDraftView> = {}): FormDraftView {
  return {
    draftId: "00000000-0000-4000-8000-000000000401",
    revision: 4,
    status: "active",
    operation: "ppid.create_information_request",
    service: {
      skillId: "00000000-0000-4000-8000-000000000402",
      revisionId: "00000000-0000-4000-8000-000000000402",
      activationVersion: 1,
    },
    definition: {
      schemaVersion: 1,
      serviceName: "Permohonan informasi",
      action: "Kirim permohonan",
      groups: [],
      fields: [],
      documents: [],
      aiHelp: false,
      uiResource: "ui://ppid/permohonan-informasi.html",
    },
    values: { nama_lengkap: "Budi Santoso" },
    documents: {},
    switches: { form: true, aiHelp: false, mcpApps: true },
    frozen: false,
    updatedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  };
}

describe("useFormDraft submission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the submitted view and does not re-fetch a closed draft", async () => {
    openForm.mockResolvedValue({ ok: true, data: view() });
    submitForm.mockResolvedValue({
      ok: true,
      status: "submitted",
      ticketNumber: "035/PPID/XII/2026",
    });
    const onSubmitted = vi.fn();

    const { result } = renderHook(() =>
      useFormDraft({
        getConversationId: () => "00000000-0000-4000-8000-000000000400",
        onSubmitted,
      }),
    );

    await act(async () => {
      await result.current.open();
    });

    await act(async () => {
      await result.current.submit();
    });

    expect(onSubmitted).toHaveBeenCalledTimes(1);
    expect(result.current.view?.status).toBe("submitted");
    expect(result.current.view?.frozen).toBe(true);
    expect(result.current.receipt?.ticketNumber).toBe("035/PPID/XII/2026");
    expect(result.current.values).toEqual({});
    expect(result.current.fieldErrors).toEqual({});

    await act(async () => {
      await result.current.refresh();
    });

    expect(getForm).not.toHaveBeenCalled();
  });
});
