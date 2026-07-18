"use client";

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  createUserMessage,
  getSimulatedReply,
  type ChatMessage,
  type TopicId,
} from "@/lib/gov-agent";
import { FloatingAgent } from "./floating-agent";
import { GovAgentDialog } from "./gov-agent-dialog";

type GovAgentRenderProps = {
  openAgent: (trigger?: HTMLElement | null) => void;
  heroChatRef: RefObject<HTMLButtonElement | null>;
};

type GovAgentProps = {
  children: (props: GovAgentRenderProps) => ReactNode;
};

export function GovAgent({ children }: GovAgentProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isTyping, setIsTyping] = useState(false);
  const [hasPassedChat, setHasPassedChat] = useState(false);
  const [isFloatingTooltipVisible, setIsFloatingTooltipVisible] = useState(true);
  const heroChatRef = useRef<HTMLButtonElement>(null);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const replyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const openAgent = useCallback((trigger?: HTMLElement | null) => {
    lastTriggerRef.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setIsOpen(true);
  }, []);

  const closeAgent = useCallback(() => {
    if (replyTimerRef.current) {
      clearTimeout(replyTimerRef.current);
      replyTimerRef.current = null;
      setIsTyping(false);
    }
    lastTriggerRef.current?.focus();
    setIsOpen(false);
  }, []);

  const sendMessage = useCallback(
    (text: string, topicId?: TopicId) => {
      const normalized = text.trim();
      if (!normalized || isTyping) return;

      setMessages((current) => [...current, createUserMessage(normalized)]);
      setIsTyping(true);
      replyTimerRef.current = setTimeout(() => {
        setMessages((current) => [
          ...current,
          getSimulatedReply(normalized, topicId),
        ]);
        setIsTyping(false);
        replyTimerRef.current = null;
      }, 420);
    },
    [isTyping],
  );

  useEffect(() => {
    const trigger = heroChatRef.current;
    if (!trigger) return;

    const supportsIntersectionObserver =
      typeof globalThis.IntersectionObserver === "function";

    if (supportsIntersectionObserver) {
      const observer = new IntersectionObserver(([entry]) => {
        if (entry.isIntersecting) {
          setHasPassedChat(false);
          return;
        }
        setHasPassedChat(entry.boundingClientRect.bottom < 0);
      });
      observer.observe(trigger);
      return () => observer.disconnect();
    }

    const handleScroll = () => {
      setHasPassedChat(trigger.getBoundingClientRect().bottom < 0);
    };
    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpen]);

  useEffect(
    () => () => {
      if (replyTimerRef.current) clearTimeout(replyTimerRef.current);
    },
    [],
  );

  return (
    <>
      {children({ openAgent, heroChatRef })}
      {hasPassedChat && !isOpen ? (
        <FloatingAgent
          onOpen={openAgent}
          showTooltip={isFloatingTooltipVisible}
          onDismissTooltip={() => setIsFloatingTooltipVisible(false)}
        />
      ) : null}
      {isOpen ? (
        <GovAgentDialog
          messages={messages}
          isTyping={isTyping}
          onClose={closeAgent}
          onSend={sendMessage}
        />
      ) : null}
    </>
  );
}
