"use client";

import {
  createContext,
  useCallback,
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
};

const GovAgentContext = createContext<GovAgentContextValue | null>(null);

type GovAgentProviderProps = {
  children: ReactNode;
  isOpen: boolean;
  onClose: () => void;
  startInConversation?: boolean | undefined;
  heroQueueRef?: RefObject<string | null> | undefined;
  heroFilesQueueRef?: RefObject<File[] | null> | undefined;
  onHeroMessageSent?: (() => void) | undefined;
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
  const turnGenerationRef = useRef(0);
  const dispatchRef = useRef(dispatch);
  const attachmentsCountRef = useRef(0);
  const connectionFailedRef = useRef(false);
  const formServiceRef = useRef<string | null>(null);
  const appContextRef = useRef("");
  const offerDecisionInFlightRef = useRef<Set<string>>(new Set());
  const offerRecheckInFlightRef = useRef(false);
  const offerExpiryCheckedRef = useRef<string | null>(null);
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());

  const getConversationId = useCallback(() => conversationIdRef.current, []);
  const form = useFormDraft({
    getConversationId,
    onSubmitted: () => {
      dispatch({ type: "form_focus_clear" });
      void reloadConversationRef.current();
    },
  });
  const formRefreshRef = useRef(form.refresh);
  useEffect(() => {
    formRefreshRef.current = form.refresh;
  }, [form.refresh]);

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

  const doReloadConversation = useCallback(async (): Promise<boolean> => {
    const convId = conversationIdRef.current;
    if (!convId) return false;
    dispatch({ type: "reloading" });
    const ok = await reloadConversation(convId, (action) => {
      if (conversationIdRef.current === convId) {
        dispatchRef.current(action);
      }
    });
    if (conversationIdRef.current !== convId) return false;
    if (ok) {
      offerDecisionInFlightRef.current.clear();
      await formRefreshRef.current();
    }
    return ok;
  }, []);
  const reloadConversationRef = useRef<() => Promise<boolean>>(() => Promise.resolve(false));
  useEffect(() => {
    reloadConversationRef.current = doReloadConversation;
  }, [doReloadConversation]);

  const reloadAfterOfferDecision = useCallback(
    async (
      convId: string,
      offerId: string,
      options: { checking?: boolean | undefined } = {},
    ): Promise<boolean> => {
      if (conversationIdRef.current !== convId) return false;
      if (options.checking) {
        dispatchRef.current({ type: "offer_checking", offerId });
      }
      const ok = await doReloadConversation();
      if (conversationIdRef.current !== convId) return false;
      if (ok) {
        offerDecisionInFlightRef.current.delete(offerId);
        return true;
      }
      dispatchRef.current({ type: "offer_check_failed", offerId });
      return false;
    },
    [doReloadConversation],
  );

  const doSend = useCallback(
    async (input: TurnInput, optimisticAttachments: ConversationAttachmentSummary[] = []) => {
      const convId = conversationIdRef.current;
      const ver = versionRef.current;
      if (!convId) return;
      if (abortRef.current) return;
      const isOfferDecision = input.type === "service_selection";
      if (isOfferDecision) {
        if (offerDecisionInFlightRef.current.has(input.offerId)) return;
        offerDecisionInFlightRef.current.add(input.offerId);
        dispatch({
          type: "offer_decision_started",
          offerId: input.offerId,
          accepted: input.accepted,
        });
      }

      const controller = new AbortController();
      abortRef.current = controller;
      const generation = ++turnGenerationRef.current;

      const pending: PendingTurn = {
        expectedVersion: ver,
        idempotencyKey: crypto.randomUUID(),
        input,
      };
      lastPendingTurnRef.current = pending;
      dispatch({ type: "pending_turn_stored", pending });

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

      const guardedDispatch = (action: Parameters<typeof dispatch>[0]) => {
        if (conversationIdRef.current !== convId || generation !== turnGenerationRef.current) {
          return;
        }
        if (action.type === "done") {
          versionRef.current = action.snapshotVersion;
        } else if (action.type === "connected" || action.type === "conversation_loaded") {
          versionRef.current = action.conversation.version;
        }
        dispatchRef.current(action);
      };
      const result = await sendTurn(convId, pending, guardedDispatch, controller.signal);

      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (conversationIdRef.current !== convId || generation !== turnGenerationRef.current) return;

      if (isOfferDecision) {
        const offerId = input.offerId;
        if (result === "done") {
          lastPendingTurnRef.current = null;
          dispatch({ type: "pending_turn_cleared" });
          await reloadAfterOfferDecision(convId, offerId);
        } else if (result === "reload") {
          await reloadAfterOfferDecision(convId, offerId, { checking: true });
        } else if (result === "stopped") {
          offerDecisionInFlightRef.current.delete(offerId);
        } else {
          dispatch({ type: "offer_checking", offerId });
          await reloadAfterOfferDecision(convId, offerId);
        }
        return;
      }

      if (result === "done") {
        lastPendingTurnRef.current = null;
        dispatch({ type: "pending_turn_cleared" });
        await reloadConversationRef.current();
      } else if (result === "reload") {
        await reloadConversationRef.current();
      } else if (result === "stopped") {
        lastPendingTurnRef.current = null;
        dispatch({ type: "pending_turn_cleared" });
      }
    },
    [reloadAfterOfferDecision],
  );

  const stopGeneration = useCallback(() => {
    turnGenerationRef.current += 1;
    const controller = abortRef.current;
    abortRef.current = null;
    controller?.abort();
    dispatchRef.current({ type: "stream_stopped" });
  }, []);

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

        const controller = new AbortController();
        uploadControllersRef.current.set(clientId, controller);
        const isCancelled = () =>
          controller.signal.aborted || uploadControllersRef.current.get(clientId) !== controller;
        try {
          dispatch({
            type: "attachment_upload_progress",
            clientId,
            progress: 0,
          });

          const { attachmentId, uploadUrl } = await createUploadIntent(
            convId,
            file,
            idempotencyKey,
            { signal: controller.signal },
          );
          if (isCancelled()) continue;

          dispatch({
            type: "attachment_uploaded",
            clientId,
            attachmentId,
            uploadUrl,
          });

          await uploadFile(
            uploadUrl,
            file,
            (pct) => {
              if (isCancelled()) return;
              dispatch({
                type: "attachment_upload_progress",
                clientId,
                progress: pct,
              });
            },
            controller.signal,
          );
          if (isCancelled()) continue;

          dispatch({
            type: "attachment_upload_progress",
            clientId,
            progress: 100,
          });

          const status = await finalizeUpload(
            convId,
            attachmentId,
            idempotencyKey,
            controller.signal,
          );
          if (isCancelled()) continue;

          dispatch({ type: "attachment_finalized", clientId });
          dispatch({
            type: "attachment_context_updated",
            clientId,
            contextStatus: status.contextState,
          });

          if (status.contextState === "pending") {
            void waitUntilContextSettled(convId, attachmentId, controller.signal)
              .then((settled) => {
                if (isCancelled()) return;
                dispatch({
                  type: "attachment_context_updated",
                  clientId,
                  contextStatus: settled.contextState,
                });
              })
              .catch(() => {
                if (isCancelled()) return;
                dispatch({
                  type: "attachment_context_updated",
                  clientId,
                  contextStatus: "failed",
                });
              });
          }
        } catch (err) {
          if (isCancelled() || (err instanceof DOMException && err.name === "AbortError")) {
            if (!controller.signal.aborted) {
              dispatch({ type: "attachment_removed", clientId });
            }
            continue;
          }
          const message = err instanceof Error ? err.message : "UNKNOWN_ERROR";
          dispatch({ type: "attachment_failed", clientId, error: message });
        } finally {
          if (uploadControllersRef.current.get(clientId) === controller) {
            uploadControllersRef.current.delete(clientId);
          }
        }
      }
    })();
  }, []);

  const flushHeroAttachments = useCallback(() => {
    if (!conversationIdRef.current || !heroFilesQueueRef?.current) return;
    const files = heroFilesQueueRef.current;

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
    const uploadControllers = uploadControllersRef.current;
    return () => {
      abortRef.current?.abort();
      for (const controller of uploadControllers.values()) controller.abort();
      uploadControllers.clear();
    };
  }, []);

  const retryLastTurn = useCallback(async () => {
    const originalPending = lastPendingTurnRef.current;
    const convId = conversationIdRef.current;
    if (!originalPending || !convId) return;
    const offerInput =
      originalPending.input.type === "service_selection" ? originalPending.input : null;
    const isOfferDecision = offerInput !== null;
    const offerId = offerInput?.offerId ?? null;
    if (offerInput && offerId) {
      if (offerDecisionInFlightRef.current.has(offerId)) return;
      offerDecisionInFlightRef.current.add(offerId);
      dispatch({
        type: "offer_decision_started",
        offerId,
        accepted: offerInput.accepted,
      });
    }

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
    const generation = ++turnGenerationRef.current;

    const result = await sendTurn(
      convId,
      pending,
      (action) => {
        if (conversationIdRef.current === convId && generation === turnGenerationRef.current) {
          dispatchRef.current(action);
        }
      },
      controller.signal,
    );

    if (abortRef.current === controller) {
      abortRef.current = null;
    }
    if (conversationIdRef.current !== convId || generation !== turnGenerationRef.current) return;

    if (isOfferDecision && offerId) {
      if (result === "done") {
        lastPendingTurnRef.current = null;
        dispatch({ type: "pending_turn_cleared" });
        await reloadAfterOfferDecision(convId, offerId);
      } else if (result === "reload") {
        await reloadAfterOfferDecision(convId, offerId, { checking: true });
      } else {
        dispatch({ type: "offer_checking", offerId });
        await reloadAfterOfferDecision(convId, offerId);
      }
      return;
    }

    if (result === "done") {
      lastPendingTurnRef.current = null;
      dispatch({ type: "pending_turn_cleared" });
      await doReloadConversation();
    } else if (result === "reload") {
      await doReloadConversation();
    }
  }, [doReloadConversation, reloadAfterOfferDecision]);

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
        void doSend(input, optimisticAttachments);
        return;
      }

      void (async () => {
        await form.flush();
        await doSend(input, optimisticAttachments);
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
    turnGenerationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    conversationIdRef.current = null;
    versionRef.current = 0;
    lastPendingTurnRef.current = null;
    offerDecisionInFlightRef.current.clear();
    offerRecheckInFlightRef.current = false;
    offerExpiryCheckedRef.current = null;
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
    const controller = uploadControllersRef.current.get(clientId);
    if (controller) {
      uploadControllersRef.current.delete(clientId);
      controller.abort();
    }
    dispatch({ type: "attachment_removed", clientId });
  }, []);

  const removeAttachmentAction = useCallback(
    (clientId: string) => {
      const convId = conversationIdRef.current;
      const att = state.attachments.find((a) => a.clientId === clientId);
      if (!att) return;

      const uploadController = uploadControllersRef.current.get(clientId);
      if (uploadController) {
        uploadControllersRef.current.delete(clientId);
        uploadController.abort();
      }
      dispatch({ type: "attachment_removed", clientId });

      const attachmentId = att.attachmentId;
      if (attachmentId && convId) {
        void (async () => {
          try {
            await deleteAttachment(convId, attachmentId);
          } catch {}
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
      dispatch({
        type: "attachment_context_updated",
        clientId,
        contextStatus: "pending",
      });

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
                dispatch({
                  type: "attachment_context_updated",
                  clientId,
                  contextStatus: "failed",
                });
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
        if (offerDecisionInFlightRef.current.has(prompt.offerId)) return;
        const expiresAt = prompt.expiresAt ? Date.parse(prompt.expiresAt) : Number.NaN;
        if (!Number.isNaN(expiresAt) && expiresAt <= Date.now()) {
          const convId = conversationIdRef.current;
          if (convId) {
            void reloadAfterOfferDecision(convId, prompt.offerId, {
              checking: true,
            });
          }
          return;
        }
        void doSend({
          type: "service_selection",
          offerId: prompt.offerId,
          accepted,
        });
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
        void doSend({
          type: "confirmation",
          confirmationId: prompt.confirmationId,
          accepted,
        });
      }
    },
    [doSend, reloadAfterOfferDecision],
  );

  const pendingOfferSignature = (state.conversation?.messages ?? [])
    .map((message) =>
      "kind" in message && message.state === "pending"
        ? `${message.id}@${message.expiresAt}`
        : null,
    )
    .filter(Boolean)
    .join("|");
  const promptOfferSignature =
    state.conversation?.prompt?.kind === "service_offer" &&
    !pendingOfferSignature.includes(`${state.conversation.prompt.offerId}@`)
      ? `${state.conversation.prompt.offerId}@${state.conversation.prompt.expiresAt ?? ""}`
      : "";
  const pendingOffersSignature = [pendingOfferSignature, promptOfferSignature]
    .filter(Boolean)
    .join("|");

  useEffect(() => {
    if (!isOpen || !pendingOffersSignature || state.status === "streaming") return;
    if (offerDecisionInFlightRef.current.size > 0) return;
    const convId = conversationIdRef.current;
    if (!convId) return;
    const entries = pendingOffersSignature
      .split("|")
      .filter(Boolean)
      .map((entry) => {
        const separator = entry.indexOf("@");
        return {
          offerId: entry.slice(0, separator),
          expiresAt: entry.slice(separator + 1),
        };
      });
    if (entries.length === 0) return;

    let timer: number | null = null;
    const recheck = () => {
      if (document.visibilityState === "hidden") return;
      if (conversationIdRef.current !== convId) return;
      if (offerDecisionInFlightRef.current.size > 0 || offerRecheckInFlightRef.current) return;
      offerRecheckInFlightRef.current = true;
      for (const entry of entries) {
        dispatchRef.current({ type: "offer_checking", offerId: entry.offerId });
      }
      void doReloadConversation()
        .then((ok) => {
          if (conversationIdRef.current !== convId) return;
          if (!ok) {
            for (const entry of entries) {
              dispatchRef.current({
                type: "offer_check_failed",
                offerId: entry.offerId,
              });
            }
          }
        })
        .finally(() => {
          offerRecheckInFlightRef.current = false;
        });
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") recheck();
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", handleVisibility);

    const nearestExpiry = entries
      .map((entry) => Date.parse(entry.expiresAt))
      .filter((value) => !Number.isNaN(value))
      .sort((left, right) => left - right)
      .at(0);
    if (nearestExpiry !== undefined) {
      if (nearestExpiry > Date.now() && offerExpiryCheckedRef.current !== pendingOffersSignature) {
        const delay = Math.max(0, nearestExpiry - Date.now() + 25);
        timer = window.setTimeout(
          () => {
            offerExpiryCheckedRef.current = pendingOffersSignature;
            recheck();
          },
          Math.min(delay, 2_147_483_647),
        );
      }
    }

    return () => {
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", handleVisibility);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [isOpen, pendingOffersSignature, state.status, doReloadConversation]);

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
          onStop={stopGeneration}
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
