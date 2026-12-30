"use client";

import Image from "next/image";
import CommentIcon from "@atlaskit/icon/core/comment";
import IconButton from "@atlaskit/button/icon/button";
import Tooltip from "@atlaskit/tooltip";
import {
  createElement,
  type MouseEvent,
  type RefObject,
  useCallback,
  useRef,
  useState,
} from "react";
import { ChatInput } from "./gov-agent/chat-input";
import { SiteHeader } from "./site-header";
import { t } from "@/lib/i18n";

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
  const attachmentButtonRef = useRef<HTMLButtonElement>(null);

  const leadingRef = useCallback((node: HTMLButtonElement | null) => {
    if (node) node.classList.add("agent-entry__leading");
  }, []);

  return (
    <section id="beranda" className="official-hero" data-testid="official-hero">
      <SiteHeader />
      <div className="official-hero__identity">
        <Image src="/images/pemkab-logo.png" alt="" width={403} height={599} preload />
        <p>{t("ui.selamat-datang-di-situs-resmi.6fb749df")}</p>
        <h1>{t("ui.pemkab-bojonegoro.0eacdaff")}</h1>
        <div className="agent-entry" aria-label="Mulai percakapan Gov-Agent">
          <ChatInput
            formRef={heroEntryRef}
            value={draft}
            onChange={setDraft}
            onSubmit={() => {
              const trimmed = draft.trim();
              if (!trimmed) return;
              submitHeroMessage(trimmed, heroEntryRef.current);
              setDraft("");
            }}
            onFiles={(files) => {
              submitHeroAttachments(files, attachmentButtonRef.current);
            }}
            canSubmit={draft.trim().length > 0}
            ariaLabel="Tanyakan layanan publik"
            placeholder="Tanyakan layanan publik"
            submitLabel="Kirim pertanyaan"
            attachmentLabel="Lampirkan berkas"
            showCounter
            fileInputTestId="hero-attachment-input"
            attachmentButtonRef={attachmentButtonRef}
            formClassName="agent-entry__form"
            fieldClassName="agent-entry__field"
            textareaClassName="agent-entry__textarea"
            attachmentButtonClassName="agent-entry__attachment agent-entry__attachment--outlined"
            sendButtonClassName="agent-entry__send agent-entry__send--primary"
            leading={
              <Tooltip content="Buka percakapan Gov-Agent">
                {(tooltipProps) =>
                  createElement(
                    IconButton,
                    Object.assign({}, tooltipProps, {
                      ref: leadingRef,
                      type: "button" as const,
                      appearance: "subtle" as const,
                      spacing: "compact" as const,
                      label: "Buka percakapan Gov-Agent",
                      icon: CommentIcon,
                      isTooltipDisabled: true,
                      onClick: (event: MouseEvent<HTMLButtonElement>) => {
                        openAgent(event.currentTarget);
                      },
                    }),
                  )
                }
              </Tooltip>
            }
          />
        </div>
      </div>
    </section>
  );
}
