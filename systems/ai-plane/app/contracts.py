from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

OpaqueKey = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DocumentMetadata(StrictModel):
    documentKey: OpaqueKey
    filename: Annotated[str, StringConstraints(min_length=1, max_length=180)]
    mediaType: Literal[
        "application/pdf",
        "text/plain",
        "text/markdown",
        "text/x-markdown",
        "text/html",
        "image/png",
        "image/jpeg",
        "image/webp",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ]
    contentChecksum: OpaqueKey
    pipelineHash: OpaqueKey


DocumentState = Literal["pending", "processing", "processed", "deleting", "deleted", "failed"]


class DocumentMutationResponse(StrictModel):
    apiVersion: Literal["1"] = "1"
    documentKey: OpaqueKey
    status: DocumentState
    replayed: bool = False


class Failure(StrictModel):
    code: Literal[
        "INVALID_DOCUMENT",
        "UNSUPPORTED_MEDIA_TYPE",
        "DOCUMENT_LIMIT_EXCEEDED",
        "PARSER_UNAVAILABLE",
        "MODEL_UNAVAILABLE",
        "RERANKER_UNAVAILABLE",
        "DATABASE_UNAVAILABLE",
        "PROCESSING_TIMEOUT",
        "PROCESSING_FAILED",
        "UNSAFE_OFFICE_DOCUMENT",
    ]
    retryable: bool


class DerivativeInfo(StrictModel):
    mediaType: Literal["application/pdf"]
    contentChecksum: str
    byteSize: int


class DocumentStatusResponse(StrictModel):
    apiVersion: Literal["1"] = "1"
    documentKey: OpaqueKey
    status: DocumentState
    contentChecksum: OpaqueKey
    pipelineHash: OpaqueKey
    failure: Failure | None
    derivative: DerivativeInfo | None = None


class QueryRequest(StrictModel):
    query: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]
    responseInstructions: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]
        | None
    ) = None


class RetrieveRequest(StrictModel):
    query: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]
    limit: Annotated[int, Field(ge=1, le=24)] = 12


class RetrievedChunk(StrictModel):
    chunkId: Annotated[str, StringConstraints(min_length=1, max_length=200)]
    documentKey: OpaqueKey
    text: Annotated[str, StringConstraints(min_length=1, max_length=2400)]
    rank: Annotated[int, Field(ge=0, le=23)]


class RetrieveResponse(StrictModel):
    apiVersion: Literal["1"] = "1"
    chunks: list[RetrievedChunk] = Field(max_length=24)
    dropped: Annotated[int, Field(ge=0)] = 0


class PlanNeed(StrictModel):
    id: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]
    status: Literal["answered", "partial", "conflicting", "missing", "clarify"]


class PlanTarget(StrictModel):
    alias: Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{1,40}$")]
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    institution: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
    ]
    topic: Annotated[str, StringConstraints(max_length=500)] = ""


class PlanEvidence(StrictModel):
    id: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]
    needId: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]
    target: Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{1,40}$")]
    title: Annotated[str, StringConstraints(max_length=200)] = ""
    text: Annotated[str, StringConstraints(min_length=1, max_length=2400)]


class PlanHistoryEntry(StrictModel):
    needId: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]
    target: Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{1,40}$")]
    query: Annotated[str, StringConstraints(min_length=1, max_length=600)]


class PlanBudget(StrictModel):
    remainingRounds: Annotated[int, Field(ge=0, le=12)]
    remainingCalls: Annotated[int, Field(ge=0, le=64)]
    remainingMs: Annotated[int, Field(ge=0)]


class PlanRequest(StrictModel):
    question: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)
    ]
    needs: list[PlanNeed] = Field(min_length=1, max_length=12)
    targets: list[PlanTarget] = Field(min_length=1, max_length=12)
    evidence: list[PlanEvidence] = Field(max_length=60)
    history: list[PlanHistoryEntry] = Field(max_length=40)
    budget: PlanBudget


class PlanSearch(StrictModel):
    needId: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]
    target: Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{1,40}$")]
    query: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]
    basedOnEvidenceIds: list[
        Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]
    ] = Field(min_length=1, max_length=6)


class PlanResponse(StrictModel):
    apiVersion: Literal["1"] = "1"
    action: Literal["search", "finish", "clarify"]
    searches: list[PlanSearch] = Field(default_factory=list, max_length=6)
    reason: Annotated[str, StringConstraints(max_length=300)] = ""


class RerankNeed(StrictModel):
    id: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]


class RerankCandidate(StrictModel):
    id: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9:_-]{1,160}$")]
    text: Annotated[str, StringConstraints(min_length=1, max_length=2400)]


