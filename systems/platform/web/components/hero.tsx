"use client";

import Image from "next/image";
import { ArrowRight, MessageSquareText, Paperclip } from "lucide-react";
import { type RefObject, useCallback, useRef, useState } from "react";
import { ATTACHMENT_ACCEPT } from "./gov-agent/attachment-accept";
import { SiteHeader } from "./site-header";

type HeroProps = {
  submitHeroMessage: (text: string, trigger?: HTMLElement | null) => void;
  openAgent: (trigger?: HTMLElement | null) => void;
  submitHeroAttachments: (files: File[], trigger?: HTMLElement | null) => void;
  heroEntryRef: RefObject<HTMLFormElement | null>;
};

export function Hero({
  submitHeroMessage,
  openAgent,
  submitHeroAttachments,
  heroEntryRef,
}: HeroProps) {
  const [draft, setDraft] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentButtonRef = useRef<HTMLButtonElement>(null);

  const submit = useCallback(() => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    submitHeroMessage(trimmed, heroEntryRef.current);
    setDraft("");
  }, [draft, submitHeroMessage, heroEntryRef]);

  const handleFilePick = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = event.target.files;
      if (files && files.length > 0) {
        submitHeroAttachments(Array.from(files), attachmentButtonRef.current);
      }
      // Allow the same file to be selected again on a later attempt.
      event.target.value = "";
    },
    [submitHeroAttachments],
  );

  return (
    <section id="beranda" className="official-hero" data-testid="official-hero">
      <SiteHeader />
      <div className="official-hero__identity">
        <Image src="/images/pemkab-logo.png" alt="" width={403} height={599} priority />
        <p>SELAMAT DATANG DI SITUS RESMI</p>
        <h1>PEMKAB BOJONEGORO</h1>
        <div className="agent-entry" aria-label="Mulai percakapan Gov-Agent">
          <form
            ref={heroEntryRef}
            className="agent-entry__form"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <button
              className="agent-entry__leading"
              type="button"
              aria-label="Buka percakapan Gov-Agent"
              onClick={(event) => {
                openAgent(event.currentTarget);
              }}
            >
              <MessageSquareText aria-hidden="true" size={20} />
            </button>
            <textarea
              className="agent-entry__textarea"
              aria-label="Tanyakan layanan publik"
              rows={1}
              maxLength={500}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  submit();
                }
              }}
            />
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ATTACHMENT_ACCEPT}
              className="agent-entry__file-input"
              data-testid="hero-attachment-input"
              onChange={handleFilePick}
              aria-hidden="true"
              tabIndex={-1}
            />
            <button
              ref={attachmentButtonRef}
              className="agent-entry__attachment agent-entry__attachment--outlined"
              type="button"
              aria-label="Lampirkan berkas"
              onClick={() => {
                fileInputRef.current?.click();
              }}
            >
              <Paperclip aria-hidden="true" size={20} />
            </button>
            <button
              className="agent-entry__send agent-entry__send--primary"
              type="submit"
              aria-label="Kirim pertanyaan"
              disabled={!draft.trim()}
            >
              <ArrowRight aria-hidden="true" size={22} />
            </button>
          </form>
        </div>
      </div>
    </section>
  );
}
