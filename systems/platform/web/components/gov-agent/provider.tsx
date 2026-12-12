"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  type RefObject,
  type ReactNode,
} from "react";
import type {
  ConversationAttachmentSummary,
  PromptDescriptor,
  TurnInput,
} from "@/lib/gov-agent/contracts";
import type { PendingTurn } from "@/lib/gov-agent/errors";
import type { ClientAttachment } from "./types";
import { govAgentReducer, INITIAL_STATE, type GovAgentClientState } from "./reducer";
import {
  buildRetryPendingTurn,
  createConversation,
  reloadConversation,
  sendTurn,
  startNewConversation,
} from "./client";
import { GovAgentDialog } from "./dialog";
import {
  createUploadIntent,
  uploadFile,
  finalizeUpload,
  deleteAttachment,
  retryAttachmentProcessing,
  waitUntilContextSettled,
} from "./attachment-client";
import { toConversationAttachmentSummary } from "./attachment-readiness";
import { useFormDraft, type FormRuntime } from "./use-form-draft";

type GovAgentContextValue = {
  state: GovAgentClientState;
  form: FormRuntime;
  sendMessage: (text: string, attachmentIds?: string[]) => void;
  close: () => void;
  newConversation: () => void;
  addAttachments: (files: File[]) => void;
  cancelAttachment: (clientId: string) => void;
  removeAttachment: (clientId: string) => void;
  retryAttachment: (clientId: string) => void;
  cancelReview: (operationId: string) => void;
  decidePrompt: (prompt: PromptDescriptor, accepted: boolean) => void;
  endService: () => void;
};

const GovAgentContext = createContext<GovAgentContextValue | null>(null);

export function useGovAgent() {
  const ctx = useContext(GovAgentContext);
  if (!ctx) throw new Error("useGovAgent must be used within GovAgentProvider");
  return ctx;
}

type GovAgentProviderProps = {
  children: ReactNode;
  isOpen: boolean;
  onClose: () => void;
  startInConversation?: boolean;
  heroQueueRef?: RefObject<string | null>;
  heroFilesQueueRef?: RefObject<File[] | null>;
  onHeroMessageSent?: () => void;
};