class RerankRequest(StrictModel):
    need: RerankNeed
    candidates: list[RerankCandidate] = Field(min_length=1, max_length=60)
    topK: Annotated[int, Field(ge=1, le=24)] = 8


class RerankResult(StrictModel):
    id: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9:_-]{1,160}$")]
    score: Annotated[float, Field(allow_inf_nan=False)]
    rank: Annotated[int, Field(ge=0, le=59)]


class RerankResponse(StrictModel):
    apiVersion: Literal["1"] = "1"
    needId: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]
    results: list[RerankResult] = Field(max_length=24)


class SynthesizeNeed(StrictModel):
    id: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]
    status: Literal["answered", "partial", "conflicting", "missing", "clarify"]


class SynthesizeEvidence(StrictModel):
    id: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]
    needIds: list[Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]] = Field(
        max_length=6
    )
    owner: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    title: Annotated[str, StringConstraints(max_length=200)] = ""
    text: Annotated[str, StringConstraints(min_length=1, max_length=2400)]


class SynthesizeRequest(StrictModel):
    question: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)
    ]
    needs: list[SynthesizeNeed] = Field(min_length=1, max_length=12)
    evidence: list[SynthesizeEvidence] = Field(min_length=1, max_length=24)
    unresolved: list[
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
    ] = Field(default_factory=list, max_length=8)


class SynthesisClaim(StrictModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=800)]
    evidenceIds: list[Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]] = Field(
        min_length=1, max_length=6
    )


class SynthesisSection(StrictModel):
    heading: Annotated[str, StringConstraints(max_length=120)] = ""
    claims: list[SynthesisClaim] = Field(min_length=1, max_length=8)


class SynthesizeResponse(StrictModel):
    apiVersion: Literal["1"] = "1"
    sections: list[SynthesisSection] = Field(min_length=1, max_length=8)
    limitations: list[
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
    ] = Field(default_factory=list, max_length=8)


class Reference(StrictModel):
    referenceId: Annotated[str, StringConstraints(pattern=r"^[1-9][0-9]{0,3}$")]
    documentKey: OpaqueKey


class ReferenceEvent(StrictModel):
    version: Literal[1] = 1
    type: Literal["references"] = "references"
    references: list[Reference] = Field(max_length=100)


class TokenEvent(StrictModel):
    version: Literal[1] = 1
    type: Literal["token"] = "token"
    delta: Annotated[str, StringConstraints(min_length=1, max_length=4096)]


class DoneEvent(StrictModel):
    version: Literal[1] = 1
    type: Literal["done"] = "done"
    finishReason: Literal["stop", "no_evidence"]


class StreamErrorEvent(StrictModel):
    version: Literal[1] = 1
    type: Literal["error"] = "error"
    code: Literal[
        "QUERY_TIMEOUT",
        "EMPTY_EVIDENCE",
        "DEPENDENCY_UNAVAILABLE",
        "INTERNAL_ERROR",
        "OLLAMA_UNAVAILABLE",
        "MINERU_UNAVAILABLE",
        "VLM_UNAVAILABLE",
        "RERANKER_UNAVAILABLE",
        "DOCUMENT_PARSE_FAILED",
        "MODEL_PROFILE_MISMATCH",
        "EMBEDDING_INVALID",
    ]
    retryable: bool


class HealthResponse(StrictModel):
    status: Literal["alive"]


class ReadinessResponse(StrictModel):
    status: Literal["ready", "not_ready"]
    apiVersion: Literal["1"] = "1"
    lightragCommit: Literal["9a45b64c2ee25b1d806e90db926a8af37480bb16"] = (
        "9a45b64c2ee25b1d806e90db926a8af37480bb16"
    )
    schemaVersion: int = Field(ge=1)
    pipelineHash: OpaqueKey
    workspace: "WorkspaceInfo"
    storage: "StorageInfo"
    models: "ModelsInfo"
    embedding: "EmbeddingInfo"
    dependencies: dict[str, Literal["healthy", "unhealthy"]]
    queue: "QueueInfo"


class WorkspaceInfo(StrictModel):
    algorithm: Literal["hmac-sha256-v1"] = "hmac-sha256-v1"
    cacheLimit: int = Field(ge=1)
    cacheSize: int = Field(ge=0)


class StorageInfo(StrictModel):
    kv: Literal["PGKVStorage"] = "PGKVStorage"
    vector: Literal["PGVectorStorage"] = "PGVectorStorage"
    graph: Literal["PGGraphStorage"] = "PGGraphStorage"
    documentStatus: Literal["PGDocStatusStorage"] = "PGDocStatusStorage"


