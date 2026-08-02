import { beforeAll, describe, expect, it } from "vitest";
import { callRuntimeMcpTool } from "@/lib/mcp/service";
import { loadLiveGovAgent } from "@/lib/gov-agent/live-agent";
import { handleMutationInterruption, initialGateState } from "@/lib/gov-agent/gatekeeper";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { integrationEnabled, stubServerEnv } from "./helpers/supabase";

const suite = integrationEnabled && process.env.PPID_FORWARD_TEST === "true"
  ? describe
  : describe.skip;

suite("PPID discovered read-only forward flows", () => {
  let live: Awaited<ReturnType<typeof loadLiveGovAgent>>;

  beforeAll(async () => {
    stubServerEnv();
    live = await loadLiveGovAgent(GLOBAL_AGENT_ID, GLOBAL_AGENT_ID);
  });

  function discoveredTool(name: string) {
    const tool = live.tools.find((candidate) => candidate.name === name);
    expect(tool).toBeDefined();
    expect(tool!.available).toBe(true);
    return tool!;
  }

  async function read(name: string, input: Record<string, unknown>) {
    const tool = discoveredTool(name);
    expect(tool.mutation).toBe(false);
    return callRuntimeMcpTool({
      qualifiedName: tool.runtimeName,
      input,
      mutation: false,
      confirmed: false,
    });
  }

  it("searches official public information without a mutation", async () => {
    const result = await read("ppid.search_public_information", {
      search: "PPID",
      decision: "all",
      page: 1,
      page_size: 1,
    });
    expect(result.status).not.toBe("unknown");
  });

  it("looks up a fictitious ticket without claiming a status", async () => {
    const result = await read("ppid.lookup_status", {
      ticket_number: "PPID-FORWARD-DO-NOT-SUBMIT",
    });
    expect(result.status).not.toBe("unknown");
  });

  it("prepares an objection and stops at consent", () => {
    const skill = live.skills.find((candidate) => candidate.name === "Pengajuan Keberatan");
    expect(skill).toBeDefined();
    expect(skill!.fields.filter((field) => field.required).map((field) => field.fieldKey)).toEqual([
      "nomor_permohonan", "nama_lengkap", "email", "alamat", "no_telpon",
      "jenis_keberatan", "alasan_keberatan", "kasus_posisi",
    ]);

    const mutation = discoveredTool("ppid.create_objection");
    expect(mutation.mutation).toBe(true);
    const gate = handleMutationInterruption({
      gate: initialGateState(),
      live,
      operation: mutation.runtimeName,
      args: {
        nomor_permohonan: "PPID-FORWARD-DO-NOT-SUBMIT",
        nama_lengkap: "Warga Uji",
        email: "warga-forward@example.invalid",
        alamat: "Jalan Uji Nomor 1",
        no_telpon: "0812345678",
        jenis_keberatan: skill!.fields.find((field) => field.fieldKey === "jenis_keberatan")!.validation.options![0],
        alasan_keberatan: "Alasan keberatan untuk pengujian gerbang tanpa pengiriman.",
        kasus_posisi: "Kasus posisi untuk pengujian gerbang tanpa pengiriman.",
      },
      linkedDocumentFieldKeys: [],
    });
    expect(gate.decision.kind).toBe("prompt");
    expect(gate.decision.kind === "prompt" && gate.decision.prompt.kind).toBe("consent");
  });
});
