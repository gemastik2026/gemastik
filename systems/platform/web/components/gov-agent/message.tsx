"use client";

import type { CitizenTurnResult } from "@/lib/runtime/types";

type MessageProps = {
  turn: CitizenTurnResult;
};

export function Message({ turn }: MessageProps) {
  const { message, citations, agent, skill, error } = turn;

  return (
    <div className="message message--assistant" data-testid="gov-agent-message">
      {(agent || skill) && (
        <div className="message__meta" data-testid="message-meta">
          {agent && (
            <span className="message__agent">
              {agent.name}
              {agent.institutionName ? ` (${agent.institutionName})` : ""}
            </span>
          )}
          {skill && (
            <span className="message__skill">{skill.name}</span>
          )}
        </div>
      )}

      {error ? (
        <div className="message__error" role="alert" data-testid="message-error">
          <p className="message__error-text">{error.message}</p>
          {error.retryable && (
            <span className="message__error-code">Kode: {error.code}</span>
          )}
        </div>
      ) : (
        <p className="message__text" data-testid="message-text">{message}</p>
      )}

      {citations.length > 0 && (
        <ol className="message__citations" data-testid="message-citations">
          {citations.map((citation, idx) => (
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
