"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useRef, useState, useTransition } from "react";
import { useForm, FormProvider, type FieldErrors } from "react-hook-form";
import { useRouter } from "next/navigation";
import { AlertCircleIcon, Check, Circle, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { agentDraftSchema } from "@/lib/agents/schema";
import type { AgentDraft } from "@/lib/agents/types";
import type { ManagementActionResult } from "@/lib/management/action-result";
import { IdentitySection } from "./identity-section";
import { KnowledgeToolsSection } from "./knowledge-tools-section";
import { ScenariosSection } from "./scenarios-section";
import { SkillsSection } from "./skills-section";

type Source = { id: string; title: string; status: string };
type Tool = { id: string; name: string; connectionName: string; active: boolean };
type SectionId = "identity" | "skills" | "mappings" | "scenarios";

const sections: Array<{ id: SectionId; label: string }> = [
  { id: "identity", label: "Identitas" },
  { id: "skills", label: "Skill dan fields" },
  { id: "mappings", label: "Knowledge dan tools" },
  { id: "scenarios", label: "Skenario" },
];

function firstError(errors: FieldErrors<AgentDraft>) {
  if (errors.name) return { path: "name" as const, label: "Nama agent" };
  if (errors.description) return { path: "description" as const, label: "Deskripsi" };
  if (errors.instructions) return { path: "instructions" as const, label: "Instruksi agent" };
  if (errors.fallbackMessage) return { path: "fallbackMessage" as const, label: "Pesan fallback" };
  if (errors.skills) return { path: "skills.0.name" as const, label: "Skill dan fields" };
  if (errors.scenarios) return { path: "scenarios.0.name" as const, label: "Skenario" };
  return null;
}

export function AgentEditor({ initialDraft, sources, tools, onSave, onReload, onDuplicateSkill, agentBase }: {
  initialDraft: AgentDraft;
  sources: Source[];
  tools: Tool[];
  onSave: (draft: AgentDraft, expectedLockVersion: number) => Promise<ManagementActionResult<{ lockVersion: number }>>;
  onReload: () => Promise<AgentDraft>;
  onDuplicateSkill?: (agentId: string, sourceSkillId: string, duplicateName: string, expectedLockVersion: number) => Promise<ManagementActionResult<AgentDraft>>;
  agentBase: string;
}) {
  const form = useForm<AgentDraft>({ resolver: zodResolver(agentDraftSchema), defaultValues: initialDraft, mode: "onSubmit", shouldFocusError: false });
  const [section, setSection] = useState<SectionId>("identity");
  const [outcome, setOutcome] = useState<ManagementActionResult<{ lockVersion: number }> | null>(null);
  const [conflict, setConflict] = useState<{ local: AgentDraft; latest: AgentDraft | null } | null>(null);
  const [pending, startTransition] = useTransition();
  const [pendingNav, setPendingNav] = useState<string | null>(null);
  const [savingForNav, setSavingForNav] = useState(false);
  const desktop = useMediaQuery("(min-width: 1024px)");
  const router = useRouter();
  useUnsavedChanges(form.formState.isDirty);

  const persistAndNavigate = async (href: string) => {
    setSavingForNav(true);
    try {
      const draft = form.getValues();
      const result = await onSave(draft, draft.lockVersion);
      if (result.status === "success") {
        form.reset({ ...draft, lockVersion: result.data.lockVersion });
        router.push(href);
      } else {
        setOutcome(result);
        if (result.status === "conflict") {
          setConflict({ local: draft, latest: null });
        }
      }
    } catch {
      setOutcome({ status: "unavailable", message: "Gagal menyimpan draft." });
    } finally {
      setSavingForNav(false);
      setPendingNav(null);
    }
  };

  useEffect(() => {
    if (outcome && outcome.status !== "success") {
      const el = document.querySelector('[role="alert"][aria-label="Periksa input draft"]') as HTMLElement | null;
      el?.focus();
    }
  }, [outcome]);

  const invalid = (errors: FieldErrors<AgentDraft>) => {
    setOutcome({ status: "validation", message: "Periksa input draft sebelum menyimpan." });
    void errors;
  };

  const submit = (draft: AgentDraft) => startTransition(async () => {
    setOutcome(null);
    const result = await onSave(draft, draft.lockVersion);
    setOutcome(result);
    if (result.status === "success") {
      form.reset({ ...draft, lockVersion: result.data.lockVersion });
      setConflict(null);
    } else if (result.status === "conflict") {
      setConflict({ local: form.getValues(), latest: null });
    }
  });

  const saveAndNavigate = () => {
    form.handleSubmit(
      async (draft) => {
        await persistAndNavigate(pendingNav!);
      },
      () => {
        setSavingForNav(false);
        setPendingNav(null);
      },
    )();
  };

  const handleNavigateToStudio = (
    href: string,
    options?: { ensurePersisted?: boolean },
  ) => {
    if (form.formState.isDirty) {
      setPendingNav(href);
      return;
    }
    if (options?.ensurePersisted) {
      void persistAndNavigate(href);
      return;
    }
    router.push(href);
  };

  const content: Record<SectionId, React.ReactNode> = {
    identity: <IdentitySection />,
    skills: <SkillsSection sources={sources} tools={tools} agentBase={agentBase} onNavigateToStudio={handleNavigateToStudio} />,
    mappings: <KnowledgeToolsSection sources={sources} />,
    scenarios: <ScenariosSection />,
  };

  const error = firstError(form.formState.errors);

  return <FormProvider {...form}>
    <form noValidate onSubmit={form.handleSubmit(submit, invalid)} className="management-frame--wide flex flex-col gap-6">
      {outcome && outcome.status !== "success" ? <Alert tabIndex={-1} role="alert" aria-label="Periksa input draft" variant="destructive"><AlertCircleIcon /><AlertTitle>{outcome.status === "conflict" ? "Konflik penyimpanan" : "Draft belum tersimpan"}</AlertTitle><AlertDescription>{outcome.message}</AlertDescription>{error ? <Button type="button" variant="outline" onClick={() => form.setFocus(error.path)}>{error.label}</Button> : null}{conflict && !conflict.latest ? <Button type="button" variant="outline" onClick={() => startTransition(async () => setConflict({ ...conflict, latest: await onReload() }))}>Muat versi terbaru</Button> : null}{conflict?.latest ? <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={() => { form.reset(conflict.latest!); setConflict(null); setOutcome(null); }}>Gunakan versi server</Button><Button type="button" onClick={() => { form.reset({ ...conflict.local, lockVersion: conflict.latest!.lockVersion }, { keepDefaultValues: true }); setConflict(null); setOutcome(null); }}>Terapkan ulang perubahan lokal</Button></div> : null}</Alert> : null}
      {desktop ? <div className="grid gap-8 lg:grid-cols-[220px_minmax(0,1fr)]"><nav aria-label="Bagian editor" className="sticky top-24 self-start"><ul className="grid gap-2">{sections.map((item) => <li key={item.id}><Button type="button" className="w-full justify-start" variant={section === item.id ? "secondary" : "ghost"} onClick={() => setSection(item.id)}>{item.label}</Button></li>)}</ul></nav><section aria-label={sections.find((s) => s.id === section)!.label}>{content[section]}</section></div> : <Accordion value={[section]} onValueChange={(value) => { const next = value[value.length - 1] as SectionId | undefined; if (next) setSection(next); }}><>{sections.map((item) => <AccordionItem key={item.id} value={item.id}><AccordionTrigger>{item.label}</AccordionTrigger><AccordionContent>{content[item.id]}</AccordionContent></AccordionItem>)}</></Accordion>}
      <div className="management-sticky-action sticky z-10 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background/95 pt-4 backdrop-blur">
        <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm">{pending ? <><LoaderCircle aria-hidden="true" className="animate-spin" />Menyimpan</> : form.formState.isDirty ? <><Circle aria-hidden="true" />Belum disimpan</> : <><Check aria-hidden="true" />Tersimpan</>}</p>
        <Button disabled={pending || Boolean(conflict)} type="submit">Simpan draft</Button>
      </div>
    </form>

    <AlertDialog open={Boolean(pendingNav) && !savingForNav} onOpenChange={(open) => { if (!open) setPendingNav(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Perubahan draft belum disimpan</AlertDialogTitle>
          <AlertDialogDescription>
            Draft agent memiliki perubahan yang belum disimpan. Simpan terlebih dahulu sebelum membuka Skill editor?
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Batal</AlertDialogCancel>
          <AlertDialogAction variant="outline" onClick={() => { form.reset(); setPendingNav(null); router.push(pendingNav!); }}>
            Buang dan buka
          </AlertDialogAction>
          <AlertDialogAction onClick={saveAndNavigate}>
            Simpan lalu buka
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </FormProvider>;
}
