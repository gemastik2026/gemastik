"use client";

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { processTurn } from "@/app/actions/gov-agent";
import { FloatingAgent } from "./floating-agent";
import { GovAgentProvider } from "./gov-agent/provider";

type GovAgentRenderProps = {
  openAgent: (trigger?: HTMLElement | null) => void;
  heroChatRef: RefObject<HTMLButtonElement | null>;
};

type GovAgentProps = {
  children: (props: GovAgentRenderProps) => ReactNode;
};

export function GovAgent({ children }: GovAgentProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [hasPassedChat, setHasPassedChat] = useState(false);
  const [isFloatingTooltipVisible, setIsFloatingTooltipVisible] = useState(true);
  const heroChatRef = useRef<HTMLButtonElement>(null);
  const lastTriggerRef = useRef<HTMLElement | null>(null);

  const openAgent = useCallback((trigger?: HTMLElement | null) => {
    lastTriggerRef.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setIsOpen(true);
  }, []);

  const closeAgent = useCallback(() => {
    lastTriggerRef.current?.focus();
    setIsOpen(false);
  }, []);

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

  return (
    <GovAgentProvider
      processTurn={processTurn}
      isOpen={isOpen}
      onClose={closeAgent}
    >
      {children({ openAgent, heroChatRef })}
      {hasPassedChat && !isOpen ? (
        <FloatingAgent
          onOpen={openAgent}
          showTooltip={isFloatingTooltipVisible}
          onDismissTooltip={() => setIsFloatingTooltipVisible(false)}
        />
      ) : null}
    </GovAgentProvider>
  );
}
