from typing import Literal

StableDependencyCode = Literal[
    "DEPENDENCY_UNAVAILABLE",
    "OLLAMA_UNAVAILABLE",
    "MINERU_UNAVAILABLE",
    "VLM_UNAVAILABLE",
    "RERANKER_UNAVAILABLE",
    "DOCUMENT_PARSE_FAILED",
    "MODEL_PROFILE_MISMATCH",
    "EMBEDDING_INVALID",
]


class DependencyFailure(RuntimeError):
    def __init__(self, code: StableDependencyCode, retryable: bool = True) -> None:
        super().__init__(code)
        self.code = code
        self.retryable = retryable