class ModelsInfo(StrictModel):
    extract: Literal["gemma4:26b"] = "gemma4:26b"
    query: Literal["gemma4:26b"] = "gemma4:26b"
    keyword: Literal["gemma4:26b"] = "gemma4:26b"
    vlm: Literal["gemma4:26b"] = "gemma4:26b"
    reranker: Literal["BAAI/bge-reranker-v2-m3"] = "BAAI/bge-reranker-v2-m3"


class EmbeddingInfo(StrictModel):
    model: Literal["bge-m3"] = "bge-m3"
    dimensions: Literal[1024] = 1024
    prefixPolicy: Literal["none"] = "none"
    fingerprint: OpaqueKey


class QueueInfo(StrictModel):
    activeQueries: int = Field(ge=0, le=5)
    waitingQueries: int = Field(ge=0)
    activeIngestions: int = Field(ge=0, le=1)


class ParseJobMetadata(StrictModel):
    parseJobKey: OpaqueKey
    filename: Annotated[str, StringConstraints(min_length=1, max_length=180)]
    mediaType: Literal[
        "application/pdf",
        "text/plain",
        "text/markdown",
        "text/x-markdown",
        "text/html",
        "image/png",
        "image/jpeg",
        "image/webp",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ]
    inputChecksum: OpaqueKey
    parseProfile: Literal["knowledge", "chat-fast"] = "knowledge"


ParseJobStatus = Literal["queued", "parsing", "completed", "failed", "deleted"]


class ParseFailure(StrictModel):
    code: Literal[
        "INVALID_DOCUMENT",
        "UNSUPPORTED_MEDIA_TYPE",
        "DOCUMENT_LIMIT_EXCEEDED",
        "UNSAFE_OFFICE_DOCUMENT",
        "PARSER_UNAVAILABLE",
        "PROCESSING_TIMEOUT",
        "PROCESSING_FAILED",
        "QUALITY_FLOOR_NOT_MET",
    ]
    retryable: bool


class ParseJobResponse(StrictModel):
    apiVersion: Literal["1"] = "1"
    parseJobKey: OpaqueKey
    status: ParseJobStatus
    replayed: bool = False
    failure: ParseFailure | None = None


class ParseStatistics(StrictModel):
    textLength: int = Field(ge=0)
    headingCount: int = Field(ge=0)
    tableCount: int = Field(ge=0)
    formulaCount: int = Field(ge=0)
    visualDescriptionCount: int = Field(ge=0)


class ParseArtifacts(StrictModel):
    markdown: Literal["markdown"] = "markdown"
    derivative: Literal["derivative"] | None = None


class ParseManifest(StrictModel):
    apiVersion: Literal["1"] = "1"
    parseJobKey: OpaqueKey
    parserVersion: Annotated[str, StringConstraints(min_length=1, max_length=100)]
    pipelineVersion: OpaqueKey
    inputChecksum: OpaqueKey
    markdownChecksum: OpaqueKey
    canonicalMediaType: Literal[
        "application/pdf",
        "text/plain",
        "text/markdown",
        "text/x-markdown",
        "text/html",
        "image/png",
        "image/jpeg",
        "image/webp",
    ]
    sectionCount: int = Field(ge=0)
    statistics: ParseStatistics
    artifacts: ParseArtifacts
    warnings: Annotated[
        list[Annotated[str, StringConstraints(min_length=1, max_length=300)]], Field(max_length=50)
    ]
    expiresAt: str  # ISO datetime


class ErrorResponse(StrictModel):
    apiVersion: Literal["1"] = "1"
    code: Literal[
        "INVALID_REQUEST",
        "UNAUTHORIZED",
        "SIGNATURE_INVALID",
        "SIGNATURE_EXPIRED",
        "NONCE_REPLAY",
        "WORKSPACE_MISMATCH",
        "IDEMPOTENCY_CONFLICT",
        "NOT_FOUND",
        "SCOPE_VIOLATION",
        "INVALID_SYNTHESIS",
        "PAYLOAD_TOO_LARGE",
        "OVERLOADED",
        "DEPENDENCY_UNAVAILABLE",
        "INVALID_DOCUMENT",
        "UNSUPPORTED_MEDIA_TYPE",
        "DOCUMENT_LIMIT_EXCEEDED",
        "PARSER_UNAVAILABLE",
        "MODEL_UNAVAILABLE",
        "RERANKER_UNAVAILABLE",
        "DATABASE_UNAVAILABLE",
        "PROCESSING_TIMEOUT",
        "PROCESSING_FAILED",
        "UNSAFE_OFFICE_DOCUMENT",
    ]
    retryable: bool
    correlationId: UUID
