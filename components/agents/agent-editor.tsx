"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { AlertCircleIcon } from "lucide-react";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { agentDraftSchema } from "@/lib/agents/schema";
import type { AgentDraft } from "@/lib/agents/types";
import { IdentitySection } from "./identity-section";
import { KnowledgeToolsSection } from "./knowledge-tools-section";
import { ScenariosSection } from "./scenarios-section";
import { SkillsSection } from "./skills-section";

type Source = { id: string; title: string; status: string };
type Tool = { id: string; name: string; connectionName: string; active: boolean };
type SaveResult = { lockVersion: number } | { code: "EDIT_CONFLICT"; message: string };

export function AgentEditor({
  initialDraft,
  sources,
  tools,
  onSave,
}: {
  initialDraft: AgentDraft;
  sources: Source[];
  tools: Tool[];
  onSave: (draft: AgentDraft, expectedLockVersion: number) => Promise<SaveResult>;
}) {
  const form = useForm<AgentDraft>({
    resolver: zodResolver(agentDraftSchema),
    defaultValues: initialDraft,
    mode: "onSubmit",
  });
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit(draft: AgentDraft) {
    setConflictMessage(null);
    startTransition(async () => {
      const result = await onSave(draft, draft.lockVersion);
      if ("code" in result && result.code === "EDIT_CONFLICT") {
        setConflictMessage(result.message);
        return;
      }
      if ("lockVersion" in result) {
        form.setValue("lockVersion", result.lockVersion, { shouldDirty: false });
      }
    });
  }

  return <form noValidate onSubmit={form.handleSubmit(submit)} className="flex flex-col gap-6">
    {conflictMessage ? <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Konflik penyimpanan draf</AlertTitle><AlertDescription>{conflictMessage}</AlertDescription><AlertAction><Button type="button" variant="outline" onClick={() => window.location.reload()}>Muat ulang draft</Button></AlertAction></Alert> : null}
    <Tabs defaultValue="identitas">
      <TabsList aria-label="Bagian konfigurasi agent">
        <TabsTrigger value="identitas">Identitas</TabsTrigger>
        <TabsTrigger value="keahlian">Keahlian</TabsTrigger>
        <TabsTrigger value="pengetahuan">Pengetahuan & tool</TabsTrigger>
        <TabsTrigger value="skenario">Skenario</TabsTrigger>
      </TabsList>
      <TabsContent value="identitas"><IdentitySection form={form} /></TabsContent>
      <TabsContent value="keahlian"><SkillsSection form={form} sources={sources} tools={tools} /></TabsContent>
      <TabsContent value="pengetahuan"><KnowledgeToolsSection form={form} sources={sources} /></TabsContent>
      <TabsContent value="skenario"><ScenariosSection form={form} /></TabsContent>
    </Tabs>
    <Button disabled={isPending} type="submit">Simpan draft</Button>
  </form>;
}
