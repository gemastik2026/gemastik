"use client";

import Image from "next/image";
import { ArrowUp, ClipboardList, Hand, MessageSquareText, Paperclip, Plus, X } from "lucide-react";
import { SERVICE_TOPICS } from "@/lib/gov-agent-topics";
import { useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ATTACHMENT_ACCEPT } from "./attachment-accept";
import { Message } from "./message";
import { AttachmentList } from "./attachment-list";
import { MessageAttachment } from "./message-attachment";
import {
  isAttachmentBlockingSend,
  readyAttachmentIds as getReadyAttachmentIds,
} from "./attachment-readiness";
import { ServiceIcon } from "@/components/icons";
import type {
  ConversationMessage,
  PromptDescriptor,
  ServiceOfferMessage,
} from "@/lib/gov-agent/contracts";
import { ReviewCard, ServiceOfferCard } from "./review-card";
import type { GovAgentClientState } from "./reducer";
import type { ClientAttachment } from "./types";
import { FormPanel } from "./form-panel";
import { ReadAppFrame } from "./read-app-frame";
import type { FormRuntime } from "./use-form-draft";
import { t } from "@/lib/i18n";

type GovAgentDialogProps = {
  state: GovAgentClientState;
  form: FormRuntime;
  startInConversation?: boolean | undefined;
  onClose: () => void;
  onSend: (text: string, attachmentIds?: string[]) => void;
  onRetry?: (() => void) | undefined;
  onReload?: (() => void) | undefined;
  onNewConversation?: (() => void) | undefined;
  attachments?: ClientAttachment[] | undefined;
  onAddAttachments?: ((files: File[]) => void) | undefined;
  onCancelAttachment?: ((clientId: string) => void) | undefined;
  onDeleteAttachment?: ((clientId: string) => void) | undefined;
  onRetryAttachment?: ((clientId: string) => void) | undefined;
  onCancelReview?: ((operationId: string) => void) | undefined;
  onDecidePrompt?: ((prompt: PromptDescriptor, accepted: boolean) => void) | undefined;
  onSaveAppField: (fieldKey: string, value: string) => Promise<boolean>;
  onAppContext: (text: string) => void;
  onClearFormFocus: () => void;
};

const FOCUSABLE =
  'button:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

function isServiceOfferMessage(message: ConversationMessage): message is ServiceOfferMessage {
  return "kind" in message;
}

function isReviewPrompt(
  prompt: PromptDescriptor,
): prompt is Extract<
  PromptDescriptor,
  { kind: "review" | "review_consent" | "confirmation" | "service_offer" }
> {
  return (
    prompt.kind === "review_consent" ||
    prompt.kind === "review" ||
    prompt.kind === "confirmation" ||
    prompt.kind === "service_offer"
  );
}

function toolStatusLabel(tool: string, status: string) {
  const readableTool = tool.split(".").at(-1)?.replace(/_/g, " ") ?? tool;
  const action =
    status === "started"
      ? "Menghubungi"
      : status === "succeeded"
        ? "Data diterima dari"
        : status === "unknown"
          ? "Status belum pasti dari"
          : "Gagal menghubungi";
  return `${action} ${readableTool}`;
}

function readableFieldKey(fieldKey: string): string {
  return fieldKey.replace(/_/g, " ").replace(/^[a-z]/, (character) => character.toUpperCase());
}

