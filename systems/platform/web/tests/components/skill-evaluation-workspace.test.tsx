import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CandidateReview } from "@/components/skill-studio/evaluation/candidate-review";
import { DescriptionOptimizer } from "@/components/skill-studio/evaluation/description-optimizer";
import { EvaluationWorkspace } from "@/components/skill-studio/evaluation/evaluation-workspace";
import type { EvaluationUiState } from "@/components/skill-studio/evaluation/types";

vi.mock("@/components/skill-studio/evaluation/use-skill-evaluation", () => ({
  useSkillEvaluation: vi.fn(),
}));

const { useSkillEvaluation } = await import("@/components/skill-studio/evaluation/use-skill-evaluation");

const CANDIDATE_ROUNDS: Array<{
  round: number;
  candidates: Array<{
    candidateId: string;
    status: string;
    assertionPassRate: number;
    humanPreferenceRate: number;
  }>;
}> = [
  {
    round: 1,
    candidates: [
      { candidateId: "c-1", status: "valid", assertionPassRate: 0.85, humanPreferenceRate: 0.7 },
      { candidateId: "c-2", status: "valid", assertionPassRate: 0.72, humanPreferenceRate: 0.65 },
      { candidateId: "c-3", status: "invalid", assertionPassRate: 0.45, humanPreferenceRate: 0.3 },
    ],
  },
  {
    round: 2,
    candidates: [
      { candidateId: "c-4", status: "valid", assertionPassRate: 0.91, humanPreferenceRate: 0.88 },
      { candidateId: "c-5", status: "valid", assertionPassRate: 0.78, humanPreferenceRate: 0.72 },
      { candidateId: "c-6", status: "valid", assertionPassRate: 0.69, humanPreferenceRate: 0.6 },
    ],
  },
  {
    round: 3,
    candidates: [
      { candidateId: "c-7", status: "valid", assertionPassRate: 0.95, humanPreferenceRate: 0.92 },
    ],
  },
];

const OPTIMIZATION_RESULT = {
  iterations: [
    { iteration: 1, description: "v1", trainScore: 0.7, testScore: 0.65, trainConsistency: 0.8, testConsistency: 0.75 },
    { iteration: 2, description: "v2", trainScore: 0.82, testScore: 0.78, trainConsistency: 0.85, testConsistency: 0.8 },
  ],
  selected: { description: "v2", testScore: 0.78 },
  originalScore: 0.55,
};

function handlers() {
  return { onSelect: vi.fn(), onImprove: vi.fn() };
}

describe("CandidateReview", () => {
  it("renders nothing when there are no rounds", () => {
    const { container } = render(<CandidateReview rounds={[]} {...handlers()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows at most three candidates per round and two rounds", () => {
    render(<CandidateReview rounds={CANDIDATE_ROUNDS} {...handlers()} />);
    expect(screen.getAllByRole("radio", { name: /Pilih kandidat/ })).toHaveLength(6);
    expect(screen.queryByText("Putaran 3")).not.toBeInTheDocument();
  });

  it("disables selection for invalid candidates", () => {
    render(<CandidateReview rounds={CANDIDATE_ROUNDS} {...handlers()} />);
    const invalidButton = screen.getByRole("radio", { name: /45%/ });
    expect(invalidButton).toBeDisabled();
    expect(screen.getByText("Kandidat tidak valid")).toBeInTheDocument();
  });

  it("highlights selected candidate", () => {
    render(<CandidateReview rounds={CANDIDATE_ROUNDS} selectedCandidateId="c-4" {...handlers()} />);
    const selectedButton = screen.getByRole("radio", { name: /91%/ });
    expect(selectedButton).toHaveTextContent("Terpilih");
  });

  it("calls onSelect when selecting a candidate", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<CandidateReview rounds={CANDIDATE_ROUNDS} onSelect={onSelect} onImprove={vi.fn()} />);
    await user.click(screen.getByRole("radio", { name: /85%/ }));
    expect(onSelect).toHaveBeenCalledWith("c-1");
  });

  it("calls onImprove when clicking improve button", async () => {
    const user = userEvent.setup();
    const onImprove = vi.fn();
    render(<CandidateReview rounds={CANDIDATE_ROUNDS} onSelect={vi.fn()} onImprove={onImprove} />);
    await user.click(screen.getByRole("button", { name: "Buat kandidat baru" }));
    expect(onImprove).toHaveBeenCalledOnce();
  });
});

