"use client";

import Image from "next/image";
import {
  ArrowUp,
  Hand,
  MessageSquareText,
  Paperclip,
  X,
} from "lucide-react";
import {
  SERVICE_TOPICS,
  type ChatMessage,
  type TopicId,
} from "@/lib/gov-agent";
import { ServiceIcon } from "./icons";
import { useEffect, useRef, useState } from "react";

type GovAgentDialogProps = {
  messages: ChatMessage[];
  isTyping: boolean;
  onClose: () => void;
  onSend: (text: string, topicId?: TopicId) => void;
};

const FOCUSABLE =
  'button:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

export function GovAgentDialog({
  messages,
  isTyping,
  onClose,
  onSend,
}: GovAgentDialogProps) {
  const [draft, setDraft] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messageEndRef = useRef<HTMLDivElement>(null);
  const canSend = draft.trim().length > 0 && !isTyping;
  const hasConversation = messages.length > 0 || isTyping;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [onClose]);

  useEffect(() => {
    messageEndRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [messages, isTyping]);

  function submitDraft() {
    if (!canSend) return;
    onSend(draft);
    setDraft("");
  }

  function handleDialogKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const focusable = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [],
    );
    if (focusable.length === 0) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div
      className="gov-agent-backdrop"
      data-testid="gov-agent-backdrop"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="gov-agent-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="gov-agent-title"
        onKeyDown={handleDialogKeyDown}
      >
        <header className="gov-agent-dialog__header">
          <div className="gov-agent-brand">
            <span className="gov-agent-brand__icon">
              <MessageSquareText aria-hidden="true" size={22} />
            </span>
            <h2 id="gov-agent-title">Gov-Agent</h2>
            <span className="gov-agent-brand__beta">Beta</span>
          </div>
          <button
            className="icon-button icon-button--close"
            type="button"
            aria-label="Tutup Gov-Agent"
            onClick={onClose}
          >
            <X aria-hidden="true" size={24} />
          </button>
        </header>

        <div
          className={`gov-agent-dialog__body${
            hasConversation ? " gov-agent-dialog__body--conversation" : ""
          }`}
        >
          <div className="gov-agent-dialog__intro">
            <section className="gov-agent-welcome" aria-labelledby="welcome-title">
              <div className="gov-agent-welcome__copy">
                <h3 id="welcome-title">
                  Halo! <Hand className="wave-icon" aria-hidden="true" />
                </h3>
                <p>
                  Saya <strong>Gov-Agent</strong>, asisten layanan publik Kabupaten
                  Bojonegoro.
                </p>
                <p>
                  Saya siap membantu Anda mendapatkan informasi, layanan, dan solusi
                  terbaik dengan cepat dan mudah.
                </p>
              </div>
              <div className="gov-agent-welcome__mascot-viewport">
                <Image
                  className="gov-agent-welcome__mascot"
                  src="/images/gov-agent-mascot.png"
                  alt="Mascot Gov-Agent melambaikan tangan"
                  width={1254}
                  height={1254}
                  priority
                />
              </div>
            </section>

            <section className="gov-agent-topics" aria-labelledby="topic-title">
              <h3 id="topic-title">Coba tanyakan tentang:</h3>
              <div className="gov-agent-topics__grid">
                {SERVICE_TOPICS.map((topic) => (
                  <button
                    key={topic.id}
                    type="button"
                    className="topic-card"
                    disabled={isTyping}
                    aria-label={`${topic.title}: ${topic.description}`}
                    onClick={() => onSend(topic.prompt, topic.id)}
                  >
                    <span className={`topic-card__icon topic-card__icon--${topic.tone}`}>
                      <ServiceIcon icon={topic.icon} />
                    </span>
                    <span className="topic-card__copy">
                      <strong>{topic.title}</strong>
                      <small>{topic.description}</small>
                    </span>
                    <span aria-hidden="true" className="topic-card__arrow">›</span>
                  </button>
                ))}
              </div>
            </section>
          </div>

          {hasConversation ? (
            <section className="conversation" aria-label="Percakapan">
              <div className="conversation__messages" aria-live="polite">
                {messages.map((message) => (
                  <p
                    key={message.id}
                    className={`message message--${message.role}`}
                  >
                    {message.text}
                  </p>
                ))}
                {isTyping ? (
                  <p className="message message--typing">
                    Gov-Agent sedang menyiapkan jawaban…
                  </p>
                ) : null}
                <div ref={messageEndRef} />
              </div>
            </section>
          ) : null}

          <form
            className="gov-agent-composer"
            onSubmit={(event) => {
              event.preventDefault();
              submitDraft();
            }}
          >
            <div className="gov-agent-composer__field">
              <textarea
                ref={inputRef}
                value={draft}
                rows={1}
                maxLength={500}
                placeholder="Ketik pertanyaan Anda di sini…"
                aria-label="Ketik pertanyaan Anda"
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    submitDraft();
                  }
                }}
              />
              <button
                className="icon-button gov-agent-composer__attachment"
                type="button"
                aria-label="Lampirkan berkas (prototipe)"
              >
                <Paperclip aria-hidden="true" size={21} />
              </button>
              <span className="gov-agent-composer__count">
                {draft.length}/500
              </span>
            </div>
            <button
              className="gov-agent-composer__send"
              type="submit"
              aria-label="Kirim pesan"
              disabled={!canSend}
            >
              <ArrowUp aria-hidden="true" size={22} />
            </button>
          </form>
        </div>

      </div>
    </div>
  );
}
