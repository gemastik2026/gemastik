import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SkillCreatorWorkspace } from "@/components/skill-creator/skill-creator-workspace";
import {
  createInitialSkillCreatorState,
  skillCreatorReducer,
} from "@/components/skill-creator/reducer";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import type {
  CreatorRequest,
  CreatorTestCase,
} from "@/lib/skill-creator/contracts";
import type {
  SkillStudioState,
  SkillValidationResult,
  SkillWorkingFile,
  SkillFileOrigin,
} from "@/lib/skills/types";
import type { ManagementActionResult } from "@/lib/management/action-result";
import type { SkillSaveData } from "@/components/skill-studio/skill-editor-surface";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-000000000002";
const TARGET_SKILL_ID = "00000000-0000-4000-8000-000000000003";

let sequence = 0;
function uuid() {
  return `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
}

const INITIAL_SKILL_TEXT = `---
name: demo-skill
description: Menjawab permintaan demo.
---
Gunakan sumber resmi.
`;

function textFile(path: string, text: string, id: string = uuid()): SkillWorkingFile {
  const bytes = new TextEncoder().encode(text);
  return {
    id,
    path,
    mimeType: "text/markdown",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: true,
    text,
    stagedFileToken: null,
    origin: { kind: "inline" } as SkillFileOrigin,
  };
}

function studioFixture(overrides: Partial<SkillStudioState> = {}): SkillStudioState {
  return {
    skillId: null,
    lockVersion: 1,
    publicationStatus: "unpublished",
    archivedAt: null,
    files: [textFile("SKILL.md", INITIAL_SKILL_TEXT)],
    selectedPath: "SKILL.md",
    validation: null,
    dirty: false,
    ...overrides,
  };
}

type Boundary = {
  events?: Array<Record<string, unknown>>;
  continue?: boolean;
  workingFiles?: SkillWorkingFile[];
  hanging?: boolean;
};

function buildResponse(request: CreatorRequest, boundary: Boundary): Response {
  const lines: string[] = [];
  let seq = 0;
  const emit = (body: Record<string, unknown>) => {
    lines.push(
      JSON.stringify({
        ...body,
        eventId: uuid(),
        sequence: seq++,
        operationId: request.operationId,
        createdAt: "2026-08-01T00:00:00.000Z",
      }),
    );
  };
  if (request.emitSessionStarted) {
    emit({ type: "session_started", mode: request.mode, workflowRevisionId: request.workflowRevisionId });
  }
  for (const event of boundary.events ?? []) emit(event);
  const finalFiles = boundary.workingFiles ?? request.workingFiles;
  emit({
    type: "operation_completed",
    continue: boundary.continue ?? false,
    workingFiles: finalFiles,
    rootChecksum: rootChecksum(finalFiles),
  });
  return new Response(`${lines.join("\n")}\n`, {
    status: 200,
    headers: { "content-type": "application/x-ndjson" },
  });
}

type SaveHandler = (state: SkillStudioState) => Promise<ManagementActionResult<SkillSaveData>>;
type PublishHandler = (
  skillId: string,
  lockVersion: number,
) => Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>>;
type ReloadHandler = () => Promise<SkillStudioState>;
type ValidateHandler = (files: SkillWorkingFile[]) => Promise<ManagementActionResult<SkillValidationResult>>;

type PendingEntry = { request: CreatorRequest; resolve: (response: Response) => void };

type HarnessOptions = {
  initialStudioState?: SkillStudioState;
  script?: Boundary[];
  onSave?: SaveHandler;
  onPublish?: PublishHandler;
  onReload?: ReloadHandler;
  onValidate?: ValidateHandler;
  unavailable?: { code: string; message: string };
};

function createHarness(options: HarnessOptions = {}) {
  const requestBodies: CreatorRequest[] = [];
  const pending: PendingEntry[] = [];
  const script = options.script ?? [readyBoundary()];

  const onSave: SaveHandler = options.onSave ?? vi.fn().mockResolvedValue({
    status: "success",
    message: "Tersimpan.",
    data: { skillId: TARGET_SKILL_ID, lockVersion: 2 },
  });
  const onPublish: PublishHandler = options.onPublish ?? vi.fn().mockResolvedValue({
    status: "success",
    message: "Dipublikasikan.",
    data: { skillId: TARGET_SKILL_ID, lockVersion: 3 },
  });
  const onReload: ReloadHandler = options.onReload ?? vi.fn().mockResolvedValue(studioFixture());
  const onValidate: ValidateHandler = options.onValidate ?? vi.fn().mockResolvedValue({
    status: "success",
    message: "Validasi sukses.",
    data: { status: "valid", errors: [], warnings: [] },
  });

  const fetchMock = vi.fn((_url: string, init: RequestInit) => {
    const request = JSON.parse(init.body as string) as CreatorRequest;
    requestBodies.push(request);
    const index = Math.min(requestBodies.length - 1, script.length - 1);
    const boundary = script[index]!;
    if (boundary.hanging) {
      return new Promise<Response>((resolve) => pending.push({ request, resolve }));
    }
    return Promise.resolve(buildResponse(request, boundary));
  });

  vi.stubGlobal("fetch", fetchMock);

  const utils = render(
    <SkillCreatorWorkspace
      initialStudioState={options.initialStudioState ?? studioFixture()}
      creatorAvailability={
        options.unavailable
          ? { status: "unavailable", code: options.unavailable.code, message: options.unavailable.message }
          : { status: "available", workflowRevisionId: WORKFLOW_REVISION_ID }
      }
      scope={{ kind: "platform" }}
      baselineRevisionId={null}
      basePath="/platform/skills"
      onSave={onSave}
      onPublish={onPublish}
      onReload={onReload}
      onInspect={vi.fn()}
      onValidate={onValidate}
      mcpReference={{ initialConnections: [], onRefresh: vi.fn(), error: null }}
    />,
  );

  return {
    ...utils,
    requestBodies,
    pending,
    onSave: onSave as ReturnType<typeof vi.fn>,
    onPublish: onPublish as ReturnType<typeof vi.fn>,
    onReload: onReload as ReturnType<typeof vi.fn>,
    onValidate: onValidate as ReturnType<typeof vi.fn>,
    fetchMock,
  };
}

const waitForRequests = (requestBodies: unknown[], count: number) =>
  vi.waitFor(() => expect(requestBodies).toHaveLength(count));

function releasePending(pending: PendingEntry[], index: number, boundary: Boundary) {
  const entry = pending[index];
  const request = entry.request;
  pending.splice(index, 1);
  entry.resolve(buildResponse(request, boundary));
}

function readyBoundary(): Boundary {
  return {
    events: [{ type: "ready", summary: "Draft siap ditinjau.", caveats: [] }],
    continue: false,
  };
}

function hangingBoundary(): Boundary {
  return { events: [], continue: false, hanging: true };
}

function assistantMessage(content: string): Record<string, unknown> {
  return { type: "assistant_message", messageId: uuid(), content };
}

function adminQuestion(question: string): Record<string, unknown> {
  return { type: "admin_question", messageId: uuid(), question, context: null };
}

function testCase(id: string, name = "Kasus uji"): CreatorTestCase {
  return {
    id,
    name,
    prompt: "Jawab pertanyaan.",
    criteria: [{ kind: "contains", value: "jawaban" }],
  };
}

function evaluationBody(id: string) {
  return {
    id,
    testCaseId: uuid(),
    candidate: {
      configuration: "candidate" as const,
      response: "jawaban kandidat",
      toolCalls: ["halo_tool"],
      criteria: [
        { criterion: { kind: "contains" as const, value: "jawaban" }, passed: true, evidence: "Mengandung jawaban." },
      ],
      passed: true,
      errorCode: null,
    },
    baseline: {
      configuration: "baseline" as const,
      response: "jawaban baseline",
      toolCalls: [],
      criteria: [
        { criterion: { kind: "contains" as const, value: "jawaban" }, passed: false, evidence: "Tidak mengandung jawaban." },
      ],
      passed: false,
      errorCode: null,
    },
    comparison: {
      candidatePassed: true,
      baselinePassed: false,
      improved: true,
      summary: "Kandidat lebih baik.",
    },
  };
}

function errorBoundary(): Record<string, unknown> {
  return {
    type: "error",
    code: "CREATOR_PROVIDER_FAILURE",
    message: "Provider sedang sibuk.",
    retryable: true,
    subsystem: "provider",
  };
}

function workingFilesChanged(operations: Array<Record<string, unknown>>): Record<string, unknown> {
  return {
    type: "working_files_changed",
    operations,
    rootChecksum: "0".repeat(64),
    changedPaths: [],
  };
}

beforeEach(() => {
  sequence = 0;
});

describe("SkillCreatorWorkspace", () => {
  it("renders the create workspace before a skill exists", async () => {
    const harness = createHarness();
    await waitForRequests(harness.requestBodies, 1);

    expect(screen.getByRole("heading", { name: "Skill Creator" })).toBeInTheDocument();
    expect(screen.getByLabelText(`Revisi workflow: ${WORKFLOW_REVISION_ID}`)).toBeInTheDocument();
    expect(screen.getByText("Belum dipublikasikan")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Kolaboratif" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Otopilot" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Simpan" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Publikasikan" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Instruksi untuk AI" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Editor manual" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Editor manual" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("Edit SKILL.md")).toBeInTheDocument();
  });

  it("shows the real published status without an extra save warning for an edit target", async () => {
    const harness = createHarness({
      initialStudioState: studioFixture({
        skillId: TARGET_SKILL_ID,
        publicationStatus: "published",
        lockVersion: 5,
      }),
    });
    await waitForRequests(harness.requestBodies, 1);

    expect(screen.getByText("Dipublikasikan")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publikasikan" })).not.toBeInTheDocument();
    expect(screen.queryByText("Konflik penyimpanan")).not.toBeInTheDocument();
    expect(screen.queryByText("Skill belum tersimpan")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders transcript and activity events chronologically in one main column", async () => {
    const events = [      assistantMessage("Saya mulai meninjau paket."),
      { type: "assumption", summary: "Paket berisi satu entrypoint." },
      {
        type: "activity_started",
        activityId: uuid(),
        capability: "run_validation",
        title: "Validasi struktur",
        detail: "Memeriksa frontmatter.",
      },
      workingFilesChanged([
        { id: uuid(), kind: "create", path: "scripts/halo.ts", text: "console.log(1)", mimeType: "text/typescript" },
        { id: uuid(), kind: "update", path: "SKILL.md", beforeChecksum: "a".repeat(64), text: "# v2" },
      ]),
      {
        type: "validation_result",
        status: "valid",
        errors: [],
        warnings: [],
      },
      {
        type: "test_cases_defined",
        testCases: [testCase(uuid())],
      },
      {
        type: "evaluation_result",
        ...evaluationBody(uuid()),
      },
      { type: "ready", summary: "Draft siap ditinjau.", caveats: [] },
    ];
    createHarness({ script: [{ events, continue: false }] });

    expect(await screen.findByText("Saya mulai meninjau paket.")).toBeInTheDocument();
    expect(screen.getByText("Paket berisi satu entrypoint.")).toBeInTheDocument();
    expect(screen.getByText("Validasi struktur")).toBeInTheDocument();
    expect(screen.getByText("1 file dibuat · 1 file diubah")).toBeInTheDocument();
    expect(screen.getByText("1 kasus uji")).toBeInTheDocument();
    expect(screen.getByText("Kandidat lebih baik dari baseline.")).toBeInTheDocument();
    expect(await screen.findByText("Draft siap ditinjau.")).toBeInTheDocument();
  });

  it("exposes activity details through semantic buttons, not click-only cards", async () => {
    createHarness({
      script: [
        {
          events: [workingFilesChanged([]), { type: "ready", summary: "Draft siap ditinjau.", caveats: [] }],
          continue: false,
        },
      ],
    });

    const button = await screen.findByRole("button", { name: "Lihat hasil" });
    expect(button.tagName).toBe("BUTTON");
    expect(button.closest("section")).not.toBeNull();
  });

  it("opens the file drawer and returns focus to the invoking button on close", async () => {
    createHarness({
      script: [
        {
          events: [
            workingFilesChanged([
              { id: uuid(), kind: "update", path: "SKILL.md", beforeChecksum: "a".repeat(64), text: "# v2" },
            ]),
            { type: "ready", summary: "Draft siap ditinjau.", caveats: [] },
          ],
          continue: false,
        },
      ],
    });

    const trigger = await screen.findByRole("button", { name: "Lihat hasil" });
    await userEvent.click(trigger);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Diubah")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Edit SKILL.md")).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(screen.getByRole("heading", { name: "Skill Creator" })).toBeInTheDocument();
  });

  it("focuses and selects the related file when a validation issue is clicked", async () => {
    createHarness({
      script: [
        {
          events: [
            {
              type: "validation_result",
              status: "invalid",
              errors: [{ code: "FRONTMATTER", message: "Frontmatter tidak valid", path: "SKILL.md" }],
              warnings: [],
            },
            { type: "ready", summary: "Draft siap ditinjau.", caveats: [] },
          ],
          continue: false,
        },
      ],
    });

    const card = (await screen.findByText("Hasil validasi paket")).closest("section")!;
    await userEvent.click(within(card).getByRole("button", { name: "Lihat hasil" }));

    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: /Frontmatter tidak valid/ }));

    expect(await screen.findByLabelText("Edit SKILL.md")).toBeInTheDocument();
  });

  it("applies test case edits made in the drawer to the next request", async () => {
    const harness = createHarness({
      script: [
        {
          events: [
            { type: "test_cases_defined", testCases: [testCase(uuid(), "Versi asli")] },
            { type: "ready", summary: "Draft siap ditinjau.", caveats: [] },
          ],
          continue: false,
        },
        readyBoundary(),
      ],
    });
    await waitForRequests(harness.requestBodies, 1);

    const testCard = screen.getByText("Kasus uji ditetapkan").closest("section")!;
    await userEvent.click(within(testCard).getByRole("button", { name: "Lihat hasil" }));

    const dialog = await screen.findByRole("dialog");
    const nameInput = within(dialog).getByLabelText("Nama kasus uji");
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "Versi edit");
    await userEvent.click(within(dialog).getByRole("button", { name: "Simpan kasus uji" }));

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const composer = screen.getByRole("textbox", { name: "Instruksi untuk AI" });
    await userEvent.type(composer, "validasi ulang");
    await userEvent.keyboard("{Enter}");
    await waitForRequests(harness.requestBodies, 2);

    expect(harness.requestBodies[1]!.testCases[0]!.name).toBe("Versi edit");
  });

  it("shows candidate and baseline side by side with criterion evidence", async () => {
    const evaluation = evaluationBody(uuid());
    createHarness({
      script: [
        {
          events: [
            { type: "evaluation_result", ...evaluation },
            { type: "ready", summary: "Draft siap ditinjau.", caveats: [] },
          ],
          continue: false,
        },
      ],
    });

    const card = (await screen.findByText("Hasil evaluasi kandidat vs baseline")).closest("section")!;
    await userEvent.click(within(card).getByRole("button", { name: "Lihat hasil" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText("Kandidat").length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText("Baseline").length).toBeGreaterThan(0);
    expect(within(dialog).getByText("jawaban kandidat")).toBeInTheDocument();
    expect(within(dialog).getByText("jawaban baseline")).toBeInTheDocument();
    expect(within(dialog).getAllByText(/Memuat: jawaban/).length).toBeGreaterThan(0);
    expect(within(dialog).getByText("Perbandingan")).toBeInTheDocument();
  });

  it("switches mode while running", async () => {
    const harness = createHarness({ script: [hangingBoundary()] });
    await waitForRequests(harness.requestBodies, 1);

    expect(screen.getByRole("radio", { name: "Kolaboratif" })).toBeChecked();
    await userEvent.click(screen.getByRole("radio", { name: "Otopilot" }));
    expect(screen.getByRole("radio", { name: "Otopilot" })).toBeChecked();
  });

  it("accepts a mode change while idle in the reducer", () => {
    const state = createInitialSkillCreatorState({
      sessionId: SESSION_ID,
      workflowRevisionId: WORKFLOW_REVISION_ID,
      targetSkillId: null,
      baselineRevisionId: null,
      files: [textFile("SKILL.md", INITIAL_SKILL_TEXT)],
    });
    expect(state.status).toBe("idle");
    const next = skillCreatorReducer(state, { type: "SET_MODE", mode: "autopilot" });
    expect(next.mode).toBe("autopilot");
  });

  it("keeps the composer enabled while running and queues the message", async () => {
    const harness = createHarness({ script: [hangingBoundary()] });
    await waitForRequests(harness.requestBodies, 1);

    expect(screen.getByRole("button", { name: "Hentikan AI" })).toBeInTheDocument();
    const composer = screen.getByRole("textbox", { name: "Instruksi untuk AI" });
    expect(composer).toBeEnabled();

    await userEvent.type(composer, "koreksi arah");
    await userEvent.keyboard("{Enter}");
    expect(composer).toHaveValue("");
    expect(await screen.findByText("koreksi arah")).toBeInTheDocument();

    releasePending(harness.pending, 0, { events: [], continue: true });
    await waitForRequests(harness.requestBodies, 2);
    expect(harness.requestBodies[1]!.boundaryInstruction).toContain("koreksi arah");
  });

  it("sends on Enter and inserts a newline on Shift+Enter", async () => {
    const harness = createHarness({ script: [readyBoundary(), readyBoundary()] });
    await waitForRequests(harness.requestBodies, 1);

    const composer = screen.getByRole("textbox", { name: "Instruksi untuk AI" });
    await userEvent.type(composer, "buat draf");
    await userEvent.keyboard("{Enter}");
    expect(composer).toHaveValue("");
    expect(await screen.findByText("buat draf")).toBeInTheDocument();

    await userEvent.type(composer, "baris satu{Shift>}{Enter}{/Shift}baris dua");
    expect(composer).toHaveValue("baris satu\nbaris dua");
  });

  it("does not submit while IME composition is active, then submits on a plain Enter", async () => {
    const harness = createHarness({ script: [hangingBoundary()] });
    await waitForRequests(harness.requestBodies, 1);

    const composer = screen.getByRole("textbox", { name: "Instruksi untuk AI" });
    await userEvent.type(composer, "draf dengan IME");

    fireEvent.keyDown(composer, { key: "Enter", isComposing: true });
    expect(harness.requestBodies).toHaveLength(1);
    expect(composer).toHaveValue("draf dengan IME");

    fireEvent.keyDown(composer, { key: "Enter" });
    expect(composer).toHaveValue("");
    expect(await screen.findByText("draf dengan IME")).toBeInTheDocument();

    releasePending(harness.pending, 0, { events: [], continue: true });
    await waitForRequests(harness.requestBodies, 2);
    expect(harness.requestBodies[1]!.boundaryInstruction).toContain("draf dengan IME");
  });

  it("focuses a blocking question and reports waiting status", async () => {
    createHarness({
      script: [
        {
          events: [adminQuestion("Apakah boleh lanjut menyusun draft?")],
          continue: false,
        },
      ],
    });

    expect(await screen.findByText("Apakah boleh lanjut menyusun draft?")).toBeInTheDocument();
    expect(await screen.findByText("Menunggu jawaban Anda")).toBeInTheDocument();

    const questionRegion = document.querySelector("[data-waiting-question]");
    expect(questionRegion).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(questionRegion));
  });

  it("stops via keyboard and retains the last stable editor content", async () => {
    const harness = createHarness({ script: [hangingBoundary()] });
    await waitForRequests(harness.requestBodies, 1);

    const stopButton = screen.getByRole("button", { name: "Hentikan AI" });
    stopButton.focus();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByText("Dihentikan")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Editor manual" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Edit SKILL.md")).toHaveValue(INITIAL_SKILL_TEXT);
  });

  it("hides recovery actions on capability errors when no saved target exists", async () => {
    createHarness({
      script: [{ events: [errorBoundary()], continue: false }],
    });

    expect(await screen.findByText("Provider sedang sibuk.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Coba lagi" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Lanjutkan manual" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mulai ulang dari draft tersimpan" })).not.toBeInTheDocument();
  });

  it("shows recovery actions when a saved target exists", async () => {
    createHarness({
      initialStudioState: studioFixture({ skillId: TARGET_SKILL_ID, publicationStatus: "unpublished" }),
      script: [{ events: [errorBoundary()], continue: false }],
    });

    expect(await screen.findByText("Provider sedang sibuk.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Coba lagi" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lanjutkan manual" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mulai ulang dari draft tersimpan" })).toBeInTheDocument();
  });

  it("keeps editor, import, validate, Save, and Publish usable after an AI error", async () => {
    createHarness({
      initialStudioState: studioFixture({ skillId: TARGET_SKILL_ID, publicationStatus: "unpublished" }),
      script: [{ events: [errorBoundary()], continue: false }],
    });

    expect(await screen.findByText("Provider sedang sibuk.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Editor manual" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Edit SKILL.md")).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "Validasi" })).toBeEnabled();

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "Lampirkan paket/context" }));
    expect(screen.getByText("Impor Paket Skill")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "Simpan" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Publikasikan" })).toBeEnabled();
  });

  it("disables only AI controls and explains the safe code when workflow is unavailable", async () => {
    createHarness({
      unavailable: { code: "WORKFLOW_UNAVAILABLE", message: "Workflow Creator belum dipublikasikan." },
    });

    expect(await screen.findByText("AI Creator tidak tersedia")).toBeInTheDocument();
    expect(screen.getByText("WORKFLOW_UNAVAILABLE")).toBeInTheDocument();
    expect(screen.getByText("Workflow Creator belum dipublikasikan.")).toBeInTheDocument();

    expect(screen.getByRole("textbox", { name: "Instruksi untuk AI" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Kolaboratif" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Otopilot" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Hentikan AI" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Editor manual" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Edit SKILL.md")).toBeEnabled();

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Simpan" })).toBeEnabled();
  });

  it("updates skillId, lock version, saved snapshot, and dirty status after a successful save", async () => {
    const harness = createHarness({ script: [readyBoundary(), readyBoundary()] });
    await waitForRequests(harness.requestBodies, 1);

    await userEvent.click(screen.getByRole("button", { name: "Editor manual" }));
    const dialog = await screen.findByRole("dialog");
    const editor = within(dialog).getByLabelText("Edit SKILL.md");
    await userEvent.clear(editor);
    await userEvent.type(editor, "Konten baru.");
    await userEvent.keyboard("{Escape}");

    expect(screen.getByText("Belum disimpan")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Simpan" }));
    expect(await screen.findByText("Tersimpan")).toBeInTheDocument();
    expect(harness.onSave).toHaveBeenCalledTimes(1);

    expect(screen.getByRole("button", { name: "Publikasikan" })).toBeInTheDocument();

    const composer = screen.getByRole("textbox", { name: "Instruksi untuk AI" });
    await userEvent.type(composer, "lanjut");
    await userEvent.keyboard("{Enter}");
    await waitForRequests(harness.requestBodies, 2);
    expect(harness.requestBodies[1]!.target.skillId).toBe(TARGET_SKILL_ID);
  });

  it("retains server-version and reapply-local conflict recovery", async () => {
    const harness = createHarness({
      initialStudioState: studioFixture({ skillId: TARGET_SKILL_ID, publicationStatus: "unpublished" }),
      script: [readyBoundary()],
      onSave: vi.fn().mockResolvedValue({ status: "conflict", message: "Skill telah diubah." }),
      onReload: vi.fn().mockResolvedValue(studioFixture({ skillId: TARGET_SKILL_ID })),
    });
    await waitForRequests(harness.requestBodies, 1);

    await userEvent.click(screen.getByRole("button", { name: "Simpan" }));
    expect(await screen.findByText("Konflik penyimpanan")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Muat versi terbaru" }));

    expect(screen.getByRole("button", { name: "Gunakan versi server" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Terapkan ulang perubahan lokal" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Gunakan versi server" }));
    expect(await screen.findByText("Tersimpan")).toBeInTheDocument();
    expect(harness.onReload).toHaveBeenCalledTimes(1);
  });

  it("publishes only for a saved unpublished skill and updates status and lock", async () => {
    const harness = createHarness({ script: [readyBoundary()] });
    await waitForRequests(harness.requestBodies, 1);

    expect(screen.queryByRole("button", { name: "Publikasikan" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Simpan" }));
    expect(await screen.findByRole("button", { name: "Publikasikan" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Publikasikan" }));
    expect(harness.onPublish).toHaveBeenCalledWith(TARGET_SKILL_ID, 2);

    expect(await screen.findByText("Dipublikasikan")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publikasikan" })).not.toBeInTheDocument();
  });
});