export function GovAgentProvider({
  children,
  isOpen,
  onClose,
  startInConversation = false,
  heroQueueRef,
  heroFilesQueueRef,
  onHeroMessageSent,
}: GovAgentProviderProps) {
  const [state, dispatch] = useReducer(govAgentReducer, INITIAL_STATE);

  const conversationIdRef = useRef<string | null>(null);
  const versionRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const lastPendingTurnRef = useRef<PendingTurn | null>(null);
  const lastErrorCodeRef = useRef<string | undefined>(undefined);
  const conversationRequestRef = useRef(0);
  const dispatchRef = useRef(dispatch);
  const attachmentsCountRef = useRef(0);
  const connectionFailedRef = useRef(false);
  const formServiceRef = useRef<string | null>(null);
  const appContextRef = useRef("");

  const getConversationId = useCallback(() => conversationIdRef.current, []);
  const form = useFormDraft({
    getConversationId,
    onSubmitted: () => {
      dispatch({ type: "form_focus_clear" });
      void reloadConversationRef.current();
    },
  });

  useEffect(() => {
    dispatchRef.current = dispatch;
    conversationIdRef.current = state.conversation?.conversationId ?? null;
    versionRef.current = state.conversation?.version ?? 0;
    lastErrorCodeRef.current = state.error?.code;
    attachmentsCountRef.current = state.attachments.length;
  }, [
    dispatch,
    state.conversation?.conversationId,
    state.conversation?.version,
    state.error?.code,
    state.attachments.length,
  ]);

  const doReloadConversation = useCallback(async () => {
    const convId = conversationIdRef.current;
    if (!convId) return;
    dispatch({ type: "reloading" });
    await reloadConversation(convId, dispatch);
    await form.refresh();
  }, [form]);
  const reloadConversationRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    reloadConversationRef.current = doReloadConversation;
  }, [doReloadConversation]);

  const doSend = useCallback(
    async (
      input: TurnInput,
      optimisticType?: string,
      optimisticAttachments: ConversationAttachmentSummary[] = [],
    ) => {
      const convId = conversationIdRef.current;
      const ver = versionRef.current;
      if (!convId) return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const pending: PendingTurn = {
        expectedVersion: ver,
        idempotencyKey: crypto.randomUUID(),
        input,
      };
      lastPendingTurnRef.current = pending;
      dispatch({ type: "pending_turn_stored", pending });

      if (optimisticType) {
        dispatch({
          type: optimisticType as never,
          ...("text" in input ? { text: input.text } : {}),
          ...("accepted" in input ? { accepted: input.accepted } : {}),
          ...("label" in input ? { label: input.label } : {}),
        });
      }

      if (input.type === "message") {
        dispatch({
          type: "message_sent",
          text: input.text,
          attachments: optimisticAttachments,
        });
      } else if (input.type === "consent") {
        dispatch({ type: "consent_sent", accepted: input.accepted });
      } else if (input.type === "review") {
        dispatch({ type: "review_sent", accepted: input.accepted });
      } else if (input.type === "cancel") {
        dispatch({ type: "cancel_sent" });
      } else if (input.type === "service_selection") {
        dispatch({ type: "confirm_sent", accepted: input.accepted });
      } else if (input.type === "end_service") {
        dispatch({ type: "confirm_sent", accepted: true });
      } else if (input.type === "form_assist") {
        dispatch({ type: "confirm_sent", accepted: true });
      } else {
        dispatch({ type: "confirm_sent", accepted: input.accepted });
      }

      const result = await sendTurn(convId, pending, dispatch, controller.signal);

      if (abortRef.current === controller) {
        abortRef.current = null;
      }

      if (result === "done") {
        lastPendingTurnRef.current = null;
        dispatch({ type: "pending_turn_cleared" });
        await reloadConversationRef.current();
      } else if (result === "reload") {
        await reloadConversationRef.current();
      }
    },
    [],
  );

  const addAttachments = useCallback((files: File[]) => {
    const convId = conversationIdRef.current;
    if (!convId || files.length === 0) return;

    const MAX_ATTACHMENTS = 10;
    const MAX_FILE_BYTES = 50 * 1024 * 1024;
    const remaining = Math.max(0, MAX_ATTACHMENTS - attachmentsCountRef.current);
    const acceptedFiles = files.slice(0, remaining);
    if (acceptedFiles.length === 0) return;
    attachmentsCountRef.current += acceptedFiles.length;

    void (async () => {
      for (const file of acceptedFiles) {
        const clientId = crypto.randomUUID();
        const idempotencyKey = crypto.randomUUID();

        const attachment: ClientAttachment = {
          clientId,
          file,
          uploadStatus: "pending",
          contextStatus: "pending",
          progress: 0,
          attachmentId: null,
          uploadUrl: null,
          idempotencyKey,
          error: null,
        };

        dispatch({ type: "attachment_added", attachment });

        if (file.size > MAX_FILE_BYTES) {
          dispatch({
            type: "attachment_failed",
            clientId,
            error: "Ukuran file melebihi batas 50 MiB",
          });
          continue;
        }

        try {
          dispatch({ type: "attachment_upload_progress", clientId, progress: 0 });

          const { attachmentId, uploadUrl } = await createUploadIntent(
            convId,
            file,
            idempotencyKey,
          );

          dispatch({
            type: "attachment_uploaded",
            clientId,
            attachmentId,
            uploadUrl,
          });

          await uploadFile(uploadUrl, file, (pct) => {
            dispatch({ type: "attachment_upload_progress", clientId, progress: pct });
          });

          dispatch({ type: "attachment_upload_progress", clientId, progress: 100 });

          const status = await finalizeUpload(convId, attachmentId, idempotencyKey);

          dispatch({ type: "attachment_finalized", clientId });
          dispatch({
            type: "attachment_context_updated",
            clientId,
            contextStatus: status.contextState,
          });

          if (status.contextState === "pending") {
            void waitUntilContextSettled(convId, attachmentId)
              .then((settled) => {
                dispatch({
                  type: "attachment_context_updated",
                  clientId,
                  contextStatus: settled.contextState,
                });
              })
              .catch(() => {
                dispatch({ type: "attachment_context_updated", clientId, contextStatus: "failed" });
              });
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") {
            dispatch({ type: "attachment_removed", clientId });
          } else {
            const message = err instanceof Error ? err.message : "UNKNOWN_ERROR";
            dispatch({ type: "attachment_failed", clientId, error: message });
          }
        }
      }
    })();
  }, []);

  const flushHeroAttachments = useCallback(() => {
    if (!conversationIdRef.current || !heroFilesQueueRef?.current) return;
    const files = heroFilesQueueRef.current;
    // Consume the queue before starting uploads so a selection is processed once.
    heroFilesQueueRef.current = null;
    addAttachments(files);
  }, [addAttachments, heroFilesQueueRef]);

  const flushHeroMessage = useCallback(() => {
    if (!conversationIdRef.current || !heroQueueRef?.current) return;
    const text = heroQueueRef.current;
    heroQueueRef.current = null;
    const trimmed = text.trim();
    if (trimmed) {
      void doSend({ type: "message", text: trimmed, attachmentIds: [] });
    }
    onHeroMessageSent?.();
  }, [doSend, heroQueueRef, onHeroMessageSent]);

  useEffect(() => {
    if (!isOpen) return;
    const cancellation = { cancelled: false };
    const attempt = { connected: false };
    const requestId = ++conversationRequestRef.current;

    void (async () => {
      try {
        await createConversation((action) => {
          if (cancellation.cancelled || requestId !== conversationRequestRef.current) return;
          if (action.type === "connected") {
            attempt.connected = true;
            connectionFailedRef.current = false;
            // A hero message is queued while this request is in flight. Keep the
            // connection details in refs before its follow-up send, rather than
            // waiting for React to commit the state update.
            conversationIdRef.current = action.conversation.conversationId;
            versionRef.current = action.conversation.version;
          } else if (action.type === "error") {
            connectionFailedRef.current = true;
          }
          dispatch(action);
        });
      } catch {
        if (cancellation.cancelled || requestId !== conversationRequestRef.current) return;
        connectionFailedRef.current = true;
        dispatch({ type: "error", code: "NETWORK_ERROR", retryable: true });
      }

      if (
        !attempt.connected ||
        cancellation.cancelled ||
        requestId !== conversationRequestRef.current
      ) {
        return;
      }
      flushHeroAttachments();
      flushHeroMessage();
    })();

    return () => {
      cancellation.cancelled = true;
    };
  }, [isOpen, flushHeroAttachments, flushHeroMessage]);

  useEffect(() => {
    if (!isOpen) return;
    const active = state.conversation?.activeService;
    const serviceId = active
      ? `${state.conversation?.conversationId ?? ""}:${active.skillId}:${String(active.activationVersion)}`
      : null;
    if (!serviceId) {
      if (formServiceRef.current !== null) {
        formServiceRef.current = null;
        form.reset();
        appContextRef.current = "";
        dispatch({ type: "form_focus_clear" });
      }
      return;
    }
    if (formServiceRef.current === serviceId) return;
    if (formServiceRef.current !== null) {
      form.reset();
      appContextRef.current = "";
      dispatch({ type: "form_focus_clear" });
    }
    formServiceRef.current = serviceId;
    void form.open();
  }, [isOpen, state.conversation?.conversationId, state.conversation?.activeService, form]);

  useEffect(() => {
    if (!isOpen) {
      abortRef.current?.abort();
      abortRef.current = null;
    }
  }, [isOpen]);

  const retryLastTurn = useCallback(async () => {
    const originalPending = lastPendingTurnRef.current;
    const convId = conversationIdRef.current;
    if (!originalPending || !convId) return;

    const pending = buildRetryPendingTurn(
      originalPending,
      lastErrorCodeRef.current,
      versionRef.current,
    );
    lastPendingTurnRef.current = pending;
    if (pending !== originalPending) {
      dispatch({ type: "pending_turn_stored", pending });
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const result = await sendTurn(convId, pending, dispatch, controller.signal);

    if (abortRef.current === controller) {
      abortRef.current = null;
    }

    if (result === "done") {
      lastPendingTurnRef.current = null;
      dispatch({ type: "pending_turn_cleared" });
      await doReloadConversation();
    } else if (result === "reload") {
      await doReloadConversation();
    }
  }, [doReloadConversation]);

  const retryConnection = useCallback(async () => {
    const requestId = ++conversationRequestRef.current;
    const attempt = { connected: false };
    dispatch({ type: "reloading" });

    try {
      await createConversation((action) => {
        if (requestId !== conversationRequestRef.current) return;
        if (action.type === "connected") {
          attempt.connected = true;
          connectionFailedRef.current = false;
          conversationIdRef.current = action.conversation.conversationId;
          versionRef.current = action.conversation.version;
        } else if (action.type === "error") {
          connectionFailedRef.current = true;
        }
        dispatch(action);
      });
    } catch {
      if (requestId !== conversationRequestRef.current) return;
      connectionFailedRef.current = true;
      dispatch({ type: "error", code: "NETWORK_ERROR", retryable: true });
    }

    if (!attempt.connected || requestId !== conversationRequestRef.current) return;
    flushHeroAttachments();
    flushHeroMessage();
  }, [flushHeroAttachments, flushHeroMessage]);

  const handleRetry = useCallback(() => {
    if (connectionFailedRef.current || !conversationIdRef.current) {
      void retryConnection();
      return;
    }
    void retryLastTurn();
  }, [retryConnection, retryLastTurn]);

  const sendMessage = useCallback(
    (text: string, attachmentIds?: string[]) => {
      const hasAttachments = (attachmentIds?.length ?? 0) > 0;
      const trimmed =
        text.trim() ||
        (hasAttachments ? "Berikan ringkasan singkat dari lampiran yang dikirim." : "");
      if (!trimmed) return;

      const optimisticAttachments = (attachmentIds ?? [])
        .map((attachmentId) =>
          state.attachments.find((attachment) => attachment.attachmentId === attachmentId),
        )
        .map((attachment) => (attachment ? toConversationAttachmentSummary(attachment) : null))
        .filter((attachment): attachment is ConversationAttachmentSummary => attachment !== null);
      const formFocus = state.formFocus?.fieldKey;

      const input = {
        type: "message" as const,
        text: trimmed,
        attachmentIds: attachmentIds ?? [],
        ...(formFocus ? { formFocus } : {}),
        ...(appContextRef.current ? { appContext: appContextRef.current } : {}),
      };

      if (!form.view) {
        void doSend(input, undefined, optimisticAttachments);
        return;
      }

      void (async () => {
        await form.flush();
        await doSend(input, undefined, optimisticAttachments);
      })();
    },
    [doSend, form, state.attachments, state.formFocus],
  );

  const appModelContext = useCallback(
    (text: string) => {
      const fieldKey = text.trim().slice(0, 200);
      if (!form.view?.definition.fields.some((field) => field.path === fieldKey)) return;
      appContextRef.current = fieldKey;
    },
    [form.view],
  );

  const saveAppField = useCallback(
    async (fieldKey: string, value: string) => {
      const field = form.view?.definition.fields.find((entry) => entry.path === fieldKey);
      if (!field || field.readOnly) return false;
      form.setField(fieldKey, value);
      return form.flush();
    },
    [form],
  );

  const newConversation = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    conversationIdRef.current = null;
    versionRef.current = 0;
    lastPendingTurnRef.current = null;
    formServiceRef.current = null;
    form.reset();
    const requestId = ++conversationRequestRef.current;
    dispatch({ type: "reset" });

    void startNewConversation((action) => {
      if (requestId !== conversationRequestRef.current) return;
      if (action.type === "connected") {
        connectionFailedRef.current = false;
        conversationIdRef.current = action.conversation.conversationId;
        versionRef.current = action.conversation.version;
      } else if (action.type === "error") {
        connectionFailedRef.current = true;
      }
      dispatch(action);
    });
  }, [form]);

  const cancelAttachment = useCallback((clientId: string) => {
    dispatch({ type: "attachment_removed", clientId });
  }, []);

  const removeAttachmentAction = useCallback(
    (clientId: string) => {
      const convId = conversationIdRef.current;
      const att = state.attachments.find((a) => a.clientId === clientId);
      if (!att) return;

      dispatch({ type: "attachment_removed", clientId });

      const attachmentId = att.attachmentId;
      if (attachmentId && convId) {
        void (async () => {
          try {
            await deleteAttachment(convId, attachmentId);
          } catch {
            /* silent - attachment state already removed */
          }
        })();
      }
    },
    [state.attachments],
  );

  const retryAttachmentAction = useCallback(
    (clientId: string) => {
      const convId = conversationIdRef.current;
      const att = state.attachments.find((a) => a.clientId === clientId);
      if (!att || !convId || !att.attachmentId) return;
      const attachmentId = att.attachmentId;

      dispatch({ type: "attachment_retrying", clientId });
      dispatch({ type: "attachment_context_updated", clientId, contextStatus: "pending" });

      void (async () => {
        try {
          const status = await retryAttachmentProcessing(convId, attachmentId);
          dispatch({ type: "attachment_finalized", clientId });
          dispatch({
            type: "attachment_context_updated",
            clientId,
            contextStatus: status.contextState,
          });

          if (status.contextState === "pending") {
            void waitUntilContextSettled(convId, attachmentId)
              .then((settled) => {
                dispatch({
                  type: "attachment_context_updated",
                  clientId,
                  contextStatus: settled.contextState,
                });
              })
              .catch(() => {
                dispatch({ type: "attachment_context_updated", clientId, contextStatus: "failed" });
              });
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : "RETRY_FAILED";
          dispatch({ type: "attachment_failed", clientId, error: message });
        }
      })();
    },
    [state.attachments],
  );

  const cancelReview = useCallback(
    (operationId: string) => {
      void doSend({ type: "cancel", operationId });
    },
    [doSend],
  );

  const decidePrompt = useCallback(
    (prompt: PromptDescriptor, accepted: boolean) => {
      if (prompt.kind === "service_offer") {
        void doSend({ type: "service_selection", offerId: prompt.offerId, accepted });
      } else if (prompt.kind === "review_consent") {
        void doSend({ type: "consent", consentId: prompt.consentId, accepted });
      } else if (prompt.kind === "review") {
        void doSend({
          type: "review",
          accepted,
          reviewVersion: prompt.reviewVersion,
          operationId: prompt.operationId,
        });
      } else if (prompt.kind === "confirmation") {
        void doSend({ type: "confirmation", confirmationId: prompt.confirmationId, accepted });
      }
    },
    [doSend],
  );

  const endService = useCallback(() => {
    void doSend({ type: "end_service" });
  }, [doSend]);

  const ctxValue: GovAgentContextValue = {
    state,
    form,
    sendMessage,
    close: onClose,
    newConversation,
    addAttachments,
    cancelAttachment,
    removeAttachment: removeAttachmentAction,
    retryAttachment: retryAttachmentAction,
    cancelReview,
    decidePrompt,
    endService,
  };

  return (
    <GovAgentContext.Provider value={ctxValue}>
      {children}
      {isOpen && (
        <GovAgentDialog
          state={state}
          form={form}
          startInConversation={startInConversation}
          onClose={onClose}
          onSend={sendMessage}
          onRetry={handleRetry}
          onReload={() => void doReloadConversation()}
          onNewConversation={newConversation}
          attachments={state.attachments}
          onAddAttachments={addAttachments}
          onCancelAttachment={cancelAttachment}
          onDeleteAttachment={removeAttachmentAction}
          onRetryAttachment={retryAttachmentAction}
          onCancelReview={cancelReview}
          onDecidePrompt={decidePrompt}
          onEndService={endService}
          onSaveAppField={saveAppField}
          onAppContext={appModelContext}
          onClearFormFocus={() => {
            dispatch({ type: "form_focus_clear" });
          }}
        />
      )}
    </GovAgentContext.Provider>
  );
}
