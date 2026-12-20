export class InputFailure extends Error {
  readonly retryable = false;

  constructor(
    readonly code: string,
    message = "Input sumber pengetahuan tidak dapat diproses.",
  ) {
    super(message);
    this.name = "InputFailure";
  }
}

export class SupersededKnowledgeJobError extends Error {
  readonly code = "JOB_SUPERSEDED";
  readonly retryable = false;

  constructor() {
    super("Knowledge job is no longer activation-eligible.");
    this.name = "SupersededKnowledgeJobError";
  }
}

export type KnowledgeFailure = { retryable: boolean; code: string };

export function safeWorkerFailure(error: unknown): {
  code: string;
  message: string;
  retryable: boolean;
} {
  const classified = classifyKnowledgeFailure(error);
  return {
    code: classified.code.slice(0, 80),
    message: "Pemrosesan sumber pengetahuan gagal.",
    retryable: classified.retryable,
  };
}

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : "KNOWLEDGE_PROCESSING_FAILED";
}

const RETRYABLE_LIGHTRAG = new Set([
  "OVERLOADED",
  "DEPENDENCY_UNAVAILABLE",
  "PARSER_UNAVAILABLE",
  "MODEL_UNAVAILABLE",
  "RERANKER_UNAVAILABLE",
  "DATABASE_UNAVAILABLE",
  "PROCESSING_TIMEOUT",
  "PROCESSING_FAILED",
  "DELETE_FAILED",
]);
const TERMINAL_LIGHTRAG = new Set([
  "INVALID_DOCUMENT",
  "UNSUPPORTED_MEDIA_TYPE",
  "DOCUMENT_LIMIT_EXCEEDED",
  "PIPELINE_PROFILE_MISMATCH",
  "REFERENCE_SCOPE_MISMATCH",
]);

const RETRYABLE_PARSE = new Set([
  "PARSER_UNAVAILABLE",
  "PROCESSING_TIMEOUT",
  "ADAPTER_ERROR",
  "STORAGE_DOWNLOAD",
]);
const TERMINAL_PARSE = new Set([
  "INVALID_DOCUMENT",
  "UNSUPPORTED_MEDIA_TYPE",
  "DOCUMENT_LIMIT_EXCEEDED",
  "UNSAFE_OFFICE_DOCUMENT",
  "QUALITY_FLOOR_NOT_MET",
  "INPUT_CHECKSUM_MISMATCH",
  "APPROVED_MARKDOWN_CHECKSUM_MISMATCH",
  "JOB_TENANT_MISMATCH",
]);

export function classifyKnowledgeFailure(error: unknown): KnowledgeFailure {
  const code = errorCode(error);
  const message = error instanceof Error ? error.message : "Pemrosesan sumber pengetahuan gagal.";
  const status =
    error && typeof error === "object" && "status" in error && typeof error.status === "number"
      ? error.status
      : undefined;
  const explicitRetryable =
    error &&
    typeof error === "object" &&
    "retryable" in error &&
    typeof error.retryable === "boolean"
      ? error.retryable
      : undefined;
  if (explicitRetryable !== undefined) {
    return { retryable: explicitRetryable, code };
  }
  if (error instanceof SupersededKnowledgeJobError) {
    return { retryable: false, code: "JOB_SUPERSEDED" };
  }
  const nonRetryable =
    error instanceof InputFailure ||
    code === "MODEL_NOT_FOUND" ||
    code === "EMBEDDING_DIMENSION" ||
    code.startsWith("URL_") ||
    code === "AUTHORIZATION" ||
    code === "FORBIDDEN" ||
    code === "UNAUTHORIZED" ||
    TERMINAL_LIGHTRAG.has(code) ||
    TERMINAL_PARSE.has(code) ||
    status === 401 ||
    status === 403;
  const retryable =
    !nonRetryable &&
    (RETRYABLE_LIGHTRAG.has(code) ||
      RETRYABLE_PARSE.has(code) ||
      status === undefined ||
      status === 429 ||
      status >= 500 ||
      /ECONNREFUSED|ETIMEDOUT|ECONNRESET|network|storage|tunnel/i.test(message));
  return { retryable, code };
}
