"use client";

import Image from "next/image";
import { ArrowRight, MessageSquareText, Paperclip } from "lucide-react";
import { type FormEvent, type RefObject, useCallback, useState } from "react";
import { SiteHeader } from "./site-header";

type HeroProps = {
  openAgent: (trigger?: HTMLElement | null) => void;
  submitHeroMessage: (text: string, trigger?: HTMLElement | null) => void;
  openHeroAttachmentPicker: (trigger?: HTMLElement | null) => void;
  heroEntryRef: RefObject<HTMLFormElement | null>;
};

export function Hero({
  openAgent,
  submitHeroMessage,
  openHeroAttachmentPicker,
  heroEntryRef,
}: HeroProps) {
  const [draft, setDraft] = useState("");

  const submit = useCallback(() => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    submitHeroMessage(trimmed, heroEntryRef.current);
    setDraft("");
  }, [draft, submitHeroMessage, heroEntryRef]);

  return (
    <section id="beranda" className="official-hero" data-testid="official-hero">
      <SiteHeader />
      <div className="official-hero__identity">
        <Image
          src="/images/pemkab-logo.png"
          alt=""
          width={403}
          height={599}
          priority
        />
        <p>SELAMAT DATANG DI SITUS RESMI</p>
        <h1>PEMKAB BOJONEGORO</h1>
        <div className="agent-entry" aria-label="Mulai percakapan Gov-Agent">
          <form ref={heroEntryRef} className="agent-entry__form" onSubmit={(event: FormEvent) => { event.preventDefault(); submit(); }}>
            <span className="agent-entry__leading">
              <MessageSquareText aria-hidden="true" size={20} />
            </span>
            <textarea
              className="agent-entry__textarea"
              aria-label="Tanyakan layanan publik"
              rows={1}
              maxLength={500}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  submit();
                }
              }}
            />
            <button
              className="agent-entry__attachment agent-entry__attachment--outlined"
              type="button"
              aria-label="Lampirkan berkas"
              onClick={() => openHeroAttachmentPicker(heroEntryRef.current)}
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
