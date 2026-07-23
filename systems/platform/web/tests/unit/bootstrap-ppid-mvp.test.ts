import { describe, expect, it } from "vitest";
import { buildPpidMvpDraft } from "@/scripts/bootstrap-ppid-mvp";

it("buildPpidMvpDraft produces the expected contract shape", () => {
  const ids = {
    institutionId: crypto.randomUUID(),
    adminId: crypto.randomUUID(),
    ppidAdapterConnectionId: crypto.randomUUID(),
  };
  const draft = buildPpidMvpDraft(ids);
  expect(draft).toMatchObject({
    name: "PPID Agent",
    skills: [
      expect.objectContaining({
        name: "Pelacakan Status",
        intentExamples: expect.arrayContaining(["Saya ingin mengecek status permohonan"]),
        fields: [expect.objectContaining({ fieldKey: "identifier" })],
      }),
      expect.objectContaining({
        name: "Permohonan Informasi",
        fields: expect.arrayContaining([
          expect.objectContaining({ fieldKey: "nik", fieldType: "text" }),
          expect.objectContaining({ fieldKey: "ktp", fieldType: "file" }),
        ]),
      }),
    ],
    runtime: expect.objectContaining({
      accessPolicies: expect.arrayContaining([
        expect.objectContaining({ operation: "ppid.lookup_status", lookupKeys: ["ticket_number", "nik"] }),
        expect.objectContaining({ operation: "ppid.create_information_request", fallback: "staff_handoff" }),
      ]),
    }),
  });
});

it("buildPpidMvpDraft generates unique IDs each call", () => {
  const ids = {
    institutionId: crypto.randomUUID(),
    adminId: crypto.randomUUID(),
    ppidAdapterConnectionId: crypto.randomUUID(),
  };
  const first = buildPpidMvpDraft(ids);
  const second = buildPpidMvpDraft(ids);
  expect(first.id).not.toBe(second.id);
  expect(first.skills[0].id).not.toBe(second.skills[0].id);
});

it("buildPpidMvpDraft includes all four PPID access policies", () => {
  const ids = {
    institutionId: crypto.randomUUID(),
    adminId: crypto.randomUUID(),
    ppidAdapterConnectionId: crypto.randomUUID(),
  };
  const draft = buildPpidMvpDraft(ids);
  const operations = draft.runtime!.accessPolicies.map((p) => p.operation);
  expect(operations).toContain("ppid.lookup_status");
  expect(operations).toContain("ppid.validate_information_request");
  expect(operations).toContain("ppid.create_information_request");
  expect(operations).toContain("ppid.reconcile_information_request");
});
