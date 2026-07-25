"use client";

import type { ConversationView } from "@/lib/gov-agent/contracts";
import { citizenError } from "@/lib/gov-agent/errors";

type MessageProps = {
  message: ConversationView["messages"][number];
  error: { code: string; retryable: boolean } | null;
  onRetry?: () => void;
};

export function Message({ message, error, onRetry }: MessageProps) {
  return (
    <div className="message message--assistant" data-testid="gov-agent-message">
      {error ? (
        <div className="message__error" role="alert" data-testid="message-error">
          <p className="message__error-text">{citizenError(error.code).message}</p>
          {error.retryable && onRetry && (
            <button
              className="message__retry"
              type="button"
              aria-label="Coba Lagi"
              onClick={onRetry}
            >
              Coba Lagi
            </button>
          )}
        </div>
      ) : (
        <p className="message__text" data-testid="message-text">
          {message.content}
        </p>
      )}

      {message.citations.length > 0 && (
        <ol className="message__citations" data-testid="message-citations">
          {message.citations.map((citation, idx) => (
            <li key={citation.sourceId} className="message__citation">
              <span className="message__citation-number">{idx + 1}.</span>
              <span className="message__citation-title">{citation.title}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
