export class InputFailure extends Error {
  readonly retryable = false;

  constructor(readonly code: string, message = "Input sumber pengetahuan tidak dapat diproses.") {
    super(message);
    this.name = "InputFailure";
  }
}

export type KnowledgeFailure = { retryable: boolean; code: string };

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code : "KNOWLEDGE_PROCESSING_FAILED";
}

export function classifyKnowledgeFailure(error: unknown): KnowledgeFailure {
  const code = errorCode(error);
  const message = error instanceof Error ? error.message : "Pemrosesan sumber pengetahuan gagal.";
  const status = error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status : undefined;
  const nonRetryable = error instanceof InputFailure || code === "MODEL_NOT_FOUND" || code === "EMBEDDING_DIMENSION" ||
    code.startsWith("URL_") || code === "AUTHORIZATION" || code === "FORBIDDEN" || code === "UNAUTHORIZED" || status === 401 || status === 403;
  const retryable = !nonRetryable && (status === undefined || status === 429 || status >= 500 || /ECONNREFUSED|ETIMEDOUT|ECONNRESET|network|storage|tunnel/i.test(message));
  return { retryable, code };
}
