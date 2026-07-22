"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { CitizenTurnResult, RuntimeState } from "@/lib/runtime/types";
import type { GovAgentViewState } from "./types";
import { GovAgentDialog } from "./dialog";

export type TurnPair = {
  userText: string;
  turn: CitizenTurnResult;
};

type GovAgentContextValue = {
  state: GovAgentViewState;
  sendMessage: (text: string) => void;
  submitField: (key: string, value: string) => void;
  submitText: (text: string) => void;
  acceptReview: () => void;
  editReview: (fieldKey: string) => void;
  confirmAction: (confirmationId: string, accepted: boolean) => void;
  consentDecision: (consentId: string, accepted: boolean) => void;
  handoffProceed: () => void;
  retryLast: () => void;
  close: () => void;
};

const GovAgentContext = createContext<GovAgentContextValue | null>(null);

export function useGovAgent() {
  const ctx = useContext(GovAgentContext);
  if (!ctx) throw new Error("useGovAgent must be used within GovAgentProvider");
  return ctx;
}

type GovAgentProviderProps = {
  processTurn: (
    message: string,
    state?: RuntimeState,
    context?: { ticketNumber?: string; nik?: string; collectedFields?: Record<string, unknown> },
  ) => Promise<CitizenTurnResult>;
  children: ReactNode;
  isOpen: boolean;
  onClose: () => void;
  sensitiveContext?: { ticketNumber?: string; nik?: string };
};

export function GovAgentProvider({
  processTurn,
  children,
  isOpen,
  onClose,
  sensitiveContext,
}: GovAgentProviderProps) {
  const [userMessages, setUserMessages] = useState<string[]>([]);
  const [turns, setTurns] = useState<CitizenTurnResult[]>([]);
  const [pendingUserText, setPendingUserText] = useState<string | null>(null);
  const [isTyping, setIsTyping] = useState(false);
  const turnsRef = useRef(turns);
  useEffect(() => { turnsRef.current = turns; }, [turns]);

  const sensitiveRef = useRef(sensitiveContext);
  useEffect(() => { sensitiveRef.current = sensitiveContext; }, [sensitiveContext]);

  const processTurnWithState = useCallback(
    async (userText: string) => {
      setUserMessages((current) => [...current, userText]);
      setPendingUserText(userText);
      setIsTyping(true);
      try {
        const lastTurn = turnsRef.current[turnsRef.current.length - 1];
        const state: RuntimeState = lastTurn?.state ?? "discovering";
        const result = await processTurn(userText, state, sensitiveRef.current);
        setTurns((current) => [...current, result]);
        setPendingUserText(null);
      } finally {
        setIsTyping(false);
      }
    },
    [processTurn],
  );

  const sendMessage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || isTyping) return;
      processTurnWithState(trimmed);
    },
    [isTyping, processTurnWithState],
  );

  const submitField = useCallback(
    (key: string, value: string) => {
      processTurnWithState(`field:${key}=${value}`);
    },
    [processTurnWithState],
  );

  const submitText = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || isTyping) return;
      processTurnWithState(trimmed);
    },
    [isTyping, processTurnWithState],
  );

  const acceptReview = useCallback(() => {
    processTurnWithState("review:accept");
  }, [processTurnWithState]);

  const editReview = useCallback(
    (fieldKey: string) => {
      processTurnWithState(`review:edit:${fieldKey}`);
    },
    [processTurnWithState],
  );

  const confirmAction = useCallback(
    (confirmationId: string, accepted: boolean) => {
      processTurnWithState(
        accepted
          ? `confirm:${confirmationId}:yes`
          : `confirm:${confirmationId}:no`,
      );
    },
    [processTurnWithState],
  );

  const consentDecision = useCallback(
    (consentId: string, accepted: boolean) => {
      processTurnWithState(
        accepted
          ? `consent:${consentId}:yes`
          : `consent:${consentId}:no`,
      );
    },
    [processTurnWithState],
  );

  const handoffProceed = useCallback(() => {
    processTurnWithState("handoff:proceed");
  }, [processTurnWithState]);

  const retryLast = useCallback(() => {
    setUserMessages((current) => current.slice(0, -1));
    setTurns((current) => current.slice(0, -1));
  }, []);

  const pairs: TurnPair[] = turns.map((turn, idx) => ({
    userText: userMessages[idx] ?? "",
    turn,
  }));

  const lastTurn = turns[turns.length - 1] ?? null;
  const prompt = lastTurn?.prompt ?? null;

  const state: GovAgentViewState = {
    isOpen,
    isTyping,
    turns,
    pendingFieldResponse: null,
  };

  const ctxValue: GovAgentContextValue = {
    state,
    sendMessage,
    submitField,
    submitText,
    acceptReview,
    editReview,
    confirmAction,
    consentDecision,
    handoffProceed,
    retryLast,
    close: onClose,
  };

  return (
    <GovAgentContext.Provider value={ctxValue}>
      {children}
      {isOpen && (
        <GovAgentDialog
          pairs={pairs}
          pendingUserText={pendingUserText}
          isTyping={isTyping}
          prompt={prompt}
          onClose={onClose}
          onSend={sendMessage}
          onSubmitField={submitField}
          onSubmitText={submitText}
          onAcceptReview={acceptReview}
          onEditReview={editReview}
          onConfirm={confirmAction}
          onConsent={consentDecision}
          onHandoffProceed={handoffProceed}
          onRetry={retryLast}
        />
      )}
    </GovAgentContext.Provider>
  );
}
