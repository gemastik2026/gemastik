"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ReactNode } from "react";
import type { ConversationView } from "@/lib/gov-agent/contracts";
import { citizenError } from "@/lib/gov-agent/errors";

type MessageProps = {
  message: ConversationView["messages"][number];
  error: { code: string; retryable: boolean } | null;
  onRetry?: () => void;
};

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function citationPageUrl(
  citation: ConversationView["messages"][number]["citations"][number],
) {
  return citation.location.type === "url" && isHttpUrl(citation.location.url)
    ? citation.location.url
    : null;
}

function citationUrls(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(isHttpUrl))];
}

const modelReferenceHeading = /^[ \t]{0,3}#{1,6}[ \t]+(?:references|referensi)[ \t]*:?[ \t]*$/im;

export function stripModelReferences(value: string): string {
  const match = modelReferenceHeading.exec(value);
  return match ? value.slice(0, match.index).trimEnd() : value;
}

function CitationLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export function Message({ message, error, onRetry }: MessageProps) {
  const displayedContent = stripModelReferences(message.content);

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
        <>
          <div className="message__markdown" data-testid="message-text">
            <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
              {displayedContent}
            </ReactMarkdown>
          </div>
          {message.citations.length > 0 && (
            <section
              className="message__citations"
              data-testid="message-citations"
              aria-label="Sumber jawaban"
            >
              <p className="message__citations-title">Sumber</p>
              <ul className="message__citation-list">
                {message.citations.map((citation) => {
                  const pageUrl = citationPageUrl(citation);
                  const links = citationUrls(citation.links);
                  const images = citationUrls(citation.images);
                  return (
                    <li key={citation.sourceId} className="message__citation-item">
                      {pageUrl ? (
                        <CitationLink href={pageUrl}>{citation.title}</CitationLink>
                      ) : (
                        <span>{citation.title}</span>
                      )}
                      {links.length > 0 && (
                        <div className="message__citation-group">
                          <span className="message__citation-group-label">
                            Dokumen/tautan terkait:
                          </span>
                          <div
                            className="message__citation-url-list"
                            data-testid="citation-links"
                          >
                            {links.map((href) => (
                              <CitationLink key={href} href={href}>
                                {href}
                              </CitationLink>
                            ))}
                          </div>
                        </div>
                      )}
                      {images.length > 0 && (
                        <div className="message__citation-group">
                          <span className="message__citation-group-label">
                            Gambar:
                          </span>
                          <div
                            className="message__citation-url-list"
                            data-testid="citation-images"
                          >
                            {images.map((href) => (
                              <CitationLink key={href} href={href}>
                                {href}
                              </CitationLink>
                            ))}
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
