import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SkillCreatorWorkspace } from "@/components/skill-creator/skill-creator-workspace";
import type { CreatorRunRequest } from "@/lib/skill-creator/contracts";
import type { CreatorSessionInfo, CreatorWorkspaceFile } from "@/lib/skill-creator/workspace-contracts";
import type { SkillStudioState, SkillValidationResult, SkillWorkingFile } from "@/lib/skills/types";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import type { ManagementActionResult } from "@/lib/management/action-result";
import type { SkillSaveData } from "@/components/skill-studio/skill-editor-surface";
import { workspaceSnapshotFromFiles } from "@/components/skill-creator/workspace-client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-000000000002";
const AGENT_ID = "00000000-0000-4000-8000-000000000003";

function file(text = "# Demo\n"): SkillWorkingFile {
  const bytes = new TextEncoder().encode(text);
  return {
    id: "00000000-0000-4000-8000-000000000010",
    path: "SKILL.md",
    mimeType: "text/markdown",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: true,
    text,
    stagedFileToken: null,
    origin: { kind: "inline" },
  };
}

function binaryFile(): SkillWorkingFile {
  const bytes = new Uint8Array([0, 255, 42, 10]);
  return {
    id: "00000000-0000-4000-8000-000000000011",
    path: "references/data.bin",
    mimeType: "application/octet-stream",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: false,
    text: null,
    stagedFileToken: null,
    origin: { kind: "workspace", sessionId: SESSION_ID, checksum: sha256(bytes) },
  };
}

async function mixedSnapshot(text = "# Server\n") {
  const textSnapshot = await workspaceSnapshotFromFiles([file(text)], 1);
  const bytes = new Uint8Array([0, 255, 42, 10]);
  const binary: CreatorWorkspaceFile = {
    id: "00000000-0000-4000-8000-000000000011",
    path: "references/data.bin",
    mimeType: "application/octet-stream",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: false,
    text: null,
    contentBase64: Buffer.from(bytes).toString("base64"),
  };
  const files = [...textSnapshot.files, binary];
  return { workspaceVersion: 1, files, rootChecksum: rootChecksum(files) };
}

function studio(overrides: Partial<SkillStudioState> = {}): SkillStudioState {
  return {
    skillId: null,
    lockVersion: 1,
    publicationStatus: "unpublished",
    archivedAt: null,
    files: [file()],
    selectedPath: "SKILL.md",
    validation: null,
    dirty: false,
    ...overrides,
  };
}

async function sessionInfo(files: SkillWorkingFile[] = [file()]): Promise<CreatorSessionInfo> {
  const snapshot = await workspaceSnapshotFromFiles(files, 1);
  return {
    sessionId: SESSION_ID,
    workflowRevisionId: WORKFLOW_REVISION_ID,
    target: {
      agentId: AGENT_ID,
      skillId: null,
      packageId: null,
      baselineRevisionId: null,
      expectedLockVersion: 1,
    },
    snapshot,
  };
}

async function sessionInfoAtVersion(
  files: SkillWorkingFile[],
  workspaceVersion: number,
  target: Partial<CreatorSessionInfo["target"]> = {},
): Promise<CreatorSessionInfo> {
  const snapshot = await workspaceSnapshotFromFiles(files, workspaceVersion);
  return {
    sessionId: SESSION_ID,
    workflowRevisionId: WORKFLOW_REVISION_ID,
    target: {
      agentId: AGENT_ID,
      skillId: null,
      packageId: null,
      baselineRevisionId: null,
      expectedLockVersion: 1,
      ...target,
    },
    snapshot,
  };
}

