"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { memo, type ReactNode } from "react";
import type { Citation, ConversationTextMessage } from "@/lib/gov-agent/contracts";
import { citizenError } from "@/lib/gov-agent/errors";
import { t } from "@/lib/i18n";

type MessageProps = {
  message: ConversationTextMessage;
  error: { code: string; retryable: boolean } | null;
  onRetry?: (() => void) | undefined;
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

function citationPageUrl(citation: Citation) {
  return citation.location["type"] === "url" && isHttpUrl(citation.location["url"])
    ? citation.location["url"]
    : null;
}

function citationUrls(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(isHttpUrl))];
}

function citationReferenceId(citation: Citation, index: number): string {
  return citation.referenceId ?? String(index + 1);
}

const citationMarkerPattern = /\[(\d{1,4}(?:\s*,\s*\d{1,4})*)\]/g;

function citationMarkerIds(value: string): string[] {
  return value.split(",").map((referenceId) => referenceId.trim());
}

function citedReferenceIds(content: string): Set<string> {
  return new Set(
    [...content.matchAll(citationMarkerPattern)].flatMap((match) =>
      citationMarkerIds(requiredValue(match[1])),
    ),
  );
}

function linkifyCitationMarkers(
  content: string,
  referenceIds: Set<string>,
  anchorPrefix: string,
): string {
  return content.replace(citationMarkerPattern, (_marker, groupedIds: string) =>
    citationMarkerIds(groupedIds)
      .map((referenceId) => {
        const marker = `[${referenceId}]`;
        return referenceIds.has(referenceId)
          ? `[${marker}](#${anchorPrefix}-${referenceId})`
          : marker;
      })
      .join(", "),
  );
}

const modelReferenceHeading = /^[ \t]{0,3}#{1,6}[ \t]+(?:references|referensi)[ \t]*:?[ \t]*$/im;

function stripModelReferences(value: string): string {
  const match = modelReferenceHeading.exec(value);
  return match ? value.slice(0, match.index).trimEnd() : value;
}

function CitationLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export const Message = memo(function Message({ message, error, onRetry }: MessageProps) {
  const displayedContent = stripModelReferences(message.content);

  const citedIds = citedReferenceIds(message.content);
  const citedCitations = message.citations
    .map((citation, index) => ({ citation, index }))
    .filter(({ citation, index }) => citedIds.has(citationReferenceId(citation, index)));
  const anchorPrefix = `citation-${message.id}`;
  const markdownContent = linkifyCitationMarkers(
    displayedContent,
    new Set(citedCitations.map(({ citation, index }) => citationReferenceId(citation, index))),
    anchorPrefix,
  );

  return (
    <div className="message message--assistant" data-testid="gov-agent-message">
      {error ? (
        <div className="message__error" role="alert" data-testid="message-error">
          <p className="message__error-text">{citizenError(error.code).message}</p>
          {error.retryable && onRetry && (
            <button
              className="message__retry"
              type="button"
              aria-label="Coba lagi"
              onClick={onRetry}
            >
              {t("ui.coba-lagi.3a4d28a1")}
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="message__markdown" data-testid="message-text">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              skipHtml
              components={{
                img: ({ alt }) => (alt ? <span>{alt}</span> : null),
              }}
            >
              {markdownContent}
            </ReactMarkdown>
          </div>
          {citedCitations.length > 0 && (
            <section
              className="message__citations"
              data-testid="message-citations"
              aria-label="Sumber jawaban"
            >
              <p className="message__citations-title">{t("ui.sumber.ff648afc")}</p>
              <ul className="message__citation-list">
                {citedCitations.map(({ citation, index }) => {
                  const referenceId = citationReferenceId(citation, index);
                  const pageUrl = citationPageUrl(citation);
                  const links = citationUrls(citation.links);
                  const images = citationUrls(citation.images);
                  return (
                    <li
                      key={citation.sourceId}
                      id={`${anchorPrefix}-${referenceId}`}
                      className="message__citation-item"
                    >
                      <span className="message__citation-number">[{referenceId}]</span>{" "}
                      {pageUrl ? (
                        <CitationLink href={pageUrl}>{citation.title}</CitationLink>
                      ) : (
                        <span>{citation.title}</span>
                      )}
                      {links.length > 0 && (
                        <div className="message__citation-group">
                          <span className="message__citation-group-label">
                            {t("ui.dokumen-tautan-terkait.6ff8b645")}
                          </span>
                          <div className="message__citation-url-list" data-testid="citation-links">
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
                            {t("ui.gambar.b5e37ed2")}
                          </span>
                          <div className="message__citation-url-list" data-testid="citation-images">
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
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
