"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import type { TurnInput } from "@/lib/gov-agent/contracts";
import { govAgentReducer, type GovAgentClientState } from "./reducer";
import { createConversation, sendTurn } from "./client";
import { GovAgentDialog } from "./dialog";

type GovAgentContextValue = {
  state: GovAgentClientState;
  sendMessage: (text: string) => void;
  submitField: (fieldKey: string, value: string) => void;
  decideConsent: (consentId: string, accepted: boolean) => void;
  review: (accepted: boolean, editField?: string) => void;
  confirm: (confirmationId: string, accepted: boolean) => void;
  close: () => void;
};

const GovAgentContext = createContext<GovAgentContextValue | null>(null);

export function useGovAgent() {
  const ctx = useContext(GovAgentContext);
  if (!ctx) throw new Error("useGovAgent must be used within GovAgentProvider");
  return ctx;
}

const INITIAL_STATE: GovAgentClientState = {
  conversation: null,
  draftAssistant: null,
  toolStatuses: {},
  status: "idle",
  error: null,
};

type GovAgentProviderProps = {
  children: ReactNode;
  isOpen: boolean;
  onClose: () => void;
};

export function GovAgentProvider({
  children,
  isOpen,
  onClose,
}: GovAgentProviderProps) {
  const [state, dispatch] = useReducer(govAgentReducer, INITIAL_STATE);

  const conversationIdRef = useRef<string | null>(null);
  const versionRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    conversationIdRef.current = state.conversation?.conversationId ?? null;
    versionRef.current = state.conversation?.version ?? 0;
  }, [state.conversation?.conversationId, state.conversation?.version]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    (async () => {
      await createConversation((action) => {
        if (cancelled) return;
        dispatch(action);
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      abortRef.current?.abort();
      abortRef.current = null;
    }
  }, [isOpen]);

  const send = useCallback(
    async (input: TurnInput, optimisticType?: string) => {
      const convId = conversationIdRef.current;
      const ver = versionRef.current;
      if (!convId) return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (optimisticType) {
        dispatch({
          type: optimisticType as never,
          ...("text" in input ? { text: input.text } : {}),
          ...("accepted" in input ? { accepted: input.accepted } : {}),
          ...("label" in input ? { label: input.label } : {}),
        } as never);
      }

      if (input.type === "message") {
        dispatch({ type: "message_sent", text: input.text });
      } else if (input.type === "field") {
        dispatch({ type: "field_sent", label: input.fieldKey });
      } else if (input.type === "consent") {
        dispatch({ type: "consent_sent", accepted: input.accepted });
      } else if (input.type === "review") {
        dispatch({ type: "review_sent", accepted: input.accepted });
      } else if (input.type === "confirmation") {
        dispatch({ type: "confirm_sent", accepted: input.accepted });
      }

      await sendTurn(convId, ver, input, dispatch, controller.signal);

      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    },
    [],
  );

  const sendMessage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      send({ type: "message", text: trimmed });
    },
    [send],
  );

  const submitField = useCallback(
    (fieldKey: string, value: string) => {
      send({ type: "field", fieldKey, value });
    },
    [send],
  );

  const decideConsent = useCallback(
    (consentId: string, accepted: boolean) => {
      send({ type: "consent", consentId, accepted });
    },
    [send],
  );

  const review = useCallback(
    (accepted: boolean, editField?: string) => {
      send({ type: "review", accepted, editField });
    },
    [send],
  );

  const confirm = useCallback(
    (confirmationId: string, accepted: boolean) => {
      send({ type: "confirmation", confirmationId, accepted });
    },
    [send],
  );

  const ctxValue: GovAgentContextValue = {
    state,
    sendMessage,
    submitField,
    decideConsent,
    review,
    confirm,
    close: onClose,
  };

  return (
    <GovAgentContext.Provider value={ctxValue}>
      {children}
      {isOpen && (
        <GovAgentDialog
          state={state}
          onClose={onClose}
          onSend={sendMessage}
          onSubmitField={submitField}
          onSubmitText={sendMessage}
          onAcceptReview={() => review(true)}
          onEditReview={(fieldKey: string) => review(false, fieldKey)}
          onConfirm={confirm}
          onConsent={decideConsent}
        />
      )}
    </GovAgentContext.Provider>
  );
}
