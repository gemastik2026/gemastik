"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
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
        <div className="message__markdown" data-testid="message-text">
          <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
            {message.content}
          </ReactMarkdown>
        </div>
      )}
    </div>
  );
}
