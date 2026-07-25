from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


EvaluationState = Literal[
    "created",
    "preparing",
    "running",
    "waiting_confirmation",
    "reviewing",
    "improving",
    "ready_for_promotion",
    "completed",
    "cancelling",
    "cancelled",
    "failed",
    "expired",
]


class EvalAssertion(StrictModel):
    id: UUID
    kind: Literal["contains", "not_contains", "regex", "json_path", "tool_called", "tool_not_called", "semantic"]
    expected: str


class EvalCase(StrictModel):
    id: UUID
    name: Annotated[str, StringConstraints(min_length=1, max_length=120)]
    prompt: Annotated[str, StringConstraints(min_length=1, max_length=8000)]
    expectedOutput: Annotated[str, StringConstraints(max_length=8000)]
    inputIds: Annotated[list[UUID], Field(max_length=10)]
    assertions: Annotated[list[EvalAssertion], Field(min_length=1, max_length=20)]


class RunMetrics(StrictModel):
    durationMs: int = Field(ge=0)
    promptTokens: int = Field(ge=0)
    completionTokens: int = Field(ge=0)
    toolCalls: int = Field(ge=0)
    errors: int = Field(ge=0)


class EvaluationArtifact(StrictModel):
    output: str = Field(max_length=200_000)
    toolNames: list[str] = Field(max_length=100)
    scriptCalls: int = Field(ge=0, le=100)
    selectedSkillId: UUID | None


class PromotionFile(StrictModel):
    path: str = Field(pattern=r"^(SKILL\.md|scripts/[^/].*|references/[^/].*|assets/[^/].*)$")
    mimeType: str = Field(max_length=200)
    byteSize: int = Field(ge=0, le=20_971_520)
    checksum: str = Field(pattern=r"^[a-f0-9]{64}$")


class PromotionBundle(StrictModel):
    candidateId: UUID
    sourceRevisionId: UUID
    rootChecksum: str = Field(pattern=r"^[a-f0-9]{64}$")
    archiveChecksum: str = Field(pattern=r"^[a-f0-9]{64}$")
    archiveBase64: str
    files: list[PromotionFile] = Field(min_length=1, max_length=500)


class CreateEvaluationRequest(StrictModel):
    sessionId: UUID | None = None
    institutionId: UUID
    agentId: UUID
    skillRevisionId: UUID
    callbackUrl: str


class SessionCreated(StrictModel):
    sessionId: UUID
    apiVersion: Literal["1"] = "1"
    status: Literal["created"] = "created"


class InputAccepted(StrictModel):
    inputId: UUID
    filename: str
    byteSize: int = Field(ge=0)


class McpToolRequest(StrictModel):
    requestId: UUID
    skillId: UUID
    toolName: str
    arguments: dict[str, str]


class ScriptToolRequest(StrictModel):
    requestId: UUID
    script: str
    args: list[str]


class EvaluationToolResult(StrictModel):
    requestId: UUID
    output: str


class GenerateEvalSetCommand(StrictModel):
    intent: Literal["generate_eval_set"] = "generate_eval_set"


class AdminFeedback(StrictModel):
    caseId: UUID
    preferred: Literal["A", "B", "tie"]
    comment: Annotated[str, StringConstraints(max_length=2000)]
    criticalAssertionIds: list[UUID] = Field(max_length=20)


class TriggerCase(StrictModel):
    id: UUID
    query: Annotated[str, StringConstraints(min_length=1, max_length=2000)]
    expected: Literal["should_trigger", "should_not_trigger"]


class ApproveEvalSetCommand(StrictModel):
    intent: Literal["approve_eval_set"] = "approve_eval_set"
    evalSet: list[EvalCase] = Field(min_length=1, max_length=20)


class RunBenchmarkCommand(StrictModel):
    intent: Literal["run_benchmark"] = "run_benchmark"
    repetitions: int = Field(default=3, ge=1, le=5)


class SubmitFeedbackCommand(StrictModel):
    intent: Literal["submit_feedback"] = "submit_feedback"
    feedback: list[AdminFeedback] = Field(min_length=1)


class GenerateCandidatesCommand(StrictModel):
    intent: Literal["generate_candidates"] = "generate_candidates"


class ApproveTriggerEvalSetCommand(StrictModel):
    intent: Literal["approve_trigger_eval_set"] = "approve_trigger_eval_set"
    cases: list[TriggerCase] = Field(min_length=1, max_length=20)


class OptimizeDescriptionCommand(StrictModel):
    intent: Literal["optimize_description"] = "optimize_description"
    candidateId: UUID


class PreparePromotionCommand(StrictModel):
    intent: Literal["prepare_promotion"] = "prepare_promotion"
    candidateId: UUID


class SuggestedEvalSet(StrictModel):
    cases: list[EvalCase] = Field(min_length=1, max_length=20)


class GradingResult(StrictModel):
    score: float = Field(ge=0, le=1)
    reasoning: str = Field(max_length=5000)


class BenchmarkAnalysis(StrictModel):
    preferred: Literal["A", "B"] | None = None
    confidence: float = Field(ge=0, le=1)
    reasoning: str = Field(max_length=5000)