async function runResponse(request: CreatorRunRequest, files: SkillWorkingFile[], version = 2): Promise<Response> {
  const snapshot = await workspaceSnapshotFromFiles(files, version);
  const events = [
    { type: "working_files_changed", workspaceVersion: version, rootChecksum: snapshot.rootChecksum, changedPaths: ["SKILL.md"], diff: { created: [], updated: ["SKILL.md"], deleted: [], renamed: [] } },
    { type: "ready", summary: "Draft siap.", caveats: [] },
    { type: "operation_completed", continue: false, workspaceVersion: version, snapshot, rootChecksum: snapshot.rootChecksum },
  ].map((body, sequence) => JSON.stringify({
    version: 1,
    sessionId: request.sessionId,
    operationId: request.operationId,
    eventId: `00000000-0000-4000-8000-${String(sequence + 20).padStart(12, "0")}`,
    sequence,
    createdAt: "2026-08-01T00:00:00.000Z",
    ...body,
  })).join("\n");
  return new Response(`${events}\n`, { status: 200, headers: { "content-type": "application/x-ndjson" } });
}

function renderWorkspace(options: {
  fetchImpl?: typeof fetch;
  initialStudioState?: SkillStudioState;
  onSaveCreator?: (sessionId: string, version: number, lock: number) => Promise<ManagementActionResult<SkillSaveData & { workspaceVersion: number }>>;
  onValidateCreator?: (sessionId: string, version: number) => Promise<ManagementActionResult<SkillValidationResult>>;
} = {}) {
  const onSaveCreator = options.onSaveCreator ?? vi.fn().mockResolvedValue({ status: "success", message: "Tersimpan.", data: { skillId: "00000000-0000-4000-8000-000000000099", lockVersion: 2, workspaceVersion: 1 } });
  const onValidateCreator = options.onValidateCreator ?? vi.fn().mockResolvedValue({ status: "success", message: "Valid.", data: { status: "valid", errors: [], warnings: [] } });
  const fetchImpl = options.fetchImpl ?? vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/skill-creator/sessions") return new Response(JSON.stringify(await sessionInfo()), { status: 201, headers: { "content-type": "application/json" } });
    if (url === "/api/skill-creator/run") return runResponse(JSON.parse(init?.body as string) as CreatorRunRequest, [file("# AI\n")]);
    if (url.includes("/files")) {
      const request = JSON.parse(init?.body as string) as { expectedWorkspaceVersion: number };
      return new Response(JSON.stringify(await sessionInfoAtVersion([file("# Edited\n")], request.expectedWorkspaceVersion + 1)), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  vi.stubGlobal("fetch", fetchImpl);
  const result = render(
    <SkillCreatorWorkspace
      initialStudioState={options.initialStudioState ?? studio()}
      agentId={AGENT_ID}
      creatorAvailability={{ status: "available", workflowRevisionId: WORKFLOW_REVISION_ID }}
      scope={{ kind: "platform" }}
      baselineRevisionId={null}
      basePath="/platform/skills"
      onSaveCreator={onSaveCreator}
      onPublish={vi.fn()}
      onReload={vi.fn().mockResolvedValue(studio())}
      onValidate={vi.fn()}
      onValidateCreator={onValidateCreator}
      intent="create"
    />,
  );
  return { ...result, fetchImpl, onSaveCreator, onValidateCreator };
}

describe("SkillCreatorWorkspace", () => {
  it("creates one page-bound session and runs using the accepted server version", async () => {
    const requests: Array<{ url: string; body?: string }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, body: init?.body as string | undefined });
      if (url === "/api/skill-creator/sessions") return new Response(JSON.stringify(await sessionInfo()), { status: 201, headers: { "content-type": "application/json" } });
      return runResponse(JSON.parse(init?.body as string) as CreatorRunRequest, [file("# AI\n")]);
    }) as unknown as typeof fetch;
    renderWorkspace({ fetchImpl });
    await waitFor(() => expect(requests.filter((entry) => entry.url === "/api/skill-creator/sessions")).toHaveLength(1));
    await waitFor(() => expect(screen.getByText("Siap ditinjau")).toBeInTheDocument());

    const run = requests.find((entry) => entry.url === "/api/skill-creator/run");
    expect(JSON.parse(run?.body ?? "{}")).toMatchObject({ sessionId: SESSION_ID, expectedWorkspaceVersion: 1 });
  });

  it("keeps Creator artifacts read-only and never opens the manual editor", async () => {
    const requests: Array<{ url: string; body?: string }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, body: init?.body as string | undefined });
      if (url === "/api/skill-creator/sessions") return new Response(JSON.stringify(await sessionInfo()), { status: 201, headers: { "content-type": "application/json" } });
      if (url === "/api/skill-creator/run") return runResponse(JSON.parse(init?.body as string) as CreatorRunRequest, [file("# AI\n")]);
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    renderWorkspace({ fetchImpl });
    await waitFor(() => expect(screen.getByText("Siap ditinjau")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Editor manual" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Lampirkan paket/context" })).not.toBeInTheDocument();
    expect(requests.some((entry) => entry.url.includes("/files"))).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "Lihat hasil" }));
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).queryByRole("button", { name: /Terima perubahan/ })).not.toBeInTheDocument();
    expect(within(drawer).queryByRole("button", { name: /Tolak perubahan/ })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
  });

  it("wires Save and Validate to the session checkpoint actions", async () => {
    const onSaveCreator = vi.fn().mockResolvedValue({ status: "success", message: "Tersimpan.", data: { skillId: "00000000-0000-4000-8000-000000000099", lockVersion: 2, workspaceVersion: 1 } });
    const onValidateCreator = vi.fn().mockResolvedValue({ status: "success", message: "Valid.", data: { status: "valid", errors: [], warnings: [] } });
    renderWorkspace({ onSaveCreator, onValidateCreator });
    await waitFor(() => expect(screen.getByText("Siap ditinjau")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Lihat hasil" }));
    await userEvent.click(screen.getByRole("button", { name: "Validasi" }));
    await waitFor(() => expect(onValidateCreator).toHaveBeenCalledWith(SESSION_ID, 2));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Simpan" }));
    await waitFor(() => expect(onSaveCreator).toHaveBeenCalledWith(SESSION_ID, 2, 1));
  });

  it("does not fall back to a manual Save after the Creator checkpoint", async () => {
    const onSaveCreator = vi.fn().mockResolvedValue({ status: "success", message: "Tersimpan.", data: { skillId: "00000000-0000-4000-8000-000000000099", lockVersion: 2, workspaceVersion: 2 } });
    renderWorkspace({ onSaveCreator });
    await waitFor(() => expect(screen.getByText("Siap ditinjau")).toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "Simpan" }));
    await waitFor(() => expect(onSaveCreator).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole("button", { name: "Simpan" }));

    expect(onSaveCreator).toHaveBeenCalledTimes(1);
  });

  it("re-seeds an existing skill session from the current in-memory draft during recovery", async () => {
    const requests: Array<{ url: string; body?: string }> = [];
    let creates = 0;
    const initialState = studio({ skillId: "00000000-0000-4000-8000-000000000099" });
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, body: init?.body as string | undefined });
      if (url === "/api/skill-creator/sessions") {
        creates += 1;
        const request = JSON.parse(init?.body as string) as { target: { skillId: string | null }; initialSnapshot: { files: unknown[] } | null };
        const files = request.initialSnapshot === null ? [file("# Server\n")] : [file("# Local draft\n")];
        return new Response(JSON.stringify(await sessionInfoAtVersion(files, 1, { skillId: request.target.skillId })), { status: 201, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/skill-creator/run") return new Response(JSON.stringify({ error: "CREATOR_SESSION_GONE" }), { status: 404 });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;

    renderWorkspace({ fetchImpl, initialStudioState: initialState });
    await waitFor(() => expect(screen.getByText("Mulai sesi baru dari draft terakhir")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Mulai sesi baru dari draft terakhir" }));

    await waitFor(() => expect(creates).toBe(2));
    const recoveryRequest = requests.filter((entry) => entry.url === "/api/skill-creator/sessions")[1]!;
    expect(JSON.parse(recoveryRequest.body ?? "{}").initialSnapshot.files[0].text).toBe("# Server\n");
  });

  it("preserves accepted binary content when recovering an existing skill session", async () => {
    const requests: Array<{ url: string; body?: string }> = [];
    let creates = 0;
    const initialState = studio({
      skillId: "00000000-0000-4000-8000-000000000099",
      files: [file(), binaryFile()],
    });
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, body: init?.body as string | undefined });
      if (url === "/api/skill-creator/sessions") {
        creates += 1;
        const request = JSON.parse(init?.body as string) as { target: { skillId: string | null } };
        return new Response(JSON.stringify({
          sessionId: SESSION_ID,
          workflowRevisionId: WORKFLOW_REVISION_ID,
          target: { agentId: AGENT_ID, skillId: request.target.skillId, packageId: "00000000-0000-4000-8000-000000000012", baselineRevisionId: "00000000-0000-4000-8000-000000000013", expectedLockVersion: 1 },
          snapshot: await mixedSnapshot(),
        }), { status: 201, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/skill-creator/run") return new Response(JSON.stringify({ error: "CREATOR_SESSION_GONE" }), { status: 404 });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;

    renderWorkspace({ fetchImpl, initialStudioState: initialState });
    await waitFor(() => expect(screen.getByText("Mulai sesi baru dari draft terakhir")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Mulai sesi baru dari draft terakhir" }));
    await waitFor(() => expect(creates).toBe(2));

    const recoveryRequest = requests.filter((entry) => entry.url === "/api/skill-creator/sessions")[1]!;
    const snapshot = JSON.parse(recoveryRequest.body ?? "{}").initialSnapshot;
    expect(snapshot.files.find((entry: { path: string }) => entry.path === "references/data.bin").contentBase64).toBe("AP8qCg==");
  });

  it("never sends a manual workspace patch from the Creator surface", async () => {
    const requests: Array<{ url: string; body?: string }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, body: init?.body as string | undefined });
      if (url === "/api/skill-creator/sessions") return new Response(JSON.stringify(await sessionInfo()), { status: 201, headers: { "content-type": "application/json" } });
      if (url === "/api/skill-creator/run") return runResponse(JSON.parse(init?.body as string) as CreatorRunRequest, [file("# AI\n")]);
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;

    renderWorkspace({ fetchImpl });
    await waitFor(() => expect(screen.getByText("Siap ditinjau")).toBeInTheDocument());
    expect(requests.some((entry) => entry.url.includes("/files"))).toBe(false);
  });

  it("does not expose a manual patch conflict flow", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/skill-creator/sessions") return new Response(JSON.stringify(await sessionInfo()), { status: 201, headers: { "content-type": "application/json" } });
      if (url === "/api/skill-creator/run") return runResponse(JSON.parse(init?.body as string) as CreatorRunRequest, [file("# AI\n")]);
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;

    renderWorkspace({ fetchImpl });
    await waitFor(() => expect(screen.getByText("Siap ditinjau")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Muat ulang checkpoint server" })).not.toBeInTheDocument();
  });

  it("keeps the draft recoverable after a gone session", async () => {
    let creates = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === "/api/skill-creator/sessions") {
        creates += 1;
        const info = await sessionInfo();
        return new Response(JSON.stringify({ ...info, sessionId: `${SESSION_ID.slice(0, -1)}${creates}` }), { status: 201, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "CREATOR_SESSION_GONE" }), { status: 404 });
    }) as unknown as typeof fetch;
    renderWorkspace({ fetchImpl });
    await waitFor(() => expect(screen.getByText("Mulai sesi baru dari draft terakhir")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Mulai sesi baru dari draft terakhir" }));
    await waitFor(() => expect(creates).toBe(2));
  });
});
