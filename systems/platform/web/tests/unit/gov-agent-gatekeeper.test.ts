import { describe, expect, it } from "vitest";
import {
  initialGateState,
  handleMutationInterruption,
  transitionGate,
  skillForOperation,
  type GateDecision,
} from "@/lib/gov-agent/gatekeeper";
import type { GateState } from "@/lib/gov-agent/contracts";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

const SKILL_ID = "11111111-1111-4111-8111-111111111111";

function live(overrides: Partial<LiveGovAgent> = {}): LiveGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "agent-1",
    agentLockVersion: 1,
    name: "Agen PPID",
    description: "",
    instructions: "",
    fallbackMessage: "Maaf, saya tidak memahami.",
    accessPolicies: [],
    documentPolicies: [
      {
        operation: "ppid_submit_request",
        documentFields: [
          {
            fieldKey: "ktp",
            label: "KTP",
            required: true,
            minFiles: 1,
            maxFiles: 2,
            allowedMimeTypes: ["image/jpeg", "application/pdf"],
            maxBytesPerFile: 5_000_000,
            maxTotalBytes: 10_000_000,
            uploadMode: "direct",
            adapterPolicyRef: null,
          },
        ],
      },
    ],
    skills: [
      {
        id: SKILL_ID,
        name: "Permohonan Informasi",
        description: "Ajukan permohonan informasi publik",
        instructions: "",
        fields: [
          {
            id: "f1", fieldKey: "nik", label: "NIK", fieldType: "text",
            required: true, sortOrder: 1,
            validation: { minLength: 16, maxLength: 16, pattern: "^[0-9]{16}$" },
          },
          {
            id: "f2", fieldKey: "nama", label: "Nama Lengkap", fieldType: "text",
            required: true, sortOrder: 2,
            validation: { minLength: 1, maxLength: 120 },
          },
          {
            id: "f3", fieldKey: "catatan", label: "Catatan", fieldType: "textarea",
            required: false, sortOrder: 3, validation: {},
          },
        ],
        runtimeMetadata: {
          submissionTool: "ppid_submit_request",
        },
        packageRevisionId: "rev-1",
      },
    ],
    knowledge: [],
    tools: [
      {
        id: "t1", ownerScope: "institution", connectionId: "conn-1",
        name: "Submit PPID", runtimeName: "ppid_submit_request", description: "",
        inputSchema: {
          type: "object",
          properties: {
            nik: { type: "string" },
            nama: { type: "string" },
            catatan: { type: "string" },
          },
        }, mutation: true, requiresConfirmation: true,
        accessPolicy: null, documentPolicies: [], available: true, unavailableReason: null,
      },
    ],
    mcpEndpoints: [],
    ...overrides,
  };
}

function interruptionGate(overrides: Partial<GateState> = {}): GateState {
  return { ...initialGateState(), ...overrides };
}

function informationRequestLive(): LiveGovAgent {
  const base = live();
  const operation = "ppid/ppid.create_information_request";
  const fields = [
    ...base.skills[0]!.fields,
    {
      id: "f4",
      fieldKey: "tujuan_penggunaan",
      label: "Tujuan Penggunaan",
      fieldType: "textarea" as const,
      required: true,
      sortOrder: 4,
      validation: { minLength: 5, maxLength: 20_000 },
    },
  ];
  const documentPolicies = [{
    operation,
    documentFields: [
      ...base.documentPolicies[0]!.documentFields,
      {
        fieldKey: "tor",
        label: "ToR",
        required: false,
        minFiles: 0,
        maxFiles: 1,
        allowedMimeTypes: ["application/pdf"],
        maxBytesPerFile: 10_000_000,
        maxTotalBytes: 10_000_000,
        uploadMode: "direct" as const,
        adapterPolicyRef: null,
      },
    ],
  }];

  return {
    ...base,
    skills: [{
      ...base.skills[0]!,
      name: "Permohonan Informasi Publik",
      fields,
      runtimeMetadata: { submissionTool: "ppid.create_information_request" },
    }],
    documentPolicies: [],
    tools: [{
      ...base.tools[0]!,
      name: "ppid.create_information_request",
      runtimeName: operation,
      inputSchema: {
        type: "object",
        properties: {
          nik: { type: "string" },
          nama: { type: "string" },
          catatan: { type: "string" },
          tujuan_penggunaan: { type: "string" },
        },
      },
      documentPolicies,
    }],
  };
}

