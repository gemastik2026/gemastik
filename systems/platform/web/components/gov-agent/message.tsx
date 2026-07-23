"use client";

import type { ConversationView } from "@/lib/gov-agent/contracts";

type MessageProps = {
  message: ConversationView["messages"][number];
  error: { code: string; retryable: boolean } | null;
};

export function Message({ message, error }: MessageProps) {
  return (
    <div className="message message--assistant" data-testid="gov-agent-message">
      {error ? (
        <div className="message__error" role="alert" data-testid="message-error">
          <p className="message__error-text">{error.code}</p>
          {error.retryable && (
            <span className="message__error-code">Kode: {error.code}</span>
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
