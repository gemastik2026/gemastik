"use client";

import { useCallback, useRef, useState } from "react";
import { AlertCircleIcon, LoaderCircle, Sparkles, Trash2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import type { SkillPackageFile } from "@/lib/skills/types";
import type { ManagementActionResult } from "@/lib/management/action-result";
import { ProposalDialog } from "./proposal-dialog";
import { normalizeAiProposal } from "@/lib/skills/proposal";
import type { SkillProposal } from "@/lib/skills/types";

export type AiMessage = {
  role: "user" | "assistant";
  content: string;
};

export type AiState = {
  messages: AiMessage[];
  understandingSummary: string;
  readyToGenerate: boolean;
  proposal: SkillProposal | null;
  warnings: string[];
};

export type AiRawProposal = {
  operations: Array<{ op: "create" | "update" | "delete"; path: string; text?: string }>;
};

export type SkillGeneratorResponseData = {
  nextQuestion: string | null;
  understandingSummary: string;
  proposal: AiRawProposal | null;
  warnings: string[];
  readyToGenerate: boolean;
};

export function AiPanel({
  files,
  onGenerate,
  onImproveDescription,
  onApplyProposal,
}: {
  files: SkillPackageFile[];
  onGenerate: (conversation: AiMessage[], files: SkillPackageFile[]) => Promise<ManagementActionResult<SkillGeneratorResponseData>>;
  onImproveDescription: (conversation: AiMessage[], files: SkillPackageFile[]) => Promise<ManagementActionResult<SkillGeneratorResponseData>>;
  onApplyProposal: (proposal: SkillProposal) => void;
}) {
  const [state, setState] = useState<AiState>({
    messages: [],
    understandingSummary: "",
    readyToGenerate: false,
    proposal: null,
    warnings: [],
  });
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showProposal, setShowProposal] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const [acceptedIds, setAcceptedIds] = useState<string[]>([]);
  const [rejectedIds, setRejectedIds] = useState<string[]>([]);

  const addMessage = useCallback((role: "user" | "assistant", content: string) => {
    setState((prev) => ({ ...prev, messages: [...prev.messages, { role, content }] }));
  }, []);

  const sendMessage = useCallback(async () => {
    if (!input.trim() || pending) return;
    const userMessage = input.trim();
    setInput("");
    setError(null);
    addMessage("user", userMessage);

    const conversation: AiMessage[] = [...state.messages, { role: "user" as const, content: userMessage }];
    setPending(true);

    try {
      const result = await onGenerate(conversation, files);
      if (result.status === "success") {
        const data = result.data;
        const normalizedProposal = data.proposal
          ? normalizeAiProposal(data.proposal, files)
          : null;
        setState((prev) => ({
          ...prev,
          messages: [...prev.messages, { role: "assistant", content: data.nextQuestion ?? data.understandingSummary }],
          understandingSummary: data.understandingSummary,
          readyToGenerate: data.readyToGenerate,
          proposal: normalizedProposal,
          warnings: data.warnings,
        }));
        if (normalizedProposal) {
          setShowProposal(true);
        }
      } else {
        setError(result.message);
      }
    } catch {
      setError("Gagal berkomunikasi dengan AI.");
    } finally {
      setPending(false);
      inputRef.current?.focus();
    }
  }, [input, pending, state.messages, files, onGenerate, addMessage]);

  const retry = useCallback(() => {
    setError(null);
  }, []);

  const clearChat = useCallback(() => {
    setState({
      messages: [],
      understandingSummary: "",
      readyToGenerate: false,
      proposal: null,
      warnings: [],
    });
    setError(null);
    setShowProposal(false);
    setAcceptedIds([]);
    setRejectedIds([]);
  }, []);

  const handleBuatDraft = useCallback(async () => {
    if (pending) return;
    setError(null);
    setPending(true);

    try {
      const result = await onGenerate(state.messages, files);
      if (result.status === "success") {
        const data = result.data;
        const normalizedProposal = data.proposal
          ? normalizeAiProposal(data.proposal, files)
          : null;
        setState((prev) => ({
          ...prev,
          understandingSummary: data.understandingSummary,
          readyToGenerate: data.readyToGenerate,
          proposal: normalizedProposal,
          warnings: data.warnings,
        }));
        if (normalizedProposal) {
          setShowProposal(true);
        }
      } else {
        setError(result.message);
      }
    } catch {
      setError("Gagal menghasilkan draft.");
    } finally {
      setPending(false);
    }
  }, [pending, state.messages, files, onGenerate]);

  const handlePerbaikiDeskripsi = useCallback(async () => {
    if (pending) return;
    setError(null);
    setPending(true);

    try {
      const result = await onImproveDescription(state.messages, files);
      if (result.status === "success") {
        const data = result.data;
        const normalizedProposal = data.proposal
          ? normalizeAiProposal(data.proposal, files)
          : null;
        setState((prev) => ({
          ...prev,
          understandingSummary: data.understandingSummary,
          readyToGenerate: data.readyToGenerate,
          proposal: normalizedProposal,
          warnings: data.warnings,
        }));
        if (normalizedProposal) {
          setShowProposal(true);
        }
      } else {
        setError(result.message);
      }
    } catch {
      setError("Gagal memperbaiki deskripsi.");
    } finally {
      setPending(false);
    }
  }, [pending, state.messages, files, onImproveDescription]);

  const handleApplyProposal = useCallback((_proposal: SkillProposal) => {
    const filtered: SkillProposal = {
      operations: (_proposal.operations ?? state.proposal?.operations ?? []).filter(
        (op) => acceptedIds.includes(op.id),
      ),
    };
    onApplyProposal(filtered);
    setShowProposal(false);
    setAcceptedIds([]);
    setRejectedIds([]);
  }, [onApplyProposal, state.proposal, acceptedIds]);

  const latestAssistantMessage = [...state.messages].reverse().find((m) => m.role === "assistant");

  return (
    <div className="rounded-lg border border-border p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-medium flex items-center gap-2">
          <Sparkles className="h-4 w-4" />
          AI Skill Generator
        </h3>
        {state.messages.length > 0 ? (
          <Button type="button" variant="ghost" size="sm" onClick={clearChat} aria-label="Hapus percakapan">
            <Trash2 className="h-4 w-4" />
          </Button>
        ) : null}
      </div>

      {error ? (
        <Alert variant="destructive" className="mb-3">
          <AlertCircleIcon />
          <AlertTitle>Gagal</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
          <Button type="button" variant="outline" size="sm" onClick={retry} className="mt-2">
            Coba lagi
          </Button>
        </Alert>
      ) : null}

      {state.warnings.length > 0 ? (
        <Alert variant="default" className="mb-3">
          <AlertCircleIcon />
          <AlertTitle>Peringatan</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4 text-sm">
              {state.warnings.map((w, i) => <li key={i}>{w}</li>)}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      <div ref={transcriptRef} className="flex flex-col gap-2 mb-3 max-h-60 overflow-y-auto">
        {state.messages.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Jelaskan kebutuhan Skill yang ingin dibuat. AI akan memandu satu pertanyaan sekali.
          </p>
        ) : (
          state.messages.map((msg, i) => (
            <div key={i} className={`text-sm rounded-lg p-2 ${msg.role === "user" ? "bg-primary/10 ml-4" : "bg-muted mr-4"}`}>
              <span className="text-xs font-medium text-muted-foreground">
                {msg.role === "user" ? "Anda" : "AI"}
              </span>
              <p className="mt-1 whitespace-pre-wrap">{msg.content}</p>
            </div>
          ))
        )}
      </div>

      {!state.readyToGenerate ? (
        <div className="flex flex-col gap-2">
          <Field>
            <FieldLabel htmlFor="ai-prompt-input">Pertanyaan / Jawaban</FieldLabel>
            <Textarea
              id="ai-prompt-input"
              ref={inputRef}
              aria-label="Masukkan jawaban untuk AI"
              placeholder="Ketik jawaban atau pertanyaan..."
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); } }}
              rows={2}
            />
          </Field>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={sendMessage} disabled={pending || !input.trim()}>
              {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}
              Kirim
            </Button>
            {state.messages.length > 2 ? (
              <Button type="button" size="sm" variant="outline" onClick={handleBuatDraft} disabled={pending}>
                {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}
                Buat draft
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            AI siap membuat draft. Pilih tindakan:
          </p>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={handleBuatDraft} disabled={pending}>
              {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}
              Buat draft
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={handlePerbaikiDeskripsi} disabled={pending}>
              {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}
              Perbaiki deskripsi
            </Button>
          </div>
        </div>
      )}

      {state.understandingSummary ? (
        <details className="mt-3">
          <summary className="text-xs text-muted-foreground cursor-pointer">
            Ringkasan pemahaman AI
          </summary>
          <p className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap">
            {state.understandingSummary}
          </p>
        </details>
      ) : null}

      {showProposal && state.proposal ? (
        <ProposalDialog
          proposal={state.proposal}
          acceptedOperationIds={acceptedIds}
          rejectedOperationIds={rejectedIds}
          onAccept={(id) => {
            setAcceptedIds((prev) =>
              prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
            );
            setRejectedIds((prev) => prev.filter((x) => x !== id));
          }}
          onReject={(id) => {
            setRejectedIds((prev) =>
              prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
            );
            setAcceptedIds((prev) => prev.filter((x) => x !== id));
          }}
          onApply={handleApplyProposal}
          onClose={() => setShowProposal(false)}
        />
      ) : null}
    </div>
  );
}
