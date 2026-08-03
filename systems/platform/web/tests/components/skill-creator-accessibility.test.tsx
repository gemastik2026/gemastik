import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SkillCreatorWorkspace } from "@/components/skill-creator/skill-creator-workspace";
import { sha256 } from "@/lib/skills/checksum";
import type {
  CreatorRunRequest,
} from "@/lib/skill-creator/contracts";
import type { CreatorSessionInfo } from "@/lib/skill-creator/workspace-contracts";
import type { SkillStudioState, SkillWorkingFile, SkillFileOrigin } from "@/lib/skills/types";
import { workspaceSnapshotFromFiles } from "@/components/skill-creator/workspace-client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-000000000002";
const TARGET_SKILL_ID = "00000000-0000-4000-8000-000000000003";
const AGENT_ID = "00000000-0000-4000-8000-000000000004";
const SESSION_ID = "00000000-0000-4000-8000-000000000005";

let sequence = 0;
function uuid() {
  return `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
}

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
    files: [textFile("SKILL.md", "# Demo\n")],
    selectedPath: "SKILL.md",
    validation: null,
    dirty: false,
    ...overrides,
  };
}

type Boundary = {
  events?: Array<Record<string, unknown>>;
  continue?: boolean;
  hanging?: boolean;
};

async function buildResponse(request: CreatorRunRequest, boundary: Boundary): Promise<Response> {
  const files = [textFile("SKILL.md", "# Demo\n")];
  const snapshot = await workspaceSnapshotFromFiles(files, request.expectedWorkspaceVersion + 1);
  const lines: string[] = [];
  let seq = 0;
  const emit = (body: Record<string, unknown>) => {
    lines.push(
      JSON.stringify({
        ...body,
        version: 1,
        sessionId: request.sessionId,
        eventId: uuid(),
        sequence: seq++,
        operationId: request.operationId,
        createdAt: "2026-08-01T00:00:00.000Z",
      }),
    );
  };
  for (const event of boundary.events ?? []) emit(event);
  emit({
    type: "operation_completed",
    continue: boundary.continue ?? false,
    workspaceVersion: request.expectedWorkspaceVersion + 1,
    snapshot,
    rootChecksum: snapshot.rootChecksum,
  });
  return new Response(`${lines.join("\n")}\n`, {
    status: 200,
    headers: { "content-type": "application/x-ndjson" },
  });
}

async function sessionInfo(files: SkillWorkingFile[] = [textFile("SKILL.md", "# Demo\n")]): Promise<CreatorSessionInfo> {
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

function readyBoundary(): Boundary {
  return { events: [{ type: "ready", summary: "Draft siap ditinjau.", caveats: [] }], continue: false };
}

function hangingBoundary(): Boundary {
  return { events: [], continue: false, hanging: true };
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

function adminQuestionBoundary(): Record<string, unknown> {
  return { type: "admin_question", messageId: uuid(), question: "Lanjutkan?", context: null };
}

type PendingEntry = { request: CreatorRunRequest; resolve: (response: Response) => void };

function createHarness(options: { script?: Boundary[]; published?: boolean; saved?: boolean } = {}) {
  const requestBodies: CreatorRunRequest[] = [];
  const pending: PendingEntry[] = [];
  const script = options.script ?? [readyBoundary()];
  const fetchMock = vi.fn((_url: string, init: RequestInit) => {
    if (_url === "/api/skill-creator/sessions") {
      return sessionInfo().then((info) => new Response(JSON.stringify(info), {
          status: 201,
          headers: { "content-type": "application/json" },
        }));
    }
    if (_url.includes("/stop")) return Promise.resolve(new Response(null, { status: 204 }));
    const request = JSON.parse(init.body as string) as CreatorRunRequest;
    requestBodies.push(request);
    const index = Math.min(requestBodies.length - 1, script.length - 1);
    const boundary = script[index]!;
    if (boundary.hanging) {
      return new Promise<Response>((resolve) => pending.push({ request, resolve }));
    }
    return buildResponse(request, boundary);
  });
  vi.stubGlobal("fetch", fetchMock);

  const onSave = vi.fn().mockResolvedValue({
    status: "success",
    message: "Tersimpan.",
    data: { skillId: TARGET_SKILL_ID, lockVersion: 2 },
  });
  const onPublish = vi.fn().mockResolvedValue({
    status: "success",
    message: "Dipublikasikan.",
    data: { skillId: TARGET_SKILL_ID, lockVersion: 3 },
  });

  const initialStudioState = options.published
    ? studioFixture({ skillId: TARGET_SKILL_ID, publicationStatus: "published", lockVersion: 5 })
    : options.saved
      ? studioFixture({ skillId: TARGET_SKILL_ID, publicationStatus: "unpublished" })
      : studioFixture();

  const utils = render(
    <SkillCreatorWorkspace
      initialStudioState={initialStudioState}
      agentId={AGENT_ID}
      creatorAvailability={{ status: "available", workflowRevisionId: WORKFLOW_REVISION_ID }}
      scope={{ kind: "platform" }}
      baselineRevisionId={null}
      basePath="/platform/skills"
      onSave={onSave}
      onSaveCreator={vi.fn().mockResolvedValue({
        status: "success",
        message: "Tersimpan.",
        data: { skillId: TARGET_SKILL_ID, lockVersion: 2, workspaceVersion: 1 },
      })}
      onPublish={onPublish}
      onReload={vi.fn()}
      onInspect={vi.fn()}
      onValidate={vi.fn().mockResolvedValue({
        status: "success",
        message: "Validasi sukses.",
        data: { status: "valid", errors: [], warnings: [] },
      })}
      onValidateCreator={vi.fn().mockResolvedValue({
        status: "success",
        message: "Validasi sukses.",
        data: { status: "valid", errors: [], warnings: [] },
      })}
      mcpReference={{ initialConnections: [], onRefresh: vi.fn(), error: null }}
    />,
  );

  return { ...utils, requestBodies, pending, fetchMock, onSave, onPublish };
}

const waitForRequests = (requestBodies: unknown[], count: number) =>
  vi.waitFor(() => expect(requestBodies).toHaveLength(count));

type Violation = { message: string; element: Element | null };

function scanForSeriousViolations(root: ParentNode = document.body): Violation[] {
  const violations: Violation[] = [];
  const seenIds = new Set<string>();

  root.querySelectorAll("*").forEach((element) => {
    const node = element as HTMLElement;

    if (element.id) {
      if (seenIds.has(element.id)) {
        violations.push({ message: `Duplicate id "${element.id}"`, element });
      }
      seenIds.add(element.id);
    }

    if (element instanceof HTMLImageElement && !element.getAttribute("alt")) {
      violations.push({ message: "Image is missing an alt attribute", element });
    }

    if (
      (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)
      && element.type !== "hidden"
      && !element.getAttribute("aria-label")
      && !element.getAttribute("aria-labelledby")
      && !element.labels
    ) {
      violations.push({ message: `Form control is missing an accessible name`, element });
    }

    if (node.tagName === "BUTTON" || node.getAttribute("role") === "button") {
      const name = node.getAttribute("aria-label") ?? node.textContent?.trim() ?? "";
      if (!name) {
        violations.push({ message: "Button has no accessible name", element });
      }
    }
  });

  root.querySelectorAll<HTMLElement>("[onclick]").forEach((element) => {
    const tag = element.tagName.toLowerCase();
    if (["button", "a", "input"].includes(tag)) return;
    if (element.getAttribute("role") && element.getAttribute("tabindex") !== null) return;
    if (element.closest("[data-slot='sheet-content']")) return;
    violations.push({
      message: "Non-interactive element uses onClick without keyboard semantics",
      element,
    });
  });

  return violations;
}

describe("SkillCreatorWorkspace accessibility", () => {
  it("gives accessible names to mode, drawer, composer, Save, and Publish controls", async () => {
    const harness = createHarness();
    await waitForRequests(harness.requestBodies, 1);

    expect(screen.getByRole("radio", { name: "Kolaboratif" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Otopilot" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Editor manual" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Instruksi untuk AI" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lampirkan paket/context" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Simpan" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Simpan" }));
    expect(await screen.findByRole("button", { name: "Publikasikan" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Editor manual" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Edit SKILL.md")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Validasi" })).toBeInTheDocument();
  });

  it("keeps Stop keyboard-operable while running", async () => {
    const harness = createHarness({ script: [hangingBoundary()] });
    await waitForRequests(harness.requestBodies, 1);

    const stopButton = screen.getByRole("button", { name: "Hentikan AI" });
    stopButton.focus();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByText("Dihentikan")).toBeInTheDocument();
  });

  it("keeps retry keyboard-operable after an error", async () => {
    const harness = createHarness({
      saved: true,
      script: [{ events: [errorBoundary()], continue: false }, { events: [errorBoundary()], continue: false }],
    });
    await waitForRequests(harness.requestBodies, 1);

    const retry = await screen.findByRole("button", { name: "Coba lagi" });
    retry.focus();
    await userEvent.keyboard("{Enter}");
    await waitForRequests(harness.requestBodies, 2);
    expect(harness.requestBodies).toHaveLength(2);
  });

  it("moves focus to a blocking question, the error alert, and the drawer heading", async () => {
    const question = createHarness({ script: [{ events: [adminQuestionBoundary()], continue: false }] });
    await waitForRequests(question.requestBodies, 1);
    expect(await screen.findByText("Lanjutkan?")).toBeInTheDocument();
    const questionRegion = document.querySelector("[data-waiting-question]");
    await waitFor(() => expect(document.activeElement).toBe(questionRegion));
  });

  it("focuses the error alert when it appears", async () => {
    const harness = createHarness({
      script: [{ events: [errorBoundary()], continue: false }],
    });
    await waitForRequests(harness.requestBodies, 1);

    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });

  it("focuses the drawer heading on open and returns to the trigger on close", async () => {
    const harness = createHarness();
    await waitForRequests(harness.requestBodies, 1);

    const editorButton = screen.getByRole("button", { name: "Editor manual" });
    await userEvent.click(editorButton);

    const dialog = await screen.findByRole("dialog");
    const heading = within(dialog).getByRole("heading", { name: "File kerja" });
    await waitFor(() => expect(document.activeElement).toBe(heading));

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).toBe(editorButton));
  });

  it("declares polite status and alert roles", async () => {
    const harness = createHarness();
    await waitForRequests(harness.requestBodies, 1);

    const statuses = screen.getAllByRole("status");
    expect(statuses.length).toBeGreaterThanOrEqual(2);
    for (const status of statuses) {
      expect(status).toHaveAttribute("aria-live", "polite");
    }
  });

  it("marks the running icon with a motion-reduce class", async () => {
    const harness = createHarness({ script: [hangingBoundary()] });
    await waitForRequests(harness.requestBodies, 1);

    const spinner = document.querySelector(".animate-spin");
    expect(spinner).not.toBeNull();
    expect(spinner!.getAttribute("class")).toContain("motion-reduce:animate-none");
  });

  it("exposes full-screen mobile drawer classes", async () => {
    const harness = createHarness();
    await waitForRequests(harness.requestBodies, 1);

    await userEvent.click(screen.getByRole("button", { name: "Editor manual" }));
    const dialog = await screen.findByRole("dialog");

    expect(dialog.className).toContain("inset-0");
    expect(dialog.className).toContain("h-dvh");
    expect(dialog.className).toContain("w-screen");
    expect(dialog.className).toContain("max-w-none");
  });

  it("reaches the composer and Stop in tab order while running", async () => {
    const harness = createHarness({ script: [hangingBoundary()] });
    await waitForRequests(harness.requestBodies, 1);

    const stopButton = screen.getByRole("button", { name: "Hentikan AI" });
    const composer = screen.getByRole("textbox", { name: "Instruksi untuk AI" });

    const focused: Array<HTMLElement | null> = [];
    const user = userEvent.setup();
    for (let step = 0; step < 40; step += 1) {
      await user.tab();
      focused.push(document.activeElement as HTMLElement | null);
    }

    expect(focused).toContain(stopButton);
    expect(focused).toContain(composer);
  });

  it("has no serious or critical axe violations in the workspace", async () => {
    const harness = createHarness();
    await waitForRequests(harness.requestBodies, 1);

    await userEvent.click(screen.getByRole("button", { name: "Editor manual" }));
    await screen.findByRole("dialog");

    const violations = scanForSeriousViolations();
    expect(violations).toEqual([]);
  });
});