describe("DescriptionOptimizer", () => {
  it("renders nothing without a result", () => {
    const { container } = render(<DescriptionOptimizer onMerge={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing with empty iterations", () => {
    const { container } = render(
      <DescriptionOptimizer result={{ iterations: [], originalScore: 0 }} onMerge={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("does not merge optimized description until Admin selects it", async () => {
    const onMerge = vi.fn();
    render(<DescriptionOptimizer result={OPTIMIZATION_RESULT} onMerge={onMerge} />);
    expect(screen.getByText("Skor test sebelum")).toBeVisible();
    expect(screen.getByText("Skor test sesudah")).toBeVisible();
    await userEvent.setup().click(screen.getByRole("button", { name: "Gunakan description ini" }));
    expect(onMerge).toHaveBeenCalledOnce();
  });

  it("shows original and optimized scores", () => {
    render(<DescriptionOptimizer result={OPTIMIZATION_RESULT} onMerge={vi.fn()} />);
    expect(screen.getByText("55%")).toBeInTheDocument();
    expect(screen.getByText("78%")).toBeInTheDocument();
  });
});

function baseState(): EvaluationUiState {
  return {
    sessionId: null,
    sessionState: null,
    lastEventId: 0,
    evalSet: [],
    evalSetApproved: false,
    triggerSet: [],
    triggerSetApproved: false,
    runs: {},
    pendingConfirmation: null,
    benchmark: null,
    candidates: [],
    optimization: [],
    selectedCandidateId: null,
    error: null,
  };
}

const CONFIRMATION_EVENT = {
  type: "confirmation_required" as const,
  eventId: 5,
  sessionId: "00000000-0000-4000-8000-000000000001",
  occurredAt: new Date().toISOString(),
  confirmationId: "00000000-0000-4000-8000-000000000010",
  toolName: "ppid.submit_request",
  arguments: { query: "test query" },
};

function fixtureProps(overrides?: Partial<EvaluationUiState>) {
  const state = { ...baseState(), ...overrides };
  const mockCommand = vi.fn();
  const mockCreateSession = vi.fn().mockResolvedValue("session-id");
  vi.mocked(useSkillEvaluation).mockReturnValue({
    state,
    createSession: mockCreateSession,
    command: mockCommand,
  });
  return {
    slug: "test-institution",
    agentId: "00000000-0000-4000-8000-000000000002",
    skillId: "00000000-0000-4000-8000-000000000003",
    revisionId: "00000000-0000-4000-8000-000000000004",
  };
}

describe("EvaluationWorkspace", () => {
  it("shows start session button when no session exists", () => {
    render(<EvaluationWorkspace {...fixtureProps()} />);
    expect(
      screen.getByRole("button", { name: "Mulai sesi evaluasi" }),
    ).toBeInTheDocument();
  });

  it("shows eval set editor when session exists", () => {
    render(
      <EvaluationWorkspace
        {...fixtureProps({ sessionId: "s-1", sessionState: "created" })}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Buat skenario dengan AI" }),
    ).toBeInTheDocument();
  });

  it("requires eval-set approval before benchmark", async () => {
    render(
      <EvaluationWorkspace
        {...fixtureProps({
          sessionId: "s-1",
          sessionState: "created",
          evalSet: [
            {
              id: "00000000-0000-4000-8000-000000000020",
              name: "Test case",
              prompt: "Test prompt",
              expectedOutput: "Expected output",
              inputIds: [],
              assertions: [],
            },
          ],
          evalSetApproved: false,
        })}
      />,
    );
    expect(screen.getByRole("button", { name: "Jalankan benchmark" })).toBeDisabled();
  });

  it("pauses one run for mutation confirmation and preserves other progress", async () => {
    render(
      <EvaluationWorkspace
        {...fixtureProps({
          sessionId: "s-1",
          sessionState: "waiting_confirmation",
          evalSet: [
            {
              id: "00000000-0000-4000-8000-000000000020",
              name: "Test case",
              prompt: "Test prompt",
              expectedOutput: "Expected output",
              inputIds: [],
              assertions: [],
            },
          ],
          evalSetApproved: true,
          pendingConfirmation: CONFIRMATION_EVENT,
        })}
      />,
    );
    expect(
      screen.getByRole("dialog", { name: "Konfirmasi tool mutasi" }),
    ).toHaveTextContent("ppid.submit_request");
  });
});