function promptToChatMessage(prompt: PromptDescriptor): string {
  if (prompt.kind === "review_consent") {
    const attachmentSummary = prompt.attachments?.length
      ? [
          "Lampiran yang disiapkan:",
          ...prompt.attachments.map(
            (attachment) =>
              `- ${attachment.displayName} untuk ${readableFieldKey(attachment.fieldKey)}`,
          ),
        ].join("\n")
      : null;
    return [
      "Berikut ringkasan data pengajuan:",
      prompt.fields.map((field) => `- ${field.label}: ${field.value}`).join("\n"),
      ...(attachmentSummary ? [attachmentSummary] : []),
      'Balas "ya" jika sudah benar untuk menyetujui dan langsung mengirim data. Balas "tidak" untuk membatalkan.',
    ].join("\n\n");
  }

  if (prompt.kind === "consent") {
    return [
      `Saya sudah menyiapkan data untuk ${prompt.purpose}.`,
      `Sebelum dikirim, mohon persetujuan Anda untuk data: ${prompt.fields.map(readableFieldKey).join(", ")}.`,
      'Balas "ya" untuk melanjutkan atau "tidak" untuk membatalkan.',
    ].join("\n\n");
  }

  if (prompt.kind === "review") {
    const attachmentSummary = prompt.attachments?.length
      ? [
          "Lampiran yang disiapkan:",
          ...prompt.attachments.map(
            (attachment) =>
              `- ${attachment.displayName} untuk ${readableFieldKey(attachment.fieldKey)}`,
          ),
        ].join("\n")
      : null;
    return [
      "Berikut ringkasan data pengajuan:",
      prompt.fields.map((field) => `- ${field.label}: ${field.value}`).join("\n"),
      ...(attachmentSummary ? [attachmentSummary] : []),
      'Balas "ya" jika sudah benar. Jika ada yang perlu diubah, sebutkan fieldnya; balas "tidak" untuk membatalkan.',
    ].join("\n\n");
  }

  if (prompt.kind === "confirmation") {
    return [
      prompt.summary,
      'Balas "ya" untuk mengirim ke sistem instansi atau "tidak" untuk membatalkan.',
    ].join("\n\n");
  }

  if (prompt.kind === "service_offer") {
    return `Tawaran layanan ${prompt.serviceName} dari ${prompt.institution} menunggu keputusan Anda.`;
  }

  return `Saya perlu meneruskan percakapan ini ke petugas: ${prompt.reason}`;
}