describe("handleMutationInterruption", () => {
  it("returns no skill for a mutation with zero schema overlap", () => {
    const base = live();
    const unmatchedTool = {
      ...base.tools[0]!,
      runtimeName: "ppid_unmatched",
      inputSchema: { type: "object", properties: { unrelated: { type: "string" } } },
    };

    expect(skillForOperation(live({ tools: [unmatchedTool] }), unmatchedTool.runtimeName)).toBeNull();
  });

  it("rejects a mutation when no skill matches its schema", () => {
    const base = live();
    const unmatchedTool = {
      ...base.tools[0]!,
      runtimeName: "ppid_unmatched",
      inputSchema: { type: "object", properties: { unrelated: { type: "string" } } },
    };
    const result = handleMutationInterruption({
      gate: interruptionGate(),
      live: live({ tools: [unmatchedTool] }),
      operation: unmatchedTool.runtimeName,
      args: { unrelated: "value" },
      linkedDocumentFieldKeys: [],
    });

    expect(result.decision).toEqual({
      kind: "reject",
      message: "Pengajuan tidak dapat diproses karena layanan yang sesuai tidak tersedia.",
    });
    expect(result.gate.pendingArguments).toBeNull();
  });

  it("uses the mutation skill with the explicit operation binding", () => {
    const base = live();
    const informationSkill = {
      ...base.skills[0],
      name: "Permohonan Informasi Publik",
      fields: [
        {
          ...base.skills[0].fields[1],
          fieldKey: "nama_lengkap",
          label: "Nama Lengkap",
          validation: { minLength: 2, maxLength: 255 },
        },
        {
          ...base.skills[0].fields[0],
          fieldKey: "nik",
          label: "NIK",
          required: true,
          validation: { minLength: 16, maxLength: 16, pattern: "^[0-9]{16}$" },
        },
      ],
    };
    const objectionSkill = {
      ...base.skills[0],
      id: "objection-skill",
      name: "Pengajuan Keberatan",
      fields: [
        {
          ...base.skills[0].fields[0],
          id: "objection-number",
          fieldKey: "nomor_permohonan",
          label: "Nomor Permohonan",
          validation: { minLength: 1, maxLength: 50 },
        },
        {
          ...base.skills[0].fields[1],
          id: "objection-name",
          fieldKey: "nama_lengkap",
          label: "Nama Lengkap",
          validation: { minLength: 2, maxLength: 255 },
        },
        {
          ...base.skills[0].fields[2],
          id: "objection-address",
          fieldKey: "alamat",
          label: "Alamat",
          required: true,
          validation: { minLength: 5, maxLength: 5000 },
        },
      ],
      runtimeMetadata: {
        submissionTool: "pemkab-bojonegoro/ppid.create_objection",
      },
    };
    const objectionTool = {
      ...base.tools[0],
      id: "objection-tool",
      name: "ppid.create_objection",
      runtimeName: "pemkab-bojonegoro/ppid.create_objection",
      inputSchema: {
        type: "object",
        properties: {
          nomor_permohonan: { type: "string" },
          nama_lengkap: { type: "string" },
          alamat: { type: "string" },
        },
      },
    };
    const result = handleMutationInterruption({
      gate: interruptionGate(),
      live: live({ skills: [informationSkill, objectionSkill], tools: [objectionTool] }),
      operation: objectionTool.runtimeName,
      args: {
        nomor_permohonan: "PPID-FORWARD-DO-NOT-SUBMIT",
        nama_lengkap: "Warga Uji",
        alamat: "Jalan Uji Nomor 1",
      },
      linkedDocumentFieldKeys: [],
    });

    expect(result.decision.kind).toBe("prompt");
    expect((result.decision as Extract<GateDecision, { kind: "prompt" }>).prompt.kind).toBe("review_consent");
  });

  it("keeps incomplete business arguments for MCP validation", () => {
    const { gate, decision } = handleMutationInterruption({
      gate: interruptionGate(),
      live: live(),
      operation: "ppid_submit_request",
      args: { nik: "3201234567890001" },
      linkedDocumentFieldKeys: ["ktp"],
    });
    expect(decision.kind).toBe("prompt");
    expect((decision as Extract<GateDecision, { kind: "prompt" }>).prompt.kind).toBe("review_consent");
    expect(gate.checklist.fieldsComplete).toBe(true);
    expect(gate.pendingArguments).toEqual({ nik: "3201234567890001" });
  });

  it("rejects when a required document is not linked", () => {
    const { decision } = handleMutationInterruption({
      gate: interruptionGate(),
      live: live(),
      operation: "ppid_submit_request",
      args: { nik: "3201234567890001", nama: "Budi" },
      linkedDocumentFieldKeys: [],
    });
    expect(decision.kind).toBe("reject");
    expect((decision as Extract<GateDecision, { kind: "reject" }>).message).toContain("KTP");
  });

  it("requires ToR for a conditional information-request purpose before review", () => {
    const result = handleMutationInterruption({
      gate: interruptionGate(),
      live: informationRequestLive(),
      operation: "ppid/ppid.create_information_request",
      args: {
        nik: "3201234567890001",
        nama: "Budi",
        tujuan_penggunaan: "Untuk penelitian tugas akhir",
      },
      linkedDocumentFieldKeys: ["ktp"],
    });

    expect(result.decision.kind).toBe("reject");
    expect((result.decision as Extract<GateDecision, { kind: "reject" }>).message).toContain("ToR");
  });

  it("keeps ToR optional for a non-conditional information-request purpose", () => {
    const result = handleMutationInterruption({
      gate: interruptionGate(),
      live: informationRequestLive(),
      operation: "ppid/ppid.create_information_request",
      args: {
        nik: "3201234567890001",
        nama: "Budi",
        tujuan_penggunaan: "Untuk informasi pribadi",
      },
      linkedDocumentFieldKeys: ["ktp"],
    });

    expect(result.decision.kind).toBe("prompt");
  });

  it("opens review after a conditional ToR is linked", () => {
    const result = handleMutationInterruption({
      gate: interruptionGate(),
      live: informationRequestLive(),
      operation: "ppid/ppid.create_information_request",
      args: {
        nik: "3201234567890001",
        nama: "Budi",
        tujuan_penggunaan: "Untuk skripsi",
      },
      linkedDocumentFieldKeys: ["ktp", "tor"],
    });

    expect(result.decision.kind).toBe("prompt");
    expect((result.decision as Extract<GateDecision, { kind: "prompt" }>).prompt.kind).toBe("review_consent");
  });

  it("emits a consent prompt first when fields and documents are complete", () => {
    const { gate, decision } = handleMutationInterruption({
      gate: interruptionGate(),
      live: live(),
      operation: "ppid_submit_request",
      args: { nik: "3201234567890001", nama: "Budi" },
      linkedDocumentFieldKeys: ["ktp"],
    });
    expect(decision.kind).toBe("prompt");
    const prompt = (decision as Extract<GateDecision, { kind: "prompt" }>).prompt;
    expect(prompt.kind).toBe("review_consent");
    expect(gate.checklist.fieldsComplete).toBe(true);
    expect(gate.consentId).not.toBeNull();
    expect(gate.operation).toBe("ppid_submit_request");
    expect(gate.pendingArguments).toEqual({ nik: "3201234567890001", nama: "Budi" });
    expect(gate.pendingPrompt).toEqual(prompt);
  });

  it("keeps natural values unchanged until MCP validates them", () => {
    const base = live();
    const skill = {
      ...base.skills[0]!,
      fields: [
        {
          id: "email", fieldKey: "email", label: "Email", fieldType: "email" as const,
          required: true, sortOrder: 1, validation: {},
        },
        {
          id: "cara", fieldKey: "cara_memperoleh", label: "Cara Memperoleh", fieldType: "select" as const,
          required: true, sortOrder: 2, validation: { options: ["melihat_membaca", "mendengarkan", "salinan"] },
        },
        {
          id: "salinan", fieldKey: "cara_mendapatkan_salinan", label: "Cara Mendapatkan Salinan", fieldType: "select" as const,
          required: true, sortOrder: 3, validation: { options: ["ambil_langsung", "email", "pos", "kurir"] },
        },
      ],
    };
    const tool = {
      ...base.tools[0]!,
      inputSchema: {
        type: "object",
        properties: {
          email: { type: "string", format: "email" },
          cara_memperoleh: { type: "string", enum: ["melihat_membaca", "mendengarkan", "salinan"] },
          cara_mendapatkan_salinan: { type: "string", enum: ["ambil_langsung", "email", "pos", "kurir"] },
        },
      },
    };
    const result = handleMutationInterruption({
      gate: interruptionGate(),
      live: live({ skills: [skill], tools: [tool], documentPolicies: [] }),
      operation: tool.runtimeName,
      args: {
        email: "faishal123@gmail.com",
        cara_memperoleh: "membaca",
        cara_mendapatkan_salinan: "email",
      },
      linkedDocumentFieldKeys: [],
    });

    expect(result.decision.kind).toBe("prompt");
    expect(result.gate.pendingArguments).toMatchObject({
      email: "faishal123@gmail.com",
      cara_memperoleh: "membaca",
      cara_mendapatkan_salinan: "email",
    });
  });

  it("invalidates review and confirmation when MCP retry changes arguments", () => {
    const prior = interruptionGate({
      checklist: { fieldsComplete: true, consentRecorded: true, reviewAcknowledged: true, confirmationAccepted: true },
      consentId: crypto.randomUUID(),
      confirmationId: crypto.randomUUID(),
      operation: "ppid_submit_request",
      pendingArguments: { nik: "3201234567890001", nama: "Budi" },
      reviewVersion: 2,
    });
    const { gate, decision } = handleMutationInterruption({
      gate: prior,
      live: live(),
      operation: "ppid_submit_request",
      args: { nik: "3201234567890001", nama: "Budi Santoso" },
      linkedDocumentFieldKeys: ["ktp"],
    });

    expect(decision.kind).toBe("prompt");
    expect((decision as Extract<GateDecision, { kind: "prompt" }>).prompt.kind).toBe("review_consent");
    expect(gate.checklist).toEqual({
      fieldsComplete: true,
      consentRecorded: false,
      reviewAcknowledged: false,
      confirmationAccepted: false,
    });
    expect(gate.confirmationId).toBeNull();
    expect(gate.reviewVersion).toBe(3);
  });

  it("does not reopen the review when persisted argument object keys are reordered", () => {
    const prior = interruptionGate({
      checklist: { fieldsComplete: true, consentRecorded: true, reviewAcknowledged: true, confirmationAccepted: true },
      consentId: crypto.randomUUID(),
      confirmationId: crypto.randomUUID(),
      operation: "ppid_submit_request",
      pendingArguments: { nik: "3201234567890001", nama: "Budi" },
      reviewVersion: 1,
    });
    const { gate, decision } = handleMutationInterruption({
      gate: prior,
      live: live(),
      operation: "ppid_submit_request",
      args: { nama: "Budi", nik: "3201234567890001" },
      linkedDocumentFieldKeys: ["ktp"],
    });

    expect(decision.kind).toBe("approve-and-resume");
    expect(gate.reviewVersion).toBe(1);
    expect(gate.checklist.reviewAcknowledged).toBe(true);
    expect(gate.checklist.confirmationAccepted).toBe(true);
  });

  it("shows NIK in the review prompt while retaining the raw arguments", () => {
    const prior = interruptionGate({
      checklist: { fieldsComplete: true, consentRecorded: true, reviewAcknowledged: false, confirmationAccepted: false },
      consentId: crypto.randomUUID(),
      reviewVersion: 2,
    });
    const { gate, decision } = handleMutationInterruption({
      gate: prior,
      live: live(),
      operation: "ppid_submit_request",
      args: { nik: "3201234567890001", nama: "Budi" },
      linkedDocumentFieldKeys: ["ktp"],
    });
    const prompt = (decision as Extract<GateDecision, { kind: "prompt" }>).prompt;
    expect(prompt.kind).toBe("review_consent");
    if (prompt.kind === "review_consent") {
      expect(prompt.reviewVersion).toBe(2);
      expect(prompt.fields).toEqual([
        { fieldKey: "nik", label: "NIK", value: "3201234567890001" },
        { fieldKey: "nama", label: "Nama Lengkap", value: "Budi" },
      ]);
      expect(JSON.stringify(prompt)).toContain("3201234567890001");
    }
    expect(gate.pendingArguments).toEqual({ nik: "3201234567890001", nama: "Budi" });
  });

  it("flattens the nested institution payload in the review without stringifying it as an object", () => {
    const base = live();
    const nestedTool = {
      ...base.tools[0]!,
      name: "dukcapil.submit_birth_certificate",
      runtimeName: "dukcapil/dukcapil.submit_birth_certificate",
      inputSchema: {
        type: "object",
        properties: {
          payload: { type: "object", additionalProperties: true },
          documents: { type: "array", items: { type: "object" } },
          idempotency_key: { type: "string" },
        },
      },
    };
    const nestedSkill = {
      ...base.skills[0]!,
      runtimeMetadata: { submissionTool: nestedTool.runtimeName },
    };
    const { gate, decision } = handleMutationInterruption({
      gate: interruptionGate(),
      live: live({
        skills: [nestedSkill],
        tools: [nestedTool],
        documentPolicies: [],
      }),
      operation: nestedTool.runtimeName,
      args: { payload: { nik: "3201234567890001", nama: "Budi" } },
      linkedDocumentFieldKeys: [],
    });

    expect(decision.kind).toBe("prompt");
    const prompt = (decision as Extract<GateDecision, { kind: "prompt" }>).prompt;
    expect(prompt.kind).toBe("review_consent");
    if (prompt.kind === "review_consent") {
      expect(prompt.fields).toEqual([
        { fieldKey: "nik", label: "NIK", value: "3201234567890001" },
        { fieldKey: "nama", label: "Nama Lengkap", value: "Budi" },
      ]);
      expect(JSON.stringify(prompt)).not.toContain("[object Object]");
    }
    expect(gate.pendingArguments).toEqual({ payload: { nik: "3201234567890001", nama: "Budi" } });
  });

  it("adopts the persisted attachment review version before showing review", () => {
    const prior = interruptionGate({
      checklist: { fieldsComplete: true, consentRecorded: true, reviewAcknowledged: false, confirmationAccepted: false },
      consentId: crypto.randomUUID(),
    });
    const { gate, decision } = handleMutationInterruption({
      gate: prior,
      live: live(),
      operation: "ppid_submit_request",
      args: { nik: "3201234567890001", nama: "Budi" },
      linkedDocumentFieldKeys: ["ktp"],
      preparedAttachments: [{
        attachmentId: "att-1",
        fieldKey: "ktp",
        operation: "ppid_submit_request",
        reviewVersion: 1,
        displayName: "ktp.pdf",
        detectedMime: "application/pdf",
        byteSize: 123,
        checksum: "a".repeat(64),
        lockedAt: null,
        lockedChecksum: null,
        invalidatedAt: null,
      }],
    });

    expect(decision.kind).toBe("prompt");
    expect(gate.reviewVersion).toBe(1);
    const prompt = (decision as Extract<GateDecision, { kind: "prompt" }>).prompt;
    expect(prompt.kind).toBe("review_consent");
    if (prompt.kind === "review_consent") {
      expect(prompt.reviewVersion).toBe(1);
      expect(prompt.attachments?.map((attachment) => attachment.id)).toEqual(["att-1"]);
    }
  });

  it("emits a confirmation prompt once review is acknowledged", () => {
    const prior = interruptionGate({
      checklist: { fieldsComplete: true, consentRecorded: true, reviewAcknowledged: true, confirmationAccepted: false },
    });
    const { gate, decision } = handleMutationInterruption({
      gate: prior,
      live: live(),
      operation: "ppid_submit_request",
      args: { nik: "3201234567890001", nama: "Budi" },
      linkedDocumentFieldKeys: ["ktp"],
    });
    expect(decision.kind).toBe("approve-and-resume");
    expect(gate.confirmationId).toBeNull();
  });

  it("resets the checklist when the operation changes mid-flow", () => {
    const prior = interruptionGate({
      checklist: { fieldsComplete: true, consentRecorded: true, reviewAcknowledged: false, confirmationAccepted: false },
      operation: "other_operation",
    });
    const { gate } = handleMutationInterruption({
      gate: prior,
      live: live(),
      operation: "ppid_submit_request",
      args: { nik: "3201234567890001", nama: "Budi" },
      linkedDocumentFieldKeys: ["ktp"],
    });
    expect(gate.checklist.consentRecorded).toBe(false);
    expect(gate.reviewVersion).toBe(0);
  });
});

