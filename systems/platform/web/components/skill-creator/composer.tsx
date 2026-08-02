"use client";

import { useEffect, useRef } from "react";
import { PaperclipIcon, SendIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export function Composer({
  value,
  onChange,
  onSubmit,
  disabled = false,
  autoFocusKey = 0,
  onToggleAttach,
  attachOpen,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  autoFocusKey?: number;
  onToggleAttach: () => void;
  attachOpen: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (autoFocusKey === 0) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    if (active.closest('[role="alert"], [role="dialog"], [data-waiting-question]')) return;
    if (active.tagName === "BUTTON" || active.tagName === "A" || active.closest("button, a")) return;
    if (textareaRef.current && active === textareaRef.current) return;
    textareaRef.current?.focus();
  }, [autoFocusKey]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key !== "Enter") return;
    if (event.shiftKey) return;
    event.preventDefault();
    if (value.trim().length === 0) return;
    onSubmit();
  };

  return (
    <div data-slot="composer" className="rounded-lg border border-border bg-background/95 p-3">
      <div className="flex items-start gap-2">
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          aria-label="Instruksi untuk AI"
          placeholder="Arahan, koreksi, atau pertanyaan untuk AI"
          className="min-h-16 max-h-48 flex-1 resize-y rounded-lg border border-border bg-background p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        />
        <Button
          type="button"
          size="icon"
          onClick={onSubmit}
          disabled={disabled || value.trim().length === 0}
          aria-label="Kirim instruksi"
        >
          <SendIcon />
        </Button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onToggleAttach}
          disabled={disabled}
          aria-expanded={attachOpen}
          aria-label="Lampirkan paket/context"
        >
          <PaperclipIcon />
          Lampirkan paket/context
        </Button>
        <p className="text-xs text-muted-foreground">Enter untuk mengirim, Shift+Enter untuk baris baru</p>
      </div>
    </div>
  );
}