class CandidateItem(StrictModel):
    description: str = Field(max_length=2000)
    changes: list[str] = Field(min_length=1, max_length=20)


class CandidateBatch(StrictModel):
    candidates: list[CandidateItem] = Field(min_length=1, max_length=5)


class DescriptionProposal(StrictModel):
    description: str = Field(max_length=500)
    reasoning: str = Field(max_length=2000)


class CancelCommand(StrictModel):
    intent: Literal["cancel"] = "cancel"


EvaluationCommand = Annotated[
    GenerateEvalSetCommand
    | ApproveEvalSetCommand
    | RunBenchmarkCommand
    | SubmitFeedbackCommand
    | GenerateCandidatesCommand
    | ApproveTriggerEvalSetCommand
    | OptimizeDescriptionCommand
    | PreparePromotionCommand
    | CancelCommand,
    Field(discriminator="intent"),
]


class CommandAcceptedResponse(StrictModel):
    type: Literal["accepted"] = "accepted"
    commandId: UUID


class CommandRejectedResponse(StrictModel):
    type: Literal["rejected"] = "rejected"
    reason: str


CommandResponse = Annotated[
    CommandAcceptedResponse | CommandRejectedResponse,
    Field(discriminator="type"),
]


class AssistantTurnResponse(StrictModel):
    type: Literal["assistant_response"] = "assistant_response"
    content: str


class McpRequestedTurnResponse(StrictModel):
    type: Literal["mcp_requested"] = "mcp_requested"
    request: McpToolRequest


class ScriptRequestedTurnResponse(StrictModel):
    type: Literal["script_requested"] = "script_requested"
    request: ScriptToolRequest


PlatformTurnResponse = Annotated[
    AssistantTurnResponse | McpRequestedTurnResponse | ScriptRequestedTurnResponse,
    Field(discriminator="type"),
]


class PlatformTurnRequest(StrictModel):
    turnId: UUID
    result: EvaluationToolResult | None = None


class McpResultResponse(StrictModel):
    type: Literal["result"] = "result"
    output: str


class McpErrorResponse(StrictModel):
    type: Literal["error"] = "error"
    code: str
    message: str


PlatformMcpResponse = Annotated[
    McpResultResponse | McpErrorResponse,
    Field(discriminator="type"),
]


class PlatformMcpRequest(StrictModel):
    requestId: UUID
    toolName: str
    arguments: dict[str, str]


class SessionStateEvent(StrictModel):
    type: Literal["session_state"] = "session_state"
    eventId: int = Field(ge=1)
    sessionId: UUID
    occurredAt: datetime
    state: EvaluationState


class EvalSetProposedEvent(StrictModel):
    type: Literal["eval_set_proposed"] = "eval_set_proposed"
    eventId: int = Field(ge=1)
    sessionId: UUID
    occurredAt: datetime
    cases: list[EvalCase]


class RunProgressEvent(StrictModel):
    type: Literal["run_progress"] = "run_progress"
    eventId: int = Field(ge=1)
    sessionId: UUID
    occurredAt: datetime
    progress: int = Field(ge=0, le=100)


class ConfirmationRequiredEvent(StrictModel):
    type: Literal["confirmation_required"] = "confirmation_required"
    eventId: int = Field(ge=1)
    sessionId: UUID
    occurredAt: datetime
    confirmationId: UUID
    toolName: str
    arguments: dict[str, str]


class RunCompletedEvent(StrictModel):
    type: Literal["run_completed"] = "run_completed"
    eventId: int = Field(ge=1)
    sessionId: UUID
    occurredAt: datetime
    metrics: RunMetrics


class BenchmarkReadyEvent(StrictModel):
    type: Literal["benchmark_ready"] = "benchmark_ready"
    eventId: int = Field(ge=1)
    sessionId: UUID
    occurredAt: datetime
    artifacts: list[EvaluationArtifact]


class CandidateReadyEvent(StrictModel):
    type: Literal["candidate_ready"] = "candidate_ready"
    eventId: int = Field(ge=1)
    sessionId: UUID
    occurredAt: datetime
    candidateId: UUID
    bundle: PromotionBundle


class OptimizationProgressEvent(StrictModel):
    type: Literal["optimization_progress"] = "optimization_progress"
    eventId: int = Field(ge=1)
    sessionId: UUID
    occurredAt: datetime
    iteration: int = Field(ge=1)
    score: float | None = None


class PromotionReadyEvent(StrictModel):
    type: Literal["promotion_ready"] = "promotion_ready"
    eventId: int = Field(ge=1)
    sessionId: UUID
    occurredAt: datetime
    bundle: PromotionBundle


class ErrorEvent(StrictModel):
    type: Literal["error"] = "error"
    eventId: int = Field(ge=1)
    sessionId: UUID
    occurredAt: datetime
    code: str
    message: str


EvaluationEvent = Annotated[
    SessionStateEvent
    | EvalSetProposedEvent
    | RunProgressEvent
    | ConfirmationRequiredEvent
    | RunCompletedEvent
    | BenchmarkReadyEvent
    | CandidateReadyEvent
    | OptimizationProgressEvent
    | PromotionReadyEvent
    | ErrorEvent,
    Field(discriminator="type"),
]