describe("transitionGate (typed turns)", () => {
  it("accepts the review summary as the only consent and approves immediately", () => {
    const consentId = crypto.randomUUID();
    const gate = interruptionGate({
      checklist: { fieldsComplete: true, consentRecorded: false, reviewAcknowledged: false, confirmationAccepted: false },
      consentId,
      operation: "ppid_submit_request",
      pendingArguments: { nik: "3201234567890001", nama: "Budi" },
      pendingPrompt: {
        kind: "review_consent",
        consentId,
        operation: "ppid_submit_request",
        reviewVersion: 1,
        fields: [
          { fieldKey: "nik", label: "NIK", value: "3201234567890001" },
          { fieldKey: "nama", label: "Nama", value: "Budi" },
        ],
      },
    });

    const result = transitionGate({
      gate,
      live: live(),
      turn: { type: "consent", consentId, accepted: true },
    });

    expect(result.transition.kind).toBe("approve-and-resume");
    expect(result.gate.pendingPrompt).toBeNull();
    expect(result.gate.checklist).toEqual({
      fieldsComplete: true,
      consentRecorded: true,
      reviewAcknowledged: true,
      confirmationAccepted: true,
    });
  });

  function pendingConsent(): GateState {
    const consentId = crypto.randomUUID();
    return interruptionGate({
      checklist: { fieldsComplete: true, consentRecorded: false, reviewAcknowledged: false, confirmationAccepted: false },
      consentId,
      operation: "ppid_submit_request",
      pendingArguments: { nik: "3201234567890001", nama: "Budi" },
      pendingPrompt: { kind: "consent", consentId, purpose: "Pengajuan PPID", fields: ["nik", "nama"] },
    });
  }

  it("consent accepted advances to a review prompt", () => {
    const gate = pendingConsent();
    const consentId = gate.consentId!;
    const result = transitionGate({ gate, live: live(), turn: { type: "consent", consentId, accepted: true } });
    expect(result.transition.kind).toBe("prompt");
    const prompt = (result.transition as Extract<GateDecision, { kind: "prompt" }>).prompt;
    expect(prompt.kind).toBe("review_consent");
    expect(result.gate.checklist.consentRecorded).toBe(true);
  });

  it("carries prepared attachments into the chat review prompt after consent", () => {
    const gate = pendingConsent();
    const consentId = gate.consentId!;
    const result = transitionGate({
      gate,
      live: live(),
      turn: { type: "consent", consentId, accepted: true },
      preparedAttachments: [{
        attachmentId: "att-1",
        fieldKey: "ktp",
        operation: "ppid_submit_request",
        reviewVersion: 1,
        displayName: "ktp.pdf",
        detectedMime: "application/pdf",
        byteSize: 123,
        checksum: "a".repeat(64),
        lockedAt: null,
        lockedChecksum: null,
        invalidatedAt: null,
      }],
    });

    const prompt = (result.transition as Extract<GateDecision, { kind: "prompt" }>).prompt;
    expect(prompt.kind).toBe("review_consent");
    expect(result.gate.reviewVersion).toBe(1);
    if (prompt.kind === "review_consent") {
      expect(prompt.attachments?.map((attachment) => attachment.displayName)).toEqual(["ktp.pdf"]);
    }
  });

  it("consent with a stale consentId is an invalid turn", () => {
    const result = transitionGate({
      gate: pendingConsent(),
      live: live(),
      turn: { type: "consent", consentId: crypto.randomUUID(), accepted: true },
    });
    expect(result.transition.kind).toBe("invalid-turn");
  });

  it("consent rejected rejects-and-resumes with a cancellation message", () => {
    const gate = pendingConsent();
    const result = transitionGate({
      gate, live: live(),
      turn: { type: "consent", consentId: gate.consentId!, accepted: false },
    });
    expect(result.transition.kind).toBe("reject-and-resume");
  });

  it("review accepted advances to a confirmation prompt", () => {
    const gate: GateState = interruptionGate({
      checklist: { fieldsComplete: true, consentRecorded: true, reviewAcknowledged: false, confirmationAccepted: false },
      operation: "ppid_submit_request",
      pendingArguments: { nik: "3201234567890001", nama: "Budi" },
      reviewVersion: 1,
      pendingPrompt: { kind: "review", operation: "ppid_submit_request", reviewVersion: 1, fields: [] },
    });
    const result = transitionGate({ gate, live: live(), turn: { type: "review", accepted: true } });
    expect(result.transition.kind).toBe("prompt");
    const prompt = (result.transition as Extract<GateDecision, { kind: "prompt" }>).prompt;
    expect(prompt.kind).toBe("confirmation");
    if (prompt.kind === "confirmation") {
      expect(prompt.summary).toContain("review ke-1");
    }
  });

  it("review edit rejects-and-resumes with a corrective message and bumps reviewVersion", () => {
    const gate: GateState = interruptionGate({
      checklist: { fieldsComplete: true, consentRecorded: true, reviewAcknowledged: false, confirmationAccepted: false },
      operation: "ppid_submit_request",
      pendingArguments: { nik: "3201234567890001", nama: "Budi" },
      reviewVersion: 1,
      pendingPrompt: { kind: "review", operation: "ppid_submit_request", reviewVersion: 1, fields: [] },
    });
    const result = transitionGate({
      gate, live: live(),
      turn: { type: "review", accepted: false, editField: "nik" },
    });
    expect(result.transition.kind).toBe("reject-and-resume");
    expect((result.transition as Extract<GateDecision, { kind: "reject-and-resume" }>).message).toContain("nik");
    expect(result.gate.reviewVersion).toBe(2);
    expect(result.gate.checklist.consentRecorded).toBe(true);
    expect(result.gate.pendingArguments).toBeNull();
  });

  it("confirmation accepted approves-and-resumes", () => {
    const confirmationId = crypto.randomUUID();
    const gate: GateState = interruptionGate({
      checklist: { fieldsComplete: true, consentRecorded: true, reviewAcknowledged: true, confirmationAccepted: false },
      confirmationId,
      operation: "ppid_submit_request",
      pendingArguments: { nik: "3201234567890001", nama: "Budi" },
      pendingPrompt: { kind: "confirmation", confirmationId, operation: "ppid_submit_request", reviewVersion: 0, summary: "Ringkasan" },
    });
    const result = transitionGate({
      gate, live: live(),
      turn: { type: "confirmation", confirmationId, accepted: true },
    });
    expect(result.transition.kind).toBe("approve-and-resume");
    expect(result.gate.checklist.confirmationAccepted).toBe(true);
  });

  it("a free-chat affirmative answers the pending prompt deterministically", () => {
    const gate = pendingConsent();
    const result = transitionGate({ gate, live: live(), turn: { type: "message", text: "setuju", attachmentIds: [] } });
    expect(result.transition.kind).toBe("prompt");
    expect((result.transition as Extract<GateDecision, { kind: "prompt" }>).prompt.kind).toBe("review_consent");
  });

  it("a free-chat negative cancels the pending submission", () => {
    const gate = pendingConsent();
    const result = transitionGate({ gate, live: live(), turn: { type: "message", text: "tidak", attachmentIds: [] } });
    expect(result.transition.kind).toBe("reject-and-resume");
  });

  it("an unrelated free-chat message is not a gate answer", () => {
    const result = transitionGate({
      gate: pendingConsent(),
      live: live(),
      turn: { type: "message", text: "berapa lama prosesnya?", attachmentIds: [] },
    });
    expect(result.transition.kind).toBe("none");
  });
});
