import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  CreatorEventEnvelope,
  CreatorTranscriptItem,
} from "@/lib/skill-creator/contracts";
import { ActivityStream } from "@/components/skill-creator/activity-stream";

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const OPERATION_ID = "00000000-0000-4000-8000-000000000002";
const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-000000000003";

function eventId(suffix: string) {
  return `00000000-0000-4000-8000-${suffix.padStart(12, "0")}`;
}

const sessionStartedEvent = {
  type: "session_started",
  eventId: eventId("1"),
  version: 1,
  sessionId: SESSION_ID,
  sequence: 0,
  operationId: OPERATION_ID,
  createdAt: "2026-08-16T00:00:00.000Z",
  mode: "autopilot",
  workflowRevisionId: WORKFLOW_REVISION_ID,
} as CreatorEventEnvelope;

const operationCompletedEvent = {
  type: "operation_completed",
  eventId: eventId("2"),
  version: 1,
  sessionId: SESSION_ID,
  sequence: 1,
  operationId: OPERATION_ID,
  createdAt: "2026-08-16T00:00:00.000Z",
  continue: false,
  workspaceVersion: 1,
  snapshot: {},
  rootChecksum: "0".repeat(64),
} as CreatorEventEnvelope;

const activityCompletedEvent = {
  type: "activity_completed",
  eventId: eventId("3"),
  version: 1,
  sessionId: SESSION_ID,
  sequence: 1,
  operationId: OPERATION_ID,
  createdAt: "2026-08-16T00:00:01.000Z",
  activityId: eventId("4"),
  capability: "run_validation",
  title: "Validasi",
  result: { ok: true },
} as CreatorEventEnvelope;

const activityFailedEvent = {
  type: "activity_failed",
  eventId: eventId("6"),
  version: 1,
  sessionId: SESSION_ID,
  sequence: 2,
  operationId: OPERATION_ID,
  createdAt: "2026-08-16T00:00:03.000Z",
  activityId: eventId("7"),
  capability: "exec_shell",
  title: "Menjalankan command shell",
  errorCode: "CREATOR_SHELL_RESOURCE_LIMIT",
} as CreatorEventEnvelope;

const adminTranscript: CreatorTranscriptItem = {
  id: eventId("5"),
  role: "admin",
  content: "Buat skill untuk merangkum laporan.",
  createdAt: "2026-08-16T00:00:02.000Z",
};

type ActivityStreamProps = ComponentProps<typeof ActivityStream>;

function props(overrides: Partial<ActivityStreamProps> = {}): ActivityStreamProps {
  return {
    transcript: [],
    events: [],
    timeline: [],
    status: "waiting_admin",
    savedTargetExists: false,
    onSelectArtifact: vi.fn(),
    onRetry: vi.fn(),
    onRestartFromSaved: vi.fn(),
    ...overrides,
  };
}

describe("ActivityStream", () => {
  it("shows only the empty instruction when the timeline contains only the session handshake", () => {
    render(<ActivityStream {...props({
      events: [sessionStartedEvent, operationCompletedEvent],
      timeline: [
        { kind: "event", id: sessionStartedEvent.eventId },
        { kind: "event", id: operationCompletedEvent.eventId },
      ],
    })} />);

    expect(screen.getByText("Mulai dengan memberikan arahan di bawah. AI akan menunjukkan setiap aktivitas di sini.")).toBeInTheDocument();
    expect(screen.queryByText("Workflow Creator aktif")).not.toBeInTheDocument();
  });

  it("hides the empty instruction after a real transcript entry and keeps activity cards", () => {
    render(<ActivityStream {...props({
      transcript: [adminTranscript],
      events: [sessionStartedEvent, operationCompletedEvent, activityCompletedEvent],
      timeline: [
        { kind: "event", id: sessionStartedEvent.eventId },
        { kind: "event", id: operationCompletedEvent.eventId },
        { kind: "transcript", id: adminTranscript.id },
        { kind: "event", id: activityCompletedEvent.eventId },
      ],
    })} />);

    expect(screen.queryByText("Mulai dengan memberikan arahan di bawah. AI akan menunjukkan setiap aktivitas di sini.")).not.toBeInTheDocument();
    expect(screen.getByText("Anda")).toBeInTheDocument();
    expect(screen.getByText("Validasi")).toBeInTheDocument();
  });

  it("uses a plain-language failure message instead of exposing a transport code", () => {
    render(<ActivityStream {...props({
      events: [activityFailedEvent],
      timeline: [{ kind: "event", id: activityFailedEvent.eventId }],
    })} />);

    expect(screen.getByText("Pemeriksaan workspace membutuhkan resource lebih besar; asisten akan mencoba cara lain.")).toBeInTheDocument();
    expect(screen.queryByText("CREATOR_SHELL_RESOURCE_LIMIT")).not.toBeInTheDocument();
  });
});
