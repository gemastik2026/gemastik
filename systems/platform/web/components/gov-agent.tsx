"use client";

import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { FloatingAgent } from "./floating-agent";
import { GovAgentProvider } from "./gov-agent/provider";

type GovAgentRenderProps = {
  openAgent: (trigger?: HTMLElement | null) => void;
  submitHeroMessage: (text: string, trigger?: HTMLElement | null) => void;
  submitHeroAttachments: (files: File[], trigger?: HTMLElement | null) => void;
  heroEntryRef: RefObject<HTMLFormElement | null>;
};

type GovAgentProps = {
  children: (props: GovAgentRenderProps) => ReactNode;
};

type AgentEntryView = "welcome" | "conversation";

export function GovAgent({ children }: GovAgentProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [entryView, setEntryView] = useState<AgentEntryView>("welcome");
  const [hasPassedChat, setHasPassedChat] = useState(false);
  const [isFloatingTooltipVisible, setIsFloatingTooltipVisible] = useState(true);
  const heroQueueRef = useRef<string | null>(null);
  const heroFilesQueueRef = useRef<File[] | null>(null);
  const heroEntryRef = useRef<HTMLFormElement>(null);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const shouldRestoreFocusRef = useRef(false);

  const openAgent = useCallback((trigger?: HTMLElement | null) => {
    lastTriggerRef.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setEntryView("welcome");
    setIsOpen(true);
  }, []);

  const closeAgent = useCallback(() => {
    shouldRestoreFocusRef.current = true;
    setIsOpen(false);
  }, []);

  useEffect(() => {
    if (isOpen || !shouldRestoreFocusRef.current) return;
    shouldRestoreFocusRef.current = false;
    const trigger = lastTriggerRef.current;
    if (trigger?.isConnected && !trigger.hasAttribute("disabled")) {
      trigger.focus();
      return;
    }
    const fallback =
      document.querySelector<HTMLElement>('[data-testid="floating-agent"] button') ??
      heroEntryRef.current?.querySelector<HTMLElement>("textarea");
    fallback?.focus();
  }, [isOpen]);

  const submitHeroMessage = useCallback((text: string, trigger?: HTMLElement | null) => {
    heroQueueRef.current = text;
    lastTriggerRef.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setEntryView("conversation");
    setIsOpen(true);
  }, []);

  const submitHeroAttachments = useCallback((files: File[], trigger?: HTMLElement | null) => {
    if (files.length === 0) return;
    heroFilesQueueRef.current = files;
    lastTriggerRef.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setEntryView("conversation");
    setIsOpen(true);
  }, []);

  const handleHeroMessageSent = useCallback(() => {
    heroQueueRef.current = null;
  }, []);

  useEffect(() => {
    const trigger = heroEntryRef.current;
    if (!trigger) return;

    const supportsIntersectionObserver = typeof globalThis.IntersectionObserver === "function";

    if (supportsIntersectionObserver) {
      const observer = new IntersectionObserver(([entry]) => {
        if (requiredValue(entry).isIntersecting) {
          setHasPassedChat(false);
          return;
        }
        setHasPassedChat(requiredValue(entry).boundingClientRect.bottom < 0);
      });
      observer.observe(trigger);
      return () => {
        observer.disconnect();
      };
    }

    const handleScroll = () => {
      setHasPassedChat(trigger.getBoundingClientRect().bottom < 0);
    };
    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
    };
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
      isOpen={isOpen}
      onClose={closeAgent}
      startInConversation={entryView === "conversation"}
      heroQueueRef={heroQueueRef}
      heroFilesQueueRef={heroFilesQueueRef}
      onHeroMessageSent={handleHeroMessageSent}
    >
      {children({ openAgent, submitHeroMessage, submitHeroAttachments, heroEntryRef })}
      {hasPassedChat && !isOpen ? (
        <FloatingAgent
          onOpen={openAgent}
          showTooltip={isFloatingTooltipVisible}
          onDismissTooltip={() => {
            setIsFloatingTooltipVisible(false);
          }}
        />
      ) : null}
    </GovAgentProvider>
  );
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
