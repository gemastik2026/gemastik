import Image from "next/image";
import { ArrowRight, MessageSquareText, Paperclip } from "lucide-react";
import type { RefObject } from "react";
import { SiteHeader } from "./site-header";

type HeroProps = {
  openAgent: (trigger?: HTMLElement | null) => void;
  heroChatRef: RefObject<HTMLButtonElement | null>;
};

export function Hero({ openAgent, heroChatRef }: HeroProps) {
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
          <button
            ref={heroChatRef}
            className="agent-entry__button"
            type="button"
            aria-label="Ceritakan kebutuhan Anda kepada Gov-Agent"
            onClick={(event) => openAgent(event.currentTarget)}
          >
            <span className="agent-entry__leading">
              <MessageSquareText aria-hidden="true" size={20} />
            </span>
            <span className="agent-entry__placeholder">
              Ceritakan kebutuhan Anda…
            </span>
            <span className="agent-entry__attachment" aria-hidden="true">
              <Paperclip size={20} />
            </span>
            <span className="agent-entry__send" aria-hidden="true">
              <ArrowRight size={22} />
            </span>
          </button>
        </div>
      </div>
    </section>
  );
}