export function GovAgentDialog({
  state,
  form,
  startInConversation = false,
  onClose,
  onSend,
  onRetry,
  onReload,
  onNewConversation,
  attachments = [],
  onAddAttachments,
  onCancelAttachment,
  onDeleteAttachment,
  onRetryAttachment,
  onCancelReview,
  onDecidePrompt,
  onSaveAppField,
  onAppContext,
}: GovAgentDialogProps) {
  const [newConvOpen, setNewConvOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [view, setView] = useState<"chat" | "form">("chat");
  const [failedDraftId, setFailedDraftId] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messageEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { conversation, draftAssistant, status, error } = state;
  const conversationPrompt = conversation?.prompt ?? null;
  const isStreaming = status === "streaming";
  const hasConversation =
    (startInConversation && !conversation) ||
    (conversation?.messages.length ?? 0) > 0 ||
    Boolean(conversation?.prompt) ||
    isStreaming;
  const latestToolStatus = Object.entries(state.toolStatuses).at(-1);
  const offerCardIds = new Set(
    (conversation?.messages ?? [])
      .filter((message): message is ServiceOfferMessage => "kind" in message)
      .map((message) => message.id),
  );
  const promptCardAlreadyRendered =
    conversationPrompt?.kind === "service_offer" && offerCardIds.has(conversationPrompt.offerId);
  const readyAttachmentIds = getReadyAttachmentIds(attachments);
  const hasBlockingAttachment = attachments.some(isAttachmentBlockingSend);
  const hasReadyAttachment = readyAttachmentIds.length > 0;
  const canSend =
    (draft.trim().length > 0 || hasReadyAttachment) &&
    state.status !== "streaming" &&
    !hasBlockingAttachment;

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
    return () => {
      document.removeEventListener("keydown", handleEscape);
    };
  }, [onClose]);

  useEffect(() => {
    messageEndRef.current?.scrollIntoView({ block: "nearest" });
  }, [conversation?.messages, draftAssistant, isStreaming]);

  const appFailed = failedDraftId !== null && failedDraftId === form.view?.draftId;
  const hasForm =
    form.status === "ready" && Boolean(form.view?.definition.uiResource) && !appFailed;
  const readApp = conversation?.mcpApp ?? null;
  const hasPanel = hasForm || Boolean(readApp);
  const effectiveView = hasPanel ? view : "chat";
  const panelLabel = hasForm ? "Formulir" : "Status";

  function handleFilePick(event: React.ChangeEvent<HTMLInputElement>) {
    const files = event.target.files;
    if (files && files.length > 0 && onAddAttachments) {
      onAddAttachments(Array.from(files));
    }
    event.target.value = "";
  }

  function handleDrop(event: React.DragEvent<HTMLElement>) {
    event.preventDefault();
    const files = event.dataTransfer.files;
    if (files.length > 0 && onAddAttachments) {
      onAddAttachments(Array.from(files));
    }
  }

  function handlePaste(event: React.ClipboardEvent<HTMLElement>) {
    if (!onAddAttachments) return;
    const clipboardFiles: File[] = [];
    if (event.clipboardData.files.length > 0) {
      clipboardFiles.push(...Array.from(event.clipboardData.files));
    } else if (event.clipboardData.items.length > 0) {
      for (const item of Array.from(event.clipboardData.items)) {
        if (item.kind === "file") {
          const file = item.getAsFile();
          if (file) clipboardFiles.push(file);
        }
      }
    }
    if (clipboardFiles.length > 0) {
      event.preventDefault();
      onAddAttachments(clipboardFiles);
    }
  }

  function submitDraft() {
    if (!canSend) return;
    const message =
      draft.trim() ||
      (hasReadyAttachment ? "Berikan ringkasan singkat dari lampiran yang dikirim." : "");
    if (!message) return;
    onSend(message, readyAttachmentIds);
    setDraft("");
  }

  function handleDialogKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    if (focusable.length === 0) return;

    const first = focusable[0];
    if (!first) throw new Error("Missing first");
    const last = focusable[focusable.length - 1];
    if (!last) throw new Error("Missing last");
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function handleNewConversation() {
    if (!hasConversation) {
      onNewConversation?.();
    } else {
      setNewConvOpen(true);
    }
  }

  const isVersionConflict = error?.code === "VERSION_CONFLICT";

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
          {conversation ? (
            <span
              data-testid="conversation-id"
              data-value={conversation.conversationId}
              style={{ display: "none" }}
            />
          ) : null}
          <div className="gov-agent-brand">
            <span className="gov-agent-brand__icon">
              <MessageSquareText aria-hidden="true" size={22} />
            </span>
            <h2 id="gov-agent-title">{t("ui.gov-agent.c438b37b")}</h2>
          </div>
          {conversation?.activeService ? (
            <span className="gov-agent-brand__service" data-testid="active-service">
              <span className="gov-agent-brand__service-dot" aria-hidden="true" />
              <span className="gov-agent-brand__service-text">
                <span className="gov-agent-brand__service-name">
                  {conversation.activeService.name}
                </span>{" "}
                <span className="gov-agent-brand__service-separator" aria-hidden="true">
                  ·
                </span>{" "}
                <span className="gov-agent-brand__service-institution">
                  {conversation.activeService.institution}
                </span>
              </span>
            </span>
          ) : null}
          <div className="gov-agent-dialog__header-actions">
            <button
              className="icon-button"
              type="button"
              aria-label="Buat chat baru"
              onClick={handleNewConversation}
            >
              <Plus aria-hidden="true" size={22} />
            </button>
            <button
              className="icon-button icon-button--close"
              type="button"
              aria-label="Tutup Gov-Agent"
              onClick={onClose}
            >
              <X aria-hidden="true" size={24} />
            </button>
          </div>
        </header>

        <AlertDialog open={newConvOpen} onOpenChange={setNewConvOpen}>
          <AlertDialogContent className="gov-agent-confirmation z-[110] w-[calc(100vw-32px)] max-w-[440px] gap-0 rounded-[20px] p-0 ring-0">
            <AlertDialogHeader className="gov-agent-confirmation__header">
              <AlertDialogTitle className="gov-agent-confirmation__title">
                {t("ui.percakapan-baru.1b28f489")}
              </AlertDialogTitle>
              <AlertDialogDescription className="gov-agent-confirmation__description">
                {t("ui.anda-akan-menghapus-pesan-yang-s.f9f21930")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="gov-agent-confirmation__footer">
              <AlertDialogCancel className="gov-agent-confirmation__cancel">
                {t("ui.batal.1433539c")}
              </AlertDialogCancel>
              <AlertDialogAction
                className="gov-agent-confirmation__action"
                onClick={() => {
                  setNewConvOpen(false);
                  onNewConversation?.();
                }}
              >
                {t("ui.hapus-dan-mulai-baru.6dad22fd")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {hasPanel ? (
          <nav className="gov-agent-tabs" role="tablist" aria-label="Tampilan Gov-Agent">
            <button
              type="button"
              role="tab"
              id="gov-agent-tab-chat"
              aria-selected={effectiveView === "chat"}
              aria-controls="gov-agent-panel-chat"
              className={`gov-agent-tabs__button${effectiveView === "chat" ? " is-active" : ""}`}
              onClick={() => {
                setView("chat");
              }}
            >
              <MessageSquareText size={16} aria-hidden="true" /> Chat
            </button>
            <button
              type="button"
              role="tab"
              id="gov-agent-tab-form"
              aria-selected={effectiveView === "form"}
              aria-controls="gov-agent-panel-form"
              className={`gov-agent-tabs__button${effectiveView === "form" ? " is-active" : ""}`}
              disabled={hasForm ? form.status !== "ready" : !readApp}
              onClick={() => {
                setView("form");
              }}
            >
              <ClipboardList size={16} aria-hidden="true" /> {panelLabel}
            </button>
          </nav>
        ) : null}

        <div className="gov-agent-dialog__panels">
          <div
            id="gov-agent-panel-chat"
            role="tabpanel"
            aria-labelledby="gov-agent-tab-chat"
            className={`gov-agent-dialog__chat-panel${effectiveView === "chat" ? " is-active" : ""}${
              hasPanel ? "" : " gov-agent-dialog__chat-panel--full"
            }`}
          >
            <div
              className={`gov-agent-dialog__body${
                hasConversation ? " gov-agent-dialog__body--conversation" : ""
              }`}
            >
              {!hasConversation ? (
                <div className="gov-agent-dialog__intro">
                  <section className="gov-agent-welcome" aria-labelledby="welcome-title">
                    <div className="gov-agent-welcome__copy">
                      <h3 id="welcome-title">
                        {t("ui.halo.9a5d49f9")}
                        <Hand className="wave-icon" aria-hidden="true" />
                      </h3>
                      <p>
                        {t("ui.saya.9381256e")}
                        <strong>{t("ui.gov-agent.c438b37b")}</strong>, asisten layanan publik
                        Kabupaten Bojonegoro.
                      </p>
                      <p>{t("ui.saya-siap-membantu-anda-mendapat.18c834b8")}</p>
                    </div>
                    <div className="gov-agent-welcome__mascot-viewport">
                      <Image
                        className="gov-agent-welcome__mascot"
                        src="/images/gov-agent-mascot.png"
                        alt="Mascot Gov-Agent melambaikan tangan"
                        width={1254}
                        height={1254}
                        preload
                      />
                    </div>
                  </section>

                  <section className="gov-agent-topics" aria-labelledby="topic-title">
                    <h3 id="topic-title">{t("ui.coba-tanyakan-tentang.0dbceb27")}</h3>
                    <div className="gov-agent-topics__grid">
                      {SERVICE_TOPICS.map((topic) => (
                        <button
                          key={topic.id}
                          type="button"
                          className="topic-card"
                          disabled={isStreaming}
                          aria-label={`${topic.title}: ${topic.description}`}
                          onClick={() => {
                            onSend(topic.prompt);
                          }}
                        >
                          <span className={`topic-card__icon topic-card__icon--${topic.tone}`}>
                            <ServiceIcon icon={topic.icon} />
                          </span>
                          <span className="topic-card__copy">
                            <strong>{topic.title}</strong>
                            <small>{topic.description}</small>
                          </span>
                          <span aria-hidden="true" className="topic-card__arrow">
                            ›
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                </div>
              ) : null}

              {hasConversation ? (
                <section className="conversation" aria-label="Percakapan">
                  <div className="conversation__messages" aria-live="polite">
                    {conversation?.messages.map((msg: ConversationMessage) => (
                      <div key={msg.id}>
                        {isServiceOfferMessage(msg) ? (
                          <ServiceOfferCard
                            offer={msg}
                            prompt={
                              conversationPrompt?.kind === "service_offer"
                                ? conversationPrompt
                                : null
                            }
                            activity={state.offerActivity[msg.id] ?? null}
                            disabled={isStreaming && !state.offerActivity[msg.id]}
                            onDecision={(accepted) => {
                              if (
                                conversationPrompt?.kind === "service_offer" &&
                                conversationPrompt.offerId === msg.id
                              ) {
                                onDecidePrompt?.(conversationPrompt, accepted);
                              }
                            }}
                            onCheckAgain={onReload}
                            onReload={onReload}
                          />
                        ) : msg.role === "user" ? (
                          <div className="message message--user" data-testid="user-message">
                            {msg.attachments.map((attachment) => (
                              <MessageAttachment key={attachment.id} attachment={attachment} />
                            ))}
                            <p>{msg.content}</p>
                          </div>
                        ) : (
                          <Message message={msg} error={null} />
                        )}
                      </div>
                    ))}
                    {conversationPrompt && !promptCardAlreadyRendered && (
                      <div data-testid="workflow-prompt">
                        {isReviewPrompt(conversationPrompt) ? (
                          <ReviewCard
                            prompt={conversationPrompt}
                            disabled={isStreaming}
                            onDecision={(accepted) =>
                              onDecidePrompt?.(conversationPrompt, accepted)
                            }
                            onCancel={() => {
                              if (
                                "operationId" in conversationPrompt &&
                                conversationPrompt.operationId
                              ) {
                                onCancelReview?.(conversationPrompt.operationId);
                              }
                            }}
                            onEdit={() => inputRef.current?.focus()}
                          />
                        ) : (
                          <Message
                            message={{
                              id: "workflow-prompt",
                              role: "assistant",
                              content: promptToChatMessage(conversationPrompt),
                              status: "committed",
                              citations: [],
                              attachments: [],
                            }}
                            error={null}
                          />
                        )}
                      </div>
                    )}
                    {draftAssistant && (
                      <div key="draft">
                        <Message
                          message={{
                            id: "draft",
                            role: "assistant",
                            content: draftAssistant.content,
                            status: "committed",
                            citations: draftAssistant.citations,
                            attachments: [],
                          }}
                          error={null}
                        />
                      </div>
                    )}
                    {isStreaming && latestToolStatus && (
                      <p
                        className={`message message--tool message--tool-${latestToolStatus[1]}`}
                        data-testid="tool-status"
                        role="status"
                      >
                        <span className="message__tool-dot" aria-hidden="true" />
                        {toolStatusLabel(latestToolStatus[0], latestToolStatus[1])}
                      </p>
                    )}
                    {isStreaming && !draftAssistant?.content && (
                      <p className="message message--typing" data-testid="typing-indicator">
                        {t("ui.gov-agent-sedang-menyiapkan-jawa.fdf3eec8")}
                      </p>
                    )}
                    {error && (
                      <div className="turn-error" data-testid="turn-error">
                        <Message
                          message={{
                            id: "error",
                            role: "assistant",
                            content: "",
                            status: "failed",
                            citations: [],
                            attachments: [],
                          }}
                          error={error}
                          onRetry={isVersionConflict ? undefined : onRetry}
                        />
                        {isVersionConflict && onReload && (
                          <button
                            className="prompt__retry"
                            type="button"
                            aria-label="Muat ulang"
                            onClick={onReload}
                          >
                            <span>{t("ui.muat-ulang.bdd3880c")}</span>
                          </button>
                        )}
                      </div>
                    )}
                    <div ref={messageEndRef} />
                  </div>
                </section>
              ) : null}
            </div>

            {appFailed ? (
              <p className="form-panel__muted" role="status">
                {t("ui.formulir-sedang-tidak-tersedia-a.461d1a29")}{" "}
                <button
                  type="button"
                  onClick={() => {
                    void form.refresh();
                    setFailedDraftId(null);
                  }}
                >
                  {t("ui.coba-lagi.3a4d28a1")}
                </button>
              </p>
            ) : null}
            <form
              className="gov-agent-composer"
              onDragOver={(event) => {
                event.preventDefault();
              }}
              onDrop={handleDrop}
              onPaste={handlePaste}
              onSubmit={(event) => {
                event.preventDefault();
                submitDraft();
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={ATTACHMENT_ACCEPT}
                className="gov-agent-composer__file-input"
                onChange={handleFilePick}
                aria-hidden="true"
                tabIndex={-1}
              />
              <div className="gov-agent-composer__field">
                <AttachmentList
                  attachments={attachments}
                  onCancel={onCancelAttachment ?? (() => {})}
                  onDelete={onDeleteAttachment ?? (() => {})}
                  onRetry={onRetryAttachment ?? (() => {})}
                />
                <textarea
                  ref={inputRef}
                  value={draft}
                  rows={1}
                  maxLength={500}
                  placeholder="Ketik pertanyaan Anda di sini…"
                  aria-label="Ketik pertanyaan Anda"
                  onChange={(event) => {
                    setDraft(event.target.value);
                  }}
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
                  aria-label="Lampirkan berkas"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Paperclip aria-hidden="true" size={21} />
                </button>
                <span className="gov-agent-composer__count">{draft.length}/500</span>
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
          {hasPanel ? (
            <div
              id="gov-agent-panel-form"
              role="tabpanel"
              aria-labelledby="gov-agent-tab-form"
              className={`gov-agent-dialog__form-panel${effectiveView === "form" ? " is-active" : ""}`}
            >
              {hasForm && form.status === "ready" ? (
                <FormPanel
                  form={form}
                  conversationId={conversation?.conversationId ?? ""}
                  active={effectiveView === "form"}
                  onSaveAppField={onSaveAppField}
                  onAppContext={onAppContext}
                  onShowChat={() => {
                    setView("chat");
                  }}
                  onAppUnavailable={() => {
                    setFailedDraftId(form.view?.draftId ?? null);
                    setView("chat");
                  }}
                />
              ) : readApp ? (
                <section className="form-panel form-panel--read-app" aria-label={readApp.title}>
                  <ReadAppFrame
                    conversationId={conversation?.conversationId ?? ""}
                    app={readApp}
                    onFallback={() => {
                      setView("chat");
                    }}
                  />
                </section>
              ) : (
                <section className="form-panel form-panel--state" aria-label="Formulir">
                  <p>
                    {form.status === "loading"
                      ? "Menyiapkan formulir…"
                      : "Formulir belum tersedia untuk layanan ini. Lanjutkan melalui chat."}
                  </p>
                  <button
                    type="button"
                    className="form-panel__link"
                    onClick={() => {
                      setView("chat");
                    }}
                  >
                    {t("ui.kembali-ke-chat.2bb62b89")}
                  </button>
                </section>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
